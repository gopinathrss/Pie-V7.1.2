import type { LifeGoal, UserProfile } from '@prisma/client'
import type { Holding } from '@prisma/client'
import { toAscii } from '../../lib/allocationPlanner'
import { getPrisma, realPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { getMergedSettings } from '../../lib/appSettingsMerge'
import { computeMonteCarloForGoals } from '../simulation/monteCarloGoals'
import { buildGoalBalanceContext, computeGoalCurrentAmount } from '../goals/goalsEngine'
import { getLatestMacroPulse } from '../macro/macroPulse'
import { getAccuracyReport } from '../learning/learningLoop'
import { buildDriftAnalysis, DEFAULT_DRIFT_THRESHOLD_PP } from '../rebalancer/driftDetector'
import { calculateTaxStatus } from '../../lib/calculations'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'
import { resolveFundWithConviction } from '../funds/fundConviction'
import { MIN_CONVICTION_TO_RECOMMEND } from '../../lib/appConstants'

export type DailyEngineSource = 'PRICE' | 'GOAL' | 'CONVICTION' | 'MACRO' | 'REBALANCER' | 'LEARNING'
export type DailyEnginePriority = 'HIGH' | 'MEDIUM' | 'LOW'

export type DailyEngineInsight = {
  id: string
  source: DailyEngineSource
  priority: DailyEnginePriority
  message: string
  actionable: boolean
  action: string | null
  expiresAt: string
  relatedGoal: string | null
}

export type EngineInsightsMetaV1 = {
  version: 1
  convictionByIsin: Record<string, number>
  sharpeByIsin: Record<string, number | null>
  cnbRate: number | null
  sp500Trend30d: string | null
  goalMcProbByGoalId: Record<string, number>
  goalFundedPctByGoalId: Record<string, number>
}

export type EngineInsightsPayloadV1 = {
  version: 1
  generatedAt: string
  insights: DailyEngineInsight[]
  meta: EngineInsightsMetaV1
}

function iso(d: Date) {
  return d.toISOString()
}

function addDays(d: Date, n: number) {
  const x = new Date(d.getTime())
  x.setUTCDate(x.getUTCDate() + n)
  return x
}

function idFor(source: DailyEngineSource, seed: string) {
  let h = 0
  const s = seed.slice(0, 64)
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return `${source.toLowerCase()}_${Math.abs(h)}`
}

async function lastTwoClosePrices(isin: string): Promise<{ pct: number } | null> {
  const prisma = await getPrisma()
  const rows = await prisma.priceHistory.findMany({
    where: { isin: isin.trim().toUpperCase() },
    orderBy: { date: 'desc' },
    take: 2
  })
  if (rows.length < 2) return null
  const p0 = num(rows[0]!.price)
  const p1 = num(rows[1]!.price)
  if (!(p0 > 0) || !(p1 > 0)) return null
  const days = Math.round((rows[0]!.date.getTime() - rows[1]!.date.getTime()) / 86400000)
  if (days < 1 || days > 10) return null
  return { pct: (p0 / p1 - 1) * 100 }
}

/**
 * Event-driven daily insights cross-referencing price, goals+MC, conviction, macro, drift, learning.
 * Gracefully skips missing data.
 */
export async function generateDailyInsights(
  profile: UserProfile | null,
  portfolio: Record<string, unknown> | null | undefined
): Promise<{ insights: DailyEngineInsight[]; meta: EngineInsightsMetaV1 }> {
  const prisma = await getPrisma()
  const merged = await getMergedSettings(realPrisma)
  const prevRow = await prisma.appSettings.findUnique({ where: { id: 'default' } }).catch(() => null)
  const prevPayload = (prevRow?.smartInsightsEnginePayload as EngineInsightsPayloadV1 | null) || null
  const prevMeta = prevPayload?.meta

  const insights: DailyEngineInsight[] = []
  const now = new Date()

  const holdings = (portfolio?.holdings as Array<Record<string, unknown> & { cashflows?: unknown[] }>) || []
  const active = holdings.filter((h) => String(h.status || '').toUpperCase() === 'ACTIVE')
  const alloc = portfolio?.allocation as { equityPct?: unknown; cashPct?: unknown } | undefined
  const cashPct = alloc?.cashPct != null ? num(alloc.cashPct as never) : null
  const nwRaw = (portfolio?.netWorth as { totalCzk?: unknown } | undefined)?.totalCzk
  const nw = nwRaw != null && nwRaw !== '' ? num(nwRaw as never) : 0

  const convictionByIsin: Record<string, number> = {}
  const sharpeByIsin: Record<string, number | null> = {}
  const goalMcProbByGoalId: Record<string, number> = {}
  const goalFundedPctByGoalId: Record<string, number> = {}

  const lib = await prisma.instrumentLibrary.findMany().catch(() => [])
  const hz = active.filter((h) => (h.country || 'CZ').toString().toUpperCase() === 'CZ') as Holding[]

  const lifeGoals = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' } }).catch(() => [] as LifeGoal[])

  for (const h of active) {
    const isin = String(h.isin || '').toUpperCase()
    if (!isin) continue
    const nm = String(h.name || isin)
    const v = num(h.currentValueCzk as never)
    const mv = await lastTwoClosePrices(isin).catch(() => null)
    if (mv && Math.abs(mv.pct) >= 2) {
      let fundedLine = ''
      try {
        const mcPack = await computeMonteCarloForGoals().catch(() => null)
        const first = mcPack?.goals?.[0]
        if (first) {
          const pct = Math.round(first.monteCarlo.probabilityOnTime * 1000) / 10
          fundedLine = ` ${first.goalName}: on-time MC ~${pct}%.`
        }
      } catch {
        /* */
      }
      insights.push({
        id: idFor('PRICE', isin + mv.pct),
        source: 'PRICE',
        priority: Math.abs(mv.pct) >= 5 ? 'HIGH' : 'MEDIUM',
        message: toAscii(`${nm} moved ${mv.pct >= 0 ? '+' : ''}${mv.pct.toFixed(1)}% vs prior close.${fundedLine}`),
        actionable: false,
        action: null,
        expiresAt: iso(addDays(now, 2)),
        relatedGoal: lifeGoals[0]?.name ?? null
      })
    }
  }

  let weightedMove = 0
  let wSum = 0
  for (const h of active) {
    const isin = String(h.isin || '').toUpperCase()
    const v = num(h.currentValueCzk as never)
    const mv = await lastTwoClosePrices(isin).catch(() => null)
    if (mv && v > 0) {
      weightedMove += (v * mv.pct) / 100
      wSum += v
    }
  }
  const portDayPct = wSum > 0 ? (weightedMove / wSum) * 100 : 0
  if (Math.abs(portDayPct) >= 3 && wSum > 0) {
    let line = toAscii(
      `Portfolio day-move (value-weighted from PriceHistory) ~${portDayPct >= 0 ? '+' : ''}${portDayPct.toFixed(2)}%.`
    )
    try {
      const mc = await computeMonteCarloForGoals().catch(() => null)
      const marriage = mc?.goals?.find((g) => g.goalName.toLowerCase().includes('marriage'))
      const g = marriage || mc?.goals?.[0]
      if (g) {
        const prevP = prevMeta?.goalMcProbByGoalId?.[g.goalId]
        const nowP = Math.round(g.monteCarlo.probabilityOnTime * 1000) / 10
        if (prevP != null && Math.abs(nowP - prevP) >= 2) {
          line += toAscii(` ${g.goalName} on-time probability ${prevP}% -> ${nowP}%.`)
        } else {
          line += toAscii(` ${g.goalName} on-time MC ~${nowP}%.`)
        }
      }
    } catch {
      /* */
    }
    insights.push({
      id: idFor('PRICE', 'port'),
      source: 'PRICE',
      priority: 'MEDIUM',
      message: line,
      actionable: false,
      action: null,
      expiresAt: iso(addDays(now, 2)),
      relatedGoal: null
    })
  }

  try {
    const balanceCtx = await buildGoalBalanceContext(prisma)
    const mcPack = await computeMonteCarloForGoals(undefined, { bypassCache: true }).catch(() => null)
    if (mcPack?.goals?.length) {
      for (const row of mcPack.goals) {
        const prob = Math.round(row.monteCarlo.probabilityOnTime * 1000) / 10
        goalMcProbByGoalId[row.goalId] = prob
        const lg = lifeGoals.find((g) => g.id === row.goalId)
        const current = lg ? computeGoalCurrentAmount(lg, balanceCtx) : row.currentCzk
        const tgt = num(row.targetCzk)
        goalFundedPctByGoalId[row.goalId] = tgt > 0 ? Math.min(500, (current / tgt) * 100) : 0
      }

      for (const row of mcPack.goals) {
        const prob = goalMcProbByGoalId[row.goalId] ?? 0
        const prevPct = prevMeta?.goalFundedPctByGoalId?.[row.goalId]
        const curPct = goalFundedPctByGoalId[row.goalId]
        if (prevPct != null && curPct != null && Math.abs(curPct - prevPct) >= 0.5) {
          const ahead = curPct > prevPct
          insights.push({
            id: idFor('GOAL', row.goalId + 'mom'),
            source: 'GOAL',
            priority: 'LOW',
            message: toAscii(
              `${row.goalName}: funded ~${curPct.toFixed(1)}% vs last snapshot (${ahead ? 'ahead' : 'behind'} on monthly pace).`
            ),
            actionable: false,
            action: null,
            expiresAt: iso(addDays(now, 35)),
            relatedGoal: row.goalName
          })
        }

        if (prob < 80) {
          const extra = row.monteCarlo.contributionFor85Pct
          const gap =
            extra != null && extra > row.monthlyContributionCzk
              ? Math.round(extra - row.monthlyContributionCzk)
              : Math.max(0, Math.round(row.monthlyContributionCzk * 0.15))
          insights.push({
            id: idFor('GOAL', row.goalId + 'low'),
            source: 'GOAL',
            priority: 'HIGH',
            message: toAscii(
              `${row.goalName} on-time probability ${prob.toFixed(1)}% (Monte Carlo). Consider increasing contribution by ~${gap.toLocaleString('cs-CZ')} CZK/mo to improve odds.`
            ),
            actionable: true,
            action: toAscii('Review goal contribution in Finances / Goals and regenerate plan.'),
            expiresAt: iso(addDays(now, 21)),
            relatedGoal: row.goalName
          })
        }
      }
    }
  } catch {
    /* skip goals engine */
  }

  const prevConv = prevMeta?.convictionByIsin || {}
  const prevSharpes = prevMeta?.sharpeByIsin || {}
const sit = await prisma.situationProfile.findFirst().catch(() => null)
  const jobActive = sit?.jobSearchActive ?? false

  for (const h of active.slice(0, 20)) {
    const isin = String(h.isin).toUpperCase()
    const inst = lib.find((l) => l.isin === isin)
    if (!inst) continue
    try {
      const card = await getFundIntelligenceCard(isin).catch(() => null)
      const r = await resolveFundWithConviction(isin, lib, hz, getFundIntelligenceCard, {
        jobTransitionActive: jobActive
      }).catch(() => null)
      if (!r) continue
      convictionByIsin[isin] = r.conviction.conviction
      sharpeByIsin[isin] = card?.sharpeRatio ?? null
      const prev = prevConv[isin]
      const wasBlocked = prev != null && prev < MIN_CONVICTION_TO_RECOMMEND
      if (wasBlocked && r.conviction.canRecommend) {
        const sh = card?.sharpeRatio != null ? card.sharpeRatio.toFixed(2) : 'n/a'
        insights.push({
          id: idFor('CONVICTION', isin + 'pass'),
          source: 'CONVICTION',
          priority: 'MEDIUM',
          message: toAscii(
            `${inst.name} (${isin}): Sharpe ~${sh}, conviction ${r.conviction.conviction}. Now passes gate — regenerate plan if you want allocation.`
          ),
          actionable: true,
          action: toAscii('Regenerate monthly plan from This Month.'),
          expiresAt: iso(addDays(now, 14)),
          relatedGoal: null
        })
      }
      const ps = prevSharpes[isin]
      const cs = card?.sharpeRatio ?? null
      if (ps != null && cs != null && ps >= 0.5 && cs < ps - 0.08 && cs >= 0) {
        insights.push({
          id: idFor('CONVICTION', isin + 'sh'),
          source: 'CONVICTION',
          priority: 'HIGH',
          message: toAscii(
            `${inst.name} Sharpe eased to ${cs.toFixed(2)} (was ${ps.toFixed(2)}). Still positive — watch, no forced exit.`
          ),
          actionable: false,
          action: null,
          expiresAt: iso(addDays(now, 14)),
          relatedGoal: null
        })
      }
    } catch {
      /* */
    }
  }

  const macro = await getLatestMacroPulse().catch(() => null)
  const cnbRate = macro?.cnbRate != null ? num(macro.cnbRate) : null
  const spTrend = macro?.sp500Trend30d != null ? String(macro.sp500Trend30d) : null
  const prevCnb = prevMeta?.cnbRate
  if (cnbRate != null && prevCnb != null && Math.abs(cnbRate - prevCnb) > 0.05) {
    const idle = cashPct != null && nw > 0 ? Math.round((nw * cashPct) / 100) : null
    insights.push({
      id: idFor('MACRO', 'cnb' + cnbRate),
      source: 'MACRO',
      priority: 'MEDIUM',
      message: toAscii(
        `CNB policy rate now ~${cnbRate.toFixed(2)}% (was ~${prevCnb.toFixed(2)}%). CZ savings yield may lag —` +
          (idle ? ` idle cash ~${idle.toLocaleString('cs-CZ')} CZK opportunity cost shifts.` : ' review cash yield vs deployment.')
      ),
      actionable: true,
      action: toAscii('Review sleeping cash and next BUY rows.'),
      expiresAt: iso(addDays(now, 21)),
      relatedGoal: null
    })
  }
  const prevTrend = prevMeta?.sp500Trend30d
  if (spTrend && prevTrend && spTrend.toLowerCase() !== prevTrend.toLowerCase()) {
    const down = spTrend.toLowerCase().includes('down') || spTrend.toLowerCase() === 'negative'
    if (down) {
      insights.push({
        id: idFor('MACRO', 'spx'),
        source: 'MACRO',
        priority: 'LOW',
        message: toAscii(
          'S&P 500 30d trend turned negative (MacroPulse). PIE recommends continuing DCA — avoid timing the market.'
        ),
        actionable: false,
        action: null,
        expiresAt: iso(addDays(now, 10)),
        relatedGoal: null
      })
    }
  }

  try {
    const drift = buildDriftAnalysis(
      hz,
      num(merged.targetEquityPct),
      num(merged.targetBondsPct),
      num(merged.targetCashPct),
      DEFAULT_DRIFT_THRESHOLD_PP
    )
    if (Math.abs(drift.equityDriftPp) > DEFAULT_DRIFT_THRESHOLD_PP) {
      insights.push({
        id: idFor('REBALANCER', 'eq'),
        source: 'REBALANCER',
        priority: 'MEDIUM',
        message: toAscii(
          `Equity sleeve ~${drift.currentEquityPct.toFixed(1)}% vs target ${drift.targetEquityPct.toFixed(1)}% (drift ${drift.equityDriftPp.toFixed(1)}pp). Deploy DCA / plan buys to close gap.`
        ),
        actionable: true,
        action: toAscii('Open This Month and execute BUY rows toward equity.'),
        expiresAt: iso(addDays(now, 14)),
        relatedGoal: null
      })
    }
    for (const h of hz.slice(0, 12)) {
      const tax = calculateTaxStatus(h as never, now)
      if (tax.daysUntilTaxFree > 0 && tax.daysUntilTaxFree <= 120) {
        const tf = h.taxFreeDate ? new Date(h.taxFreeDate as Date) : null
        const ds = tf && !Number.isNaN(tf.getTime()) ? tf.toISOString().slice(0, 10) : '?'
        insights.push({
          id: idFor('REBALANCER', String(h.id) + 'tax'),
          source: 'REBALANCER',
          priority: tax.daysUntilTaxFree <= 90 ? 'HIGH' : 'MEDIUM',
          message: toAscii(
            `${String(h.name)} reaches 3y Czech tax-free window in ~${tax.daysUntilTaxFree}d (${ds}). Plan exits carefully.`
          ),
          actionable: true,
          action: toAscii('Review tax calendar before selling.'),
          expiresAt: iso(addDays(now, 30)),
          relatedGoal: null
        })
        break
      }
    }
  } catch {
    /* */
  }

  try {
    const rep = await getAccuracyReport()
    const acc = rep.trackRecord?.avgAccuracyPct ?? 0
    const sp = rep.fundAccuracy?.find((f) => f.isin === 'IE00B3XXRP09' || f.fundName.toLowerCase().includes('s&p'))
    const eu = rep.fundAccuracy?.find((f) => f.fundName.toLowerCase().includes('europe') || f.fundName.toLowerCase().includes('eur'))
    if (rep.evaluatedTotal > 0) {
      const spLine = sp?.avgScore != null ? ` S&P500-style calls avg score ${sp.avgScore.toFixed(0)}.` : ''
      const euLine = eu?.avgScore != null ? ` EUR sleeve avg ${eu.avgScore.toFixed(0)}.` : ''
      insights.push({
        id: idFor('LEARNING', 'acc'),
        source: 'LEARNING',
        priority: 'LOW',
        message: toAscii(
          `PIE evaluated ${rep.evaluatedTotal} recommendations (tracked ${rep.totalTracked}). Rolling accuracy ~${acc.toFixed(0)}%.${spLine}${euLine} Strategy weights update from outcomes automatically.`
        ),
        actionable: false,
        action: null,
        expiresAt: iso(addDays(now, 4)),
        relatedGoal: null
      })
    }
  } catch {
    /* */
  }

  const pri: Record<DailyEnginePriority, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }
  insights.sort((a, b) => pri[a.priority] - pri[b.priority])

  const meta: EngineInsightsMetaV1 = {
    version: 1,
    convictionByIsin,
    sharpeByIsin,
    cnbRate,
    sp500Trend30d: spTrend,
    goalMcProbByGoalId,
    goalFundedPctByGoalId
  }

  return { insights: insights.slice(0, 45), meta }
}

export async function persistEngineInsightsPayload(payload: EngineInsightsPayloadV1): Promise<void> {
  const prisma = await getPrisma()
  const { ensureAppSettings } = await import('../../lib/appSettingsMerge')
  await ensureAppSettings(realPrisma)
  await prisma.appSettings.update({
    where: { id: 'default' },
    data: {
      smartInsightsEnginePayload: payload as object,
      smartInsightsEngineGeneratedAt: new Date()
    }
  })
}

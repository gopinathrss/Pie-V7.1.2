import type { Holding, LifeGoal, UserProfile } from '@prisma/client'
import { toAscii } from '../../lib/allocationPlanner'
import { getPrisma, realPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { getMergedSettings } from '../../lib/appSettingsMerge'
import { currentMonthYear, getPlanForMonth } from '../../lib/allocationPlanner'
import { readPlanAllocationsOrEmpty } from '../../lib/planAllocationsRead'
import { ensureRowType } from '../../lib/allocationRowTypes'
import type { BuyRow } from '../../lib/allocationRowTypes'
import { computeMonteCarloForGoals } from '../simulation/monteCarloGoals'
import { buildGoalBalanceContext, computeGoalCurrentAmount } from '../goals/goalsEngine'
import { getLatestMacroPulse } from '../macro/macroPulse'
import { getAccuracyReport } from '../learning/learningLoop'
import { buildDriftAnalysis } from '../rebalancer/driftDetector'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'
import { resolveFundWithConviction } from '../funds/fundConviction'
import { MIN_CONVICTION_TO_RECOMMEND } from '../../lib/appConstants'
import { buildLearningCalibrationSnippet } from '../wisdom/wisdomEngine'

/** ~2000 tokens budget for model context (ASCII, conservative char estimate). */
const MAX_CONTEXT_CHARS = 7800

/**
 * Rich, engine-aware context for Ask PIE. Skips sections when data is missing.
 */
export async function buildPieContext(
  profile: UserProfile | null,
  portfolio: Record<string, unknown> | null | undefined
): Promise<string> {
  const prisma = await getPrisma()
  const merged = await getMergedSettings(realPrisma).catch(() => null)
  const name = toAscii((profile?.fullName as string | undefined)?.trim() || 'User')
  const nw = portfolio?.netWorth as { totalCzk?: unknown; czechSavingsCzk?: unknown } | undefined
  const netWorth = nw?.totalCzk != null && nw.totalCzk !== '' ? num(nw.totalCzk as never) : null
  const alloc = portfolio?.allocation as { equityPct?: unknown; cashPct?: unknown; bondsPct?: unknown } | undefined
  const trueEquityPct = alloc?.equityPct != null ? num(alloc.equityPct as never) : null
  const idlePct = alloc?.cashPct != null ? num(alloc.cashPct as never) : null
  const investable =
    profile?.monthlyNetIncomeCzk != null ? Math.round(num(profile.monthlyNetIncomeCzk as never) * 0.2) : null

  const goalsDb = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' } }).catch(() => [] as LifeGoal[])
  let goalsBlock = ''
  try {
    const balanceCtx = await buildGoalBalanceContext(prisma)
    const mc = goalsDb.length ? await computeMonteCarloForGoals() : null
    const byId = new Map((mc?.goals || []).map((g) => [g.goalId, g]))
    goalsBlock = goalsDb
      .map((g) => {
        const row = byId.get(g.id)
        const cur = computeGoalCurrentAmount(g, balanceCtx)
        const tgt = num(g.targetAmountCzk)
        const pct = tgt > 0 ? Math.round((cur / tgt) * 1000) / 10 : null
        const prob = row?.headlineProbability
        const p50 = row?.monteCarlo?.p50Date ? String(row.monteCarlo.p50Date).slice(0, 16) : 'n/a'
        return `  ${toAscii(g.name)}: ${pct ?? 'n/a'}% funded; MC on-time ~${prob ?? 'n/a'}%; p50 ~${p50}`
      })
      .join('\n')
  } catch {
    goalsBlock = goalsDb.map((g) => `  ${toAscii(g.name)}: (MC unavailable)`).join('\n')
  }

  let planBlock = ''
  try {
    const my = currentMonthYear()
    const plan = await getPlanForMonth(my)
    if (plan) {
      const rows = await readPlanAllocationsOrEmpty(plan)
      const buys = rows.map(ensureRowType).filter((r) => r.type === 'BUY') as BuyRow[]
      planBlock = buys
        .map(
          (r) =>
            `  BUY ${Math.round(num(r.amountCzk))} CZK -> ${toAscii(String(r.destination || r.isin || ''))} (${toAscii(String(r.isin || ''))})`
        )
        .join('\n')
      if (!planBlock) planBlock = '  (no BUY rows this month)'
    } else {
      planBlock = '  (no plan for current month)'
    }
  } catch {
    planBlock = '  (plan load failed)'
  }

  const holdings = (portfolio?.holdings as Holding[]) || []
  const active = holdings.filter((h) => String(h.status || '').toUpperCase() === 'ACTIVE')
  const holdingsBlock = active
    .slice(0, 24)
    .map((h) => `  ${toAscii(String(h.name || h.isin))}: ${Math.round(num(h.currentValueCzk))} CZK`)
    .join('\n')

  let convictionBlock = ''
  try {
    const lib = await prisma.instrumentLibrary.findMany().catch(() => [])
    const cz = active.filter((h) => (h.country || 'CZ').toUpperCase() === 'CZ')
    const approved: string[] = []
    let blocked = 0
    for (const inst of lib.slice(0, 80)) {
      const r = await resolveFundWithConviction(
        inst.isin,
        lib,
        cz as Holding[],
        getFundIntelligenceCard,
        { jobTransitionActive: false }
      ).catch(() => null)
      if (!r) continue
      if (r.conviction.canRecommend && r.conviction.conviction >= MIN_CONVICTION_TO_RECOMMEND) {
        if (approved.length < 12) approved.push(toAscii(r.inst.name))
      } else if (r.conviction.sharpeRatio != null && r.conviction.sharpeRatio < 0) {
        blocked++
      }
    }
    convictionBlock = `  Approved (sample): ${approved.join(', ') || 'n/a'}\n  Blocked (negative Sharpe): ${blocked} funds`
  } catch {
    convictionBlock = '  (conviction unavailable)'
  }

  let rebalancerBlock = ''
  try {
    const targets = merged
      ? { eq: num(merged.targetEquityPct), bd: num(merged.targetBondsPct), ca: num(merged.targetCashPct) }
      : { eq: 65, bd: 25, ca: 10 }
    const drift = buildDriftAnalysis(
      active as Holding[],
      targets.eq,
      targets.bd,
      targets.ca
    )
    const taxDays = drift.taxCheck?.daysUntilTaxFree ?? null
    rebalancerBlock = `  Equity drift: ${drift.equityDriftPp.toFixed(1)}pp vs target ${targets.eq}%\n  Days (max) to tax-free window: ${taxDays ?? 'n/a'}\n  Rebalance urgency: ${drift.urgency}`
  } catch {
    rebalancerBlock = '  (drift unavailable)'
  }

  let macroBlock = '  (macro unavailable)'
  try {
    const pulse = await getLatestMacroPulse()
    if (pulse) {
      macroBlock = `  CNB policy ~${pulse.cnbRate ?? 'n/a'}%; S&P500 30d trend: ${toAscii(String(pulse.sp500Trend30d || 'n/a'))}; EUR/CZK: ${toAscii(String(pulse.czkEurTrend || 'n/a'))}`
    }
  } catch {
    /* */
  }

  let learningBlock = '  (learning unavailable)'
  try {
    const rep = await getAccuracyReport()
    const acc = rep.overallAccuracy != null ? `${rep.overallAccuracy.toFixed(0)}%` : 'n/a'
    learningBlock = `  PIE evaluated outcomes: accuracy ~${acc}; next eval: ${toAscii(String(rep.nextEvaluationDate))}`
  } catch {
    /* */
  }

  let calibration = ''
  try {
    calibration = await buildLearningCalibrationSnippet()
  } catch {
    /* */
  }

  const raw = toAscii(`
You are PIE context for ${name}.
Today (UTC): ${new Date().toISOString().slice(0, 10)}

CURRENT FINANCIAL (from live portfolio snapshot):
  Net worth: ${netWorth != null ? `${Math.round(netWorth)}` : 'n/a'} CZK
  True equity: ${trueEquityPct != null ? `${trueEquityPct.toFixed(1)}%` : 'n/a'} (target ${merged?.targetEquityPct != null ? num(merged.targetEquityPct) : 65}%)
  Idle cash sleeve: ${idlePct != null ? `${idlePct.toFixed(1)}%` : 'n/a'} of CZ book (proxy)
  Monthly investable (heuristic 20% of net income): ${investable != null ? `${investable}` : 'n/a'} CZK

ACTIVE GOALS:
${goalsBlock || '  (none)'}

CURRENT MONTHLY PLAN (BUY rows):
${planBlock}

PORTFOLIO HOLDINGS (sample):
${holdingsBlock || '  (none)'}

CONVICTION GATE:
${convictionBlock}

SMART REBALANCER / TAX:
${rebalancerBlock}

MACRO:
${macroBlock}

LEARNING LOOP:
${learningBlock}

CALIBRATION NOTE:
${calibration || '  (insufficient evaluated history)'}
`.trim())

  return raw.length > MAX_CONTEXT_CHARS ? raw.slice(0, MAX_CONTEXT_CHARS) + '\n...[truncated]' : raw
}

import type { LifeGoal } from '@prisma/client'
import { toAscii } from '../../lib/allocationPlanner'
import { getPrisma } from '../../lib/prisma'
import { ensureAppSettings } from '../../lib/appSettingsMerge'
import { num } from '../../lib/money'
import { getPortfolioSummary } from '../../lib/portfolio'
import { monthlyFixedCzk, monthlyIncomeCzk } from '../../lib/allocationPlanner'
import { buildWisdomContext, getApplicableStrategies } from '../wisdom/wisdomEngine'
import { WISDOM_STRATEGIES } from '../wisdom/strategies'
import type { WisdomInsight } from '../wisdom/wisdomLibrary'
import { getActiveSituationAlerts } from '../situation/situationEngine'
import type { SituationAlert } from '../situation/situationEngine'
import {
  buildGoalBalanceContext,
  calculateGoalProjection,
  computeGoalCurrentAmount
} from '../goals/goalsEngine'
import { getLatestMacroPulse } from '../macro/macroPulse'
import { getAccuracyReport } from '../learning/learningLoop'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'
import { aiRouterAsk } from '../../lib/integrations/ai/router'
import { envAnthropicApiKey, envOpenaiApiKey } from '../../lib/integrations/env-fallback'
import {
  generateDailyInsights,
  persistEngineInsightsPayload,
  type DailyEngineInsight,
  type DailyEngineSource,
  type EngineInsightsPayloadV1
} from './generateDailyInsights'

export { generateDailyInsights, persistEngineInsightsPayload } from './generateDailyInsights'
export type { DailyEngineInsight, DailyEngineSource, EngineInsightsPayloadV1 } from './generateDailyInsights'

export type SmartInsightSource =
  | 'WISDOM'
  | 'SITUATION'
  | 'GOAL'
  | 'MACRO'
  | 'LEARNING'
  | 'FUND'
  | 'PRICE'
  | 'CONVICTION'
  | 'REBALANCER'
export type SmartInsightUrgency = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'

export interface SmartInsight {
  id: string
  source: SmartInsightSource
  category: string
  urgency: SmartInsightUrgency
  icon: string
  headline: string
  detail: string
  action: string
  impact: string
  relatedGoalName?: string
  relatedFundName?: string
  relatedStrategyId?: string
  generatedAt: Date
  expiresAt: Date
  dismissed: boolean
  acted: boolean
  /** Event-driven engine (BUILD 1) — mirrors headline when present. */
  enginePriority?: 'HIGH' | 'MEDIUM' | 'LOW'
  actionable?: boolean
  relatedGoal?: string | null
}

export interface InsightsSummary {
  totalInsights: number
  criticalCount: number
  highCount: number
  topInsights: SmartInsight[]
  allInsights: SmartInsight[]
  lastRefreshed: Date
  monthlyInvestableCzk: number
  portfolioHealthGrade: string
  emergencyFundPct: number
  jobTransitionActive: boolean
  monthlyNarrative: string
}

const CACHE_KEY = 'smart-insights'
const CACHE_TTL_MS = 3_600_000
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000

const APP_SETTINGS_ID = 'default'

/** Single-entry cache only — never grow beyond one key. */
const cache = new Map<string, { data: InsightsSummary; fetchedAt: number }>()

function setInsightsCache(summary: InsightsSummary): void {
  cache.clear()
  cache.set(CACHE_KEY, { data: summary, fetchedAt: Date.now() })
}
let dismissedIds = new Set<string>()
let actedIds = new Set<string>()

async function refreshInsightStateFromDb(): Promise<void> {
  const prisma = await getPrisma()
  await ensureAppSettings(prisma)
  const row = await prisma.appSettings.findUnique({
    where: { id: APP_SETTINGS_ID },
    select: { dismissedInsightIds: true, actedInsightIds: true }
  })
  dismissedIds = new Set(row?.dismissedInsightIds ?? [])
  actedIds = new Set(row?.actedInsightIds ?? [])
}

async function persistDismissedInsight(id: string): Promise<void> {
  const prisma = await getPrisma()
  await ensureAppSettings(prisma)
  const row = await prisma.appSettings.findUnique({
    where: { id: APP_SETTINGS_ID },
    select: { dismissedInsightIds: true }
  })
  const next = [...new Set([...(row?.dismissedInsightIds ?? []), id])]
  await prisma.appSettings.update({
    where: { id: APP_SETTINGS_ID },
    data: { dismissedInsightIds: next }
  })
  dismissedIds = new Set(next)
}

async function persistActedInsight(id: string): Promise<void> {
  const prisma = await getPrisma()
  await ensureAppSettings(prisma)
  const row = await prisma.appSettings.findUnique({
    where: { id: APP_SETTINGS_ID },
    select: { actedInsightIds: true }
  })
  const next = [...new Set([...(row?.actedInsightIds ?? []), id])]
  await prisma.appSettings.update({
    where: { id: APP_SETTINGS_ID },
    data: { actedInsightIds: next }
  })
  actedIds = new Set(next)
}

const WISDOM_CATEGORY_BY_ID = new Map(WISDOM_STRATEGIES.map((s) => [s.id, s.category]))

const URGENCY_ORDER: Record<SmartInsightUrgency, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INFO: 4
}

const WISDOM_ICON: Record<string, string> = {
  PROTECTION: '🛡️',
  LEVERAGE: '🏦',
  TAX: '📋',
  CURRENCY: '💱',
  COMPOUNDING: '📈',
  ALLOCATION: '⚖️',
  TIMING: '⏰',
  INCOME: '💼'
}

const GOAL_ICON: Record<string, string> = {
  EMERGENCY: '🚨',
  VEHICLE: '🚗',
  PROPERTY: '🏠',
  MARRIAGE: '💍',
  WEALTH: '📈',
  EDUCATION: '🎓',
  TRAVEL: '✈️',
  OTHER: '🎯'
}

const ENGINE_ICON: Record<DailyEngineSource, string> = {
  PRICE: '📈',
  GOAL: '🎯',
  CONVICTION: '✅',
  MACRO: '🌍',
  REBALANCER: '⚖️',
  LEARNING: '🧠'
}

function urgencyFromEnginePriority(p: 'HIGH' | 'MEDIUM' | 'LOW'): SmartInsightUrgency {
  if (p === 'HIGH') return 'HIGH'
  if (p === 'MEDIUM') return 'MEDIUM'
  return 'LOW'
}

function mapDailyEngineInsightToSmart(e: DailyEngineInsight): SmartInsight {
  const now = new Date()
  return foldInsight({
    id: `engine:${e.id}`,
    source: e.source as SmartInsightSource,
    category: e.source,
    urgency: urgencyFromEnginePriority(e.priority),
    icon: ENGINE_ICON[e.source] ?? '💡',
    headline: e.message,
    detail: e.message,
    action: e.action || 'Review in dashboard.',
    impact: toAscii('Event-driven engine insight'),
    relatedGoalName: e.relatedGoal ?? undefined,
    generatedAt: now,
    expiresAt: new Date(e.expiresAt),
    enginePriority: e.priority,
    actionable: e.actionable,
    relatedGoal: e.relatedGoal
  })
}

async function loadEngineInsightsAsSmart(): Promise<SmartInsight[]> {
  const prisma = await getPrisma()
  await ensureAppSettings(prisma)
  const row = await prisma.appSettings.findUnique({ where: { id: APP_SETTINGS_ID } })
  let payload = row?.smartInsightsEnginePayload as EngineInsightsPayloadV1 | null
  const genAt = row?.smartInsightsEngineGeneratedAt
  const stale =
    !genAt ||
    Date.now() - new Date(genAt).getTime() > 36 * 60 * 60 * 1000 ||
    !payload?.insights?.length
  if (stale) {
    const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } }).catch(() => null)
    const portfolio = await getPortfolioSummary()
    const { insights, meta } = await generateDailyInsights(profile, portfolio.success ? portfolio.data : null)
    payload = {
      version: 1,
      generatedAt: new Date().toISOString(),
      insights,
      meta
    }
    await persistEngineInsightsPayload(payload)
  }
  return (payload?.insights ?? []).map(mapDailyEngineInsightToSmart)
}

function logInsights(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[SmartInsights] ${msg}`)
}

function logInsightsWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[SmartInsights] ${msg}`)
}

function foldInsight(partial: Omit<SmartInsight, 'dismissed' | 'acted'>): SmartInsight {
  const id = partial.id
  return {
    ...partial,
    category: toAscii(partial.category),
    headline: toAscii(partial.headline),
    detail: toAscii(partial.detail),
    action: toAscii(partial.action),
    impact: toAscii(partial.impact),
    relatedGoalName: partial.relatedGoalName ? toAscii(partial.relatedGoalName) : undefined,
    relatedFundName: partial.relatedFundName ? toAscii(partial.relatedFundName) : undefined,
    enginePriority: partial.enginePriority,
    actionable: partial.actionable,
    relatedGoal: partial.relatedGoal != null ? toAscii(partial.relatedGoal) : undefined,
    dismissed: dismissedIds.has(id),
    acted: actedIds.has(id)
  }
}

function sortInsights(list: SmartInsight[]): SmartInsight[] {
  return [...list].sort((a, b) => URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency])
}

function dedupeInsights(list: SmartInsight[]): SmartInsight[] {
  const seen = new Set<string>()
  const out: SmartInsight[] = []
  for (const i of sortInsights(list)) {
    const key = i.relatedStrategyId ? `strategy:${i.relatedStrategyId}` : i.id
    if (seen.has(key)) continue
    seen.add(key)
    out.push(i)
  }
  return out
}

function fmtAmt(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} CZK`
}

async function collectWisdomInsights(): Promise<SmartInsight[]> {
  const ctx = await buildWisdomContext()
  const rows = await getApplicableStrategies(ctx)
  const now = new Date()
  return rows.map((w: WisdomInsight) => {
    const cat = WISDOM_CATEGORY_BY_ID.get(w.strategyId) ?? 'ALLOCATION'
    return foldInsight({
      id: `wisdom:${w.strategyId}`,
      source: 'WISDOM',
      category: cat,
      urgency: w.urgency as SmartInsightUrgency,
      icon: WISDOM_ICON[cat] ?? '💡',
      headline: w.headline,
      detail: w.detail,
      action: w.action,
      impact: w.impact,
      relatedStrategyId: w.strategyId,
      generatedAt: now,
      expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
    })
  })
}

function situationUrgency(severity: string): SmartInsightUrgency {
  const s = severity.toUpperCase()
  if (s === 'ACTION_REQUIRED' || s === 'CRITICAL') return 'CRITICAL'
  if (s === 'WARNING' || s === 'HIGH') return 'HIGH'
  if (s === 'INFO') return 'MEDIUM'
  return 'MEDIUM'
}

function situationIcon(severity: string): string {
  const s = severity.toUpperCase()
  if (s === 'ACTION_REQUIRED' || s === 'CRITICAL') return '🚨'
  if (s === 'WARNING' || s === 'HIGH') return '⚠️'
  return 'ℹ️'
}

async function collectSituationInsights(): Promise<SmartInsight[]> {
  const alerts = await getActiveSituationAlerts()
  const now = new Date()
  return alerts.map((a: SituationAlert) =>
    foldInsight({
      id: `situation:${a.id}`,
      source: 'SITUATION',
      category: a.type,
      urgency: situationUrgency(a.severity),
      icon: situationIcon(a.severity),
      headline: a.title,
      detail: a.message,
      action: a.actionable || 'Review situation panel and adjust cash or FX exposure.',
      impact: 'Reduces transition and liquidity risk if addressed promptly.',
      generatedAt: a.createdAt,
      expiresAt: a.expiresAt ?? new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
    })
  )
}

async function collectGoalInsights(): Promise<SmartInsight[]> {
  const prisma = await getPrisma()
  const goals = await prisma.lifeGoal.findMany({
    where: { status: 'ACTIVE' },
    orderBy: { priority: 'asc' }
  })
  const balanceCtx = await buildGoalBalanceContext(prisma)
  const out: SmartInsight[] = []
  const now = new Date()

  for (const goal of goals) {
    const current = computeGoalCurrentAmount(goal, balanceCtx)
    const monthly = num(goal.monthlyContributionCzk)
    const proj = calculateGoalProjection(goal, current, monthly)
    const icon = GOAL_ICON[goal.category] ?? '🎯'

    if (proj.onTrackStatus === 'AT_RISK' || proj.onTrackStatus === 'BEHIND') {
      const gap = Math.max(0, Math.round(proj.monthlyNeeded - proj.monthlyContribution))
      const monthsBehind = Math.max(
        0,
        Math.ceil(proj.monthsToTarget * (proj.monthlyNeeded / Math.max(1, proj.monthlyContribution)) - proj.monthsToTarget)
      )
      out.push(
        foldInsight({
          id: `goal:${goal.id}:behind`,
          source: 'GOAL',
          category: goal.category,
          urgency: 'HIGH',
          icon,
          headline: `${goal.name} is falling behind - about ${monthsBehind || 1} months off target`,
          detail: `Progress ${proj.progressPct.toFixed(1)}%. Need ${fmtAmt(proj.monthlyNeeded)}/mo but contributing ${fmtAmt(monthly)}. Gap ${fmtAmt(gap)}/mo.`,
          action: `Increase monthly contribution by ${fmtAmt(gap)} for ${goal.name}.`,
          impact: `Returns to on-track timeline of ${proj.monthsToTarget} months.`,
          relatedGoalName: goal.name,
          generatedAt: now,
          expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
        })
      )
    }

    if (proj.onTrackStatus === 'AHEAD' && proj.monthlyDelta > proj.monthlyNeeded * 0.2) {
      const monthsEarly = Math.max(
        0,
        Math.ceil(
          (num(goal.targetAmountCzk) - current) / Math.max(1, monthly) -
            proj.monthsToTarget
        )
      )
      out.push(
        foldInsight({
          id: `goal:${goal.id}:ahead`,
          source: 'GOAL',
          category: goal.category,
          urgency: 'LOW',
          icon,
          headline: `${goal.name} is ahead of schedule`,
          detail: `On track to complete about ${monthsEarly || 1} months early at current ${fmtAmt(monthly)}/mo.`,
          action: 'Consider redirecting surplus to a higher-priority goal.',
          impact: 'Accelerates your next most important target.',
          relatedGoalName: goal.name,
          generatedAt: now,
          expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
        })
      )
    }

    if (goal.category === 'PROPERTY' && (goal.loanEnabled || goal.strategy === 'LOAN_PLUS_INVEST')) {
      const loanProj = calculateGoalProjection(goal, current, monthly)
      const loan = loanProj.loanAnalysis
      if (loan) {
        out.push(
          foldInsight({
            id: `goal:${goal.id}:loan`,
            source: 'GOAL',
            category: 'PROPERTY',
            urgency: 'MEDIUM',
            icon: '🏠',
            headline: `${goal.name}: loan + invest vs cash purchase`,
            detail: loan.recommendation,
            action: loan.benefitOfLoan > 0
              ? `Plan ${fmtAmt(loan.downPaymentNeeded)} down and keep ${fmtAmt(loan.investmentAmount)} invested.`
              : 'Favor larger down payment or cash purchase at current rate assumptions.',
            impact: `Modeled net worth delta ${fmtAmt(Math.round(loan.benefitOfLoan))} over loan term.`,
            relatedGoalName: goal.name,
            generatedAt: now,
            expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
          })
        )
      }
    }
  }

  return out
}

async function collectMacroInsights(): Promise<SmartInsight[]> {
  const macro = await getLatestMacroPulse()
  if (!macro) return []

  const ctx = await buildWisdomContext()
  const out: SmartInsight[] = []
  const now = new Date()
  const geo = String(macro.geopoliticalRisk || '').toUpperCase()

  if (geo === 'HIGH' || geo === 'CRITICAL') {
    out.push(
      foldInsight({
        id: 'macro:geo-high',
        source: 'MACRO',
        category: 'GEOPOLITICAL',
        urgency: 'HIGH',
        icon: '🌍',
        headline: 'Geopolitical risk is HIGH - protect portfolio',
        detail: `War, sanctions, or crisis signals detected. High-risk periods often see 10-20% equity drawdowns. Your equity allocation: ${ctx.equityPct.toFixed(1)}%.`,
        action: 'Avoid new large equity positions this month. Hold existing positions - do not panic sell.',
        impact: 'Limits drawdown damage during volatile headlines.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
      })
    )
  }

  const spTrend = String(macro.sp500Trend30d || '').toLowerCase()
  if (spTrend === 'down') {
    const ch = macro.sp500Change1d != null ? macro.sp500Change1d.toFixed(2) : 'n/a'
    out.push(
      foldInsight({
        id: 'macro:sp500-down',
        source: 'MACRO',
        category: 'EQUITY',
        urgency: 'MEDIUM',
        icon: '📉',
        headline: 'Equity markets in 30-day downtrend',
        detail: `S&P500 change today ${ch}%, 30-day trend negative. May be a buying opportunity or early bear phase.`,
        action: 'Continue SIPs - downturns are discount sales for long horizons.',
        impact: 'Keeps compounding discipline through volatility.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000)
      })
    )
  }

  const eurTrend = String(macro.czkEurTrend || '').toLowerCase()
  if (eurTrend === 'weakening' || eurTrend === 'down') {
    out.push(
      foldInsight({
        id: 'macro:czk-eur-weak',
        source: 'MACRO',
        category: 'FX',
        urgency: 'HIGH',
        icon: '💱',
        headline: 'CZK weakening vs EUR',
        detail:
          'Czech crown weakening. CZK portfolio loses EUR purchasing power. EUR salary transition becomes more favorable.',
        action: 'Build EUR-denominated savings before income currency shifts.',
        impact: 'Smoother relocation if job search succeeds in EU.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000)
      })
    )
  }

  const cpi = macro.czechCpi ?? 0
  if (cpi > 4) {
    out.push(
      foldInsight({
        id: 'macro:cpi-high',
        source: 'MACRO',
        category: 'INFLATION',
        urgency: 'MEDIUM',
        icon: '📊',
        headline: `Czech inflation ${cpi.toFixed(1)}% - cash is losing value`,
        detail: `Inflation at ${cpi.toFixed(1)}% erodes purchasing power of cash savings. Funds earning less than ${cpi.toFixed(1)}% lose real value.`,
        action: 'Ensure savings and bond yields exceed inflation rate.',
        impact: 'Preserves real wealth after tax and inflation.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
      })
    )
  }

  return out
}

async function collectLearningInsights(): Promise<SmartInsight[]> {
  const report = await getAccuracyReport()
  const out: SmartInsight[] = []
  const now = new Date()

  if (report.pendingEvaluation > 0) {
    out.push(
      foldInsight({
        id: 'learning:pending',
        source: 'LEARNING',
        category: 'EVALUATION',
        urgency: 'INFO',
        icon: 'ℹ️',
        headline: `PIE has ${report.pendingEvaluation} recommendations pending 30-day evaluation`,
        detail: 'Outcomes are scored once enough market data exists. This improves future advice.',
        action: 'No action needed - PIE will evaluate automatically.',
        impact: 'Better calibration of trust scores over time.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
      })
    )
  }

  const acc = report.trackRecord.avgAccuracyPct
  if (acc > 0 && acc < 60) {
    out.push(
      foldInsight({
        id: 'learning:underperform',
        source: 'LEARNING',
        category: 'ACCURACY',
        urgency: 'HIGH',
        icon: '📉',
        headline: "PIE's recent recommendations underperformed",
        detail: `Average outcome accuracy about ${acc.toFixed(1)}% over recent months. Review macro and fund picks with extra caution.`,
        action: 'Prefer higher-confidence BUY rows and smaller position sizes this month.',
        impact: 'Limits repeat of weak timing or fund selection.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
      })
    )
  }

  if (acc >= 80) {
    out.push(
      foldInsight({
        id: 'learning:accurate',
        source: 'LEARNING',
        category: 'ACCURACY',
        urgency: 'LOW',
        icon: '✅',
        headline: "PIE's recommendations have been accurate lately",
        detail: `Average outcome accuracy about ${acc.toFixed(1)}%. Trust layer confidence is better supported.`,
        action: 'Continue following plan rows you can execute in George.',
        impact: 'Compounds edge from well-timed fund and macro calls.',
        generatedAt: now,
        expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
      })
    )
  }

  return out
}

async function collectFundInsights(): Promise<SmartInsight[]> {
  const prisma = await getPrisma()
  const holdings = await prisma.holding.findMany({ where: { status: 'ACTIVE' } })
  const out: SmartInsight[] = []
  const now = new Date()

  for (const h of holdings) {
    let card = null
    try {
      card = await getFundIntelligenceCard(h.isin)
    } catch {
      continue
    }
    if (!card) continue
    const name = card.fundName || h.name

    if (card.concentrationRisk === 'HIGH') {
      out.push(
        foldInsight({
          id: `fund:${h.isin}:concentration`,
          source: 'FUND',
          category: 'CONCENTRATION',
          urgency: 'MEDIUM',
          icon: '⚠️',
          headline: `${name} has HIGH concentration risk`,
          detail: 'Single-sector or single-name exposure is elevated relative to a diversified fund.',
          action: 'Cap position size or add a broader index fund.',
          impact: 'Reduces idiosyncratic blow-up risk.',
          relatedFundName: name,
          generatedAt: now,
          expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
        })
      )
    }

    if (card.overlapRisk === 'HIGH') {
      out.push(
        foldInsight({
          id: `fund:${h.isin}:overlap`,
          source: 'FUND',
          category: 'OVERLAP',
          urgency: 'MEDIUM',
          icon: '🔗',
          headline: `${name} heavily overlaps with portfolio`,
          detail: card.overlapDetails || 'High correlation with other equity holdings.',
          action: 'Consider replacing one of the overlapping funds.',
          impact: 'Improves true diversification.',
          relatedFundName: name,
          generatedAt: now,
          expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
        })
      )
    }

    if (card.dataQuality < 40) {
      out.push(
        foldInsight({
          id: `fund:${h.isin}:quality`,
          source: 'FUND',
          category: 'DATA',
          urgency: 'LOW',
          icon: '📡',
          headline: `Low data quality for ${name} - confidence limited`,
          detail: `Fund intelligence data quality ${card.dataQuality}/100. AI rationale may be less reliable.`,
          action: 'Refresh fund card or verify NAV manually before large trades.',
          impact: 'Avoids decisions on stale metrics.',
          relatedFundName: name,
          generatedAt: now,
          expiresAt: new Date(now.getTime() + DEFAULT_TTL_MS)
        })
      )
    }
  }

  return out
}

async function generateMonthlyNarrative(
  top: SmartInsight[],
  stats: {
    netWorthCzk: number
    equityPct: number
    healthGrade: string
    emergencyFundPct: number
    jobSearchActive: boolean
    goalsOnTrack: number
    goalsBehind: number
    macroSummary: string
  }
): Promise<string> {
  const fallback = toAscii(
    `Your portfolio is ${fmtAmt(stats.netWorthCzk)} with health grade ${stats.healthGrade}. ` +
      `${stats.goalsBehind} goal(s) need attention while ${stats.goalsOnTrack} are on track. ` +
      `Focus on the top insight: ${top[0]?.headline ?? 'review monthly plan'}.`
  )

  if (top.length === 0) return fallback

  const out = await aiRouterAsk(
    {
      system: toAscii(
        'You are PIE, a personal financial advisor. Generate a 3-4 sentence monthly narrative for the user. ' +
          'Be specific, use real numbers, be honest about risks and opportunities. ' +
          'Reference the most important insights. Do not be generic. ' +
          "Write in second person ('Your portfolio...', 'You should...'). Return plain text only, no JSON."
      ),
      user: toAscii(
        JSON.stringify({
          topInsights: top.slice(0, 5).map((i) => ({
            headline: i.headline,
            action: i.action,
            urgency: i.urgency
          })),
          portfolio: {
            netWorthCzk: stats.netWorthCzk,
            equityPct: stats.equityPct,
            healthGrade: stats.healthGrade
          },
          goals: { onTrack: stats.goalsOnTrack, behind: stats.goalsBehind },
          emergencyFundPct: stats.emergencyFundPct,
          jobSearchActive: stats.jobSearchActive,
          macroSummary: stats.macroSummary
        })
      ),
      max_tokens: 500,
      temperature: 0.35,
      fallbackText: fallback
    },
    { anthropicKey: envAnthropicApiKey(), openaiKey: envOpenaiApiKey() }
  )
  if (out.isAiFallback) return fallback
  const text = toAscii(out.text.trim())
  return text.length > 20 ? text : fallback
}

async function buildInsightsSummary(forceRefresh: boolean): Promise<InsightsSummary> {
  await refreshInsightStateFromDb()
  const wisdomCtx = await buildWisdomContext()
  const portfolio = await getPortfolioSummary()

  const collectors = await Promise.allSettled([
    loadEngineInsightsAsSmart(),
    collectSituationInsights(),
    collectFundInsights()
  ])

  const merged: SmartInsight[] = []
  for (const r of collectors) {
    if (r.status === 'fulfilled') merged.push(...r.value)
    else logInsightsWarn(`Collector failed: ${r.reason}`)
  }

  const allInsights = dedupeInsights(merged)
  const criticalCount = allInsights.filter((i) => i.urgency === 'CRITICAL').length
  const highCount = allInsights.filter((i) => i.urgency === 'HIGH').length
  const topInsights = allInsights.slice(0, 5)

  const now = new Date()
  const profile = await (await getPrisma()).userProfile.findUnique({ where: { id: 'default' } })
  const y = now.getFullYear()
  const mo = now.getMonth() + 1
  const ref = new Date(y, mo - 1, 15)
  const expenses = await (await getPrisma()).expenseCommitment.findMany({ where: { active: true } })
  const incomeRows = await (await getPrisma()).incomeEvent.findMany().catch(() => [])
  const monthlyInvestable =
    profile && incomeRows
      ? Math.max(0, monthlyIncomeCzk(incomeRows, y, mo, profile) - monthlyFixedCzk(expenses, ref))
      : 0

  const goals = wisdomCtx.goals
  const balanceCtx = await buildGoalBalanceContext()
  const goalsBehind = goals.filter((g: LifeGoal) => {
    const current = computeGoalCurrentAmount(g, balanceCtx)
    const p = calculateGoalProjection(g, current, num(g.monthlyContributionCzk))
    return p.onTrackStatus === 'BEHIND' || p.onTrackStatus === 'AT_RISK'
  }).length
  const goalsOnTrack = goals.length - goalsBehind

  let macroSummary = 'Macro data unavailable.'
  try {
    const { getMacroSummaryText } = await import('../macro/macroPulse')
    macroSummary = toAscii(await getMacroSummaryText())
  } catch {
    /* ignore */
  }

  const monthlyNarrative = await generateMonthlyNarrative(topInsights, {
    netWorthCzk: portfolio.success && portfolio.data ? portfolio.data.netWorth.totalCzk : 0,
    equityPct: wisdomCtx.equityPct,
    healthGrade:
      portfolio.success && portfolio.data ? portfolio.data.health.grade : 'C',
    emergencyFundPct: wisdomCtx.emergencyFundPct,
    jobSearchActive: wisdomCtx.jobSearchActive,
    goalsOnTrack,
    goalsBehind,
    macroSummary
  })

  const summary: InsightsSummary = {
    totalInsights: allInsights.length,
    criticalCount,
    highCount,
    topInsights,
    allInsights,
    lastRefreshed: now,
    monthlyInvestableCzk: monthlyInvestable,
    portfolioHealthGrade:
      portfolio.success && portfolio.data ? portfolio.data.health.grade : 'C',
    emergencyFundPct: Math.round(wisdomCtx.emergencyFundPct),
    jobTransitionActive: wisdomCtx.jobSearchActive,
    monthlyNarrative
  }

  setInsightsCache(summary)

  logInsights(
    `Built ${summary.totalInsights} insights (critical=${criticalCount}, high=${highCount})`
  )
  return summary
}

export async function getSmartInsights(forceRefresh = false): Promise<InsightsSummary> {
  await refreshInsightStateFromDb()
  if (!forceRefresh) {
    const hit = cache.get(CACHE_KEY)
    if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
      const data = hit.data
      data.allInsights = data.allInsights.map((i) => ({
        ...i,
        dismissed: dismissedIds.has(i.id),
        acted: actedIds.has(i.id)
      }))
      data.topInsights = data.allInsights.filter((i) => !i.dismissed).slice(0, 5)
      return data
    }
  }
  return buildInsightsSummary(forceRefresh)
}

export async function dismissSmartInsight(id: string): Promise<boolean> {
  await persistDismissedInsight(id)
  const hit = cache.get(CACHE_KEY)
  if (hit) {
    for (const i of hit.data.allInsights) {
      if (i.id === id) i.dismissed = true
    }
    hit.data.topInsights = hit.data.allInsights.filter((i) => !i.dismissed).slice(0, 5)
  }
  return true
}

export async function markSmartInsightActed(id: string): Promise<boolean> {
  await persistActedInsight(id)
  const hit = cache.get(CACHE_KEY)
  if (hit) {
    for (const i of hit.data.allInsights) {
      if (i.id === id) i.acted = true
    }
  }
  return true
}

/** Clear in-memory insights cache (after daily engine job). */
export function clearSmartInsightsCache(): void {
  cache.clear()
}

/** Daily 08:00 Europe/Prague — persist engine insights (max ~30s when scheduled with timeout). */
export async function runDailyEngineInsightsJob(): Promise<{ ok: boolean; count: number; ms: number }> {
  const t0 = Date.now()
  const prisma = await getPrisma()
  const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } }).catch(() => null)
  const portfolio = await getPortfolioSummary()
  const { insights, meta } = await generateDailyInsights(profile, portfolio.success ? portfolio.data : null)
  const payload: EngineInsightsPayloadV1 = {
    version: 1,
    generatedAt: new Date().toISOString(),
    insights,
    meta
  }
  await persistEngineInsightsPayload(payload)
  clearSmartInsightsCache()
  return { ok: true, count: insights.length, ms: Date.now() - t0 }
}

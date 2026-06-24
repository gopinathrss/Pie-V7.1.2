import type { UserProfile } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { getLatestMacroPulse, getMacroSummaryText } from '../macro/macroPulse'
import { buildWisdomContext, getApplicableStrategies } from '../wisdom/wisdomEngine'
import { WISDOM_STRATEGIES } from '../wisdom/strategies'
import { getWealthSnapshot } from '../goals/goalsEngine'
import { getAccuracyReport } from '../learning/learningLoop'
import {
  buildIndiaOptions,
  generateDeploymentPlan,
  getDeploymentContext,
  type DeploymentAllocation,
  type DeploymentInput,
  type DeploymentPlan,
  type DeploymentRiskTolerance,
  type DeploymentTimeHorizon
} from './wealthDeployment'

function toAscii(s: string): string {
  return String(s).replace(/[^\x00-\x7F]/g, '')
}

export type DeploymentTimingVerdict = 'GOOD_TIME' | 'CAUTION' | 'WAIT'

export interface DeploymentAutoAnalysis {
  timingVerdict: DeploymentTimingVerdict
  timingReason: string
  macroContext: string
  learningContext: string
  wisdomHighlights: string[]
  backTestNote: string
  wisdomStrategyCount: number
}

export interface MoneyStatusCard {
  id: 'SLEEPING' | 'INVESTED' | 'INDIA' | 'LOCKED'
  label: string
  amountCzk: number
  subtitle: string
  meta: string
}

export interface DeploymentRecommendationCard {
  priority: number
  urgency: 'HIGH' | 'MEDIUM' | 'LOW'
  headline: string
  why: string
  allocations: DeploymentAllocation[]
  goalImpactSummary: string
}

export interface AutoDeploymentResult {
  plan: DeploymentPlan
  autoAnalysis: DeploymentAutoAnalysis
  moneyStatus: MoneyStatusCard[]
  recommendations: DeploymentRecommendationCard[]
  inputUsed: DeploymentInput
}

function riskFromProfile(profile: UserProfile | null): DeploymentRiskTolerance {
  const r = String(profile?.riskProfile || 'MODERATE').toUpperCase()
  if (r === 'CONSERVATIVE') return 'CONSERVATIVE'
  if (r === 'AGGRESSIVE' || r === 'GROWTH') return 'AGGRESSIVE'
  return 'MODERATE'
}

function timingFromMacro(
  geo: string,
  spTrend: string
): { verdict: DeploymentTimingVerdict; reason: string; horizon: DeploymentTimeHorizon } {
  const geoU = geo.toUpperCase()
  const sp = spTrend.toLowerCase()
  if (geoU === 'HIGH') {
    return {
      verdict: 'WAIT',
      reason: toAscii('High geopolitical risk — consider waiting or very gradual deployment'),
      horizon: 'DCA_6M'
    }
  }
  if (geoU === 'ELEVATED' || sp === 'down') {
    return {
      verdict: 'CAUTION',
      reason: toAscii(
        `${geoU === 'ELEVATED' ? 'Elevated geo risk' : 'S&P500 30-day downtrend'} — deploy gradually (DCA)`
      ),
      horizon: 'DCA_3M'
    }
  }
  if (sp === 'up') {
    return {
      verdict: 'GOOD_TIME',
      reason: toAscii('S&P500 uptrend with manageable macro risk — lump sum reasonable'),
      horizon: 'IMMEDIATE'
    }
  }
  return {
    verdict: 'GOOD_TIME',
    reason: toAscii('Macro conditions neutral — balanced deployment OK'),
    horizon: 'IMMEDIATE'
  }
}

export async function buildMoneyStatusCards(): Promise<MoneyStatusCard[]> {
  const snap = await getWealthSnapshot()
  const indiaTotal = snap.indiaNRECzk + snap.indiaNROCzk + snap.indiaFDCzk
  const sleepingMeta =
    snap.totalSleepingCzk > 50_000
      ? 'Earning ~3%'
      : snap.totalSleepingCzk > 0
        ? 'Above emergency target'
        : 'Fully deployed'
  const indiaMeta =
    indiaTotal > 100_000 ? 'Needs action' : indiaTotal > 0 ? 'Review options' : 'No balance'
  return [
    {
      id: 'SLEEPING',
      label: 'Sleeping',
      amountCzk: snap.totalSleepingCzk,
      subtitle: 'In savings',
      meta: sleepingMeta
    },
    {
      id: 'INVESTED',
      label: 'Invested',
      amountCzk: snap.czechFundsCzk,
      subtitle: 'Czech funds',
      meta: snap.czechFundsCzk > 0 ? 'Working' : 'No holdings'
    },
    {
      id: 'INDIA',
      label: 'India',
      amountCzk: indiaTotal,
      subtitle: 'NRE / NRO / FD',
      meta: indiaMeta
    },
    {
      id: 'LOCKED',
      label: 'Locked',
      amountCzk: snap.czechPensionCzk,
      subtitle: 'Pension',
      meta: snap.czechPensionCzk > 0 ? 'Until retirement' : 'Not linked'
    }
  ]
}

function buildRecommendationCards(
  plan: DeploymentPlan,
  snap: Awaited<ReturnType<typeof getWealthSnapshot>>,
  timing: DeploymentTimingVerdict
): DeploymentRecommendationCard[] {
  const cards: DeploymentRecommendationCard[] = []
  const deploy = plan.deployingCzk

  if (deploy > 0 && plan.allocations.length > 0) {
    const goalLines = (plan.goalImpact || [])
      .filter((g) => g.monthsSaved > 0)
      .slice(0, 3)
      .map(
        (g) =>
          `${g.goalName}: ${g.currentProgressPct}% → ${g.afterDeploymentPct}% (saves ${g.monthsSaved} mo)`
      )
    const urgency: 'HIGH' | 'MEDIUM' | 'LOW' =
      timing === 'WAIT' ? 'LOW' : timing === 'CAUTION' ? 'MEDIUM' : 'HIGH'
    cards.push({
      priority: 1,
      urgency,
      headline: toAscii(
        `Deploy ${Math.round(deploy).toLocaleString('cs-CZ')} Kč into ${plan.allocations.length} fund(s)`
      ),
      why: plan.recommendation,
      allocations: plan.allocations,
      goalImpactSummary:
        goalLines.length > 0
          ? goalLines.join('; ')
          : toAscii('Improves portfolio diversification and long-term return vs savings.')
    })
  } else if (snap.totalSleepingCzk <= 0) {
    cards.push({
      priority: 1,
      urgency: 'MEDIUM',
      headline: toAscii('Build emergency buffer before deploying'),
      why: toAscii(
        'No surplus above your emergency target. Fund the emergency goal first, then re-run this analysis.'
      ),
      allocations: [],
      goalImpactSummary: ''
    })
  }

  const indiaTotal = snap.indiaNRECzk + snap.indiaNROCzk + snap.indiaFDCzk
  if (indiaTotal > 25_000 && plan.indiaOptions?.length) {
    cards.push({
      priority: cards.length + 1,
      urgency: indiaTotal > 200_000 ? 'HIGH' : 'MEDIUM',
      headline: toAscii(`India: ${plan.indiaRecommendation.slice(0, 80)}`),
      why: plan.indiaRecommendation,
      allocations: [],
      goalImpactSummary: toAscii(`~${Math.round(indiaTotal).toLocaleString('cs-CZ')} Kč in India accounts`)
    })
  }

  if ((timing === 'CAUTION' || timing === 'WAIT') && cards.length < 3) {
    cards.push({
      priority: cards.length + 1,
      urgency: timing === 'WAIT' ? 'HIGH' : 'MEDIUM',
      headline:
        timing === 'WAIT'
          ? toAscii('Consider waiting on Czech deploy')
          : toAscii('Use DCA instead of lump sum'),
      why: toAscii(`Timing: ${timing}. Horizon set to ${plan.timeHorizon}.`),
      allocations: [],
      goalImpactSummary: ''
    })
  }

  return cards.slice(0, 3)
}

async function emptyPlanFallback(
  input: DeploymentInput,
  ctx: Awaited<ReturnType<typeof getDeploymentContext>>,
  message: string
): Promise<DeploymentPlan> {
  const india = await buildIndiaOptions()
  return {
    id: `plan-${Date.now()}`,
    createdAt: new Date(),
    availableCzk: input.availableCzk,
    deployingCzk: 0,
    keepingCzk: input.keepBufferCzk ?? 0,
    timeHorizon: input.timeHorizon,
    allocations: [],
    goalImpact: [],
    diversificationBefore: ctx.diversification,
    diversificationAfter: ctx.diversification,
    scenarios: [],
    recommendation: toAscii(message),
    wisdomInsights: [],
    taxNotes: [],
    indiaOptions: india.options,
    indiaRecommendation: india.recommendation
  }
}

export async function generateAutoDeploymentRecommendation(): Promise<AutoDeploymentResult> {
  const prisma = await getPrisma()
  const [ctx, snap, profile, macro, wisdomCtx] = await Promise.all([
    getDeploymentContext(),
    getWealthSnapshot(),
    prisma.userProfile.findUnique({ where: { id: 'default' } }),
    getLatestMacroPulse(),
    buildWisdomContext()
  ])

  const geo = String(macro?.geopoliticalRisk || 'UNKNOWN')
  const spTrend = String(macro?.sp500Trend30d || 'flat')
  const timing = timingFromMacro(geo, spTrend)

  let learningContext = toAscii('PIE learning loop will calibrate after 30-day evaluations.')
  try {
    const acc = await getAccuracyReport()
    learningContext = toAscii(
      `PIE has ${acc.totalTracked} tracked recommendations (${acc.evaluatedTotal} evaluated, ${acc.pendingEvaluation} pending 30-day window).`
    )
  } catch {
    /* optional */
  }

  const wisdomInsights = await getApplicableStrategies(wisdomCtx)
  const wisdomHighlights = wisdomInsights.slice(0, 3).map((w) =>
    toAscii(`${w.strategyName}: ${w.headline}`)
  )

  let backTestNote = toAscii('Run Backtest Lab to compare strategies against your portfolio.')
  try {
    const runs = await prisma.backtestRun.count()
    const lessons = await prisma.backtestLesson.count()
    if (runs > 0) {
      backTestNote = toAscii(
        `${runs} backtest run(s) and ${lessons} lesson(s) inform PIE — see Backtest Lab for scenario detail.`
      )
    }
  } catch {
    /* optional */
  }

  const macroContext = toAscii(await getMacroSummaryText().catch(() => 'Macro pulse unavailable.'))

  const input: DeploymentInput = {
    availableCzk: ctx.totalSleepingCzk,
    keepBufferCzk: ctx.suggestedBufferCzk,
    priorityMode: 'BALANCED',
    timeHorizon: timing.horizon,
    riskTolerance: riskFromProfile(profile)
  }

  let plan: DeploymentPlan
  try {
    plan = await generateDeploymentPlan(input)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    plan = await emptyPlanFallback(input, ctx, msg)
  }

  const moneyStatus = await buildMoneyStatusCards()
  const recommendations = buildRecommendationCards(plan, snap, timing.verdict)

  try {
    const { ensureDcaExecutionLog } = await import('../../lib/dcaExecution')
    const { currentMonthYear } = await import('../../lib/allocationPlanner')
    await ensureDcaExecutionLog(plan, currentMonthYear())
  } catch {
    /* non-fatal */
  }

  const autoAnalysis: DeploymentAutoAnalysis = {
    timingVerdict: timing.verdict,
    timingReason: timing.reason,
    macroContext,
    learningContext,
    wisdomHighlights:
      wisdomHighlights.length > 0
        ? wisdomHighlights
        : [toAscii('No urgent wisdom alerts — standard balanced deployment applies.')],
    backTestNote,
    wisdomStrategyCount: WISDOM_STRATEGIES.length
  }

  return { plan, autoAnalysis, moneyStatus, recommendations, inputUsed: input }
}

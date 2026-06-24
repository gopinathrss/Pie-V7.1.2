import type { PrismaClient } from '@prisma/client'
import { toAscii } from '../../lib/allocationPlanner'
import { num } from '../../lib/money'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'

export interface MonteCarloInput {
  goalName: string
  targetCzk: number
  currentCzk: number
  monthlyContributionCzk: number
  expectedAnnualReturn: number
  annualVolatility: number
  horizonMonths: number
  simulations?: number
  deterministicMonthsToTarget?: number
  targetMonthsByDate?: number
}

export interface MonteCarloResult {
  goalName: string
  targetCzk: number
  /** Probability funded within max horizon (e.g. 240 months). */
  probabilityByHorizon: number
  /** Probability funded by original plan / target date — headline metric. */
  probabilityOnTime: number
  targetDate: string
  p10MonthsToGoal: number
  p50MonthsToGoal: number
  p90MonthsToGoal: number
  p10Date: string
  p50Date: string
  p90Date: string
  neverFunded: number
  fundedOnTime: number
  p50PortfolioValueAtGoal: number
  riskMessage: string
  simulationsRun: number
  computedAt: string
  contributionFor85Pct?: number
  /** Median months to goal using long-term average return (when recent return > 15%). */
  conservativeP50MonthsToGoal?: number
  conservativeP50Date?: string
}

export const CONSERVATIVE_LONG_TERM_RETURN_PCT = 10
export const CONSERVATIVE_LONG_TERM_VOL_PCT = 12

export function needsConservativeMonteCarloScenario(
  expectedAnnualReturn: number,
  return1yrSource?: string | null
): boolean {
  return expectedAnnualReturn > 15 && String(return1yrSource ?? '') === 'COMPUTED'
}

export interface StressScenarioResult {
  label: string
  portfolioDropPct: number
  recoveryMonths: number
  goalDelays: Array<{ goalName: string; delayMonths: number }>
  message: string
}

export interface StressTestBundle {
  scenario2008: StressScenarioResult
  scenario2020: StressScenarioResult
  scenario2022: StressScenarioResult
}

export type GoalWithMonteCarlo = {
  goalName: string
  targetCzk: number
  currentCzk: number
  monthlyContributionCzk: number
  monteCarlo: MonteCarloResult
}

const STRESS_SCENARIOS = [
  { key: 'scenario2008' as const, label: '2008 financial crisis', portfolioDropPct: 55, recoveryMonths: 49 },
  { key: 'scenario2020' as const, label: '2020 COVID crash', portfolioDropPct: 34, recoveryMonths: 5 },
  { key: 'scenario2022' as const, label: '2022 rate hike correction', portfolioDropPct: 19, recoveryMonths: 14 }
] as const

export function gaussianRandom(mean: number, std: number): number {
  let u = 0
  let v = 0
  while (u === 0) u = Math.random()
  while (v === 0) v = Math.random()
  return mean + std * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date)
  d.setMonth(d.getMonth() + months)
  return d
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))
  return sorted[idx]!
}

function monthsToDateLabel(months: number, from: Date = new Date()): string {
  return addMonths(from, Math.max(0, months)).toISOString()
}

function formatMonthYear(d: Date): string {
  return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
}

function buildRiskMessage(probabilityOnTime: number, targetDate: Date, goalName: string): string {
  const pct = (probabilityOnTime * 100).toFixed(1)
  const targetStr = formatMonthYear(targetDate)
  return toAscii(
    `${goalName}: ${pct}% chance of reaching target by ${targetStr} (original plan date).`
  )
}

export function findContributionForProbability(
  base: MonteCarloInput,
  targetProbability: number,
  maxContribution: number
): number | null {
  const min = Math.max(0, base.monthlyContributionCzk)
  if (min >= maxContribution) return null
  let lo = min
  let hi = maxContribution
  let best: number | null = null
  const sims = Math.min(3000, base.simulations ?? 10000)
  for (let i = 0; i < 12; i++) {
    const mid = Math.round((lo + hi) / 2)
    const r = runMonteCarloForGoal({ ...base, monthlyContributionCzk: mid, simulations: sims })
    if (r.probabilityOnTime >= targetProbability) {
      best = mid
      hi = mid - 1
    } else {
      lo = mid + 1
    }
  }
  return best
}

export function runMonteCarloForGoal(input: MonteCarloInput): MonteCarloResult {
  const N = input.simulations ?? 10_000
  const horizon = Math.max(12, Math.min(600, Math.round(input.horizonMonths)))
  const monthlyReturn = input.expectedAnnualReturn / 100 / 12
  const monthlyVol = Math.max(0.001, input.annualVolatility / 100 / Math.sqrt(12))
  const ref = new Date()
  const targetMonthsByDate = Math.max(
    1,
    input.targetMonthsByDate ?? input.deterministicMonthsToTarget ?? horizon
  )
  const targetDate =
    input.targetCzk > 0 && input.currentCzk >= input.targetCzk
      ? ref
      : addMonths(ref, targetMonthsByDate)

  const monthsToFund: number[] = []
  const balancesAtP50: number[] = []

  for (let sim = 0; sim < N; sim++) {
    let balance = Math.max(0, input.currentCzk)
    let funded = false

    for (let month = 1; month <= horizon; month++) {
      const monthReturn = gaussianRandom(monthlyReturn, monthlyVol)
      balance = balance * (1 + monthReturn) + input.monthlyContributionCzk
      if (balance >= input.targetCzk) {
        monthsToFund.push(month)
        balancesAtP50.push(balance)
        funded = true
        break
      }
    }

    if (!funded) monthsToFund.push(horizon + 1)
  }

  monthsToFund.sort((a, b) => a - b)

  const neverFundedCount = monthsToFund.filter((m) => m > horizon).length
  const fundedInHorizonCount = monthsToFund.filter((m) => m <= horizon).length
  const fundedOnTimeCount = monthsToFund.filter((m) => m <= targetMonthsByDate).length

  const alreadyFunded = input.targetCzk > 0 && input.currentCzk >= input.targetCzk
  const probabilityByHorizon = alreadyFunded ? 1 : fundedInHorizonCount / N
  const probabilityOnTime = alreadyFunded ? 1 : fundedOnTimeCount / N
  const fundedOnTime = probabilityOnTime

  const p10 = percentile(monthsToFund, 0.1)
  const p50 = percentile(monthsToFund, 0.5)
  const p90 = percentile(monthsToFund, 0.9)

  const p50PortfolioValueAtGoal =
    balancesAtP50.length > 0
      ? Math.round(
          balancesAtP50.sort((a, b) => a - b)[Math.floor(balancesAtP50.length / 2)] ?? input.targetCzk
        )
      : input.targetCzk

  const result: MonteCarloResult = {
    goalName: toAscii(input.goalName),
    targetCzk: Math.round(input.targetCzk),
    probabilityByHorizon: Math.round(probabilityByHorizon * 1000) / 1000,
    probabilityOnTime: Math.round(probabilityOnTime * 1000) / 1000,
    targetDate: targetDate.toISOString(),
    p10MonthsToGoal: p10 > horizon ? horizon : p10,
    p50MonthsToGoal: p50 > horizon ? horizon : p50,
    p90MonthsToGoal: p90 > horizon ? horizon : p90,
    p10Date: monthsToDateLabel(p10 > horizon ? horizon : p10, ref),
    p50Date: monthsToDateLabel(p50 > horizon ? horizon : p50, ref),
    p90Date: monthsToDateLabel(p90 > horizon ? horizon : p90, ref),
    neverFunded: Math.round((neverFundedCount / N) * 1000) / 10,
    fundedOnTime: Math.round(fundedOnTime * 1000) / 1000,
    p50PortfolioValueAtGoal,
    riskMessage: buildRiskMessage(probabilityOnTime, targetDate, input.goalName),
    simulationsRun: N,
    computedAt: new Date().toISOString()
  }

  if (probabilityOnTime < 0.6 && input.monthlyContributionCzk >= 0) {
    const extra = findContributionForProbability(
      input,
      0.85,
      Math.max(input.monthlyContributionCzk * 4, input.monthlyContributionCzk + 50_000, 200_000)
    )
    if (extra != null && extra > input.monthlyContributionCzk) {
      result.contributionFor85Pct = extra
    }
  }

  return result
}

export function runWealthMonteCarlo(input: {
  monthlyInvestableCzk: number
  expectedAnnualReturn: number
  annualVolatility: number
  months?: number
  simulations?: number
}): {
  p10Czk: number
  p50Czk: number
  p90Czk: number
  deterministicCzk: number
  simulationsRun: number
} {
  const months = input.months ?? 120
  const N = input.simulations ?? 10_000
  const monthlyReturn = input.expectedAnnualReturn / 100 / 12
  const monthlyVol = Math.max(0.001, input.annualVolatility / 100 / Math.sqrt(12))
  const outcomes: number[] = []

  for (let sim = 0; sim < N; sim++) {
    let balance = 0
    for (let m = 1; m <= months; m++) {
      const r = gaussianRandom(monthlyReturn, monthlyVol)
      balance = balance * (1 + r) + input.monthlyInvestableCzk
    }
    outcomes.push(balance)
  }

  outcomes.sort((a, b) => a - b)
  let det = 0
  for (let m = 1; m <= months; m++) {
    det = det * (1 + monthlyReturn) + input.monthlyInvestableCzk
  }

  return {
    p10Czk: Math.round(percentile(outcomes, 0.1)),
    p50Czk: Math.round(percentile(outcomes, 0.5)),
    p90Czk: Math.round(percentile(outcomes, 0.9)),
    deterministicCzk: Math.round(det),
    simulationsRun: N
  }
}

const HOLDING_CATEGORY_ASSUMPTIONS: Record<string, { returnPct: number; volPct: number }> = {
  EQUITY: { returnPct: 10, volPct: 14 },
  BONDS: { returnPct: 4, volPct: 5 },
  CASH: { returnPct: 3, volPct: 2 },
  MIXED: { returnPct: 8, volPct: 10 },
  COMMODITY: { returnPct: 12, volPct: 16 }
}

function holdingReturnVol(
  holding: { category: string },
  card: Awaited<ReturnType<typeof getFundIntelligenceCard>>
): { returnPct: number; volPct: number } | null {
  if (card?.volatility1yr && card?.cagr1yr && (card.sharpeRatio == null || card.sharpeRatio >= 0)) {
    return { returnPct: card.cagr1yr, volPct: card.volatility1yr }
  }
  const cat = String(holding.category ?? 'MIXED').toUpperCase()
  return HOLDING_CATEGORY_ASSUMPTIONS[cat] ?? HOLDING_CATEGORY_ASSUMPTIONS.MIXED!
}

/** Weighted portfolio return/vol from active holdings with fund cards or category fallbacks. */
export async function computeWealthProjection(
  prisma: PrismaClient,
  monthlyInvestableCzk: number
): Promise<{
  p10Czk: number
  p50Czk: number
  p90Czk: number
  deterministicCzk: number
  expectedReturn: number
  volatility: number
  source: string
  monthlyInvestableCzk: number
  simulationsRun: number
}> {
  const holdings = await prisma.holding.findMany({ where: { status: 'ACTIVE' } })
  let weightedReturn = 0
  let weightedVol = 0
  let totalValue = 0
  let source = 'DEFAULT_MODERATE'

  for (const holding of holdings) {
    const w = num(holding.currentValueCzk)
    if (w <= 0) continue
    const card = holding.isin
      ? await getFundIntelligenceCard(holding.isin).catch(() => null)
      : null
    const assumptions = holdingReturnVol(holding, card)
    if (!assumptions) continue
    weightedReturn += assumptions.returnPct * w
    weightedVol += assumptions.volPct * w
    totalValue += w
  }

  let expectedReturn = 10
  let volatility = 12
  if (totalValue > 0) {
    expectedReturn = weightedReturn / totalValue
    volatility = weightedVol / totalValue
    source = 'WEIGHTED_PORTFOLIO'
  }

  const sim = runWealthMonteCarlo({
    monthlyInvestableCzk,
    expectedAnnualReturn: expectedReturn,
    annualVolatility: volatility,
    months: 120,
    simulations: 10_000
  })

  return {
    ...sim,
    expectedReturn: Math.round(expectedReturn * 10) / 10,
    volatility: Math.round(volatility * 10) / 10,
    source,
    monthlyInvestableCzk: Math.round(monthlyInvestableCzk)
  }
}

export function computeStressTestDelay(
  goal: GoalWithMonteCarlo,
  scenario: { dropPct: number; recoveryMonths: number }
): number {
  const target = Math.max(1, goal.targetCzk)
  const current = Math.max(0, goal.currentCzk)
  const fundedPct = current / target

  if (fundedPct >= 1) return 0

  const monthlyContrib = Math.max(1, goal.monthlyContributionCzk)
  const investedCzk = current
  const crashLossCzk = investedCzk * (scenario.dropPct / 100)
  const extraMonths = Math.min(
    Math.round(crashLossCzk / monthlyContrib),
    scenario.recoveryMonths
  )
  const fundingProgress = Math.max(0.05, Math.min(1, fundedPct))

  return Math.round(extraMonths * fundingProgress)
}

export function buildStressTest(goals: GoalWithMonteCarlo[]): StressTestBundle {
  const bundle = {} as StressTestBundle

  for (const sc of STRESS_SCENARIOS) {
    const goalDelays = goals
      .map((g) => ({
        goalName: toAscii(g.goalName),
        delayMonths: computeStressTestDelay(g, {
          dropPct: sc.portfolioDropPct,
          recoveryMonths: sc.recoveryMonths
        })
      }))
      .filter((g) => g.delayMonths > 0)
      .sort((a, b) => b.delayMonths - a.delayMonths)

    const top = goalDelays[0]
    let message = toAscii(
      `${sc.label}: portfolio shock ~${sc.portfolioDropPct}% with ~${sc.recoveryMonths} month recovery horizon.`
    )
    if (top) {
      message = toAscii(
        `A ${sc.label.toLowerCase()}-level crash would delay your ${top.goalName} by about ${top.delayMonths} months.`
      )
    }

    bundle[sc.key] = {
      label: toAscii(sc.label),
      portfolioDropPct: sc.portfolioDropPct,
      recoveryMonths: sc.recoveryMonths,
      goalDelays,
      message
    }
  }

  return bundle
}

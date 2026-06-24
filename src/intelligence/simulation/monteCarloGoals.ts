import type { LifeGoal, PrismaClient } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { toAscii } from '../../lib/allocationPlanner'
import {
  buildGoalBalanceContext,
  calculateGoalProjection,
  computeGoalCurrentAmount,
  getGoalSimulationParams,
  monthsRemainingForGoal,
  type GoalSimulationParams
} from '../goals/goalsEngine'
import {
  buildStressTest,
  computeWealthProjection,
  CONSERVATIVE_LONG_TERM_RETURN_PCT,
  CONSERVATIVE_LONG_TERM_VOL_PCT,
  needsConservativeMonteCarloScenario,
  runMonteCarloForGoal,
  type GoalWithMonteCarlo,
  type MonteCarloInput,
  type MonteCarloResult,
  type StressTestBundle
} from './monteCarlo'
import { buildMonthlyPlanPayload, currentMonthYear } from '../../lib/allocationPlanner'

export type { GoalSimulationParams }

export type GoalMonteCarloRow = {
  goalId: string
  goalName: string
  targetCzk: number
  monthlyContributionCzk: number
  currentCzk: number
  monteCarlo: MonteCarloResult
  simulationParams: GoalSimulationParams
  headlineProbability: number
  headlineLabel: string
}

function headlineLabelFor(targetDateIso: string): string {
  const d = new Date(targetDateIso)
  const label = d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
  return toAscii(`Probability of funding by ${label}`)
}

export type MonteCarloApiPayload = {
  goals: GoalMonteCarloRow[]
  computedAt: string
  note: string
  stressTest: StressTestBundle
  wealthProjection?: {
    deterministicCzk: number
    p10Czk: number
    p50Czk: number
    p90Czk: number
    monthlyInvestableCzk: number
    expectedReturn: number
    volatility: number
    source: string
    simulationsRun: number
  }
  computeMs: number
}

const CACHE_TTL_MS = 60 * 60 * 1000
let cachePayload: { key: string; at: number; data: MonteCarloApiPayload } | null = null

function cacheKey(goals: LifeGoal[]): string {
  return goals
    .map(
      (g) =>
        `${g.id}:${g.updatedAt.toISOString()}:${num(g.targetAmountCzk)}:${num(g.monthlyContributionCzk)}:${g.strategy}`
    )
    .join('|')
}

function horizonMonthsForGoal(goal: LifeGoal): number {
  if (goal.targetDate) {
    const td = new Date(goal.targetDate)
    const now = new Date()
    const ms = td.getTime() - now.getTime()
    const m = Math.ceil(ms / (30.44 * 24 * 3600 * 1000))
    return Math.max(12, Math.min(600, m + 6))
  }
  return 240
}

function attachConservativeScenario(
  monteCarlo: MonteCarloResult,
  input: MonteCarloInput
): MonteCarloResult {
  const conservative = runMonteCarloForGoal({
    ...input,
    expectedAnnualReturn: CONSERVATIVE_LONG_TERM_RETURN_PCT,
    annualVolatility: CONSERVATIVE_LONG_TERM_VOL_PCT,
    simulations: input.simulations ?? 10_000
  })
  return {
    ...monteCarlo,
    conservativeP50MonthsToGoal: conservative.p50MonthsToGoal,
    conservativeP50Date: conservative.p50Date
  }
}

export async function computeMonteCarloForGoals(
  goalFilter?: { goalId?: string },
  opts?: { bypassCache?: boolean }
): Promise<MonteCarloApiPayload> {
  const t0 = Date.now()
  const prisma = await getPrisma()
  const goals = await prisma.lifeGoal.findMany({
    where: {
      status: 'ACTIVE',
      ...(goalFilter?.goalId ? { id: goalFilter.goalId } : {})
    },
    orderBy: { priority: 'asc' }
  })

  const key = cacheKey(goals)
  if (
    !opts?.bypassCache &&
    cachePayload &&
    cachePayload.key === key &&
    Date.now() - cachePayload.at < CACHE_TTL_MS
  ) {
    if (!goalFilter?.goalId) return cachePayload.data
  }

  const balanceCtx = await buildGoalBalanceContext(prisma)
  const rows: GoalMonteCarloRow[] = []
  const stressGoals: GoalWithMonteCarlo[] = []

  for (const goal of goals) {
    try {
      const current = computeGoalCurrentAmount(goal, balanceCtx)
      const monthly = num(goal.monthlyContributionCzk)
      const target = num(goal.targetAmountCzk)
      const projection = calculateGoalProjection(goal, current, monthly)
      const params = await getGoalSimulationParams(goal, prisma)

      const targetMonthsByDate = goal.targetDate
        ? monthsRemainingForGoal(goal)
        : projection.monthsToTarget

      const mcInput: MonteCarloInput = {
        goalName: goal.name,
        targetCzk: target,
        currentCzk: current,
        monthlyContributionCzk: monthly,
        expectedAnnualReturn: params.expectedAnnualReturn,
        annualVolatility: params.annualVolatility,
        horizonMonths: horizonMonthsForGoal(goal),
        deterministicMonthsToTarget: projection.monthsToTarget,
        targetMonthsByDate,
        simulations: 10_000
      }

      let monteCarlo = runMonteCarloForGoal(mcInput)
      if (needsConservativeMonteCarloScenario(params.expectedAnnualReturn, params.return1yrSource)) {
        monteCarlo = attachConservativeScenario(monteCarlo, mcInput)
      }

      rows.push({
        goalId: goal.id,
        goalName: toAscii(goal.name),
        targetCzk: Math.round(target),
        currentCzk: Math.round(current),
        monthlyContributionCzk: Math.round(monthly),
        monteCarlo,
        simulationParams: {
          fundIsin: params.fundIsin,
          expectedAnnualReturn: params.expectedAnnualReturn,
          annualVolatility: params.annualVolatility,
          source: toAscii(params.source),
          return1yrSource: params.return1yrSource,
          warning: params.warning
        },
        headlineProbability: monteCarlo.probabilityOnTime,
        headlineLabel: headlineLabelFor(monteCarlo.targetDate)
      })

      stressGoals.push({
        goalName: goal.name,
        targetCzk: target,
        currentCzk: current,
        monthlyContributionCzk: monthly,
        monteCarlo
      })
    } catch (e) {
      const projection = calculateGoalProjection(goal, 0, num(goal.monthlyContributionCzk))
      rows.push({
        goalId: goal.id,
        goalName: toAscii(goal.name),
        targetCzk: Math.round(num(goal.targetAmountCzk)),
        monthlyContributionCzk: Math.round(num(goal.monthlyContributionCzk)),
        currentCzk: 0,
        monteCarlo: {
          goalName: toAscii(goal.name),
          targetCzk: Math.round(num(goal.targetAmountCzk)),
          probabilityByHorizon: projection.progressPct >= 100 ? 1 : 0.5,
          probabilityOnTime: projection.progressPct >= 100 ? 1 : 0.5,
          targetDate: projection.projectedCompletionDate.toISOString(),
          p10MonthsToGoal: projection.monthsToTarget,
          p50MonthsToGoal: projection.monthsToTarget,
          p90MonthsToGoal: projection.monthsToTarget,
          p10Date: projection.projectedCompletionDate.toISOString(),
          p50Date: projection.projectedCompletionDate.toISOString(),
          p90Date: projection.projectedCompletionDate.toISOString(),
          neverFunded: 0,
          fundedOnTime: 0.5,
          p50PortfolioValueAtGoal: Math.round(num(goal.targetAmountCzk)),
          riskMessage: toAscii('Deterministic fallback — simulation unavailable'),
          simulationsRun: 0,
          computedAt: new Date().toISOString()
        },
        simulationParams: {
          fundIsin: null,
          expectedAnnualReturn: 8,
          annualVolatility: 15,
          source: 'FALLBACK'
        },
        headlineProbability: projection.progressPct >= 100 ? 1 : 0.5,
        headlineLabel: headlineLabelFor(projection.projectedCompletionDate.toISOString())
      })
      // eslint-disable-next-line no-console
      console.warn(
        `[MonteCarlo] ${goal.name}: ${e instanceof Error ? e.message : String(e)}`
      )
    }
  }

  const my = currentMonthYear()
  const plan = await buildMonthlyPlanPayload(my).catch(() => null)
  const monthlyInvestableCzk = plan?.investableCzk ?? 50_000
  const wealth = await computeWealthProjection(prisma, monthlyInvestableCzk)

  const payload: MonteCarloApiPayload = {
    goals: rows,
    computedAt: new Date().toISOString(),
    note: toAscii('Using real volatility from fund price history where available (10,000 simulations per goal).'),
    stressTest: buildStressTest(stressGoals),
    wealthProjection: {
      deterministicCzk: wealth.deterministicCzk,
      p10Czk: wealth.p10Czk,
      p50Czk: wealth.p50Czk,
      p90Czk: wealth.p90Czk,
      monthlyInvestableCzk: wealth.monthlyInvestableCzk,
      expectedReturn: wealth.expectedReturn,
      volatility: wealth.volatility,
      source: wealth.source,
      simulationsRun: wealth.simulationsRun
    },
    computeMs: Date.now() - t0
  }

  if (!goalFilter?.goalId) {
    cachePayload = { key, at: Date.now(), data: payload }
  }

  return payload
}

export function invalidateMonteCarloCache(): void {
  cachePayload = null
}

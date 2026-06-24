import type { Application, Request, Response } from 'express'
import { Prisma } from '@prisma/client'
import { getPrisma } from '../lib/prisma'
import { num, d } from '../lib/money'
import {
  buildGoalBalanceContext,
  calculateGoalProjection,
  calculateGoalAllocation,
  calculateScenarios,
  checkGoalReality,
  computeGoalCurrentAmount,
  generateGoalInsights,
  getWealthSnapshot,
  refreshAllGoalProjections,
  resolveGoalCurrentAmountCzk,
  resolveIsinForVehicle
} from '../intelligence/goals/goalsEngine'
import { getLatestMacroPulse } from '../intelligence/macro/macroPulse'
import { loadAllLibrary } from '../lib/instrumentLibrary'
import { buildMonthlyPlanPayload } from '../lib/allocationPlanner'
import { getFXRates } from '../lib/fetchers'
import { FX_FALLBACK_RATES } from '../lib/appConstants'

function moneyField(v: unknown, fallback = 0): Prisma.Decimal {
  if (v == null || v === '') return d(fallback)
  return d(v as number | string)
}

function paramId(req: Request): string {
  const id = req.params.id
  return Array.isArray(id) ? id[0]! : String(id)
}

/** Plain JSON numbers for goals (Prisma Decimal fields break client display). */
function goalWithComputedCurrent(goal: { id: string; [key: string]: unknown }, currentAmountCzk: number) {
  return {
    ...goal,
    targetAmountCzk: num(goal.targetAmountCzk as never),
    currentAmountCzk,
    monthlyContributionCzk: num(goal.monthlyContributionCzk as never),
    expectedReturnPct: num(goal.expectedReturnPct as never),
    loanAmountCzk: goal.loanAmountCzk != null ? num(goal.loanAmountCzk as never) : null,
    loanRatePct: goal.loanRatePct != null ? num(goal.loanRatePct as never) : null,
    downPaymentPct: num(goal.downPaymentPct as never)
  }
}

function goalCreateData(body: Record<string, unknown>): Prisma.LifeGoalCreateInput {
  return {
    name: String(body.name ?? '').trim(),
    category: String(body.category ?? 'OTHER').toUpperCase(),
    priority: body.priority != null ? Number(body.priority) : 3,
    status: String(body.status ?? 'ACTIVE').toUpperCase(),
    icon: body.icon != null ? String(body.icon) : null,
    targetAmountCzk: moneyField(body.targetAmountCzk),
    targetCurrency: String(body.targetCurrency ?? 'CZK'),
    targetDate: body.targetDate ? new Date(String(body.targetDate)) : null,
    currentAmountCzk: moneyField(body.currentAmountCzk),
    linkedAccountIds: Array.isArray(body.linkedAccountIds)
      ? (body.linkedAccountIds as string[])
      : [],
    monthlyContributionCzk: moneyField(body.monthlyContributionCzk),
    strategy: String(body.strategy ?? 'BALANCED_FUND').toUpperCase(),
    expectedReturnPct: moneyField(body.expectedReturnPct, 8),
    loanEnabled: body.loanEnabled === true,
    loanAmountCzk: body.loanAmountCzk != null ? moneyField(body.loanAmountCzk) : null,
    loanRatePct: body.loanRatePct != null ? moneyField(body.loanRatePct) : null,
    loanTermYears: body.loanTermYears != null ? Number(body.loanTermYears) : null,
    downPaymentPct: moneyField(body.downPaymentPct, 20),
    notes: body.notes != null ? String(body.notes) : null
  }
}

function goalUpdateData(body: Record<string, unknown>): Prisma.LifeGoalUpdateInput {
  const data: Prisma.LifeGoalUpdateInput = {}
  if (body.name != null) data.name = String(body.name).trim()
  if (body.category != null) data.category = String(body.category).toUpperCase()
  if (body.priority != null) data.priority = Number(body.priority)
  if (body.status != null) data.status = String(body.status).toUpperCase()
  if (body.icon !== undefined) data.icon = body.icon != null ? String(body.icon) : null
  if (body.targetAmountCzk != null) data.targetAmountCzk = moneyField(body.targetAmountCzk)
  if (body.targetCurrency != null) data.targetCurrency = String(body.targetCurrency)
  if (body.targetDate !== undefined) {
    data.targetDate = body.targetDate ? new Date(String(body.targetDate)) : null
  }
  if (body.currentAmountCzk != null) data.currentAmountCzk = moneyField(body.currentAmountCzk)
  if (body.linkedAccountIds != null) {
    data.linkedAccountIds = Array.isArray(body.linkedAccountIds) ? (body.linkedAccountIds as string[]) : []
  }
  if (body.monthlyContributionCzk != null) data.monthlyContributionCzk = moneyField(body.monthlyContributionCzk)
  if (body.strategy != null) data.strategy = String(body.strategy).toUpperCase()
  if (body.expectedReturnPct != null) data.expectedReturnPct = moneyField(body.expectedReturnPct)
  if (body.loanEnabled != null) data.loanEnabled = body.loanEnabled === true
  if (body.loanAmountCzk !== undefined) {
    data.loanAmountCzk = body.loanAmountCzk != null ? moneyField(body.loanAmountCzk) : null
  }
  if (body.loanRatePct !== undefined) {
    data.loanRatePct = body.loanRatePct != null ? moneyField(body.loanRatePct) : null
  }
  if (body.loanTermYears !== undefined) {
    data.loanTermYears = body.loanTermYears != null ? Number(body.loanTermYears) : null
  }
  if (body.downPaymentPct != null) data.downPaymentPct = moneyField(body.downPaymentPct)
  if (body.notes !== undefined) data.notes = body.notes != null ? String(body.notes) : null
  return data
}

export function registerGoalsRoutes(app: Application) {
  app.get('/api/goals', async (_req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goals = await prisma.lifeGoal.findMany({
        where: { status: { not: 'CANCELLED' } },
        orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }]
      })
      const accounts = await prisma.account.findMany({ where: { isActive: true } })
      const fxRaw = await getFXRates().catch(() => ({ ...FX_FALLBACK_RATES }))
      const fx = {
        EURCZK: num(fxRaw.EURCZK) || FX_FALLBACK_RATES.EURCZK,
        EURINR: num(fxRaw.EURINR) || FX_FALLBACK_RATES.EURINR
      }
      const balanceCtx = await buildGoalBalanceContext(prisma)

      const projections = goals.map((g) => {
        const current = computeGoalCurrentAmount(g, accounts, fx, balanceCtx)
        const projection = calculateGoalProjection(g, current, num(g.monthlyContributionCzk))
        return { ...projection, currentAmountCzk: current }
      })
      const goalsWithCurrent = goals.map((g) => {
        const current = computeGoalCurrentAmount(g, accounts, fx, balanceCtx)
        return goalWithComputedCurrent(g, current)
      })
      const realityChecks = goals.map((g) => {
        const current = computeGoalCurrentAmount(g, accounts, fx, balanceCtx)
        return checkGoalReality(g, current)
      })
      return res.json({ success: true, data: { goals: goalsWithCurrent, projections, realityChecks } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/goals', async (req: Request, res: Response) => {
    try {
      const b = req.body as Record<string, unknown>
      if (!b.name || !b.targetAmountCzk) {
        return res.status(400).json({ success: false, error: 'name and targetAmountCzk are required' })
      }
      const prisma = await getPrisma()
      const goal = await prisma.lifeGoal.create({ data: goalCreateData(b) })
      const current = await resolveGoalCurrentAmountCzk(goal)
      const projection = calculateGoalProjection(goal, current, num(goal.monthlyContributionCzk))
      return res.json({ success: true, data: { goal, projection } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(400).json({ success: false, error: m })
    }
  })

  app.put('/api/goals/:id', async (req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goal = await prisma.lifeGoal.update({
        where: { id: paramId(req) },
        data: goalUpdateData(req.body as Record<string, unknown>)
      })
      const current = await resolveGoalCurrentAmountCzk(goal)
      const projection = calculateGoalProjection(goal, current, num(goal.monthlyContributionCzk))
      return res.json({ success: true, data: { goal, projection } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(400).json({ success: false, error: m })
    }
  })

  app.patch('/api/goals/:id', async (req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goal = await prisma.lifeGoal.update({
        where: { id: paramId(req) },
        data: goalUpdateData(req.body as Record<string, unknown>)
      })
      const current = await resolveGoalCurrentAmountCzk(goal)
      const projection = calculateGoalProjection(goal, current, num(goal.monthlyContributionCzk))
      return res.json({ success: true, data: { goal, projection } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(400).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/monte-carlo', async (req: Request, res: Response) => {
    try {
      const bypass = req.query.refresh === '1' || req.query.refresh === 'true'
      const { computeMonteCarloForGoals } = await import(
        '../intelligence/simulation/monteCarloGoals'
      )
      const data = await computeMonteCarloForGoals(undefined, { bypassCache: bypass })
      return res.json({ success: true, data })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/:id/monte-carlo', async (req: Request, res: Response) => {
    try {
      const bypass = req.query.refresh === '1' || req.query.refresh === 'true'
      const { computeMonteCarloForGoals } = await import(
        '../intelligence/simulation/monteCarloGoals'
      )
      const data = await computeMonteCarloForGoals({ goalId: paramId(req) }, { bypassCache: bypass })
      const row = data.goals[0]
      if (!row) return res.status(404).json({ success: false, error: 'Goal not found or not active' })
      return res.json({
        success: true,
        data: {
          goal: row,
          stressTest: data.stressTest,
          computedAt: data.computedAt,
          note: data.note,
          computeMs: data.computeMs
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/wealth-snapshot', async (_req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const snapshot = await getWealthSnapshot(prisma)
      return res.json({ success: true, data: snapshot })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/scenarios', async (req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goals = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' } })
      const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } })
      const currentMonthly = num(profile?.monthlyNetIncomeCzk) * 0.2
      const altMonthly = req.query.altMonthly != null ? Number(req.query.altMonthly) : 109_500
      const altLabel = req.query.altLabel != null ? String(req.query.altLabel) : 'EUR salary'
      const balanceCtx = await buildGoalBalanceContext(prisma)
      const comparison = await calculateScenarios(
        goals,
        currentMonthly,
        altMonthly,
        altLabel,
        balanceCtx
      )
      return res.json({ success: true, data: comparison })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/allocation', async (_req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goals = await prisma.lifeGoal.findMany({
        where: { status: 'ACTIVE' },
        orderBy: { priority: 'asc' }
      })
      const my = new Date()
      const monthYear = `${my.getFullYear()}-${String(my.getMonth() + 1).padStart(2, '0')}`
      const plan = await buildMonthlyPlanPayload(monthYear)
      const allocation = await calculateGoalAllocation(plan.investableCzk, goals)
      const lib = await loadAllLibrary()
      const withIsin = allocation.allocations.map((a) => ({
        ...a,
        isin: resolveIsinForVehicle(a.recommendedVehicle, lib)
      }))
      return res.json({
        success: true,
        data: {
          investableCzk: plan.investableCzk,
          allocation: { ...allocation, allocations: withIsin }
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/insights', async (_req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goals = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' } })
      const projections = await Promise.all(
        goals.map(async (g) => {
          const current = await resolveGoalCurrentAmountCzk(g)
          return calculateGoalProjection(g, current, num(g.monthlyContributionCzk))
        })
      )
      const macroPulse = await getLatestMacroPulse().catch(() => null)
      const insights = await generateGoalInsights(goals, projections, macroPulse)
      return res.json({ success: true, data: { insights, projections } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/goals/refresh', async (_req: Request, res: Response) => {
    try {
      await refreshAllGoalProjections()
      const prisma = await getPrisma()
      const goals = await prisma.lifeGoal.findMany({
        where: { status: 'ACTIVE' },
        orderBy: { priority: 'asc' }
      })
      return res.json({ success: true, data: { refreshed: goals.length, goals } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.delete('/api/goals/:id', async (req: Request, res: Response) => {
    try {
      const prisma = await getPrisma()
      const goal = await prisma.lifeGoal.update({
        where: { id: paramId(req) },
        data: { status: 'CANCELLED' }
      })
      return res.json({ success: true, data: { goal } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(400).json({ success: false, error: m })
    }
  })

  app.get('/api/goals/:id/projection', async (req: Request, res: Response) => {
    try {
      const alt = req.query.altMonthly != null ? Number(req.query.altMonthly) : undefined
      const prisma = await getPrisma()
      const goal = await prisma.lifeGoal.findUnique({ where: { id: paramId(req) } })
      if (!goal) return res.status(404).json({ success: false, error: 'Goal not found' })
      const current = await resolveGoalCurrentAmountCzk(goal)
      const projection = calculateGoalProjection(
        goal,
        current,
        num(goal.monthlyContributionCzk),
        alt
      )
      return res.json({ success: true, data: { projection } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

}

import type { Application, Request, Response } from 'express'
import { getPrisma, realPrisma } from '../lib/prisma'
import { createReport, renderReportViewHtml } from '../lib/reportsService'
import { registerExcelImportRoutes } from './excelImportRoutes'
import { registerEmailIngestionRoutes } from './emailIngestionRoutes'
import { HEALTH_CHECK_COUNT, runHealthChecks } from '../lib/health'
import { currentMonthYear, generateMonthlyPlan, getPlanForMonth, toAscii } from '../lib/allocationPlanner'
import { computeAdherenceStats } from '../lib/adherence'
import { getMonthlyPlanOutcomes } from '../lib/planHistory'
import { countPendingInPlan, markAllPendingRowsDone } from '../lib/followThrough'
import { markPlanRowDone } from '../lib/planRowUpdate'
import { parsePlanAllocations } from '../lib/allocationPlanSchema'
import { readPlanAllocationsForMutation } from '../lib/planAllocationsRead'
import { replacePlanRows, type PlanRowClient } from '../lib/allocationPlanRows'
import { num } from '../lib/money'
import {
  runBacktest,
  backtestConfigFingerprint,
  type BacktestConfig,
  type BacktestStrategyKind
} from '../lib/backtest/engine'
import { Prisma } from '@prisma/client'
import { computePersonalBacktestRows } from '../lib/personalBacktest'
import { getPatternById, loadPatterns, searchPatterns } from '../lib/patterns/loader'

/** Request JSON uses `currentNav` / `avgNav`; DB columns are `currentNavInr` / `avgNavInr`. */
function indiaMfNavFromBody(b: Record<string, unknown>): {
  avgNavInr: number | null
  currentNavInr: number | null
} {
  const avgRaw = b.avgNavInr ?? b.avgNav
  const curRaw = b.currentNavInr ?? b.currentNav
  return {
    avgNavInr: avgRaw != null && avgRaw !== '' ? Number(avgRaw) : null,
    currentNavInr: curRaw != null && curRaw !== '' ? Number(curRaw) : null
  }
}

/** Add API-friendly NAV aliases alongside Prisma `*Inr` fields. */
function indiaMfWithApiNavFields<T extends { currentNavInr: unknown; avgNavInr: unknown }>(row: T) {
  return {
    ...row,
    currentNav: row.currentNavInr != null ? num(row.currentNavInr as never) : null,
    avgNav: row.avgNavInr != null ? num(row.avgNavInr as never) : null
  }
}

const defaultProfileCreate = () => ({
  id: 'default',
  fullName: 'User',
  dateOfBirth: new Date('1990-01-01'),
  homeCurrency: 'CZK',
  taxResidency: 'CZ',
  riskProfile: 'MODERATE' as const,
  monthlyNetIncomeCzk: 0,
  salaryDayOfMonth: 15,
  sipDayOfMonth: 14,
  emergencyFundTarget: 120_000,
  retirementAge: 50,
  retirementMonthlyExpense: 30_000
})

export function registerCfoRoutes(app: Application) {
  app.get('/api/setup-status', async (_req, res) => {
      let s = await realPrisma.settings.findFirst()
    if (!s) s = await realPrisma.settings.create({ data: {} })
    const complete = s.onboardingComplete === true
    return res.json({
      success: true,
      data: {
        showBanner: !complete,
        onboardingComplete: complete
      }
    })
  })

  app.post('/api/onboarding/complete', async (_req, res) => {
    let s = await realPrisma.settings.findFirst()
    if (!s) s = await realPrisma.settings.create({ data: {} })
    await realPrisma.settings.update({ where: { id: s.id }, data: { onboardingComplete: true } })
    return res.json({ success: true })
  })

  app.get('/api/health', async (_req: Request, res: Response) => {
    try {
      const h = await runHealthChecks()
      res.json({
        success: true,
        data: {
          ...h,
          expectedCheckCount: HEALTH_CHECK_COUNT,
          checkCount: h.checks.length
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Health check failed'
      res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/profile', async (_req, res) => {
      const prisma = await getPrisma()
    const p = await prisma.userProfile.findUnique({ where: { id: 'default' } })
    return res.json({ success: true, data: { profile: p } })
  })

  app.get('/api/profile/status', async (_req, res) => {
      const prisma = await getPrisma()
    const hasProfile = !!(await prisma.userProfile.findUnique({ where: { id: 'default' } }))
    const hasIncome = (await prisma.incomeEvent.count()) > 0
    return res.json({
      success: true,
      data: { hasProfile, hasIncome, needsOnboarding: !hasProfile || !hasIncome }
    })
  })

  app.post('/api/profile/onboarding-complete', async (req, res) => {
    try {
      const { runOnboardingCompleteFlow } = await import('../lib/onboardingRun')
      const { planId } = await runOnboardingCompleteFlow(req.body)
      return res.json({ success: true, data: { planId } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Onboarding failed'
      return res.status(400).json({ success: false, error: m })
    }
  })

  const putProfile = async (req: Request, res: Response) => {
    const prisma = await getPrisma()
    const b = req.body as Record<string, unknown>
    const defs = defaultProfileCreate()

    const fullName =
      b.fullName != null && String(b.fullName).trim() ? String(b.fullName) : defs.fullName
    const dateOfBirth = b.dateOfBirth ? new Date(String(b.dateOfBirth)) : defs.dateOfBirth
    const homeCurrency = String(b.homeCurrency || 'CZK')
    const taxResidency = String(b.taxResidency || 'CZ')
    const riskProfile = String(b.riskProfile || 'MODERATE')
    const monthlyNetIncomeCzk = b.monthlyNetIncomeCzk != null ? Number(b.monthlyNetIncomeCzk) : 0
    const salaryDayOfMonth = b.salaryDayOfMonth != null ? Number(b.salaryDayOfMonth) : 13
    const sipDayOfMonth = b.sipDayOfMonth != null ? Number(b.sipDayOfMonth) : 14
    const emergencyFundTarget = b.emergencyFundTarget != null ? Number(b.emergencyFundTarget) : 0
    const retirementAge = b.retirementAge != null ? Number(b.retirementAge) : 50
    const retirementMonthlyExpense =
      b.retirementMonthlyExpense != null ? Number(b.retirementMonthlyExpense) : 0

    const profileData = {
      fullName,
      dateOfBirth,
      homeCurrency,
      taxResidency,
      riskProfile,
      monthlyNetIncomeCzk,
      salaryDayOfMonth,
      sipDayOfMonth,
      emergencyFundTarget,
      retirementAge,
      retirementMonthlyExpense,
      ...(b.notes !== undefined ? { notes: b.notes != null ? String(b.notes) : null } : {})
    }

    const p = await prisma.userProfile.upsert({
      where: { id: 'default' },
      create: { id: 'default', ...profileData },
      update: profileData
    })
    return res.json({ success: true, data: { profile: p } })
  }
  app.put('/api/profile', putProfile)
  app.patch('/api/profile', putProfile)

  app.get('/api/income', async (_req, res) => {
      const events = await (await getPrisma()).incomeEvent.findMany({ orderBy: { date: 'desc' } })
    return res.json({ success: true, data: { events } })
  })

  app.post('/api/income', async (req, res) => {
    const b = req.body
    const amountCzk = Number(b.amountCzk)
    if (!Number.isFinite(amountCzk)) {
      return res.status(400).json({ success: false, error: 'Invalid amount' })
    }
    const row = await (await getPrisma()).incomeEvent.create({
      data: {
        date: new Date(b.date),
        source: String(b.source || 'OTHER'),
        amountLocal: Number(b.amountLocal ?? b.amountCzk),
        currency: String(b.currency || 'CZK'),
        amountCzk,
        recurring: Boolean(b.recurring),
        notes: b.notes ?? null
      }
    })
    return res.status(201).json({ success: true, data: { event: row } })
  })

  const putIncome = async (req: Request, res: Response) => {
    const b = req.body
    const d: any = { ...b }
    if (b.date) d.date = new Date(b.date)
    if (b.amountCzk != null) d.amountCzk = Number(b.amountCzk)
    if (b.amountLocal != null) d.amountLocal = Number(b.amountLocal)
    const u = await (await getPrisma()).incomeEvent.update({ where: { id: String(req.params.id) }, data: d })
    return res.json({ success: true, data: { event: u } })
  }
  app.put('/api/income/:id', putIncome)
  app.patch('/api/income/:id', putIncome)

  app.delete('/api/income/:id', async (req, res) => {
    await (await getPrisma()).incomeEvent.delete({ where: { id: req.params.id } })
    return res.json({ success: true })
  })

  app.get('/api/expenses', async (_req, res) => {
      const expenses = await (await getPrisma()).expenseCommitment.findMany({ orderBy: { createdAt: 'desc' } })
    return res.json({ success: true, data: { expenses } })
  })

  app.post('/api/expenses', async (req, res) => {
    const b = req.body
    const e = await (await getPrisma()).expenseCommitment.create({
      data: {
        category: String(b.category),
        description: String(b.description || ''),
        amountCzk: Number(b.amountCzk),
        frequency: String(b.frequency || 'MONTHLY'),
        dueDayOfMonth: b.dueDayOfMonth != null ? Number(b.dueDayOfMonth) : null,
        startDate: new Date(b.startDate),
        endDate: b.endDate ? new Date(b.endDate) : null,
        active: b.active !== false,
        notes: b.notes ?? null
      }
    })
    return res.status(201).json({ success: true, data: { expense: e } })
  })

  const putExpense = async (req: Request, res: Response) => {
    const b = req.body
    const d: any = { ...b }
    if (b.startDate) d.startDate = new Date(b.startDate)
    if (b.endDate) d.endDate = new Date(b.endDate)
    if (b.amountCzk != null) d.amountCzk = Number(b.amountCzk)
    const u = await (await getPrisma()).expenseCommitment.update({ where: { id: String(req.params.id) }, data: d })
    return res.json({ success: true, data: { expense: u } })
  }
  app.put('/api/expenses/:id', putExpense)
  app.patch('/api/expenses/:id', putExpense)

  app.delete('/api/expenses/:id', async (req, res) => {
    await (await getPrisma()).expenseCommitment.delete({ where: { id: req.params.id } })
    return res.json({ success: true })
  })

  app.get('/api/events', async (_req, res) => {
      const events = await (await getPrisma()).upcomingEvent.findMany({ orderBy: { eventDate: 'asc' } })
    return res.json({ success: true, data: { events } })
  })

  app.post('/api/events', async (req, res) => {
    const b = req.body
    const ev = await (await getPrisma()).upcomingEvent.create({
      data: {
        eventDate: new Date(b.eventDate),
        title: String(b.title),
        category: String(b.category || 'OTHER'),
        budgetCzk: Number(b.budgetCzk),
        reservedCzk: b.reservedCzk != null ? Number(b.reservedCzk) : 0,
        status: String(b.status || 'UPCOMING'),
        notes: b.notes ?? null
      }
    })
    return res.status(201).json({ success: true, data: { event: ev } })
  })

  const putEvent = async (req: Request, res: Response) => {
    const b = req.body
    const d: any = { ...b }
    if (b.eventDate) d.eventDate = new Date(b.eventDate)
    if (b.budgetCzk != null) d.budgetCzk = Number(b.budgetCzk)
    if (b.reservedCzk != null) d.reservedCzk = Number(b.reservedCzk)
    const u = await (await getPrisma()).upcomingEvent.update({ where: { id: String(req.params.id) }, data: d })
    return res.json({ success: true, data: { event: u } })
  }
  app.put('/api/events/:id', putEvent)
  app.patch('/api/events/:id', putEvent)

  app.delete('/api/events/:id', async (req, res) => {
    await (await getPrisma()).upcomingEvent.delete({ where: { id: req.params.id } })
    return res.json({ success: true })
  })

  app.get('/api/this-month', async (req, res) => {
      const monthYear = (req.query.monthYear as string) || currentMonthYear()
    const prisma = await getPrisma()
    const [profile, income, expenses, events, plan, autoConfig] = await Promise.all([
      prisma.userProfile.findUnique({ where: { id: 'default' } }),
      prisma.incomeEvent.findMany({ orderBy: { date: 'desc' } }),
      prisma.expenseCommitment.findMany(),
      prisma.upcomingEvent.findMany(),
      getPlanForMonth(monthYear),
      import('../lib/applyRecommendedConfig').then((m) => m.maybeAutoApplyRecommendedConfig(prisma))
    ])
    void autoConfig
    const trust =
      plan != null
        ? {
            trustScore: plan.trustScore,
            overallRationale: plan.overallRationale,
            overallConfidence: plan.overallConfidence,
            confidenceReason: plan.confidenceReason,
            planWarnings: plan.planWarnings ?? [],
            macroSummary: plan.macroSummary
          }
        : null

    let commandBundle: Awaited<
      ReturnType<typeof import('../lib/monthlyCommand').buildMonthlyCommandBundle>
    > | null = null
    try {
      const { buildMonthlyCommandBundle } = await import('../lib/monthlyCommand')
      commandBundle = await buildMonthlyCommandBundle(monthYear, plan, profile)
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn(
        '[this-month] monthly command bundle:',
        e instanceof Error ? e.message : String(e)
      )
    }

    return res.json({
      success: true,
      data: {
        monthYear,
        profile,
        income,
        expenses,
        events,
        plan,
        trust,
        salaryPlan: plan,
        monthlyContext: commandBundle?.monthlyContext ?? null,
        deploymentContext: commandBundle?.deploymentContext ?? null,
        deploymentPlan: commandBundle?.deploymentPlan ?? null,
        deploymentUnavailable: commandBundle?.deploymentUnavailable ?? false,
        deploymentError: commandBundle?.deploymentError,
        indiaContext: commandBundle?.indiaContext ?? null,
        indiaRecommendation: commandBundle?.indiaContext?.pieRecommendation ?? null,
        portfolioXRay: commandBundle?.portfolioXRay ?? null,
        combinedImpact: commandBundle?.combinedImpact ?? null,
        inactionAnalysis: commandBundle?.inactionAnalysis ?? null,
        pensionContext: commandBundle?.pensionContext ?? null,
        realityChecks: commandBundle?.realityChecks ?? [],
        executionSummary: commandBundle?.executionSummary ?? null,
        configAutoApplied: autoConfig?.applied ? autoConfig : null,
        systemHealth: commandBundle?.systemHealth ?? null,
        dcaStatus: commandBundle?.dcaStatus ?? null
      }
    })
  })

  app.patch('/api/this-month/plan/:planId/deployment-exec', async (req, res) => {
    const planId = req.params.planId
    const body = req.body as {
      localId?: string
      action?: string
      executedAmountCzk?: number
      skipReason?: string
    }
    const localId = String(body.localId || '').trim()
    const action = String(body.action || '').toUpperCase()
    if (!localId || !['DONE', 'SKIPPED'].includes(action)) {
      return res.status(400).json({ success: false, error: 'localId and action (DONE|SKIPPED) required' })
    }
    try {
      const prisma = await getPrisma()
      const plan = await prisma.allocationPlan.findUnique({ where: { id: planId } })
      if (!plan) return res.status(404).json({ success: false, error: 'Plan not found' })
      const prev =
        plan.userOverride && typeof plan.userOverride === 'object' && !Array.isArray(plan.userOverride)
          ? (plan.userOverride as Record<string, unknown>)
          : {}
      const execs = { ...((prev.deploymentExecutions as object) || {}) } as Record<string, unknown>
      if (action === 'DONE') {
        execs[localId] = {
          status: 'DONE',
          executedAt: new Date().toISOString(),
          executedAmountCzk: Number(body.executedAmountCzk) || 0
        }
      } else {
        const reason = String(body.skipReason || 'User skipped').trim()
        execs[localId] = { status: 'SKIPPED', skipReason: reason, executedAt: new Date().toISOString() }
      }
      const updated = await prisma.allocationPlan.update({
        where: { id: planId },
        data: { userOverride: { ...prev, deploymentExecutions: execs } as object }
      })
      return res.json({ success: true, data: { plan: updated } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Update failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/this-month/trust-breakdown', async (req, res) => {
      const monthYear = (req.query.monthYear as string) || currentMonthYear()
    try {
      const plan = await getPlanForMonth(monthYear)
      if (!plan) {
        return res.status(404).json({ success: false, error: 'No plan for this month' })
      }
      const { getTrustBreakdownForPlan } = await import('../intelligence/recommendations/trustLayer')
      const breakdown = await getTrustBreakdownForPlan(plan)
      return res.json({ success: true, data: breakdown })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Trust breakdown failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/this-month/adherence', async (req, res) => {
      const months = Math.min(24, Math.max(1, parseInt(String(req.query.months || '6'), 10) || 6))
    try {
      const data = await computeAdherenceStats(months)
      return res.json({ success: true, data })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Adherence failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/this-month/feedback', async (req, res) => {
    const rating = String(req.body?.rating || '')
    const allowed = ['VERY_ACCURATE', 'MOSTLY_ACCURATE', 'MIXED', 'INACCURATE']
    if (!allowed.includes(rating)) {
      return res.status(400).json({ success: false, error: 'Invalid rating' })
    }
    try {
      const prisma = await getPrisma()
      const plan = await prisma.allocationPlan.findFirst({ orderBy: { generatedAt: 'desc' } })
      if (!plan) return res.status(404).json({ success: false, error: 'No plan found' })
      const prev =
        plan.userOverride && typeof plan.userOverride === 'object' && !Array.isArray(plan.userOverride)
          ? (plan.userOverride as Record<string, unknown>)
          : {}
      await prisma.allocationPlan.update({
        where: { id: plan.id },
        data: {
          userOverride: {
            ...prev,
            recommendationFeedback: rating,
            feedbackAt: new Date().toISOString()
          }
        }
      })
      return res.json({ success: true, data: { planId: plan.id, rating } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Feedback save failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/this-month/history', async (req, res) => {
      const months = Math.min(24, Math.max(1, parseInt(String(req.query.months || '12'), 10) || 12))
    try {
      const outcomes = await getMonthlyPlanOutcomes(months)
      return res.json({ success: true, data: { months, outcomes } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'History failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.delete('/api/this-month/plan/:id', async (req, res) => {
    try {
      const p = await (await getPrisma()).allocationPlan.findUnique({ where: { id: req.params.id } })
      if (!p) return res.status(404).json({ success: false, error: 'Not found' })
      if (p.status === 'EXECUTED') {
        return res.status(403).json({ success: false, error: 'Cannot delete a plan in EXECUTED status' })
      }
      if (p.status !== 'PROPOSED') {
        return res.status(403).json({ success: false, error: 'Only PROPOSED plans can be deleted' })
      }
      await (await getPrisma()).allocationPlan.delete({ where: { id: p.id } })
      return res.json({ success: true })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Delete failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.patch('/api/this-month/plan/:planId/row/:rowIndex', async (req, res) => {
    const planId = req.params.planId
    const rowIndex = parseInt(req.params.rowIndex, 10)
    if (!isFinite(rowIndex) || rowIndex < 0) {
      return res.status(400).json({ success: false, error: 'Invalid row index' })
    }
    const body = req.body as {
      action?: string
      executedAmountCzk?: number
      executedAt?: string
      skipReason?: string
      navAtExecution?: number
    }
    const action = String(body.action || '').toUpperCase()
    if (!['DONE', 'SKIPPED', 'PENDING'].includes(action)) {
      return res.status(400).json({ success: false, error: 'action must be DONE, SKIPPED, or PENDING' })
    }
    try {
      const plan = await (await getPrisma()).allocationPlan.findUnique({ where: { id: planId } })
      if (!plan) return res.status(404).json({ success: false, error: 'Plan not found' })
      const parsed = await readPlanAllocationsForMutation(plan)
      if (rowIndex >= parsed.length) {
        return res.status(400).json({ success: false, error: 'Invalid row' })
      }
      const all = plan.allocations as unknown
      if (!Array.isArray(all)) {
        return res.status(400).json({ success: false, error: 'Invalid row' })
      }
      const next = all.map((x) => (typeof x === 'object' && x !== null ? { ...(x as object) } : x)) as Record<
        string,
        unknown
      >[]

      const baseRow = { ...(next[rowIndex] as Record<string, unknown>) }

      if (action === 'DONE') {
        await markPlanRowDone(planId, rowIndex, {
          executedAmountCzk: body.executedAmountCzk != null ? Number(body.executedAmountCzk) : undefined,
          executedAt: body.executedAt,
          navAtExecution: body.navAtExecution != null ? Number(body.navAtExecution) : undefined,
          source: 'DASHBOARD'
        })
        const updatedDone = await (await getPrisma()).allocationPlan.findUnique({ where: { id: planId } })
        return res.json({ success: true, data: { plan: updatedDone } })
      } else if (action === 'SKIPPED') {
        const reason = String(body.skipReason || '').trim()
        if (!reason) return res.status(400).json({ success: false, error: 'skipReason required' })
        const amt = Number((baseRow.amountCzk as number) || 0)
        next[rowIndex] = {
          ...baseRow,
          executionStatus: 'SKIPPED',
          skipReason: reason,
          executedAt: null,
          executedAmountCzk: null
        }
        const r = next[rowIndex] as Record<string, unknown>
        const rowType = String(r.type || 'BUY').toUpperCase()
        const destLabel =
          rowType === 'SELL' ? String(r.source || 'position') : String(r.destination || 'destination')
        const skipLine =
          rowType === 'SELL'
            ? `Skipped sell ${amt} CZK from ${destLabel}: ${reason}`
            : `Skipped ${amt} CZK to ${destLabel}: ${reason}`
        const prisma = await getPrisma()
        await prisma.$transaction(async (tx) => {
          await tx.advisorJournal.create({
            data: {
              category: 'MISSED',
              content: skipLine,
              relatedIsin: r.isin != null ? String(r.isin) : null,
              impactCzk: null,
              metadata: { planId, rowIndex, action: 'SKIPPED' } as object
            }
          })
          await tx.allocationPlan.update({
            where: { id: planId },
            data: { allocations: next as object }
          })
          await replacePlanRows(tx as unknown as PlanRowClient, planId, parsePlanAllocations(next))
        }, { timeout: 30000, maxWait: 35000 })
        const updated = await prisma.allocationPlan.findUnique({ where: { id: planId } })
        return res.json({ success: true, data: { plan: updated } })
      }
      next[rowIndex] = {
        ...baseRow,
        executionStatus: 'PENDING',
        executedAt: null,
        executedAmountCzk: null,
        skipReason: null
      }
      const prisma2 = await getPrisma()
      await prisma2.$transaction(async (tx) => {
        await tx.allocationPlan.update({
          where: { id: planId },
          data: { allocations: next as object }
        })
        await replacePlanRows(tx as unknown as PlanRowClient, planId, parsePlanAllocations(next))
      }, { timeout: 30000, maxWait: 35000 })
      const updatedPlan = await prisma2.allocationPlan.findUnique({ where: { id: planId } })
      return res.json({ success: true, data: { plan: updatedPlan } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Update failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/this-month/plan/:planId/mark-all-done', async (req, res) => {
    const planId = String(req.params.planId || '')
    const body = req.body as { executedAt?: string }
    try {
      const existing = await (await getPrisma()).allocationPlan.findUnique({ where: { id: planId } })
      if (!existing) return res.status(404).json({ success: false, error: 'Plan not found' })
      const parsedRows = await readPlanAllocationsForMutation(existing)
      const n = countPendingInPlan(parsedRows as unknown)
      if (n === 0) {
        return res
          .status(400)
          .json({ success: false, error: 'NO_PENDING_ROWS', message: 'All rows are already done or skipped.' })
      }
      const plan = await markAllPendingRowsDone(planId, { executedAt: body.executedAt })
      return res.json({ success: true, data: { plan, markedCount: n } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Mark all failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/this-month/generate-now', async (req, res) => {
      const my = String((req.body as { monthYear?: string })?.monthYear || currentMonthYear())
    try {
      const existing = await (await getPrisma()).allocationPlan.findFirst({
        where: { monthYear: my, status: { in: ['PROPOSED', 'CONFIRMED'] } },
        orderBy: { generatedAt: 'desc' }
      })
      if (existing) {
        const staleCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000)
        const staleAutoCron =
          existing.status === 'PROPOSED' &&
          existing.planSource === 'AUTO_CRON' &&
          existing.generatedAt < staleCutoff
        if (staleAutoCron) {
          await (await getPrisma()).allocationPlan.delete({ where: { id: existing.id } })
        } else {
          return res.status(409).json({
            success: false,
            error: 'PLAN_ALREADY_EXISTS',
            message: `A plan for ${my} already exists${existing.status ? ` (${existing.status})` : ''}. Open it on /this-month, or delete a PROPOSED plan to run a new generate.`,
            existingPlanId: existing.id,
            planStatus: existing.status,
            generatedAt: existing.generatedAt.toISOString(),
            canDelete: existing.status === 'PROPOSED',
            hint: 'Delete a PROPOSED plan from this page, then use Generate again.',
            monthYear: my
          })
        }
      }
      const plan = await generateMonthlyPlan(my, 'MANUAL')
      return res.status(201).json({ success: true, data: { plan } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Plan failed'
      return res.status(400).json({ success: false, error: m })
    }
  })

  app.get('/api/sip-executions', async (req, res) => {
      const planId = req.query.planId as string | undefined
    const executions = await (await getPrisma()).sipExecution.findMany({
      where: planId ? { planId } : undefined,
      orderBy: { scheduledDate: 'desc' },
      take: 50
    })
    return res.json({ success: true, data: { executions } })
  })

  app.post('/api/sip-executions', async (req, res) => {
    const b = req.body
    const r = await (await getPrisma()).sipExecution.create({
      data: {
        planId: b.planId || null,
        scheduledDate: new Date(b.scheduledDate),
        executedDate: b.executedDate ? new Date(b.executedDate) : null,
        isin: String(b.isin),
        fundName: String(b.fundName),
        amountCzk: Number(b.amountCzk),
        amountLocal: b.amountLocal != null ? Number(b.amountLocal) : null,
        currency: String(b.currency || 'CZK'),
        navAtExecution: b.navAtExecution != null ? Number(b.navAtExecution) : null,
        unitsAcquired: b.unitsAcquired != null ? Number(b.unitsAcquired) : null,
        status: String(b.status || 'PENDING'),
        confirmationMethod: b.confirmationMethod ?? null,
        notes: b.notes ?? null
      }
    })
    return res.status(201).json({ success: true, data: { execution: r } })
  })

  app.get('/api/advisor-journal', async (_req, res) => {
      const entries = await (await getPrisma()).advisorJournal.findMany({ orderBy: { date: 'desc' }, take: 30 })
    return res.json({ success: true, data: { entries } })
  })

  app.post('/api/advisor-journal', async (req, res) => {
    const b = req.body
    const e = await (await getPrisma()).advisorJournal.create({
      data: {
        category: String(b.category || 'NOTE'),
        content: String(b.content),
        relatedIsin: b.relatedIsin ?? null,
        impactCzk: b.impactCzk != null ? Number(b.impactCzk) : null,
        metadata: b.metadata ?? undefined
      }
    })
    return res.status(201).json({ success: true, data: { entry: e } })
  })

  app.get('/api/reports', async (_req, res) => {
    try {
      const list = await (await getPrisma()).generatedReport.findMany({ orderBy: { createdAt: 'desc' }, take: 30 })
      return res.json({ success: true, data: { reports: list } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'error'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/reports/generate', async (req, res) => {
      try {
      const b = req.body as {
        type?: string
        monthYear?: string
        audience?: string
        period?: { start?: string; end?: string }
      }
      const aud = b?.audience === 'CLIENT' ? 'CLIENT' : 'INTERNAL'
      const t = String(b?.type || 'CFO_10').toUpperCase()
      if (t === 'MONTHLY' || t === 'QUARTERLY' || t === 'TAX_YEAR') {
        const { generateSmartReport } = await import('../lib/reports/generator')
        const crypto = await import('crypto')
        const prisma = await getPrisma()
        const period =
          b.period?.start && b.period?.end
            ? { start: new Date(b.period.start), end: new Date(b.period.end) }
            : undefined
        const { html, metadata } = await generateSmartReport(t as 'MONTHLY' | 'QUARTERLY' | 'TAX_YEAR', period)
        const meta = metadata as { title?: string; period?: { start: string; end: string } }
        const token = crypto.randomBytes(24).toString('hex')
        const periodLabel =
          meta.period?.start && meta.period?.end
            ? `${meta.period.start.slice(0, 10)} → ${meta.period.end.slice(0, 10)}`
            : new Date().toISOString().slice(0, 10)
        const row = await prisma.generatedReport.create({
          data: {
            type: t,
            periodLabel,
            monthYear: b.monthYear ?? null,
            dataSnapshot: { ...metadata, smart: true } as object,
            token,
            audience: aud,
            title: meta.title ?? t,
            htmlContent: html
          }
        })
        return res.json({
          success: true,
          data: {
            reportId: row.id,
            html,
            metadata,
            viewUrl: `/reports/view/${row.id}?token=${token}`,
            audience: aud
          }
        })
      }
      const { id, viewUrl } = await createReport(b?.type || 'CFO_10', b?.monthYear, aud)
      return res.json({ success: true, data: { id, viewUrl, audience: aud } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Report failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/reports/:id', async (req, res) => {
      try {
      const row = await (await getPrisma()).generatedReport.findUnique({
        where: { id: String(req.params.id) }
      })
      if (!row) return res.status(404).json({ success: false, error: 'Not found' })
      const { token: _omit, ...safe } = row
      return res.json({ success: true, data: safe })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'error'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/reports/:id/html', async (req, res) => {
    try {
      const token = String((req.query as { token?: string }).token || '')
      const row = await (await getPrisma()).generatedReport.findUnique({
        where: { id: String(req.params.id) }
      })
      if (!row || row.token !== token) return res.status(404).type('text').send('Not found')
      const html =
        row.htmlContent && String(row.htmlContent).trim().length > 0
          ? String(row.htmlContent)
          : renderReportViewHtml(row)
      return res.type('html').send(html)
    } catch {
      return res.status(500).type('text').send('Error')
    }
  })

  app.get('/reports/view/:id', async (req, res) => {
    const token = String((req.query as { token?: string }).token || '')
    try {
      const r = await (await getPrisma()).generatedReport.findUnique({ where: { id: String(req.params.id) } })
      if (!r || r.token !== token) {
        return res.status(404).type('html').send('<!doctype html><html><body>Not found</body></html>')
      }
      return res.type('html').send(renderReportViewHtml(r))
    } catch {
      return res.status(500).type('text').send('Error')
    }
  })

  app.post('/api/holdings/refresh-nav', async (req, res) => {
      const holdingId = (req.body as { holdingId?: string } | undefined)?.holdingId
    const { runCronJob } = await import('../lib/cronWrapper')
    const result = await runCronJob('nav-refresh-czech-manual', async () => {
      const { refreshAllCzechNavs } = await import('../lib/nav/refreshAll')
      return refreshAllCzechNavs(holdingId)
    })
    if (result == null) {
      return res.status(500).json({ success: false, error: 'NAV refresh failed' })
    }
    return res.json({ success: true, data: result })
  })

  app.post('/api/library/refresh-scores', async (_req, res) => {
      const { refreshAllLibraryScores } = await import('../lib/instrumentLibrary')
    const r = await refreshAllLibraryScores()
    return res.json({ success: true, data: r })
  })

  const patchNreFdIntelligenceRate = async (req: Request, res: Response) => {
      const b = req.body as { value?: number }
    if (b.value == null || Number.isNaN(Number(b.value))) {
      return res.status(400).json({ success: false, error: 'value required' })
    }
    const existing = await (await getPrisma()).indiaIntelligence.findFirst({
      where: { id: String(req.params.id), dataType: 'NRE_FD_RATE' }
    })
    if (!existing) return res.status(404).json({ success: false, error: 'Not found' })
    const updated = await (await getPrisma()).indiaIntelligence.update({
      where: { id: String(req.params.id) },
      data: {
        value: Number(b.value),
        validFrom: new Date(),
        validUntil: new Date(Date.now() + 30 * 86400000)
      }
    })
    return res.json({ success: true, data: { rate: updated } })
  }
  app.patch('/api/india/fd-rate/:id', patchNreFdIntelligenceRate)
  app.patch('/api/india/nre-fd-rate/:id', patchNreFdIntelligenceRate)

  app.get('/api/india/mf', async (_req, res) => {
      try {
      const { getFXRates } = await import('../lib/fetchers')
      const { indiaMfTaxBadge } = await import('../lib/indiaTax')
      const fx = await getFXRates()
      const czkPerInr = fx.EURINR > 0 ? fx.EURCZK / fx.EURINR : 0
      const rows = await (await getPrisma()).indiaMutualFund.findMany({ orderBy: { createdAt: 'desc' } })
      const funds = rows.map((r) => {
        const nav =
          r.currentNavInr != null && num(r.currentNavInr) > 0
            ? num(r.currentNavInr)
            : num(r.avgNavInr || 0)
        const valueInr = num(r.units || 0) * nav
        const valueCzk = valueInr * czkPerInr
        const b = indiaMfTaxBadge({ category: r.category, purchaseDate: r.purchaseDate })
        return {
          ...indiaMfWithApiNavFields(r),
          valueInr,
          valueCzk,
          taxLabel: b.label,
          taxTone: b.tone
        }
      })
      return res.json({ success: true, data: { funds, czkPerInr, fx } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'MF list failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/india/mf', async (req, res) => {
    const b = req.body as Record<string, unknown>
    const nav = indiaMfNavFromBody(b)
    const row = await (await getPrisma()).indiaMutualFund.create({
      data: {
        schemeName: String(b.schemeName),
        amfiCode: String(b.amfiCode),
        isin: b.isin != null ? String(b.isin) : null,
        amc: b.amc != null ? String(b.amc) : null,
        category: String(b.category || 'EQUITY'),
        units: Number(b.units) || 0,
        avgNavInr: nav.avgNavInr,
        currentNavInr: nav.currentNavInr,
        purchaseDate: new Date(String(b.purchaseDate)),
        folioNumber: b.folioNumber != null ? String(b.folioNumber) : null,
        sipActive: Boolean(b.sipActive),
        sipAmountInr: b.sipAmountInr != null ? Number(b.sipAmountInr) : null,
        notes: b.notes != null ? String(b.notes) : null
      }
    })
    return res.status(201).json({ success: true, data: { fund: indiaMfWithApiNavFields(row) } })
  })

  app.patch('/api/india/mf/:id', async (req, res) => {
    const b = req.body as Record<string, unknown>
    const patch: Record<string, unknown> = {}
    if (b.schemeName !== undefined) patch.schemeName = String(b.schemeName)
    if (b.units !== undefined) patch.units = Number(b.units)
    if (b.avgNav !== undefined || b.avgNavInr !== undefined) {
      const v = b.avgNav !== undefined ? b.avgNav : b.avgNavInr
      patch.avgNavInr = v != null && v !== '' ? Number(v) : null
    }
    if (b.currentNav !== undefined || b.currentNavInr !== undefined) {
      const v = b.currentNav !== undefined ? b.currentNav : b.currentNavInr
      patch.currentNavInr = v != null && v !== '' ? Number(v) : null
    }
    if (b.sipActive !== undefined) patch.sipActive = Boolean(b.sipActive)
    if (b.isin !== undefined) patch.isin = b.isin ? String(b.isin) : null
    const row = await (await getPrisma()).indiaMutualFund.update({
      where: { id: String(req.params.id) },
      data: patch as never
    })
    return res.json({ success: true, data: { fund: indiaMfWithApiNavFields(row) } })
  })

  app.delete('/api/india/mf/:id', async (req, res) => {
    await (await getPrisma()).indiaMutualFund.delete({ where: { id: String(req.params.id) } })
    return res.json({ success: true })
  })

  app.get('/api/india/fd', async (_req, res) => {
      const fds = await (await getPrisma()).indiaFixedDeposit.findMany({ orderBy: { maturityDate: 'asc' } })
    return res.json({ success: true, data: { fds } })
  })

  app.post('/api/india/fd', async (req, res) => {
    const b = req.body as Record<string, unknown>
    const row = await (await getPrisma()).indiaFixedDeposit.create({
      data: {
        bank: String(b.bank),
        accountType: String(b.accountType || 'NRE'),
        principalInr: Number(b.principalInr) || 0,
        interestRatePct: Number(b.interestRatePct) || 0,
        startDate: new Date(String(b.startDate)),
        maturityDate: new Date(String(b.maturityDate)),
        interestType: String(b.interestType || 'CUMULATIVE'),
        tdsApplicable: Boolean(b.tdsApplicable),
        autoRenew: Boolean(b.autoRenew)
      }
    })
    return res.status(201).json({ success: true, data: { fd: row } })
  })

  app.patch('/api/india/fd/:id', async (req, res) => {
    const b = req.body as Record<string, unknown>
    const d: any = { ...b }
    if (b.startDate) d.startDate = new Date(String(b.startDate))
    if (b.maturityDate) d.maturityDate = new Date(String(b.maturityDate))
    if (b.principalInr != null) d.principalInr = Number(b.principalInr)
    if (b.interestRatePct != null) d.interestRatePct = Number(b.interestRatePct)
    const row = await (await getPrisma()).indiaFixedDeposit.update({ where: { id: String(req.params.id) }, data: d })
    return res.json({ success: true, data: { fd: row } })
  })

  app.delete('/api/india/fd/:id', async (req, res) => {
    await (await getPrisma()).indiaFixedDeposit.delete({ where: { id: String(req.params.id) } })
    return res.json({ success: true })
  })

  app.post('/api/india/rates/refresh', async (_req, res) => {
    try {
      const { fetchRBIRate } = await import('../lib/indiaIntelligence')
      await fetchRBIRate(await getPrisma())
      return res.json({ success: true, data: { refreshed: true } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'RBI refresh failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/india/nre-rates/refresh', async (_req, res) => {
    try {
      const { refreshNREFDRates } = await import('../lib/indiaIntelligence')
      const data = await refreshNREFDRates(await getPrisma())
      return res.json({ success: true, data })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'NRE FD refresh failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/india/refresh-nav', async (_req, res) => {
    const prisma = await getPrisma()
    const funds = await prisma.indiaMutualFund.findMany()
    const now = new Date()
    let updated = 0
    for (const f of funds) {
      if (!f.isin) continue
      const nav = await prisma.navHistory.findFirst({
        where: { isin: f.isin },
        orderBy: { date: 'desc' }
      })
      if (nav) {
        await prisma.indiaMutualFund.update({
          where: { id: f.id },
          data: { currentNavInr: nav.nav, lastNavUpdate: now }
        })
        updated += 1
      }
    }
    return res.json({ success: true, data: { updated } })
  })

  app.get('/api/india/amfi/status', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const [lastIngest, navRowsAmfi] = await Promise.all([
        prisma.systemHealth.findFirst({
          where: { checkName: 'AMFI_NAV_INGEST' },
          orderBy: { checkedAt: 'desc' }
        }),
        prisma.navHistory.count({ where: { source: 'AMFI_NAVAll' } })
      ])
      return res.json({ success: true, data: { lastIngest, navRowsAmfi } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'AMFI status failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/india/amfi/ingest', async (_req, res) => {
    try {
      const { ingestAmfiNavAll } = await import('../lib/amfiIngest')
      const r = await ingestAmfiNavAll()
      if (!r.ok) {
        return res.status(502).json({ success: false, error: r.error || 'Ingest failed', data: r })
      }
      return res.json({ success: true, data: r })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Ingest error'
      return res.status(502).json({ success: false, error: m })
    }
  })

  app.post('/api/outcomes/evaluate', async (_req, res) => {
    try {
      const { evaluatePendingOutcomes } = await import('../lib/outcomeEvaluation')
      const r = await evaluatePendingOutcomes()
      return res.json({ success: true, data: r })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Evaluate failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/alerts/:id/dismiss', async (req, res) => {
    try {
      const prisma = await getPrisma()
      const id = String(req.params.id)
      const updated = await prisma.alertLog.update({
        where: { id },
        data: { status: 'DISMISSED', dismissedAt: new Date() }
      })
      return res.json({ success: true, data: { alert: updated } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Dismiss failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/alerts/evaluate', async (_req, res) => {
    try {
      const { evaluateAlertTriggersOnly } = await import('../lib/triggers')
      const r = await evaluateAlertTriggersOnly()
      return res.json({ success: true, data: r })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Evaluate failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/ai/recent-errors', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const rows = await prisma.systemHealth.findMany({
        where: { checkName: 'AI_CALL_FAILURE' },
        orderBy: { checkedAt: 'desc' },
        take: 20
      })
      return res.json({ success: true, data: { errors: rows } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/cron/recent', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const rows = await prisma.cronExecution.findMany({
        orderBy: { startedAt: 'desc' },
        take: 50
      })
      return res.json({ success: true, data: { executions: rows } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/outcomes/summary', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const all = await prisma.recommendationOutcomeV7.findMany()
      const totalRecommendations = all.length
      const evaluated = all.filter((o) => o.evaluatedAt != null)
      const executed90d = evaluated.length
      const gains90 = evaluated
        .map((o) => (o.actualReturn30d != null ? Number(o.actualReturn30d) : null))
        .filter((x): x is number => x != null && Number.isFinite(x))
      const averageGain90d =
        gains90.length > 0 ? gains90.reduce((a, b) => a + b, 0) / gains90.length : null
      const scoreDistribution: Record<string, number> = { '100': 0, '75': 0, '50': 0, '25': 0, '0': 0 }
      for (const o of evaluated) {
        if (o.outcomeScore == null) continue
        const k = String(o.outcomeScore)
        scoreDistribution[k] = (scoreDistribution[k] ?? 0) + 1
      }

      const planRows = await prisma.allocationPlanRow.findMany({
        where: { type: { in: ['BUY', 'SELL'] } }
      })
      const followedRows = planRows.filter((r) => r.executionStatus === 'DONE')
      const skippedRows = planRows.filter((r) => r.executionStatus === 'SKIPPED')
      const followedPct =
        planRows.length > 0 ? Math.round((followedRows.length / planRows.length) * 100) : null
      const pendingAll = all.filter((o) => o.evaluatedAt == null)
      let earliestFirstEvalIso: string | null = null
      for (const o of pendingAll) {
        const d = new Date(o.createdAt)
        d.setDate(d.getDate() + 30)
        if (!earliestFirstEvalIso || d.getTime() < new Date(earliestFirstEvalIso).getTime()) {
          earliestFirstEvalIso = d.toISOString()
        }
      }
      const gainsFollowed = evaluated
        .map((o) => (o.actualReturn30d != null ? Number(o.actualReturn30d) : null))
        .filter((x): x is number => x != null && Number.isFinite(x))
      const avgGainFollowed90d =
        gainsFollowed.length > 0 ? gainsFollowed.reduce((a, b) => a + b, 0) / gainsFollowed.length : null
      const avgGainSkipped90d = null

      return res.json({
        success: true,
        data: {
          totalRecommendations,
          executed90d,
          averageGain90d,
          scoreDistribution,
          followedPct,
          avgGainFollowed90d,
          avgGainSkipped90d,
          followedCount: followedRows.length,
          skippedCount: skippedRows.length,
          pendingCount: pendingAll.length,
          earliestFirstEvaluationIso: earliestFirstEvalIso,
          pendingBlurb:
            pendingAll.length > 0
              ? `No outcomes resolved yet for ${pendingAll.length} open recommendation(s). Earliest 30-day evaluation window ends around ${earliestFirstEvalIso?.slice(0, 10) ?? '—'}.`
              : null
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Summary failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/outcomes/recent', async (req, res) => {
    try {
      const prisma = await getPrisma()
      const limit = Math.min(Number(req.query.limit) || 20, 100)
      const outcomes = await prisma.recommendationOutcomeV7.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit
      })
      return res.json({ success: true, data: outcomes })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/outcomes/prior-month-summary', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const now = new Date()
      const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const monthYear = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`
      const lastDayPrev = new Date(now.getFullYear(), now.getMonth(), 0)
      const daysSinceEndPrev = (now.getTime() - lastDayPrev.getTime()) / 86_400_000
      if (daysSinceEndPrev < 30) {
        return res.json({ success: true, data: { show: false, monthYear } })
      }

      const plan = await prisma.allocationPlan.findFirst({
        where: { monthYear },
        orderBy: { generatedAt: 'desc' }
      })
      if (!plan) {
        return res.json({ success: true, data: { show: false, monthYear } })
      }

      const outcomes = await prisma.recommendationOutcomeV7.findMany({ where: { planId: plan.id } })
      const planRows = await prisma.allocationPlanRow.findMany({
        where: { planId: plan.id, type: { in: ['BUY', 'SELL'] } }
      })
      const done = planRows.filter((r) => r.executionStatus === 'DONE').length
      const followedPct =
        planRows.length > 0 ? Math.round((done / planRows.length) * 100) : null

      const withGain = outcomes.filter((o) => o.actualReturn30d != null && o.evaluatedAt != null)
      let best: { fundName: string; gainPct: number } | null = null
      let worst: { fundName: string; gainPct: number } | null = null
      for (const o of withGain) {
        const g = Number(o.actualReturn30d)
        if (!best || g > best.gainPct) best = { fundName: o.fundName, gainPct: g }
        if (!worst || g < worst.gainPct) worst = { fundName: o.fundName, gainPct: g }
      }

      return res.json({
        success: true,
        data: {
          show: true,
          monthYear,
          planId: plan.id,
          followedPct,
          best,
          worst,
          evaluatedCount: outcomes.filter((o) => o.evaluatedAt != null).length
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Summary failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/lessons/recent', async (req, res) => {
      try {
      const limit = Math.min(Number(req.query.limit) || 20, 100)
      const rows = await realPrisma.backtestLesson.findMany({
        orderBy: { extractedAt: 'desc' },
        take: limit
      })
      return res.json({ success: true, data: rows })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/lessons/by-isin/:isin', async (req, res) => {
      try {
      const isin = String(req.params.isin || '').trim()
      if (!isin) return res.status(400).json({ success: false, error: 'isin required' })
      const rows = await realPrisma.backtestLesson.findMany({
        where: { isin },
        orderBy: { extractedAt: 'desc' },
        take: 10
      })
      return res.json({ success: true, data: rows })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/historical/import-all', async (_req, res) => {
      try {
      const { runCronJob } = await import('../lib/cronWrapper')
      const { importAllHistoricalNavs } = await import('../lib/historical/import')
      const result = await runCronJob('historical-nav-import-all', async () => {
        const r = await importAllHistoricalNavs()
        return { itemsProcessed: r.processed, processed: r.processed, errors: r.errors }
      })
      return res.json({ success: true, data: result })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'import failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.post('/api/historical/import/:isin', async (req, res) => {
      try {
      const isin = String(req.params.isin || '').trim()
      if (!isin) return res.status(400).json({ success: false, error: 'isin required' })
      const b = (req.body || {}) as { source?: string }
      const src =
        b.source === 'ERSTE' || b.source === 'YAHOO' || b.source === 'AMFI'
          ? b.source
          : isin.startsWith('CZ')
            ? 'ERSTE'
            : 'YAHOO'
      const { importHistoricalNavs } = await import('../lib/historical/import')
      const r = await importHistoricalNavs(isin, src)
      return res.json({ success: true, data: r })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'import failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/historical/stats/:isin', async (req, res) => {
      try {
      const isin = String(req.params.isin || '').trim()
      const row = await realPrisma.historicalNavStats.findUnique({ where: { isin } })
      if (!row) return res.status(404).json({ success: false, error: 'no stats' })
      return res.json({ success: true, data: row })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'stats failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  function parseBacktestBody(body: Record<string, unknown>): BacktestConfig {
    const strategy = String(body.strategy || 'CURRENT_PORTFOLIO') as BacktestStrategyKind
    const holdings = Array.isArray(body.holdings)
      ? (body.holdings as { isin?: string; weightPct?: number }[]).map((h) => ({
          isin: String(h.isin || ''),
          weightPct: Number(h.weightPct) || 0
        }))
      : undefined
    return {
      strategy,
      holdings,
      startDate: new Date(String(body.startDate || '2023-01-01')),
      endDate: new Date(String(body.endDate || new Date().toISOString().slice(0, 10))),
      initialValueCzk: Number(body.initialValueCzk) || 100_000,
      rebalanceFrequencyDays: Number(body.rebalanceFrequencyDays) || 0,
      monthlySipCzk: Number(body.monthlySipCzk) || 0
    }
  }

  app.post('/api/backtest/run', async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>
      const cfg = parseBacktestBody(body)
      const fp = backtestConfigFingerprint(cfg)
      const prisma = await getPrisma()
      const since = new Date(Date.now() - 86_400_000)
      const recent = await prisma.backtestRun.findMany({
        where: { status: 'COMPLETE', startedAt: { gte: since } },
        orderBy: { startedAt: 'desc' },
        take: 25
      })
      for (const row of recent) {
        const prev = row.configJson as unknown
        if (typeof prev === 'object' && prev != null) {
          try {
            const p = parseBacktestBody(prev as Record<string, unknown>)
            if (backtestConfigFingerprint(p) === fp && row.resultJson != null) {
              const rj = row.resultJson as Record<string, unknown>
              return res.json({
                success: true,
                data: {
                  runId: row.id,
                  cached: true,
                  monthlyValues: rj.monthlyValues,
                  cagr: Number(rj.cagr),
                  maxDrawdown: Number(rj.maxDrawdown),
                  sharpe: rj.sharpe == null ? null : Number(rj.sharpe),
                  totalContributedCzk: Number(rj.totalContributedCzk),
                  finalValueCzk: Number(rj.finalValueCzk),
                  warnings: (rj.warnings as string[]) || []
                }
              })
            }
          } catch {
            /* continue */
          }
        }
      }

      const result = await runBacktest(cfg)
      const run = await prisma.backtestRun.create({
        data: {
          strategyName: cfg.strategy,
          startDate: cfg.startDate,
          endDate: cfg.endDate,
          initialValueCzk: new Prisma.Decimal(cfg.initialValueCzk),
          finalValueCzk: new Prisma.Decimal(result.finalValueCzk),
          cagrPct: new Prisma.Decimal(result.cagr),
          maxDrawdownPct: new Prisma.Decimal(result.maxDrawdown),
          sharpeRatio:
            result.sharpe == null ? null : new Prisma.Decimal(Number(result.sharpe.toFixed(4))),
          configJson: cfg as object,
          resultJson: result as object,
          status: 'COMPLETE',
          completedAt: new Date()
        }
      })
      return res.json({
        success: true,
        data: {
          runId: run.id,
          cached: false,
          monthlyValues: result.monthlyValues,
          cagr: result.cagr,
          maxDrawdown: result.maxDrawdown,
          sharpe: result.sharpe,
          totalContributedCzk: result.totalContributedCzk,
          finalValueCzk: result.finalValueCzk,
          warnings: result.warnings
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Backtest failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/backtest/runs', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const runs = await prisma.backtestRun.findMany({
        orderBy: { startedAt: 'desc' },
        take: 20
      })
      return res.json({ success: true, data: runs })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/backtest/compare', async (req, res) => {
    try {
      const q = req.query as Record<string, string | undefined>
      const startDate = new Date(q.startDate || '2023-01-01')
      const endDate = new Date(q.endDate || new Date().toISOString().slice(0, 10))
      const initial = Number(q.initialValueCzk) || 100_000
      const sip = Number(q.monthlySipCzk) || 0
      const reb = Number(q.rebalanceFrequencyDays) || 0

      const base: Omit<BacktestConfig, 'strategy' | 'holdings'> = {
        startDate,
        endDate,
        initialValueCzk: initial,
        monthlySipCzk: sip,
        rebalanceFrequencyDays: reb
      }

      const [current, allEquity, balanced] = await Promise.all([
        runBacktest({ ...base, strategy: 'CURRENT_PORTFOLIO' }),
        runBacktest({ ...base, strategy: 'ALL_EQUITY_VWCE' }),
        runBacktest({
          startDate,
          endDate,
          initialValueCzk: initial,
          monthlySipCzk: sip,
          strategy: 'CUSTOM',
          holdings: [
            { isin: 'IE00BK5BQT80', weightPct: 60 },
            { isin: 'IE00BDBRDM35', weightPct: 30 },
            { isin: 'CZ0008472271', weightPct: 10 }
          ],
          rebalanceFrequencyDays: 90
        })
      ])

      return res.json({ success: true, data: { current, allEquity, balanced } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Compare failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/backtest/personal', async (_req, res) => {
    try {
      const rows = await computePersonalBacktestRows()
      const safe = rows.map((r) => ({
        ...r,
        holdingName: toAscii(r.holdingName),
        holdingIsin: toAscii(r.holdingIsin),
        altName: r.altName ? toAscii(r.altName) : null,
        altIsin: r.altIsin ? toAscii(r.altIsin) : null,
        pieNote: r.pieNote ? toAscii(r.pieNote) : null
      }))
      return res.json({ success: true, data: safe })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Personal backtest failed'
      return res.status(500).json({ success: false, error: toAscii(m) })
    }
  })

  app.get('/api/patterns/search', async (req, res) => {
    try {
      const q = req.query as Record<string, string | undefined>
      const tags = String(q.tags || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
      const text = String(q.q || '')
      return res.json({ success: true, data: searchPatterns(text, tags) })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Search failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/patterns', async (_req, res) => {
    try {
      return res.json({ success: true, data: loadPatterns() })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'List failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/patterns/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '')
      const p = getPatternById(id)
      if (!p) return res.status(404).json({ success: false, error: 'Pattern not found' })
      return res.json({ success: true, data: p })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : 'Lookup failed'
      return res.status(500).json({ success: false, error: m })
    }
  })

  registerExcelImportRoutes(app)
  registerEmailIngestionRoutes(app)
}

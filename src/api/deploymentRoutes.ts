import type { Application, Request, Response } from 'express'
import {
  generateDeploymentPlan,
  getDeploymentContext,
  listRecentDeploymentPlans,
  executeDeploymentPlan,
  type DeploymentInput,
  type DeploymentPriorityMode,
  type DeploymentRiskTolerance,
  type DeploymentTimeHorizon
} from '../intelligence/deployment/wealthDeployment'
import {
  buildMoneyStatusCards,
  generateAutoDeploymentRecommendation
} from '../intelligence/deployment/autoDeployment'
import { computePortfolioDiversification } from '../intelligence/funds/fundIntelligenceV2'

function parseInput(body: Record<string, unknown>): DeploymentInput {
  const timeHorizon = String(body.timeHorizon ?? 'IMMEDIATE').toUpperCase() as DeploymentTimeHorizon
  const priorityMode = String(body.priorityMode ?? 'BALANCED').toUpperCase() as DeploymentPriorityMode
  const riskTolerance = String(body.riskTolerance ?? 'MODERATE').toUpperCase() as DeploymentRiskTolerance
  return {
    availableCzk: Number(body.availableCzk ?? 0),
    sourceAccountId: body.sourceAccountId != null ? String(body.sourceAccountId) : undefined,
    timeHorizon:
      timeHorizon === 'DCA_3M' || timeHorizon === 'DCA_6M' || timeHorizon === 'DCA_12M'
        ? timeHorizon
        : 'IMMEDIATE',
    priorityMode:
      priorityMode === 'GOALS' || priorityMode === 'DIVERSIFICATION' ? priorityMode : 'BALANCED',
    riskTolerance:
      riskTolerance === 'CONSERVATIVE' || riskTolerance === 'AGGRESSIVE'
        ? riskTolerance
        : 'MODERATE',
    keepBufferCzk: body.keepBufferCzk != null ? Number(body.keepBufferCzk) : undefined
  }
}

function paramId(req: Request): string {
  const id = req.params.planId ?? req.params.id
  return Array.isArray(id) ? id[0]! : String(id)
}

export function registerDeploymentRoutes(app: Application): void {
  app.get('/api/deployment/context', async (_req, res) => {
    try {
      const [ctx, moneyStatus] = await Promise.all([getDeploymentContext(), buildMoneyStatusCards()])
      res.json({
        success: true,
        data: {
          ...ctx,
          sleepingMoneyCzk: ctx.totalSleepingCzk,
          moneyStatus
        }
      })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.get('/api/deployment/auto-recommend', async (_req, res) => {
    try {
      const result = await generateAutoDeploymentRecommendation()
      const { plan, autoAnalysis, moneyStatus, recommendations, inputUsed } = result
      res.json({
        success: true,
        data: {
          ...plan,
          autoAnalysis,
          moneyStatus,
          recommendations,
          inputUsed
        }
      })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.get('/api/deployment/portfolio-diversification', async (_req, res) => {
    try {
      const diversification = await computePortfolioDiversification()
      res.json({ success: true, data: diversification })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/deployment/plan', async (req, res) => {
    try {
      const input = parseInput((req.body || {}) as Record<string, unknown>)
      if (!Number.isFinite(input.availableCzk) || input.availableCzk <= 0) {
        return res.status(400).json({ success: false, error: 'availableCzk must be a positive number' })
      }
      const plan = await generateDeploymentPlan(input)
      res.json({ success: true, data: plan })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const status = msg.includes('Insufficient after buffer') ? 400 : 500
      res.status(status).json({ success: false, error: msg })
    }
  })

  app.get('/api/deployment/plans', async (_req, res) => {
    try {
      const plans = await listRecentDeploymentPlans(5)
      res.json({ success: true, data: plans })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/deployment/execute/:planId', async (req, res) => {
    try {
      const result = await executeDeploymentPlan(paramId(req))
      if (!result.ok) return res.status(400).json({ success: false, error: result.message })
      res.json({ success: true, data: result })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.get('/api/deployment/dca/status', async (_req, res) => {
    try {
      const { getDcaStatus } = await import('../lib/dcaExecution')
      const data = await getDcaStatus()
      res.json({ success: true, data })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/deployment/dca/mark-executed', async (req, res) => {
    try {
      const body = req.body as {
        monthYear?: string
        executedCzk?: number
        allocations?: unknown
        notes?: string
        action?: string
        totalMonths?: number
      }
      const monthYear = String(body.monthYear || '').trim()
      if (!monthYear) {
        return res.status(400).json({ success: false, error: 'monthYear required' })
      }
      const { markDcaExecuted, markDcaSkipped, getDcaStatus } = await import('../lib/dcaExecution')
      if (String(body.action || '').toUpperCase() === 'SKIPPED') {
        await markDcaSkipped(monthYear, body.notes)
      } else {
        await markDcaExecuted({
          monthYear,
          executedCzk: Number(body.executedCzk) || 0,
          allocations: body.allocations,
          notes: body.notes,
          totalMonths: body.totalMonths != null ? Number(body.totalMonths) : undefined
        })
      }
      const data = await getDcaStatus()
      res.json({ success: true, data })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })
}

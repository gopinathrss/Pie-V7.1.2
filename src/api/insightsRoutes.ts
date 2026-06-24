import type { Application, Request, Response } from 'express'
import { toAscii } from '../lib/allocationPlanner'
import {
  dismissSmartInsight,
  getSmartInsights,
  markSmartInsightActed,
  type InsightsSummary,
  type SmartInsight
} from '../intelligence/insights/smartInsights'

function paramId(req: Request): string {
  const id = req.params.id
  return Array.isArray(id) ? id[0]! : String(id)
}

function asciiInsight(i: SmartInsight): SmartInsight {
  return {
    ...i,
    category: toAscii(i.category),
    headline: toAscii(i.headline),
    detail: toAscii(i.detail),
    action: toAscii(i.action),
    impact: toAscii(i.impact),
    relatedGoalName: i.relatedGoalName ? toAscii(i.relatedGoalName) : undefined,
    relatedFundName: i.relatedFundName ? toAscii(i.relatedFundName) : undefined,
    relatedGoal: i.relatedGoal ? toAscii(i.relatedGoal) : i.relatedGoal
  }
}

function asciiInsightsSummary(s: InsightsSummary): InsightsSummary {
  return {
    ...s,
    portfolioHealthGrade: toAscii(s.portfolioHealthGrade),
    monthlyNarrative: toAscii(s.monthlyNarrative),
    topInsights: s.topInsights.map(asciiInsight),
    allInsights: s.allInsights.map(asciiInsight)
  }
}

export function registerInsightsRoutes(app: Application) {
  app.get('/api/insights', async (_req: Request, res: Response) => {
    try {
      const data = asciiInsightsSummary(await getSmartInsights(false))
      return res.json({ success: true, data })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: toAscii(m) })
    }
  })

  app.post('/api/insights/refresh', async (_req: Request, res: Response) => {
    try {
      const data = asciiInsightsSummary(await getSmartInsights(true))
      return res.json({ success: true, data })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: toAscii(m) })
    }
  })

  app.post('/api/insights/:id/dismiss', async (req: Request, res: Response) => {
    try {
      await dismissSmartInsight(paramId(req))
      return res.json({ success: true, data: { id: toAscii(paramId(req)), dismissed: true } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: toAscii(m) })
    }
  })

  app.post('/api/insights/:id/acted', async (req: Request, res: Response) => {
    try {
      await markSmartInsightActed(paramId(req))
      return res.json({ success: true, data: { id: toAscii(paramId(req)), acted: true } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: toAscii(m) })
    }
  })
}

import type { Application, Request, Response } from 'express'
import {
  buildWisdomContext,
  getApplicableStrategies,
  getWisdomForGoal,
  getWisdomSummaryText
} from '../intelligence/wisdom/wisdomEngine'

function paramId(req: Request): string {
  const id = req.params.goalId ?? req.params.id
  return Array.isArray(id) ? id[0]! : String(id)
}

export function registerWisdomRoutes(app: Application) {
  app.get('/api/wisdom', async (_req: Request, res: Response) => {
    try {
      const context = await buildWisdomContext()
      const insights = await getApplicableStrategies(context)
      return res.json({
        success: true,
        data: {
          insights,
          triggeredCount: insights.length,
          context
        }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/wisdom/summary', async (_req: Request, res: Response) => {
    try {
      const context = await buildWisdomContext()
      const summary = await getWisdomSummaryText(context, 3)
      const insights = await getApplicableStrategies(context)
      return res.json({
        success: true,
        data: { summary, insights: insights.slice(0, 3) }
      })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })

  app.get('/api/wisdom/goal/:goalId', async (req: Request, res: Response) => {
    try {
      const context = await buildWisdomContext()
      const insights = await getWisdomForGoal(paramId(req), context)
      return res.json({ success: true, data: { insights, goalId: paramId(req) } })
    } catch (e: unknown) {
      const m = e instanceof Error ? e.message : String(e)
      return res.status(500).json({ success: false, error: m })
    }
  })
}

import type { Application } from 'express'
import { getPrisma } from '../lib/prisma'
import { getMergedSettings } from '../lib/appSettingsMerge'
import { realPrisma } from '../lib/prisma'
import { loadAllLibrary } from '../lib/instrumentLibrary'
import { monthlyIncomeCzk, monthlyFixedCzk, reservedForEventsCzk } from '../lib/allocationPlanner'
import {
  runFullRebalancerAnalysis,
  microHoldingSellRows,
  type RebalancePlanAction
} from '../intelligence/rebalancer/driftDetector'
import { appendRebalancerHistory, listRebalancerHistory } from '../intelligence/rebalancer/rebalancerHistory'

function currentMonthYear(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function registerRebalancerRoutes(app: Application): void {
  app.get('/api/rebalancer/analysis', async (_req, res) => {
    try {
      const prisma = await getPrisma()
      const [holdings, library, profile, income, expenses, events, merged] = await Promise.all([
        prisma.holding.findMany({
          where: { status: { not: 'EXITED' } },
          include: { cashflows: true }
        }),
        loadAllLibrary(),
        prisma.userProfile.findUnique({ where: { id: 'default' } }),
        prisma.incomeEvent.findMany(),
        prisma.expenseCommitment.findMany(),
        prisma.upcomingEvent.findMany(),
        getMergedSettings(realPrisma)
      ])
      if (!profile) {
        return res.status(400).json({ success: false, error: 'Profile required' })
      }
      const my = currentMonthYear()
      const [y, mo] = my.split('-').map((x) => parseInt(x, 10))
      const ref = new Date(y, mo - 1, 15)
      const totalIncome = monthlyIncomeCzk(income, y, mo, profile)
      const fixed = monthlyFixedCzk(expenses, ref)
      const reserved = reservedForEventsCzk(events, ref)
      const monthlyInvestable = Math.max(0, totalIncome - fixed - reserved)

      const analysis = await runFullRebalancerAnalysis({
        holdings,
        library,
        targetEquityPct: Number(merged.targetEquityPct),
        targetBondsPct: Number(merged.targetBondsPct),
        targetCashPct: Number(merged.targetCashPct),
        monthlyInvestable
      })

      res.json({
        success: true,
        data: {
          drift: {
            equityDrift: analysis.drift.equityDriftPp,
            bondsDrift: analysis.drift.bondDriftPp,
            cashDrift: analysis.drift.cashDriftPp,
            currentEquityPct: analysis.drift.currentEquityPct,
            currentBondsPct: analysis.drift.currentBondsPct,
            currentCashPct: analysis.drift.currentCashPct,
            targetEquityPct: analysis.drift.targetEquityPct,
            targetBondsPct: analysis.drift.targetBondsPct,
            targetCashPct: analysis.drift.targetCashPct,
            needsRebalancing: analysis.drift.needsRebalancing,
            urgency: analysis.drift.urgency,
            driftThreshold: analysis.drift.driftThreshold,
            totalPortfolioCzk: analysis.drift.totalPortfolioCzk
          },
          taxSituation: analysis.taxSituation,
          consolidation: analysis.consolidation,
          rebalancePlan: analysis.rebalancePlan,
          driftDetail: analysis.drift
        }
      })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/rebalancer/execute', async (req, res) => {
    try {
      const body = (req.body || {}) as { actions?: RebalancePlanAction[] }
      const actions = Array.isArray(body.actions) ? body.actions : []
      if (!actions.length) {
        return res.status(400).json({ success: false, error: 'actions array required' })
      }

      const prisma = await getPrisma()
      const holdings = await prisma.holding.findMany({
        where: { status: { not: 'EXITED' } },
        include: { cashflows: true }
      })
      const library = await loadAllLibrary()
      const merged = await getMergedSettings(realPrisma)
      const analysis = await runFullRebalancerAnalysis({
        holdings,
        library,
        targetEquityPct: Number(merged.targetEquityPct),
        targetBondsPct: Number(merged.targetBondsPct),
        targetCashPct: Number(merged.targetCashPct),
        monthlyInvestable: 0
      })

      const sellRows = microHoldingSellRows(holdings, analysis.consolidation)
      const executedIsins = new Set(
        actions.filter((a) => a.type === 'SELL_MICRO' && a.isin).map((a) => String(a.isin))
      )
      const matchedSells = sellRows.filter((r) => executedIsins.has(r.isin))

      const entry = await appendRebalancerHistory(
        actions,
        matchedSells.length
          ? `Recorded ${matchedSells.length} micro-holding sell(s) for plan integration`
          : 'SIP redirection recorded'
      )

      res.json({
        success: true,
        data: {
          historyEntry: entry,
          sellRowsSuggested: matchedSells,
          message:
            matchedSells.length > 0
              ? 'Micro-sell actions recorded. Regenerate This Month plan to include SELL rows.'
              : 'Actions recorded. Apply SIP changes in George manually or regenerate plan.'
        }
      })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.get('/api/rebalancer/history', async (_req, res) => {
    try {
      const history = await listRebalancerHistory(30)
      res.json({ success: true, data: history })
    } catch (e) {
      res.status(500).json({ success: false, error: e instanceof Error ? e.message : String(e) })
    }
  })
}

import { getPrisma } from '../src/lib/prisma'
import { getMergedSettings } from '../src/lib/appSettingsMerge'
import { realPrisma } from '../src/lib/prisma'
import { loadAllLibrary } from '../src/lib/instrumentLibrary'
import { monthlyIncomeCzk, monthlyFixedCzk, reservedForEventsCzk } from '../src/lib/allocationPlanner'
import { runFullRebalancerAnalysis } from '../src/intelligence/rebalancer/driftDetector'

async function main() {
  const prisma = await getPrisma()
  const [holdings, library, profile, income, expenses, events, merged] = await Promise.all([
    prisma.holding.findMany({ where: { status: { not: 'EXITED' } }, include: { cashflows: true } }),
    loadAllLibrary(),
    prisma.userProfile.findUnique({ where: { id: 'default' } }),
    prisma.incomeEvent.findMany(),
    prisma.expenseCommitment.findMany(),
    prisma.upcomingEvent.findMany(),
    getMergedSettings(realPrisma)
  ])
  if (!profile) throw new Error('no profile')
  const d = new Date()
  const y = d.getFullYear()
  const mo = d.getMonth() + 1
  const ref = new Date(y, mo - 1, 15)
  const monthlyInvestable = Math.max(
    0,
    monthlyIncomeCzk(income, y, mo, profile) -
      monthlyFixedCzk(expenses, ref) -
      reservedForEventsCzk(events, ref)
  )

  const a = await runFullRebalancerAnalysis({
    holdings,
    library,
    targetEquityPct: Number(merged.targetEquityPct),
    targetBondsPct: Number(merged.targetBondsPct),
    targetCashPct: Number(merged.targetCashPct),
    monthlyInvestable
  })

  const micro = a.consolidation.filter((c) => c.type === 'MICRO_HOLDING')
  console.log('equityDriftPp:', a.drift.equityDriftPp)
  console.log('bondDriftPp:', a.drift.bondDriftPp)
  console.log('cashDriftPp:', a.drift.cashDriftPp)
  console.log('needsRebalancing:', a.drift.needsRebalancing)
  console.log('urgency:', a.drift.urgency)
  console.log('tax allInWindow:', a.taxSituation.allInWindow, 'days:', a.taxSituation.daysUntilTaxFree)
  console.log('micro holdings:', micro.length, micro.map((m) => m.fundName).join(', '))
  console.log('mode:', a.rebalancePlan.mode)
  console.log('monthsToBalance:', a.rebalancePlan.estimatedMonthsToBalance)
  console.log('preferredEquity:', a.rebalancePlan.preferredEquityIsin)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

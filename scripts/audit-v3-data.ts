/**
 * Collect live data for PIE V7 Architecture v3 / Wiring Audit v3.
 * Run: node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/audit-v3-data.ts
 */
import { getPrisma } from '../src/lib/prisma'
import { computeFundConviction } from '../src/intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../src/intelligence/funds/fundIntelligence'
import { computeMonteCarloForGoals } from '../src/intelligence/simulation/monteCarloGoals'
import { getAccuracyReport } from '../src/intelligence/learning/learningLoop'
import { countPriceHistory } from '../src/lib/libraryMetrics'
import { num } from '../src/lib/money'

async function main(): Promise<void> {
  const prisma = await getPrisma()
  const instruments = await prisma.instrumentLibrary.findMany({ orderBy: { isin: 'asc' } })
  const holdings = await prisma.holding.findMany({ where: { status: { not: 'EXITED' } } })

  console.log('=== LIBRARY ===')
  for (const inst of instruments) {
    const days = await countPriceHistory(inst.isin).catch(() => 0)
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const sharpe = card?.sharpeRatio ?? null
    const dq = card?.dataQuality ?? null
    const lp = inst.lastPrice != null ? num(inst.lastPrice) : null
    const lpDate = inst.lastPriceDate ? inst.lastPriceDate.toISOString().slice(0, 10) : '—'
    console.log(
      [
        inst.isin,
        inst.name.slice(0, 28),
        lp ?? '—',
        inst.return1yrSource,
        sharpe != null ? sharpe.toFixed(2) : '—',
        dq ?? '—',
        days
      ].join('|')
    )
  }

  console.log('=== CONVICTION ===')
  let blocked = 0
  for (const inst of instruments) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const c = computeFundConviction(inst, card, holdings)
    if (!c.canRecommend) blocked++
    console.log(
      [
        inst.isin,
        inst.name.slice(0, 24),
        c.sharpeRatio != null ? c.sharpeRatio.toFixed(2) : '—',
        c.conviction,
        c.canRecommend ? 'YES' : 'NO',
        c.convictionReason.slice(0, 60)
      ].join('|')
    )
  }
  console.log('BLOCKED_COUNT', blocked, 'TOTAL', instruments.length)

  console.log('=== MONTE CARLO ===')
  const mc = await computeMonteCarloForGoals(undefined, { bypassCache: true })
  for (const g of mc.goals) {
    const sp = g.simulationParams
    console.log(
      [
        g.goalName,
        (g.monteCarlo.probabilityOnTime * 100).toFixed(1) + '%',
        g.monteCarlo.p50Date.slice(0, 10),
        sp.source,
        sp.expectedAnnualReturn + '/' + sp.annualVolatility
      ].join('|')
    )
  }

  console.log('=== LEARNING ===')
  const acc = await getAccuracyReport()
  console.log('TRACKED', acc.totalTracked, 'PENDING', acc.pendingEvaluation, 'FIRST', acc.firstEvaluationDate)
  const stratFired = acc.strategyAccuracy.filter((s) => s.timesTriggered > 0).length
  const weightsNonDefault = acc.strategyAccuracy.filter((s) => Math.abs(s.weight - 1) > 0.01).length
  console.log('STRAT_FIRED', stratFired, 'WEIGHTS_CHANGED', weightsNonDefault)
  console.log('FUNDS_IN_ACC', acc.fundAccuracy.length)

  const app = await prisma.appSettings.findUnique({ where: { id: 'default' } })
  console.log('STRATEGY_WEIGHTS', JSON.stringify((app as { strategyWeights?: unknown })?.strategyWeights ?? {}))
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })

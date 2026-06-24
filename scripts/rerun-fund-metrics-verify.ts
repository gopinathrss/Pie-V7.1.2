/**
 * Re-run library metrics + conviction check + optional June plan regeneration.
 * Usage: node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/rerun-fund-metrics-verify.ts
 */
import { getPrisma } from '../src/lib/prisma'
import { runLibraryMetricsWeekly, countPriceHistory } from '../src/lib/libraryMetrics'
import { computeFundConviction } from '../src/intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../src/intelligence/funds/fundIntelligence'
import { generateMonthlyPlan } from '../src/lib/allocationPlanner'

const ISINS = ['IE00B3XXRP09', 'IE00B4L5Y983', 'IE00B4L5YC18', 'IE00B4X0QJ59', 'IE00B3F81H35']

async function snapshot(isin: string) {
  const prisma = await getPrisma()
  const card = await prisma.fundIntelligenceCard.findUnique({ where: { isin } })
  const lib = await prisma.instrumentLibrary.findUnique({ where: { isin } })
  const rows = await countPriceHistory(isin)
  return {
    isin,
    priceRows: rows,
    sharpe: card?.sharpeRatio ?? null,
    maxDd: card?.maxDrawdownPct ?? null,
    dq: card?.dataQuality ?? null,
    libScore: lib?.score ?? null,
    metricsAt: card?.metricsComputedAt?.toISOString() ?? null
  }
}

async function convictionFor(isin: string) {
  const prisma = await getPrisma()
  const lib = await prisma.instrumentLibrary.findUnique({ where: { isin } })
  const card = await getFundIntelligenceCard(isin)
  const holdings = await prisma.holding.findMany({ where: { status: 'ACTIVE' } })
  if (!lib) return { isin, conviction: null, reason: 'no_library_row' }
  const c = await computeFundConviction(lib, card, holdings)
  return {
    isin,
    conviction: c.convictionScore,
    canRecommend: c.canRecommend,
    sharpe: c.sharpeRatio,
    dq: c.dataQuality
  }
}

async function main() {
  const prisma = await getPrisma()
  console.log('=== BEFORE metrics ===')
  for (const isin of ISINS) {
    console.log(JSON.stringify(await snapshot(isin)))
    console.log('  conviction:', JSON.stringify(await convictionFor(isin)))
  }

  console.log('\n=== Running runLibraryMetricsWeekly ===')
  const weekly = await runLibraryMetricsWeekly()
  console.log('weekly:', weekly)

  console.log('\n=== AFTER metrics ===')
  for (const isin of ISINS) {
    console.log(JSON.stringify(await snapshot(isin)))
    console.log('  conviction:', JSON.stringify(await convictionFor(isin)))
  }

  const june = '2026-06'
  const existing = await prisma.allocationPlan.findFirst({
    where: { monthYear: june, status: 'PROPOSED' },
    orderBy: { generatedAt: 'desc' }
  })
  if (existing) {
    await prisma.allocationPlan.delete({ where: { id: existing.id } })
    console.log('\nDeleted existing PROPOSED plan for', june)
  }
  const plan = await generateMonthlyPlan(june, 'MANUAL')
  const rows = plan.allocations as Array<{
    type: string
    destination?: string
    isin?: string
    amountCzk?: number
  }>
  const buys = rows.filter((r) => r.type === 'BUY')
  console.log('\n=== June plan ===')
  console.log('investableCzk:', plan.investableCzk)
  console.log('BUY rows:', buys.length)
  for (const b of buys) {
    console.log(`  ${b.isin} ${b.destination} ${b.amountCzk} CZK`)
  }

  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

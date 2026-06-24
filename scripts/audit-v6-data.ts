/**
 * PIE V7 v6 — live audit data for architecture + wiring docs.
 * Run: node ./node_modules/tsx/dist/cli.mjs scripts/audit-v6-data.ts
 */
import { getPrisma } from '../src/lib/prisma'
import { computeFundConviction } from '../src/intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../src/intelligence/funds/fundIntelligence'
import { loadAllLibrary, findBestAlternative } from '../src/lib/instrumentLibrary'
import { countPriceHistory, formatLastPriceAge } from '../src/lib/libraryMetrics'
import { num } from '../src/lib/money'
import { parsePlanAllocations } from '../src/lib/allocationPlanSchema'
import { buildMonthlyCommandBundle } from '../src/lib/monthlyCommand'
import { getPlanForMonth } from '../src/lib/allocationPlanner'

async function main() {
  const prisma = await getPrisma()
  const lib = await loadAllLibrary()
  const holdings = await prisma.holding.findMany({ where: { status: { not: 'EXITED' } } })

  const d = new Date()
  const monthYear = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  const plan = await getPlanForMonth(monthYear)

  console.log('=== V6 SUMMARY ===')
  console.log('monthYear', monthYear)
  console.log('libraryCount', lib.length)
  console.log('planId', plan?.id ?? 'none')
  console.log('planStatus', plan?.status ?? 'none')

  console.log('\n=== LIBRARY BY DATA SOURCE ===')
  let computed = 0
  let seeded = 0
  let stale = 0
  for (const inst of lib) {
    const r1 = inst.return1yrSource || '—'
    if (r1 === 'COMPUTED') computed++
    else if (r1 === 'SEEDED_STALE') stale++
    else seeded++
  }
  console.log('COMPUTED return1yr:', computed)
  console.log('SEEDED/other:', seeded)
  console.log('SEEDED_STALE:', stale)

  console.log('\n=== CONVICTION SUMMARY ===')
  let blocked = 0
  let approved = 0
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (conv.canRecommend) approved++
    else blocked++
  }
  console.log('approved', approved, 'blocked', blocked)

  console.log('\n=== ACTIVE PLAN BUY VALIDATION ===')
  if (plan?.allocations) {
    const rows = parsePlanAllocations(plan.allocations).filter((r) => r.type === 'BUY' && r.isin)
    for (const row of rows) {
      const inst = lib.find((i) => i.isin === row.isin)
      const card = await getFundIntelligenceCard(String(row.isin)).catch(() => null)
      const days = await countPriceHistory(String(row.isin)).catch(() => 0)
      const conv = computeFundConviction(inst!, card, holdings)
      const alt = inst ? await findBestAlternative(inst, lib, holdings) : null
      const sharpe = card?.sharpeRatio != null ? num(card.sharpeRatio).toFixed(2) : '—'
      const dq = card?.dataQuality ?? inst?.dataQuality ?? '—'
      console.log(
        [
          row.destination || '—',
          row.isin,
          inst?.name?.slice(0, 30) || '—',
          `score=${inst?.score ?? '—'}`,
          `sharpe=${sharpe}`,
          `dq=${dq}`,
          `conv=${conv.conviction}`,
          conv.canRecommend ? 'APPROVED' : 'BLOCKED',
          inst?.return1yrSource || '—',
          `hist=${days}`,
          alt ? `alt=${alt.instrument.isin}` : 'no-alt'
        ].join(' | ')
      )
    }
  }

  console.log('\n=== DEPLOYMENT PLAN FUNDS ===')
  try {
    const bundle = await buildMonthlyCommandBundle(monthYear, plan)
    for (const a of bundle.deploymentPlan?.allocations || []) {
      const inst = lib.find((i) => i.isin === a.isin)
      const card = await getFundIntelligenceCard(a.isin).catch(() => null)
      const conv = computeFundConviction(inst!, card, holdings)
      console.log(
        `${a.fundName?.slice(0, 28)} | ${a.isin} | ${a.amountCzk} Kc | conv=${conv.conviction} | ${conv.canRecommend ? 'OK' : 'BLOCK'} | ${inst?.return1yrSource || '—'}`
      )
    }
    console.log('idlePct', bundle.monthlyContext.idlePct)
    console.log('totalWealth', bundle.monthlyContext.totalWealth)
  } catch (e) {
    console.log('bundle error', e instanceof Error ? e.message : String(e))
  }

  console.log('\n=== INTEGRITY: BLOCKED ISIN IN PLAN BUY ===')
  const blockedIsins = new Set<string>()
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (!conv.canRecommend) blockedIsins.add(inst.isin)
  }
  let fail = 0
  if (plan?.allocations) {
    for (const row of parsePlanAllocations(plan.allocations)) {
      if (row.type === 'BUY' && row.isin && blockedIsins.has(row.isin)) {
        fail++
        console.log('FAIL', row.isin, row.destination)
      }
    }
  }
  console.log(fail === 0 ? 'PASS' : `FAIL count=${fail}`)

  console.log('\n=== LOW DQ HIGH CONVICTION ===')
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    const dq = num(card?.dataQuality ?? inst.dataQuality ?? 0)
    if (dq < 40 && conv.canRecommend && conv.conviction >= 70) {
      console.log('WARN', inst.isin, inst.name, 'dq', dq, 'conv', conv.conviction)
    }
  }

  console.log('\n=== MSCI WORLD SHARPE ===')
  const mw = lib.find((i) => i.isin === 'IE00B4L5Y983')
  const mwCard = await getFundIntelligenceCard('IE00B4L5Y983').catch(() => null)
  console.log('sharpe', mwCard?.sharpeRatio, 'vol1yr', mwCard?.volatility1yr, 'priceAge', formatLastPriceAge(mw?.lastPriceDate))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * PIE V7 v5 — live DB integrity + conviction + library DQ report.
 * Run: node ./node_modules/tsx/dist/cli.mjs scripts/audit-v5-data.ts
 */
import { getPrisma } from '../src/lib/prisma'
import { computeFundConviction } from '../src/intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../src/intelligence/funds/fundIntelligence'
import { loadAllLibrary } from '../src/lib/instrumentLibrary'
import { countPriceHistory, formatLastPriceAge } from '../src/lib/libraryMetrics'
import { num } from '../src/lib/money'

async function main() {
  const prisma = await getPrisma()
  const lib = await loadAllLibrary()
  const holdings = await prisma.holding.findMany({ where: { status: { not: 'EXITED' } } })

  console.log('=== LIBRARY CONVICTION (all instruments) ===')
  let blocked = 0
  let approved = 0
  const rows: string[] = []
  for (const inst of lib.sort((a, b) => a.isin.localeCompare(b.isin))) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const days = await countPriceHistory(inst.isin).catch(() => 0)
    const conv = computeFundConviction(inst, card, holdings)
    if (conv.canRecommend) approved++
    else blocked++
    const sharpe = card?.sharpeRatio != null ? num(card.sharpeRatio).toFixed(2) : '—'
    const dq = card?.dataQuality ?? inst.dataQuality ?? '—'
    rows.push(
      `${inst.isin}|${inst.name.slice(0, 28)}|${sharpe}|${dq}|${conv.conviction}|${conv.canRecommend ? 'YES' : 'NO'}|${(inst.return1yrSource || '—').slice(0, 12)}|${days}|${formatLastPriceAge(inst.lastPriceDate)}`
    )
  }
  for (const r of rows) console.log(r)
  console.log(`BLOCKED ${blocked} APPROVED ${approved} TOTAL ${lib.length}`)

  console.log('\n=== DATA QUALITY < 30 AND canRecommend ===')
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const days = await countPriceHistory(inst.isin).catch(() => 0)
    const conv = computeFundConviction(inst, card, holdings)
    const dq = card?.dataQuality ?? 0
    if (dq < 30 && conv.canRecommend) {
      console.log('WARN', inst.isin, inst.name, 'dq', dq, 'conv', conv.conviction)
    }
  }

  console.log('\n=== INTEGRITY 1: canRecommend + negative Sharpe in library ===')
  let dangerous1 = 0
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const sharpe = card?.sharpeRatio != null ? num(card.sharpeRatio) : null
    const days = await countPriceHistory(inst.isin).catch(() => 0)
    const conv = computeFundConviction(inst, card, holdings)
    if (conv.canRecommend && sharpe != null && sharpe < 0) {
      dangerous1++
      console.log('DANGEROUS', inst.isin, sharpe, conv.reason)
    }
  }
  console.log(dangerous1 === 0 ? 'PASS' : `FAIL count=${dangerous1}`)

  console.log('\n=== INTEGRITY 2: BUY rows with blocked ISIN in latest plan ===')
  const d = new Date()
  const monthYear = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  const plan = await prisma.allocationPlan.findFirst({
    where: { monthYear },
    orderBy: { generatedAt: 'desc' },
    include: { rows: true }
  })
  const blockedIsins = new Set<string>()
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const days = await countPriceHistory(inst.isin).catch(() => 0)
    const conv = computeFundConviction(inst, card, holdings)
    if (!conv.canRecommend) blockedIsins.add(inst.isin)
  }
  let dangerous2 = 0
  if (plan) {
    for (const r of plan.rows) {
      if (r.type === 'BUY' && r.isin && blockedIsins.has(r.isin)) {
        dangerous2++
        console.log('DANGEROUS BUY', r.isin, r.destination, r.reason?.slice(0, 80))
      }
    }
  } else {
    console.log('WARNING no plan for', monthYear)
  }
  console.log(dangerous2 === 0 ? 'PASS' : `FAIL count=${dangerous2}`)

  console.log('\n=== INTEGRITY 3: outcomes predictedReturn > 50 ===')
  const suspicious = await prisma.recommendationOutcomeV7.count({
    where: { predictedReturn: { gt: 50 } }
  })
  console.log(suspicious === 0 ? 'PASS' : `FAIL count=${suspicious}`)

  console.log('\n=== INTEGRITY 4: goals target null/zero ===')
  const brokenGoals = await prisma.lifeGoal.findMany({
    where: { targetAmountCzk: 0 }
  })
  console.log(brokenGoals.length === 0 ? 'PASS' : `FAIL count=${brokenGoals.length}`)

  console.log('\n=== INTEGRITY 5: AppSettings ===')
  const settings = await prisma.appSettings.findUnique({ where: { id: 'default' } })
  const sw = settings?.strategyWeights
  const rh = (settings as { rebalancerHistory?: unknown } | null)?.rebalancerHistory
  const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } })
  const emerg = profile ? num(profile.emergencyFundTarget) : 0
  console.log('strategyWeights:', sw && typeof sw === 'object' ? 'present' : 'missing')
  console.log('rebalancerHistory:', Array.isArray(rh) ? `array len ${rh.length}` : typeof rh)
  console.log('emergencyFundTarget:', emerg)
  console.log(
    sw && emerg > 0 ? 'PASS (strategyWeights + emergency)' : 'WARNING check fields'
  )

  console.log('\n=== LEARNING ===')
  const total = await prisma.recommendationOutcomeV7.count()
  const withStrat = await prisma.recommendationOutcomeV7.count({
    where: { strategyId: { not: null } }
  })
  const pending = await prisma.recommendationOutcomeV7.count({
    where: { evaluatedAt: null }
  })
  console.log(`OUTCOMES total=${total} strategyId set=${withStrat} pending=${pending}`)

  console.log('\n=== REBALANCER UPGRADE heldScore 0 ===')
  const { runFullRebalancerAnalysis } = await import('../src/intelligence/rebalancer/driftDetector')
  const merged = settings
  const analysis = await runFullRebalancerAnalysis({
    holdings,
    library: lib,
    targetEquityPct: num(merged?.targetEquityPct ?? 65),
    targetBondsPct: num(merged?.targetBondsPct ?? 25),
    targetCashPct: num(merged?.targetCashPct ?? 10),
    monthlyInvestable: 50000
  })
  const zeroUpgrade = analysis.consolidation.filter(
    (c) => c.type === 'UPGRADE_AVAILABLE' && (c.heldScore == null || c.heldScore === 0)
  )
  console.log(zeroUpgrade.length === 0 ? 'PASS' : `FAIL count=${zeroUpgrade.length}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

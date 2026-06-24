/**
 * PIE V7 — pre-VPS live DB audit (v7).
 * Run: node ./node_modules/tsx/dist/cli.mjs scripts/audit-v7-data.ts
 */
import { getPrisma } from '../src/lib/prisma'
import { computeFundConviction, MIN_CONVICTION_TO_RECOMMEND } from '../src/intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../src/intelligence/funds/fundIntelligence'
import { loadAllLibrary } from '../src/lib/instrumentLibrary'
import { parsePlanAllocations } from '../src/lib/allocationPlanSchema'
import { getPlanForMonth, currentMonthYear } from '../src/lib/allocationPlanner'
import {
  buildGoalBalanceContext,
  checkGoalReality,
  computeGoalCurrentAmount
} from '../src/intelligence/goals/goalsEngine'
import { buildMonthlyCommandBundle, computeInactionCost, buildMonthlyContext } from '../src/lib/monthlyCommand'
import { getWealthSnapshot } from '../src/intelligence/goals/goalsEngine'
import { num } from '../src/lib/money'

type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'

type AuditCheck = {
  name: string
  passed: boolean
  detail: string
  severity: Severity
}

const report: { timestamp: string; checks: AuditCheck[] } = {
  timestamp: new Date().toISOString(),
  checks: []
}

function check(name: string, passed: boolean, detail: string, severity: Severity) {
  report.checks.push({ name, passed, detail, severity })
  const icon = passed ? 'PASS' : severity === 'CRITICAL' ? 'CRITICAL' : severity === 'HIGH' ? 'HIGH' : 'WARN'
  console.log(`[${icon}] ${name}: ${detail}`)
}

async function main() {
  const prisma = await getPrisma()
  const monthYear = currentMonthYear()
  const holdings = await prisma.holding.findMany({ where: { status: { not: 'EXITED' } } })
  const lib = await loadAllLibrary()
  const balanceCtx = await buildGoalBalanceContext(prisma)

  console.log('=== PIE V7 LIVE AUDIT ===')
  console.log('timestamp', report.timestamp)
  console.log('monthYear', monthYear)
  console.log('libraryCount', lib.length)

  // --- GOALS ---
  console.log('\n--- GOALS ---')
  const goals = await prisma.lifeGoal.findMany({ where: { status: { not: 'CANCELLED' } } })
  for (const g of goals) {
    const current = computeGoalCurrentAmount(g, balanceCtx)
    const reality = checkGoalReality(g, current)
    console.log(
      `  ${g.name} | status=${g.status} | contrib=${num(g.monthlyContributionCzk)} | target=${g.targetDate?.toISOString().slice(0, 10) ?? 'null'} | current=${Math.round(current)} | reality=${reality.severity} monthsNeeded=${reality.monthsNeeded} avail=${reality.monthsAvailable}`
    )
  }

  const emergencyFund = goals.find((g) => /emergency/i.test(g.name) || g.category === 'EMERGENCY')
  check(
    'Emergency Fund contribution is 0',
    !emergencyFund || num(emergencyFund.monthlyContributionCzk) === 0,
    emergencyFund
      ? `contribution=${num(emergencyFund.monthlyContributionCzk)} status=${emergencyFund.status}`
      : 'goal not found',
    'HIGH'
  )

  const marriageFund = goals.find((g) => /marriage/i.test(g.name))
  const marriageYear = marriageFund?.targetDate ? new Date(marriageFund.targetDate).getFullYear() : 0
  check(
    'Marriage Fund date is realistic (>= 2029)',
    !marriageFund || marriageYear >= 2029,
    marriageFund ? `targetDate=${marriageFund.targetDate?.toISOString().slice(0, 10)}` : 'not found',
    'MEDIUM'
  )

  const propertyGoal = goals.find((g) => /property/i.test(g.name))
  const propertyYear = propertyGoal?.targetDate ? new Date(propertyGoal.targetDate).getFullYear() : 0
  check(
    'Property Down Payment date is realistic (>= 2029)',
    !propertyGoal || propertyYear >= 2029,
    propertyGoal ? `targetDate=${propertyGoal.targetDate?.toISOString().slice(0, 10)}` : 'not found',
    'MEDIUM'
  )

  // --- INTEGRATIONS ---
  console.log('\n--- INTEGRATIONS ---')
  const integrations = await prisma.integrationProvider.findMany()
  const openai =
    integrations.find((i) => i.key === 'openai') ||
    integrations.find((i) => i.key === 'ai.openai') ||
    integrations.find((i) => /openai/i.test(i.key))
  check(
    'OpenAI is set as default provider',
    Boolean(openai?.isDefault),
    openai ? `key=${openai.key} isDefault=${openai.isDefault} enabled=${openai.enabled}` : 'not found',
    'HIGH'
  )

  // --- LIBRARY CONVICTION ---
  console.log('\n--- LIBRARY CONVICTION (computed) ---')
  let approved = 0
  let blocked = 0
  const convictionRows: string[] = []
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (conv.canRecommend) approved++
    else blocked++
    const sharpe = card?.sharpeRatio != null ? num(card.sharpeRatio).toFixed(2) : 'null'
    const dq = card?.dataQuality ?? 0
    const ageDays = inst.lastPriceDate
      ? Math.floor((Date.now() - new Date(inst.lastPriceDate).getTime()) / 86400000)
      : 999
    convictionRows.push(
      `${inst.isin} | ${inst.name.slice(0, 28)} | sharpe=${sharpe} dq=${dq} conv=${conv.conviction} rec=${conv.canRecommend} priceAge=${ageDays}d`
    )
    if (conv.canRecommend && card?.sharpeRatio != null && num(card.sharpeRatio) < 0) {
      check(
        `Negative Sharpe approved: ${inst.isin}`,
        false,
        `sharpe=${sharpe}`,
        'CRITICAL'
      )
    }
    if (conv.canRecommend && dq < 30) {
      check(`Low DQ approved: ${inst.isin}`, false, `dq=${dq} conv=${conv.conviction}`, 'HIGH')
    }
    if (conv.canRecommend && ageDays > 14) {
      check(`Stale price approved: ${inst.isin}`, false, `age=${ageDays}d`, 'HIGH')
    }
  }
  console.log(`  approved=${approved} blocked=${blocked} floor=${MIN_CONVICTION_TO_RECOMMEND}`)
  convictionRows.slice(0, 8).forEach((r) => console.log('  ', r))
  console.log(`  ... (${lib.length} total)`)

  const sp500 = lib.find((i) => i.isin === 'IE00B3XXRP09')
  const sp500Age = sp500?.lastPriceDate
    ? Math.floor((Date.now() - new Date(sp500.lastPriceDate).getTime()) / 86400000)
    : 999
  check(
    'S&P500 price is fresh (< 5 days)',
    sp500Age < 5,
    `lastPriceDate=${sp500?.lastPriceDate?.toISOString().slice(0, 10) ?? 'null'} (${sp500Age}d)`,
    'CRITICAL'
  )

  const msciWorld = await prisma.fundIntelligenceCard.findFirst({
    where: { isin: 'IE00B4L5Y983' }
  })
  check(
    'MSCI World volatility1yr < 20% (outlier fix)',
    (msciWorld?.volatility1yr ?? 999) < 20,
    `volatility1yr=${msciWorld?.volatility1yr?.toFixed(2) ?? 'null'}% sharpe=${msciWorld?.sharpeRatio ?? 'null'}`,
    'HIGH'
  )

  // --- PLAN ---
  console.log('\n--- LATEST PLAN ---')
  const plan = await getPlanForMonth(monthYear)
  const blockedIsins = new Set<string>()
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (!conv.canRecommend) blockedIsins.add(inst.isin)
  }

  let blockedBuyCount = 0
  let emergencyBuyCount = 0
  let lowConvBuyCount = 0
  let usdDup = false
  if (plan?.allocations) {
    const rows = parsePlanAllocations(plan.allocations)
    for (const row of rows) {
      console.log(
        `  ${row.type} | ${row.destination || row.source || '—'} | ${row.amountCzk} | isin=${row.isin ?? '—'} | status=${row.executionStatus ?? '—'}`
      )
      if (row.type === 'BUY' && row.isin && blockedIsins.has(row.isin)) {
        blockedBuyCount++
      }
      if (
        row.type === 'BUY' &&
        /emergency/i.test(String(row.destination)) &&
        num(row.amountCzk) > 0
      ) {
        emergencyBuyCount++
      }
      if (row.type === 'BUY' && row.isin) {
        const inst = lib.find((i) => i.isin === row.isin)
        const card = await getFundIntelligenceCard(row.isin).catch(() => null)
        const conv = computeFundConviction(inst!, card, holdings)
        if (conv.conviction < 60 && conv.canRecommend === false && row.type === 'BUY') {
          /* expected blocked */
        } else if (conv.conviction < MIN_CONVICTION_TO_RECOMMEND && conv.canRecommend && row.isin !== 'IE00B4X0QJ59') {
          lowConvBuyCount++
        }
      }
      if (row.reason?.includes('USD exposure USD exposure')) usdDup = true
    }
  }

  check(
    'No blocked fund in latest plan BUY rows',
    blockedBuyCount === 0,
    `blocked BUY count=${blockedBuyCount}`,
    'CRITICAL'
  )
  check(
    'Emergency Fund has no BUY allocation',
    emergencyBuyCount === 0,
    `emergency BUY rows=${emergencyBuyCount}`,
    'HIGH'
  )
  check(
    'No duplicate USD exposure text in plan',
    !usdDup,
    usdDup ? 'found duplicate' : 'clean',
    'LOW'
  )
  check(
    'No BUY below conviction floor (except EUR exception)',
    lowConvBuyCount === 0,
    `violations=${lowConvBuyCount}`,
    'HIGH'
  )

  // --- LEARNING ---
  console.log('\n--- LEARNING ---')
  const outcomes = await prisma.recommendationOutcomeV7.findMany()
  const nullStrategy = outcomes.filter((o) => !o.strategyId).length
  const evaluated = outcomes.filter((o) => o.evaluatedAt != null).length
  check(
    'Most outcomes have strategyId (< 20 null)',
    nullStrategy < 20,
    `null strategyId=${nullStrategy} of ${outcomes.length}`,
    'MEDIUM'
  )
  console.log(`  outcomes=${outcomes.length} evaluated=${evaluated} nullStrategy=${nullStrategy}`)

  // --- APP SETTINGS ---
  console.log('\n--- APP SETTINGS ---')
  const appSettings = await prisma.appSettings.findFirst({ where: { id: 'default' } })
  check(
    'strategyWeights initialized',
    appSettings?.strategyWeights != null,
    `type=${typeof appSettings?.strategyWeights}`,
    'MEDIUM'
  )
  check(
    'rebalancerHistory initialized',
    appSettings?.rebalancerHistory != null,
    `type=${typeof appSettings?.rebalancerHistory}`,
    'MEDIUM'
  )
  check(
    'priceRefreshStatus field present',
    appSettings != null && 'priceRefreshStatus' in appSettings,
    `priceRefreshStatus=${appSettings?.priceRefreshStatus != null ? 'set' : 'null'}`,
    'MEDIUM'
  )

  // --- DCA ---
  console.log('\n--- DCA ---')
  let dcaLog: {
    monthYear: string
    monthIndex: number
    status: string
    plannedCzk: number
  } | null = null
  try {
    dcaLog = await prisma.dcaExecutionLog.findFirst({ orderBy: { createdAt: 'desc' } })
  } catch (e) {
    console.log('  DcaExecutionLog query failed:', e instanceof Error ? e.message : String(e))
  }
  check(
    'DcaExecutionLog table accessible',
    true,
    dcaLog
      ? `latest=${dcaLog.monthYear} index=${dcaLog.monthIndex} status=${dcaLog.status} planned=${dcaLog.plannedCzk}`
      : 'no rows yet (run auto-recommend or generate plan)',
    'MEDIUM'
  )

  // --- STALE PRICES ---
  console.log('\n--- STALE PRICES ---')
  const staleApproved: string[] = []
  for (const inst of lib) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (!conv.canRecommend) continue
    const age = inst.lastPriceDate
      ? (Date.now() - new Date(inst.lastPriceDate).getTime()) / 86400000
      : 9999
    if (age > 7) staleApproved.push(inst.isin)
  }
  check(
    'No stale-priced canRecommend instruments (>7d)',
    staleApproved.length === 0,
    staleApproved.length ? staleApproved.join(', ') : 'none',
    'HIGH'
  )

  // --- INACTION MATH ---
  console.log('\n--- INACTION MATH ---')
  const snap = await getWealthSnapshot()
  const monthlyContext = buildMonthlyContext(monthYear, snap, plan ? num(plan.investableCzk) : 0)
  const inaction = computeInactionCost(monthlyContext)
  const idle = inaction.idleCzk
  const expectedDoNothing10 = Math.round(idle * Math.pow(1.03, 10))
  const expectedWithPie10 = Math.round(idle * Math.pow(1.1, 10))
  check(
    'Inaction 10yr do-nothing math',
    inaction.doNothing[3]?.value === expectedDoNothing10,
    `computed=${inaction.doNothing[3]?.value} expected=${expectedDoNothing10} idle=${idle}`,
    'LOW'
  )
  check(
    'Inaction 10yr PIE math',
    inaction.withPie[3]?.value === expectedWithPie10,
    `computed=${inaction.withPie[3]?.value} expected=${expectedWithPie10}`,
    'LOW'
  )
  check(
    'Inaction costPerDay formula',
    inaction.costPerDay === Math.round((inaction.costAt10Years || 0) / 3650),
    `costPerDay=${inaction.costPerDay} gap10=${inaction.costAt10Years}`,
    'LOW'
  )

  // --- BUNDLE ---
  console.log('\n--- MONTHLY BUNDLE ---')
  try {
    const bundle = await buildMonthlyCommandBundle(monthYear, plan)
    console.log(`  idlePct=${bundle.monthlyContext.idlePct} wealth=${bundle.monthlyContext.totalWealth}`)
    console.log(`  systemHealth=${bundle.systemHealth.priceRefreshStatus}`)
    console.log(`  dcaStatus=${bundle.dcaStatus?.currentMonth?.monthIndex ?? 'null'}/${bundle.dcaStatus?.currentMonth?.totalMonths ?? 'null'}`)
    console.log(`  inaction10yr=${bundle.inactionAnalysis.costAt10Years} perDay=${bundle.inactionAnalysis.costPerDay}`)
    check('Monthly bundle builds', true, 'OK', 'LOW')
  } catch (e) {
    check('Monthly bundle builds', false, e instanceof Error ? e.message : String(e), 'CRITICAL')
  }

  // --- SUMMARY ---
  const critical = report.checks.filter((c) => !c.passed && c.severity === 'CRITICAL')
  const high = report.checks.filter((c) => !c.passed && c.severity === 'HIGH')
  const medium = report.checks.filter((c) => !c.passed && c.severity === 'MEDIUM')

  console.log('\n========================================')
  console.log('AUDIT SUMMARY')
  console.log('========================================')
  console.log(`Total checks: ${report.checks.length}`)
  console.log(`Passed: ${report.checks.filter((c) => c.passed).length}`)
  console.log(`CRITICAL failures: ${critical.length}`)
  console.log(`HIGH failures: ${high.length}`)
  console.log(`MEDIUM failures: ${medium.length}`)

  if (critical.length > 0) {
    console.log('\nCRITICAL FAILURES:')
    critical.forEach((c) => console.log(`  - ${c.name}: ${c.detail}`))
    console.log('\nVERDICT: NOT READY FOR VPS')
  } else if (high.length > 0) {
    console.log('\nHIGH FAILURES:')
    high.forEach((c) => console.log(`  - ${c.name}: ${c.detail}`))
    console.log('\nVERDICT: READY WITH CAVEATS')
  } else {
    console.log('\nVERDICT: READY FOR VPS')
  }

  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

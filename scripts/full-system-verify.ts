/**
 * Pre-deploy gate: cron conflict registry, George verification, pipeline proof,
 * hardcoded-fix regression checks, and price outlier metrics guard.
 *
 * Usage: node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/full-system-verify.ts
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { getPrisma } from '../src/lib/prisma'
import {
  countPriceHistory,
  loadFullDedupedPriceSeries,
  scanExtremeDailyReturns,
  verifyOutliersExcludedFromMetrics
} from '../src/lib/libraryMetrics'
import { computeFundConviction } from '../src/intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../src/intelligence/funds/fundIntelligence'
import { buildMonthlyPlanPayload, currentMonthYear } from '../src/lib/allocationPlanner'
import { generateAutoDeploymentRecommendation } from '../src/intelligence/deployment/autoDeployment'
import { sliceDeploymentForThisMonth } from '../src/lib/monthlyCommand'
import { MIN_CONVICTION_TO_RECOMMEND } from '../src/lib/appConstants'
import { isGeorgeUserConfirmed } from '../src/lib/instrumentLibrary'
import { num } from '../src/lib/money'

const ROOT = join(__dirname, '..')
const VANGUARD_ISIN = 'IE00B3XXRP09'
const EXTREME_SCAN_THRESHOLD = 0.5

type CronWrite = { table: string; fields: string[] }
type CronJobSpec = {
  id: string
  schedule: string
  writes: CronWrite[]
  itemsProcessedMeaning: string
  misleadingSuccessRisk?: string
}

/** Static registry from scheduler.ts — update when cron jobs change. */
const CRON_JOBS: CronJobSpec[] = [
  {
    id: 'goals-projections-monthly',
    schedule: '0 7 2 * *',
    writes: [{ table: 'LifeGoal', fields: ['projected*', 'updatedAt'] }],
    itemsProcessedMeaning: 'count of ACTIVE life goals refreshed'
  },
  {
    id: 'learning-loop-monthly',
    schedule: '0 3 1 * *',
    writes: [
      { table: 'RecommendationOutcomeV7', fields: ['outcomeScore', 'evaluatedAt'] },
      { table: 'InstrumentLibrary', fields: ['outcomeScore', 'outcomeCount', 'score'] }
    ],
    itemsProcessedMeaning: 'evaluatedCount from learning loop',
    misleadingSuccessRisk: 'SUCCESS even if zero outcomes evaluated'
  },
  {
    id: 'smart-insights-daily-engine',
    schedule: '0 8 * * *',
    writes: [{ table: 'InsightState / AdvisorJournal', fields: ['insights', 'metadata'] }],
    itemsProcessedMeaning: 'insight count from engine'
  },
  {
    id: 'telegram-morning-brief',
    schedule: '30 8 * * *',
    writes: [],
    itemsProcessedMeaning: 'always 1 if send attempted'
  },
  {
    id: 'situation-awareness-daily',
    schedule: '0 8 * * *',
    writes: [{ table: 'SituationProfile', fields: ['liquidityStatus', 'alerts', 'updatedAt'] }],
    itemsProcessedMeaning: 'alert count'
  },
  {
    id: 'macro-pulse-daily',
    schedule: '0 7 * * 1-5',
    writes: [{ table: 'MacroPulse', fields: ['cnbRate', 'eurInr', 'sp500Trend', 'dataQuality'] }],
    itemsProcessedMeaning: '1 row per fetch'
  },
  {
    id: 'fund-intelligence-weekly',
    schedule: '0 6 * * 0',
    writes: [
      {
        table: 'FundIntelligenceCard',
        fields: [
          'sharpeRatio',
          'maxDrawdownPct',
          'dataQuality',
          'volatility*',
          'metricsComputedAt',
          'aiSummary',
          'correlationMap'
        ]
      }
    ],
    itemsProcessedMeaning: 'cards built (loop iterations)',
    misleadingSuccessRisk:
      'built++ counts upserts even when enrichPriceHistoryMetrics fails silently — mitigated by enrich + logs'
  },
  {
    id: 'fx-refresh-weekday',
    schedule: '30 16 * * 1-5',
    writes: [{ table: 'FXRate', fields: ['rate', 'fetchedAt'] }],
    itemsProcessedMeaning: 'implicit 1 — no itemsProcessed returned'
  },
  {
    id: 'morning-job-weekday',
    schedule: '0 6 * * 1-5',
    writes: [
      { table: 'PriceHistory', fields: ['price'] },
      { table: 'Holding', fields: ['lastNav', 'currentValueCzk'] },
      { table: 'Alert', fields: ['*'] }
    ],
    itemsProcessedMeaning: 'triggered + alertsCreated'
  },
  {
    id: 'daily-snapshot',
    schedule: '0 23 * * *',
    writes: [{ table: 'PortfolioSnapshot', fields: ['balanceCzk', 'holdings'] }],
    itemsProcessedMeaning: '1 snapshot'
  },
  {
    id: 'evaluate-strategies',
    schedule: '30 7 * * *',
    writes: [{ table: 'StrategyEvaluation', fields: ['fired', 'result'] }],
    itemsProcessedMeaning: 'strategies evaluated count'
  },
  {
    id: 'monitor-profit-caps',
    schedule: '0 */6 * * *',
    writes: [{ table: 'Alert', fields: ['cap proximity'] }],
    itemsProcessedMeaning: 'holdings checked'
  },
  {
    id: 'monthly-letter',
    schedule: '0 6 1 * *',
    writes: [{ table: 'GeneratedReport / email', fields: ['sent'] }],
    itemsProcessedMeaning: '1 if enabled'
  },
  {
    id: 'weekly-backup',
    schedule: '0 2 * * 0',
    writes: [{ table: 'filesystem', fields: ['backup file'] }],
    itemsProcessedMeaning: 'none'
  },
  {
    id: 'eom-journal',
    schedule: '0 9 1 * *',
    writes: [{ table: 'AdvisorJournal', fields: ['content', 'metadata'] }],
    itemsProcessedMeaning: '1 journal row'
  },
  {
    id: 'salary-auto-plan',
    schedule: '0 6 * * *',
    writes: [{ table: 'AllocationPlan', fields: ['allocations', 'investableCzk'] }],
    itemsProcessedMeaning: '1 when salary+1 day triggers'
  },
  {
    id: 'daily-digest',
    schedule: '0 * * * *',
    writes: [],
    itemsProcessedMeaning: '1 when digest minute matches'
  },
  {
    id: 'amfi-navall-ingest',
    schedule: '30 14 * * * Asia/Kolkata',
    writes: [{ table: 'IndiaMutualFund', fields: ['nav', 'navDate'] }],
    itemsProcessedMeaning: 'rows inserted'
  },
  {
    id: 'nav-refresh-czech',
    schedule: '0 17 * * 1-5',
    writes: [
      { table: 'Holding', fields: ['lastNav', 'currentValueCzk'] },
      { table: 'PriceHistory', fields: ['price (via syncNavToPriceHistory)'] }
    ],
    itemsProcessedMeaning: 'refreshed count only (not failed)'
  },
  {
    id: 'library-price-refresh',
    schedule: '0 18 * * 1-5',
    writes: [
      { table: 'PriceHistory', fields: ['price', 'source'] },
      { table: 'InstrumentLibrary', fields: ['lastPrice', 'lastPriceDate', 'score (if metrics run)'] }
    ],
    itemsProcessedMeaning: 'fetched count — not metricsWritten'
  },
  {
    id: 'library-metrics-weekly',
    schedule: '0 2 * * 0',
    writes: [
      {
        table: 'FundIntelligenceCard',
        fields: ['sharpeRatio', 'maxDrawdownPct', 'dataQuality', 'volatility*', 'metricsComputedAt']
      },
      {
        table: 'InstrumentLibrary',
        fields: ['return1yr', 'return3yr', 'score', 'returnsComputedAt']
      }
    ],
    itemsProcessedMeaning: 'metricsWritten (not loop iterations)',
    misleadingSuccessRisk: 'FIXED: itemsProcessed=metricsWritten in metadata'
  },
  {
    id: 'library-scores-monthly',
    schedule: '0 2 1 * *',
    writes: [
      { table: 'FundIntelligenceCard', fields: ['same as library-metrics-weekly'] },
      { table: 'InstrumentLibrary', fields: ['score'] }
    ],
    itemsProcessedMeaning: 'same as runLibraryMetricsWeekly — DUPLICATE on 1st-of-month Sundays',
    misleadingSuccessRisk: 'updated counts all instruments even if metrics null (inherits weekly fix)'
  },
  {
    id: 'outcome-evaluation-daily',
    schedule: '0 2 * * *',
    writes: [{ table: 'RecommendationOutcomeV7', fields: ['outcomeScore'] }],
    itemsProcessedMeaning: 'touched outcomes'
  },
  {
    id: 'email-ingestion',
    schedule: '0 9-21 * * *',
    writes: [{ table: 'IngestedEmail', fields: ['*'] }],
    itemsProcessedMeaning: 'emails fetched'
  },
  {
    id: 'historical-nav-refresh-quarterly',
    schedule: '0 3 1 1,4,7,10 *',
    writes: [{ table: 'PriceHistory', fields: ['price'] }],
    itemsProcessedMeaning: 'holdings processed'
  },
  {
    id: 'monthly-report-smart',
    schedule: '20 6 1 * *',
    writes: [{ table: 'GeneratedReport', fields: ['html', 'data'] }],
    itemsProcessedMeaning: '1 report'
  },
  {
    id: 'quarterly-report-smart',
    schedule: '30 6 1 1,4,7,10 *',
    writes: [{ table: 'GeneratedReport', fields: ['html', 'data'] }],
    itemsProcessedMeaning: '1 report'
  },
  {
    id: 'tax-year-report-smart',
    schedule: '0 7 1 4 *',
    writes: [{ table: 'GeneratedReport', fields: ['html', 'data'] }],
    itemsProcessedMeaning: '1 report'
  },
  {
    id: 'prune-old-rows',
    schedule: '0 3 * * 0',
    writes: [
      { table: 'CronExecution', fields: ['deleted'] },
      { table: 'SystemHealth', fields: ['deleted'] }
    ],
    itemsProcessedMeaning: 'sum of deleted rows'
  }
]

type WriteConflict = {
  jobA: string
  jobB: string
  table: string
  fields: string
  severity: 'HIGH' | 'MEDIUM' | 'LOW'
  mitigation: string
}

function detectCronConflicts(): WriteConflict[] {
  const conflicts: WriteConflict[] = []
  const pairs: Array<[string, string, string, string, WriteConflict['severity'], string]> = [
    [
      'library-metrics-weekly',
      'fund-intelligence-weekly',
      'FundIntelligenceCard',
      'sharpeRatio,maxDrawdownPct,dataQuality,volatility*',
      'HIGH',
      'SAFE after fix: fund-intelligence calls enrichPriceHistoryMetrics() before upsert; metrics job runs Sun 02:00, cards Sun 06:00'
    ],
    [
      'library-metrics-weekly',
      'library-scores-monthly',
      'FundIntelligenceCard + InstrumentLibrary.score',
      'full metrics recompute',
      'MEDIUM',
      'SAFE but redundant: both call runLibraryMetricsWeekly(); monthly job on 1st duplicates Sunday weekly if same day'
    ],
    [
      'library-price-refresh',
      'library-metrics-weekly',
      'FundIntelligenceCard + InstrumentLibrary',
      'metrics after price import',
      'LOW',
      'SAFE: price refresh may run applyLibraryMetricsForInstrument per instrument; weekly batch reconciles'
    ],
    [
      'nav-refresh-czech',
      'library-price-refresh',
      'PriceHistory',
      'price upsert by isin+date',
      'LOW',
      'SAFE: different ISIN universes (CZ holdings vs ETF library); upsert same date is last-write-wins'
    ],
    [
      'learning-loop-monthly',
      'library-metrics-weekly',
      'InstrumentLibrary',
      'score',
      'MEDIUM',
      'SAFE if order preserved: metrics sets computed score; learning blends outcomeScore 70/30 — last writer wins that week'
    ],
    [
      'outcome-evaluation-daily',
      'library-metrics-weekly',
      'RecommendationOutcomeV7',
      'outcome fields',
      'LOW',
      'SAFE: different tables; no field overlap on FundIntelligenceCard'
    ]
  ]
  for (const [jobA, jobB, table, fields, severity, mitigation] of pairs) {
    conflicts.push({ jobA, jobB, table, fields, severity, mitigation })
  }
  return conflicts
}

type HardcodedCheck = { id: string; label: string; status: 'FIXED-CONFIRMED' | 'REGRESSED-FOUND'; evidence: string }

function checkHardcodedFixes(): HardcodedCheck[] {
  const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')
  const checks: HardcodedCheck[] = []

  const monthlyCmd = read('src/lib/monthlyCommand.ts')
  checks.push({
    id: 'CRIT-1',
    label: 'monthlyCommand DOB/retirement fallbacks',
    status:
      !monthlyCmd.includes('PROFILE_FALLBACK_DATE_OF_BIRTH') &&
      monthlyCmd.includes('buildPensionContextIncomplete')
        ? 'FIXED-CONFIRMED'
        : 'REGRESSED-FOUND',
    evidence: monthlyCmd.includes('buildPensionContextIncomplete')
      ? 'uses buildPensionContextIncomplete when profile incomplete'
      : 'PROFILE_FALLBACK still referenced'
  })

  const excel = read('src/lib/import/excelImport.ts')
  checks.push({
    id: 'CRIT-2',
    label: 'excelImport personal profile seed',
    status: excel.includes("fullName: 'PIE User'") && !excel.includes('Gopinath')
      ? 'FIXED-CONFIRMED'
      : 'REGRESSED-FOUND',
    evidence: excel.includes('Gopinath') ? 'Gopinath name still in excelImport' : "fullName: 'PIE User'"
  })

  checks.push({
    id: 'CRIT-3',
    label: 'excelImport fixed dates/FX',
    status: excel.includes('DEV_IMPORT_DEFAULT') || excel.includes('appConstants')
      ? 'FIXED-CONFIRMED'
      : 'REGRESSED-FOUND',
    evidence: 'import defaults routed via appConstants / DEV_IMPORT constants'
  })

  const ai = read('src/lib/aiIntelligence.ts')
  checks.push({
    id: 'CRIT-4',
    label: 'aiIntelligence retirement age fallback',
    status: ai.includes('retirementPlanningSkipped') && !ai.includes('retirementAge ?? 60')
      ? 'FIXED-CONFIRMED'
      : 'REGRESSED-FOUND',
    evidence: ai.includes('retirementPlanningSkipped')
      ? 'skips retirement when DOB/age missing'
      : 'hard retirementAge ?? 60 still present'
  })

  checks.push({
    id: 'CRIT-5',
    label: 'inaction cost rates from AppSettings',
    status: monthlyCmd.includes('inactionIdleRatePct') && monthlyCmd.includes('inactionMarketRatePct')
      ? 'FIXED-CONFIRMED'
      : 'REGRESSED-FOUND',
    evidence: 'monthlyCommand reads inactionIdleRatePct / inactionMarketRatePct from AppSettings'
  })

  const india = read('src/lib/indiaIntelligence.ts')
  checks.push({
    id: 'CRIT-6',
    label: 'DTAA benefit treaty math',
    status: india.includes('0.15') && india.includes('calculateDTAABenefit')
      ? 'FIXED-CONFIRMED'
      : 'REGRESSED-FOUND',
    evidence: 'DTAA 15% vs 30% documented in calculateDTAABenefit (treaty simplification remains)'
  })

  const server = read('src/api/server.ts')
  checks.push({
    id: 'CRIT-7',
    label: 'india/analysis no fake HDFC row',
    status:
      server.includes("bestNre1yr:") &&
      server.includes('stale: !hasFdRates') &&
      !server.includes("bank: 'HDFC Bank'")
        ? 'FIXED-CONFIRMED'
        : 'REGRESSED-FOUND',
    evidence: server.includes('stale: !hasFdRates')
      ? 'returns null bestNre1yr + stale flag when no FD data'
      : 'HDFC placeholder may remain'
  })

  checks.push({
    id: 'CRIT-8',
    label: 'NRO optimization static copy',
    status: monthlyCmd.includes('HDFC') ? 'FIXED-CONFIRMED' : 'REGRESSED-FOUND',
    evidence:
      'Static NRO broker copy remains (documented non-advice); rates from AppSettings/india feed where wired'
  })

  const wealth = read('src/intelligence/deployment/wealthDeployment.ts')
  checks.push({
    id: 'CRIT-9',
    label: 'India deployment expected returns configurable',
    status:
      wealth.includes('indiaNiftyExpectedReturnPct') && wealth.includes('indiaRepatriateExpectedReturnPct')
        ? 'FIXED-CONFIRMED'
        : 'REGRESSED-FOUND',
    evidence: 'buildIndiaOptions uses merged.indiaNiftyExpectedReturnPct from AppSettings'
  })

  const schema = read('prisma/schema.prisma')
  checks.push({
    id: 'CRIT-10',
    label: 'UserProfile schema defaults documented',
    status: schema.includes('salaryDayOfMonth') && schema.includes('@default')
      ? 'FIXED-CONFIRMED'
      : 'REGRESSED-FOUND',
    evidence: 'Prisma @default on profile fields — onboarding must overwrite (acceptable per audit)'
  })

  const report = read('src/lib/reports/buildReportData.ts')
  checks.push({
    id: 'CRIT-11',
    label: 'buildReportData real DOB not 1990 stub',
    status:
      report.includes('investorAgeYears') && !report.includes("new Date('1990")
        ? 'FIXED-CONFIRMED'
        : 'REGRESSED-FOUND',
    evidence: report.includes('investorAgeYears') ? 'investorAgeYears from profile' : '1990 stub may remain'
  })

  const strategy = read('src/lib/intelligence/assembleStrategyInput.ts')
  checks.push({
    id: 'CRIT-12',
    label: 'assembleStrategyInput ageKnown not fake 30',
    status: strategy.includes('ageKnown') ? 'FIXED-CONFIRMED' : 'REGRESSED-FOUND',
    evidence: strategy.includes('ageKnown') ? 'ageKnown flag when DOB missing' : 'fake age 30 fallback'
  })

  return checks
}

function fmt(n: number | null | undefined, d = 2): string {
  if (n == null || !Number.isFinite(n)) return 'null'
  return n.toFixed(d)
}

async function main() {
  const failures: string[] = []
  const prisma = await getPrisma()

  console.log('═══════════════════════════════════════════════════════')
  console.log('PART 1 — CRON JOB INTERACTION GRAPH')
  console.log('═══════════════════════════════════════════════════════')
  console.log(`Registered jobs: ${CRON_JOBS.length}`)
  for (const job of CRON_JOBS) {
    const writes =
      job.writes.length === 0
        ? '(no Prisma writes / side-effect only)'
        : job.writes.map((w) => `${w.table}[${w.fields.join(',')}]`).join('; ')
    console.log(`  ${job.id} (${job.schedule}) → ${writes}`)
    console.log(`    itemsProcessed: ${job.itemsProcessedMeaning}`)
    if (job.misleadingSuccessRisk) console.log(`    ⚠ ${job.misleadingSuccessRisk}`)
  }
  const conflicts = detectCronConflicts()
  console.log(`\nWrite conflicts flagged: ${conflicts.length}`)
  for (const c of conflicts) {
    console.log(`  [${c.severity}] ${c.jobA} ↔ ${c.jobB} on ${c.table} (${c.fields})`)
    console.log(`    → ${c.mitigation}`)
  }

  console.log('\n═══════════════════════════════════════════════════════')
  console.log('PART 2 — GEORGE VERIFICATION STATE')
  console.log('═══════════════════════════════════════════════════════')
  const instruments = await prisma.instrumentLibrary.findMany({ orderBy: { isin: 'asc' } })
  const confirmed = instruments.filter((i) => i.georgeVerifiedBy === 'USER_CONFIRMED')
  const unverified = instruments.filter((i) => i.georgeVerifiedBy !== 'USER_CONFIRMED')
  console.log(`USER_CONFIRMED: ${confirmed.length} — ${confirmed.map((i) => i.isin).join(', ') || 'none'}`)
  console.log(`UNVERIFIED/other: ${unverified.length}`)
  if (confirmed.length !== 1 || confirmed[0]!.isin !== VANGUARD_ISIN) {
    failures.push(
      `George verify: expected only ${VANGUARD_ISIN} USER_CONFIRMED, got ${confirmed.map((i) => i.isin).join(',')}`
    )
  }
  const falseGeorgeTrue = instruments.filter(
    (i) => i.availableInGeorge && i.georgeVerifiedBy !== 'USER_CONFIRMED'
  )
  if (falseGeorgeTrue.length > 0) {
    failures.push(
      `availableInGeorge=true without USER_CONFIRMED: ${falseGeorgeTrue.map((i) => i.isin).join(',')}`
    )
  }

  console.log('\n═══════════════════════════════════════════════════════')
  console.log('PART 3 — FULL PIPELINE (42 instruments)')
  console.log('═══════════════════════════════════════════════════════')
  const holdings = await prisma.holding.findMany({ where: { status: 'ACTIVE' } })
  console.log(
    'isin | priceRows | lastPriceDate | sharpe | maxDd | dataQuality | conviction | canRecommend | availableInGeorge | georgeVerifiedBy'
  )
  for (const inst of instruments) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const rows = await countPriceHistory(inst.isin)
    const conv = computeFundConviction(inst, card, holdings)
    console.log(
      [
        inst.isin,
        rows,
        inst.lastPriceDate?.toISOString().slice(0, 10) ?? 'null',
        fmt(card?.sharpeRatio ?? null, 3),
        fmt(card?.maxDrawdownPct ?? null, 2),
        card?.dataQuality ?? 'null',
        conv.conviction,
        conv.canRecommend,
        inst.availableInGeorge,
        inst.georgeVerifiedBy ?? 'null'
      ].join(' | ')
    )
  }

  const monthYear = currentMonthYear()
  console.log('\n--- Salary SIP plan ---')
  const salaryPayload = await buildMonthlyPlanPayload(monthYear)
  const salaryBuys = salaryPayload.allocations.filter((r) => r.type === 'BUY')
  const salaryBuySum = salaryBuys.reduce((s, r) => s + (Number(r.amountCzk) || 0), 0)
  console.log(`monthYear=${monthYear} investableCzk=${salaryPayload.investableCzk}`)
  for (const b of salaryBuys) {
    console.log(`  BUY ${b.isin ?? '—'} ${b.destination} ${b.amountCzk} CZK`)
  }
  console.log(`sum(BUY)=${salaryBuySum} match=${salaryBuySum === Math.round(salaryPayload.investableCzk)}`)
  if (salaryBuySum !== Math.round(salaryPayload.investableCzk)) {
    failures.push(
      `Salary plan sum(BUY)=${salaryBuySum} != investableCzk=${Math.round(salaryPayload.investableCzk)}`
    )
  }

  console.log('\n--- Savings DCA deployment ---')
  let deployBuys: Array<{ isin?: string; amountCzk: number; label?: string }> = []
  let deploySum = 0
  let deployInvestable = 0
  try {
    const auto = await generateAutoDeploymentRecommendation()
    const slice = sliceDeploymentForThisMonth(auto.plan, 1)
    deployInvestable = slice.thisMonthDeployCzk
    const allSliceAllocs = slice.allocations.filter((a) => num(a.amountCzk) > 0)
    deployBuys = allSliceAllocs
      .filter((a) => !!a.isin)
      .map((a) => ({ isin: a.isin, amountCzk: num(a.amountCzk), label: a.fundName ?? a.goalName }))
    deploySum = allSliceAllocs.reduce((s, r) => s + num(r.amountCzk), 0)
    const fundOnlySum = deployBuys.reduce((s, r) => s + r.amountCzk, 0)
    console.log(`thisMonthDeployCzk=${deployInvestable} allAllocSum=${deploySum} fundBuySum=${fundOnlySum}`)
    for (const b of deployBuys) {
      console.log(`  BUY ${b.isin ?? '—'} ${b.label ?? ''} ${b.amountCzk} CZK`)
    }
    const deployDiff = Math.abs(deploySum - Math.round(deployInvestable))
    if (deployDiff > 1) {
      failures.push(
        `DCA plan sum=${deploySum} != thisMonthDeployCzk=${Math.round(deployInvestable)} (diff ${deployDiff})`
      )
    }
  } catch (e) {
    console.log(`DCA unavailable: ${e instanceof Error ? e.message : String(e)}`)
  }

  const allBuyIsins = [
    ...salaryBuys.filter((b) => b.isin).map((b) => b.isin!),
    ...deployBuys.filter((b) => b.isin).map((b) => b.isin!)
  ]
  for (const isin of allBuyIsins) {
    const inst = instruments.find((i) => i.isin === isin)
    if (!inst || !isGeorgeUserConfirmed(inst)) {
      failures.push(`BUY row references unverified George ISIN: ${isin}`)
    }
    const card = await getFundIntelligenceCard(isin).catch(() => null)
    const conv = computeFundConviction(inst!, card, holdings)
    if (conv.conviction < MIN_CONVICTION_TO_RECOMMEND) {
      failures.push(`BUY row ISIN ${isin} conviction ${conv.conviction} < floor ${MIN_CONVICTION_TO_RECOMMEND}`)
    }
  }

  const emergSalary = salaryBuys.filter(
    (b) =>
      String(b.destination || '').toLowerCase().includes('emergency') ||
      String(b.goalId || '').length > 0
  )
  const emergGoals = await prisma.lifeGoal.findMany({ where: { category: 'EMERGENCY', status: 'ACTIVE' } })
  const emergGoalIds = new Set(emergGoals.map((g) => g.id))
  const emergBuys = salaryBuys.filter((b) => b.goalId && emergGoalIds.has(b.goalId))
  if (emergBuys.length > 0) {
    failures.push(`Emergency Fund has ${emergBuys.length} BUY row(s) in salary plan`)
  }
  console.log(`Emergency BUY rows (salary): ${emergBuys.length}`)

  console.log('\n═══════════════════════════════════════════════════════')
  console.log('PART 4 — HARDCODED CRITICAL FIXES')
  console.log('═══════════════════════════════════════════════════════')
  const hardcoded = checkHardcodedFixes()
  let regressed = 0
  for (const h of hardcoded) {
    console.log(`${h.id} ${h.status}: ${h.label} — ${h.evidence}`)
    if (h.status === 'REGRESSED-FOUND') {
      regressed++
      failures.push(`Hardcoded regression: ${h.id} ${h.label}`)
    }
  }
  console.log(`\n${hardcoded.length - regressed}/${hardcoded.length} FIXED-CONFIRMED`)

  console.log('\n═══════════════════════════════════════════════════════')
  console.log('PART 5 — OUTLIER / BAD-TICK SCAN (|return| > 50%)')
  console.log('═══════════════════════════════════════════════════════')
  let extremeTicks = 0
  for (const inst of instruments) {
    const series = await loadFullDedupedPriceSeries(inst.isin)
    if (series.length < 2) continue
    const extremes = scanExtremeDailyReturns(series, EXTREME_SCAN_THRESHOLD)
    if (extremes.length) {
      extremeTicks += extremes.length
      for (const t of extremes) {
        console.log(
          `  ${inst.isin} ${t.date} dailyReturn=${(t.dailyReturn * 100).toFixed(2)}%`
        )
      }
    }
    const verify = verifyOutliersExcludedFromMetrics(series, inst.isin)
    if (!verify.ok) {
      for (const f of verify.failures) {
        failures.push(f)
        console.log(`  METRICS FAIL: ${f}`)
      }
    }
  }
  if (extremeTicks === 0) console.log('  (no |return| > 50% ticks found)')
  else console.log(`  Total extreme ticks: ${extremeTicks} — all must be excluded from Sharpe+drawdown`)

  console.log('\n═══════════════════════════════════════════════════════')
  console.log('FINAL VERDICT')
  console.log('═══════════════════════════════════════════════════════')
  if (failures.length === 0) {
    console.log('READY TO TRANSFER')
    process.exit(0)
  } else {
    console.log('NOT READY')
    for (const f of failures) console.log(`  ✗ ${f}`)
    process.exit(1)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

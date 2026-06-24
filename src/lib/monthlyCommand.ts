import type { AllocationPlan } from '@prisma/client'
import { toAscii } from './allocationPlanner'
import { parsePlanAllocations } from './allocationPlanSchema'
import type { AllocationRow, BuyRow } from './allocationRowTypes'
import { num } from './money'
import type { TotalPortfolioXRay } from './portfolioXRay'
import { getDeploymentContext } from '../intelligence/deployment/wealthDeployment'
import type {
  DeploymentAllocation,
  DeploymentPlan
} from '../intelligence/deployment/wealthDeployment'
import { generateAutoDeploymentRecommendation } from '../intelligence/deployment/autoDeployment'
import { buildIndiaOptions } from '../intelligence/deployment/wealthDeployment'
import {
  buildGoalRealityChecks,
  getWealthSnapshot,
  type GoalRealityCheck
} from '../intelligence/goals/goalsEngine'
import { ensureSituationProfile } from '../intelligence/situation/situationEngine'
import type { SystemHealthSummary } from './priceRefreshHealth'
import type { DcaStatusResponse } from './dcaExecution'
import { loadAllLibrary } from './instrumentLibrary'
import {
  FX_FALLBACK_RATES,
  INACTION_IDLE_SAVINGS_RATE_ANNUAL,
  INACTION_MARKET_ASSUMPTION_RATE_ANNUAL
} from './appConstants'

export type MoneyPoolStatus = 'SLEEPING' | 'NEEDS_DECISION' | 'ACTIVE' | 'WORKING'

export interface MoneyPool {
  id: 'SAVINGS' | 'INDIA' | 'SALARY' | 'INVESTED'
  label: string
  amountCzk: number
  status: MoneyPoolStatus
  meta: string
}

export interface MonthlyContext {
  monthYear: string
  totalWealth: number
  pools: MoneyPool[]
  idlePct: number
  workingPct: number
}

export interface DeploymentMonthSlice {
  monthIndex: number
  totalMonths: number
  thisMonthDeployCzk: number
  remainingAfterMonthCzk: number
  allocations: DeploymentAllocation[]
  timeHorizon: string
  recommendation: string
}

export interface CombinedImpactGoal {
  goalName: string
  beforePct: number
  afterPct: number
  deltaPp: number
}

export interface CombinedImpact {
  goalProgressAfter: CombinedImpactGoal[]
  trueEquityBefore: number
  trueEquityAfter: number
  trueEquityAfterDca3Mo: number | null
  eurExposureBefore: number
  eurExposureAfter: number
  targetEquityPct: number
}

export interface NroOptimizationOption {
  name: string
  expectedReturnPct: number
  suggestedSipInr?: number
  rationale: string
  funds?: Array<{
    name: string
    expenseRatio: number
    platform: string
    nriFriendly?: boolean
    notes?: string
  }>
  platforms?: Array<{ name: string; nriFriendly: boolean; notes: string }>
  tax: string
  liquidity?: string
  risk?: string
  minAmountInr?: number
  tenure?: string
  maxPerYear?: number
  process?: string
}

export interface NroOptimization {
  balanceInr: number
  balanceCzk: number
  currentRatePct: number
  currentAnnualReturnInr: number
  options: NroOptimizationOption[]
  pieRecommendation: string
  urgencyNote: string
  type: 'NRO_OPTIMIZATION'
  urgency: 'LOW' | 'MEDIUM' | 'HIGH'
  potentialGainCzk: number
  nroBalanceCzk: number
  nroBalanceInr: number
  message: string
}

export interface IndiaMonthlyContext {
  balanceCzk: number
  balanceInr: number
  nreBalanceInr: number
  nreBalanceCzk: number
  nroBalanceInr: number
  nroBalanceCzk: number
  recommendation: string
  pieRecommendation: string
  nroOptimization?: NroOptimization | null
}

export interface InactionScenarioPoint {
  years: number
  value: number
}

export interface InactionAnalysis {
  idleCzk: number
  doNothing: InactionScenarioPoint[]
  withPie: InactionScenarioPoint[]
  costAt10Years: number
  costPerMonth: number
  costPerDay: number
  salaryYearsLost: number | null
  message: string
  /** Annual % used for "do nothing" column (from AppSettings, for UI labels). */
  idleRatePctAnnual: number
  /** Annual % used for "PIE deploys" column (from AppSettings, for UI labels). */
  marketRatePctAnnual: number
}

export interface PensionStateBonus {
  eligible: boolean
  rule: string
  maxBonusCzk: number
  maxBonusMonthly: number
  requiredMonthlyCzk: number
  optimalMonthlyCzk: number
  message: string
  disclaimer: string
}

export interface PensionContext {
  balanceCzk: number
  accountType: 'PENSION'
  lockedUntil: string | null
  yearsLocked: number | null
  monthlyContributionCzk: number
  projectedAtRetirement: number | null
  recommendation: string
  /** When DOB or retirement age is missing — user-facing guidance (ASCII). */
  message: string | null
  stateBonus: PensionStateBonus
}

export interface ExecutionSummary {
  totalRows: number
  completedRows: number
  skippedRows: number
  pendingRows: number
  completionPct: number
  totalExecutedCzk: number
}

export interface MonthlyCommandBundle {
  monthlyContext: MonthlyContext
  deploymentContext: Awaited<ReturnType<typeof getDeploymentContext>> | null
  deploymentPlan: DeploymentMonthSlice | null
  deploymentUnavailable: boolean
  deploymentError?: string
  indiaContext: IndiaMonthlyContext
  portfolioXRay: TotalPortfolioXRay | null
  salaryPlan: AllocationPlan | null
  combinedImpact: CombinedImpact | null
  inactionAnalysis: InactionAnalysis
  pensionContext: PensionContext
  realityChecks: GoalRealityCheck[]
  executionSummary: ExecutionSummary | null
  systemHealth: SystemHealthSummary
  dcaStatus: DcaStatusResponse | null
}

function dcaMonthsFromHorizon(th: string): number {
  if (th === 'DCA_3M') return 3
  if (th === 'DCA_6M') return 6
  if (th === 'DCA_12M') return 12
  return 1
}

export function sliceDeploymentForThisMonth(
  plan: DeploymentPlan,
  monthIndex = 1
): DeploymentMonthSlice {
  const totalMonths = dcaMonthsFromHorizon(plan.timeHorizon)
  const scale = 1 / totalMonths
  const thisMonthDeployCzk = Math.round(plan.deployingCzk * scale)
  const allocations = plan.allocations.map((a) => ({
    ...a,
    amountCzk: Math.round(a.amountCzk * scale),
    percentage: Math.round(a.percentage * scale * 10) / 10
  }))
  const remainingAfterMonthCzk = Math.max(
    0,
    Math.round(plan.availableCzk - plan.keepingCzk - thisMonthDeployCzk)
  )
  return {
    monthIndex,
    totalMonths,
    thisMonthDeployCzk,
    remainingAfterMonthCzk,
    allocations,
    timeHorizon: plan.timeHorizon,
    recommendation: plan.recommendation
  }
}

function poolMeta(status: MoneyPoolStatus, amount: number): string {
  if (status === 'SLEEPING') return amount > 50_000 ? 'Sleeping ~3%' : amount > 0 ? 'Above emergency' : 'Deployed'
  if (status === 'NEEDS_DECISION') return amount > 100_000 ? 'Needs decision' : 'Review options'
  if (status === 'ACTIVE') return 'Investable'
  return amount > 0 ? 'Working' : 'No holdings'
}

export function buildMonthlyContext(
  monthYear: string,
  snap: Awaited<ReturnType<typeof getWealthSnapshot>>,
  salaryInvestableCzk: number
): MonthlyContext {
  const indiaTotal = snap.indiaNRECzk + snap.indiaNROCzk + snap.indiaFDCzk
  const savingsPool = snap.czechSavingsCzk
  const invested = snap.czechFundsCzk
  const pools: MoneyPool[] = [
    {
      id: 'SAVINGS',
      label: 'Czech savings',
      amountCzk: savingsPool,
      status: 'SLEEPING',
      meta: poolMeta('SLEEPING', savingsPool)
    },
    {
      id: 'INDIA',
      label: 'India NRE/NRO',
      amountCzk: indiaTotal,
      status: 'NEEDS_DECISION',
      meta: poolMeta('NEEDS_DECISION', indiaTotal)
    },
    {
      id: 'SALARY',
      label: 'Monthly salary',
      amountCzk: Math.round(salaryInvestableCzk),
      status: 'ACTIVE',
      meta: poolMeta('ACTIVE', salaryInvestableCzk)
    },
    {
      id: 'INVESTED',
      label: 'Czech funds',
      amountCzk: invested,
      status: 'WORKING',
      meta: poolMeta('WORKING', invested)
    }
  ]
  const totalWealth = snap.totalNetWorthCzk
  const workingPct =
    totalWealth > 0 ? Math.round((invested / totalWealth) * 1000) / 10 : 0
  const idlePct = Math.max(0, Math.round((100 - workingPct) * 10) / 10)
  return { monthYear, totalWealth, pools, idlePct, workingPct }
}

function buildNroOptimization(nroBalanceCzk: number, inrPerCzk: number): NroOptimization | null {
  if (nroBalanceCzk <= 50_000) return null
  const balanceInr = Math.round(nroBalanceCzk * inrPerCzk)
  const currentRatePct = 3.5
  const fdRatePct = 7.1
  const currentAnnualReturnInr = Math.round(balanceInr * (currentRatePct / 100))
  const fdAnnualReturnInr = Math.round(balanceInr * (fdRatePct / 100))
  const annualGainInr = fdAnnualReturnInr - currentAnnualReturnInr
  const potentialGainCzk = Math.round(nroBalanceCzk * ((fdRatePct - currentRatePct) / 100))

  return {
    balanceInr,
    balanceCzk: Math.round(nroBalanceCzk),
    currentRatePct,
    currentAnnualReturnInr,
    nroBalanceCzk: Math.round(nroBalanceCzk),
    nroBalanceInr: balanceInr,
    type: 'NRO_OPTIMIZATION',
    urgency: 'MEDIUM',
    potentialGainCzk,
    urgencyNote: toAscii(
      `${balanceInr.toLocaleString('en-IN')} INR at ${currentRatePct}% = ${currentAnnualReturnInr.toLocaleString('en-IN')} INR/year. ` +
        `At ${fdRatePct}% FD = ${fdAnnualReturnInr.toLocaleString('en-IN')} INR/year. Difference: ${annualGainInr.toLocaleString('en-IN')} INR/year just by switching to better FD. Takes 10 minutes.`
    ),
    pieRecommendation: toAscii(
      'Use HDFC Securities or ICICI Direct for NRI MF investment. Both support NRO account funding. Zerodha available via offline NRI process. Avoid Groww/Kuvera until NRI support confirmed. Split NRO: 50% UTI Nifty 50 SIP, 50% HDFC NRO FD at 7.1%.'
    ),
    message: toAscii(
      `NRO ${balanceInr.toLocaleString('en-IN')} INR is earning ~${currentRatePct}% — costing you ${annualGainInr.toLocaleString('en-IN')} INR/year vs a better FD.`
    ),
    options: [
      {
        name: 'Nifty 50 Index Fund SIP',
        expectedReturnPct: 13,
        suggestedSipInr: 10000,
        rationale: toAscii('Start small. 12-14% CAGR historical.'),
        funds: [
          { name: 'UTI Nifty 50 Index Fund', expenseRatio: 0.2, platform: 'HDFC Securities', nriFriendly: true, notes: 'NRI account supported, KYC via HDFC bank' },
          { name: 'Nippon India Nifty 50', expenseRatio: 0.2, platform: 'ICICI Direct', nriFriendly: true, notes: 'NRI trading account, online KYC available' }
        ],
        platforms: [
          { name: 'HDFC Securities', nriFriendly: true, notes: 'NRI account supported, KYC via HDFC bank' },
          { name: 'ICICI Direct', nriFriendly: true, notes: 'NRI trading account, online KYC available' },
          { name: 'Zerodha (NRI account)', nriFriendly: true, notes: 'Zerodha supports NRI via offline process' },
          { name: 'Groww', nriFriendly: false, notes: 'Limited NRI support — verify before opening' }
        ],
        tax: toAscii('10% LTCG after 1 year on gains over 1L INR'),
        liquidity: toAscii('T+1 redemption'),
        risk: toAscii('Market risk — can drop 20-30% in bad year')
      },
      {
        name: 'NRO Fixed Deposit (better bank)',
        expectedReturnPct: 7.1,
        rationale: toAscii('HDFC/ICICI NRO FD: 7.1% vs ~3.5% savings'),
        minAmountInr: 10000,
        tenure: toAscii('1 year'),
        tax: toAscii('30% TDS on interest (DTAA may reduce)'),
        liquidity: toAscii('Premature withdrawal possible (penalty)'),
        risk: toAscii('None — guaranteed')
      },
      {
        name: 'Transfer to NRE FD',
        expectedReturnPct: 7.0,
        rationale: toAscii(
          'NRO to NRE transfer: tax-free interest on NRE, fully repatriable. No limit on current-income transfers (salary, rent, dividends). Capital transfers need CA certificate.'
        ),
        tax: toAscii('Zero tax on NRE interest'),
        process: toAscii(
          'Form 15CA/15CB required for transfers above 5,00,000 INR. CA certificate needed for capital repatriation.'
        )
      }
    ]
  }
}

async function buildIndiaMonthlyContext(
  nroBalanceCzk: number,
  nreBalanceCzk: number,
  inrPerCzk: number
): Promise<IndiaMonthlyContext> {
  const [india, situation] = await Promise.all([buildIndiaOptions(), ensureSituationProfile()])
  const nre = india.options.find((o) => o.id === 'NRE_FD')
  const balanceCzk = nre?.amountCzk ?? nreBalanceCzk
  const balanceInr = nre?.amountInr ?? Math.round(nreBalanceCzk * inrPerCzk)
  const nroBalanceInr = Math.round(nroBalanceCzk * inrPerCzk)
  const jobTransitionMonths = situation.expectedJobTransitionMonths ?? 12
  let pieRecommendation = india.recommendation
  if (situation.jobSearchActive && jobTransitionMonths <= 12) {
    pieRecommendation = toAscii(
      `PIE recommendation: Keep as NRE FD this month. Reason: Job search active and transition window ~${jobTransitionMonths} months. Keep liquid. Review when offer received.`
    )
  }

  const nroOptimization = buildNroOptimization(nroBalanceCzk, inrPerCzk)

  return {
    balanceCzk,
    balanceInr,
    nreBalanceInr: balanceInr,
    nreBalanceCzk: Math.round(nreBalanceCzk || balanceCzk),
    nroBalanceInr,
    nroBalanceCzk: Math.round(nroBalanceCzk),
    recommendation: india.recommendation,
    pieRecommendation,
    nroOptimization
  }
}

export async function computeInactionCost(
  context: MonthlyContext,
  monthlySalaryCzk?: number
): Promise<InactionAnalysis> {
  const { getPrisma } = await import('./prisma')
  const prisma = await getPrisma()
  let savingsRate = INACTION_IDLE_SAVINGS_RATE_ANNUAL
  let marketRate = INACTION_MARKET_ASSUMPTION_RATE_ANNUAL
  try {
    const appSettings = await prisma.appSettings.findUnique({ where: { id: 'default' } })
    if (appSettings) {
      if (appSettings.inactionIdleRatePct != null && Number.isFinite(appSettings.inactionIdleRatePct)) {
        savingsRate = appSettings.inactionIdleRatePct / 100
      }
      if (appSettings.inactionMarketRatePct != null && Number.isFinite(appSettings.inactionMarketRatePct)) {
        marketRate = appSettings.inactionMarketRatePct / 100
      }
    }
  } catch {
    /* table missing or DB error — keep constants */
  }
  const idleCzk = context.pools
    .filter((p) => p.status === 'SLEEPING' || p.status === 'NEEDS_DECISION')
    .reduce((sum, p) => sum + p.amountCzk, 0)

  const years = [1, 3, 5, 10]

  const doNothing = years.map((y) => ({
    years: y,
    value: Math.round(idleCzk * Math.pow(1 + savingsRate, y))
  }))

  const withPie = years.map((y) => ({
    years: y,
    value: Math.round(idleCzk * Math.pow(1 + marketRate, y))
  }))

  const costAt10Years = withPie[3]!.value - doNothing[3]!.value
  const costPerMonth = Math.round(costAt10Years / 120)
  const costPerDay = Math.round(costAt10Years / 3650)
  const annualSalary = monthlySalaryCzk && monthlySalaryCzk > 0 ? monthlySalaryCzk * 12 : null
  const salaryYearsLost =
    annualSalary && annualSalary > 0 ? Math.round((costAt10Years / annualSalary) * 10) / 10 : null

  return {
    idleCzk,
    doNothing,
    withPie,
    costAt10Years,
    costPerMonth,
    costPerDay,
    salaryYearsLost,
    idleRatePctAnnual: Math.round(savingsRate * 1000) / 10,
    marketRatePctAnnual: Math.round(marketRate * 1000) / 10,
    message: toAscii(
      `Every day you wait costs ~${costPerDay.toLocaleString('cs-CZ')} Kč in future wealth.`
    )
  }
}

export function buildPensionContext(
  balanceCzk: number,
  dateOfBirth: Date,
  retirementAge: number,
  monthlyContributionCzk = 0
): PensionContext {
  const dob = new Date(dateOfBirth)
  const lockedUntil = new Date(dob)
  lockedUntil.setFullYear(dob.getFullYear() + retirementAge)
  const now = new Date()
  const yearsLocked = Math.max(0, Math.ceil((lockedUntil.getTime() - now.getTime()) / (365.25 * 86400000)))
  const projectedAtRetirement = Math.round(balanceCzk * Math.pow(1.06, yearsLocked))
  const lockedLabel = lockedUntil.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })

  return {
    balanceCzk: Math.round(balanceCzk),
    accountType: 'PENSION',
    lockedUntil: lockedUntil.toISOString(),
    yearsLocked,
    monthlyContributionCzk: Math.round(monthlyContributionCzk),
    projectedAtRetirement,
    recommendation: toAscii(
      `Locked until retirement (age ${retirementAge}, ~${lockedLabel}). PIE cannot deploy this money. ` +
        'Consider: employer pension contribution matching if available at Garrett Motion. ' +
        'Czech supplementary pension (doplňkové penzijní spoření): state adds 20% of monthly contribution up to 3,400 Kč/year (verify at mfcr.cz).'
    ),
    message: null,
    stateBonus: {
      eligible: true,
      rule: '20% of monthly contribution',
      maxBonusCzk: 3400,
      maxBonusMonthly: 283,
      requiredMonthlyCzk: 500,
      optimalMonthlyCzk: 1700,
      message: toAscii(
        'Czech state adds 20% of your monthly DPS contribution up to 3,400 Kč/year (contribute at least 1,700 Kč/month for maximum state bonus)'
      ),
      disclaimer: toAscii('Rules as of 2026. Verify at mfcr.cz for current amounts.')
    }
  }
}

export function buildPensionContextIncomplete(balanceCzk: number, message: string): PensionContext {
  return {
    balanceCzk: Math.round(balanceCzk),
    accountType: 'PENSION',
    lockedUntil: null,
    yearsLocked: null,
    monthlyContributionCzk: 0,
    projectedAtRetirement: null,
    recommendation: message,
    message,
    stateBonus: {
      eligible: false,
      rule: '',
      maxBonusCzk: 0,
      maxBonusMonthly: 0,
      requiredMonthlyCzk: 0,
      optimalMonthlyCzk: 0,
      message: toAscii('Complete your profile (date of birth + retirement age) to estimate state bonus.'),
      disclaimer: toAscii('Rules as of 2026. Verify at mfcr.cz for current amounts.')
    }
  }
}


export function computeExecutionSummary(
  plan: AllocationPlan | null,
  deploymentPlan: DeploymentMonthSlice | null,
  dcaStatus?: DcaStatusResponse | null
): ExecutionSummary | null {
  if (!plan) return null
  const rows = parsePlanAllocations(plan.allocations).filter(
    (r): r is AllocationRow => r.type === 'BUY' || r.type === 'SELL'
  )
  const deployRows = (deploymentPlan?.allocations ?? []).filter((a) => num(a.amountCzk) > 0)

  let completedRows = rows.filter((r) => r.executionStatus === 'DONE').length
  let skippedRows = rows.filter((r) => r.executionStatus === 'SKIPPED').length
  let totalExecutedCzk = rows.reduce(
    (s, r) => s + (r.executionStatus === 'DONE' ? num(r.executedAmountCzk ?? r.amountCzk) : 0),
    0
  )

  const dcaMonth = dcaStatus?.currentMonth
  if (deployRows.length > 0 && dcaMonth) {
    if (dcaMonth.status === 'EXECUTED' || dcaMonth.status === 'PARTIAL') {
      completedRows += deployRows.length
      totalExecutedCzk += num(dcaMonth.executedCzk)
    } else if (dcaMonth.status === 'SKIPPED') {
      skippedRows += deployRows.length
    }
  }

  const totalRows = rows.length + deployRows.length
  const completionPct = totalRows > 0 ? Math.round((completedRows / totalRows) * 100) : 0

  return {
    totalRows,
    completedRows,
    skippedRows,
    pendingRows: Math.max(0, totalRows - completedRows - skippedRows),
    completionPct,
    totalExecutedCzk: Math.round(totalExecutedCzk)
  }
}

function isEquityIsin(isin: string, lib: { isin: string; category?: string | null }[]): boolean {
  const inst = lib.find((i) => i.isin === isin)
  const cat = String(inst?.category || '').toUpperCase()
  return cat === 'EQUITY' || cat === 'COMMODITY' || isin.startsWith('IE00B3') || isin.startsWith('IE00B4')
}

function isEurIsin(isin: string): boolean {
  return isin === 'IE00B4X0QJ59' || isin.toUpperCase().includes('EUROPE')
}

function sumEquityFlowCzk(
  rows: { isin?: string; amountCzk: number }[],
  lib: { isin: string; category?: string | null }[]
): number {
  return rows.reduce((s, r) => {
    if (!r.isin || !isEquityIsin(r.isin, lib)) return s
    return s + num(r.amountCzk)
  }, 0)
}

function sumEurFlowCzk(rows: { isin?: string; amountCzk: number }[]): number {
  return rows.reduce((s, r) => {
    if (!r.isin || !isEurIsin(r.isin)) return s
    return s + num(r.amountCzk)
  }, 0)
}

export async function buildCombinedImpact(
  snap: Awaited<ReturnType<typeof getWealthSnapshot>>,
  salaryPlan: AllocationPlan | null,
  deploySlice: DeploymentMonthSlice | null,
  xRay: TotalPortfolioXRay | null,
  targetEquityPct: number
): Promise<CombinedImpact | null> {
  if (!xRay) return null
  const lib = await loadAllLibrary()
  const goals = snap.goalCoverage
  const salaryRows =
    salaryPlan?.allocations != null
      ? parsePlanAllocations(salaryPlan.allocations).filter((r): r is BuyRow => r.type === 'BUY')
      : []
  const deployRows = deploySlice?.allocations ?? []

  const boostByGoal = new Map<string, number>()
  for (const row of salaryRows) {
    const name = row.destination || ''
    if (!name) continue
    boostByGoal.set(name, (boostByGoal.get(name) || 0) + num(row.amountCzk))
  }
  const goalProgressAfter: CombinedImpactGoal[] = goals.map((g) => {
    const boost = boostByGoal.get(g.goalName) || 0
    const target = g.targetCzk
    const beforePct = g.fundedPct
    const afterRaw = target > 0 ? Math.min(100, ((g.currentCzk + boost) / target) * 100) : 100
    const afterPct = Math.round(afterRaw * 10) / 10
    return {
      goalName: g.goalName,
      beforePct,
      afterPct,
      deltaPp: Math.round((afterPct - beforePct) * 10) / 10
    }
  })

  const totalCzk = xRay.totalCzk
  const salaryEquity = sumEquityFlowCzk(salaryRows, lib)
  const deployEquity = sumEquityFlowCzk(deployRows, lib)
  const monthEquity = salaryEquity + deployEquity
  const trueEquityBefore = xRay.trueEquityPct
  const trueEquityAfter =
    totalCzk > 0
      ? Math.round((trueEquityBefore + (monthEquity / totalCzk) * 100) * 10) / 10
      : trueEquityBefore

  let trueEquityAfterDca3Mo: number | null = null
  if (deploySlice && deploySlice.totalMonths >= 3) {
    const fullDeployEquity = sumEquityFlowCzk(
      deployRows.map((r) => ({
        ...r,
        amountCzk: Math.round(r.amountCzk * deploySlice.totalMonths)
      })),
      lib
    )
    trueEquityAfterDca3Mo =
      totalCzk > 0
        ? Math.round((trueEquityBefore + (fullDeployEquity / totalCzk) * 100) * 10) / 10
        : trueEquityBefore
  }

  const { buildWisdomContext } = await import('../intelligence/wisdom/wisdomEngine')
  const wisdom = await buildWisdomContext().catch(() => null)
  const eurBefore = wisdom?.eurExposurePct ?? 0
  const eurMonthFlow = sumEurFlowCzk([...salaryRows, ...deployRows])
  const eurAfter =
    totalCzk > 0
      ? Math.round((eurBefore + (eurMonthFlow / totalCzk) * 100) * 10) / 10
      : eurBefore

  return {
    goalProgressAfter,
    trueEquityBefore,
    trueEquityAfter,
    trueEquityAfterDca3Mo,
    eurExposureBefore: eurBefore,
    eurExposureAfter: eurAfter,
    targetEquityPct
  }
}

export async function buildMonthlyCommandBundle(
  monthYear: string,
  salaryPlan: AllocationPlan | null,
  profile?: {
    dateOfBirth: Date | null
    retirementAge: number | null
    monthlyNetIncomeCzk?: unknown
  } | null
): Promise<MonthlyCommandBundle> {
  const salaryInvestable = salaryPlan ? num(salaryPlan.investableCzk) : 0

  const [snap, situation, realityChecks, priceHealth, dcaStatus] = await Promise.all([
    getWealthSnapshot(),
    ensureSituationProfile().catch(() => null),
    buildGoalRealityChecks().catch(() => [] as GoalRealityCheck[]),
    import('./priceRefreshHealth').then((m) => m.computeLivePriceRefreshHealth()),
    import('./dcaExecution').then((m) => m.getDcaStatus()).catch(() => null)
  ])

  const { getFXRates } = await import('./fetchers')
  const fxRaw = await getFXRates().catch(() => ({ ...FX_FALLBACK_RATES }))
  const eurInr = num(fxRaw.EURINR) || FX_FALLBACK_RATES.EURINR
  const eurCzk = num(fxRaw.EURCZK) || FX_FALLBACK_RATES.EURCZK
  const inrPerCzk = eurInr / eurCzk

  const indiaContext = await buildIndiaMonthlyContext(
    snap.indiaNROCzk,
    snap.indiaNRECzk,
    inrPerCzk
  )
  const monthlyContext = buildMonthlyContext(monthYear, snap, salaryInvestable)
  const monthlySalary =
    profile?.monthlyNetIncomeCzk != null ? num(profile.monthlyNetIncomeCzk as never) : undefined
  const inactionAnalysis = await computeInactionCost(monthlyContext, monthlySalary)

  const pensionReady = profile?.dateOfBirth != null && profile?.retirementAge != null
  const pensionContext = pensionReady
    ? buildPensionContext(
        snap.czechPensionCzk,
        profile!.dateOfBirth as Date,
        profile!.retirementAge as number,
        0
      )
    : buildPensionContextIncomplete(
        snap.czechPensionCzk,
        toAscii(
          'Complete your profile (date of birth + retirement age) to see pension projections.'
        )
      )

  const userOverride =
    salaryPlan?.userOverride && typeof salaryPlan.userOverride === 'object'
      ? salaryPlan.userOverride
      : null

  let deploymentContext: Awaited<ReturnType<typeof getDeploymentContext>> | null = null
  let deploymentPlan: DeploymentMonthSlice | null = null
  let deploymentUnavailable = false
  let deploymentError: string | undefined
  let portfolioXRay: TotalPortfolioXRay | null = null

  try {
    const [ctx, auto] = await Promise.all([
      getDeploymentContext(),
      generateAutoDeploymentRecommendation()
    ])
    deploymentContext = ctx
    portfolioXRay = ctx.totalPortfolioXRay
    if (auto.plan.deployingCzk > 0 && auto.plan.allocations.length > 0) {
      const monthIndex = dcaStatus?.currentMonth?.monthIndex ?? 1
      deploymentPlan = sliceDeploymentForThisMonth(auto.plan, monthIndex)
    }
    void situation
  } catch (e) {
    deploymentUnavailable = true
    deploymentError = toAscii(e instanceof Error ? e.message : 'Deployment data unavailable')
    try {
      deploymentContext = await getDeploymentContext()
      portfolioXRay = deploymentContext.totalPortfolioXRay
    } catch {
      deploymentContext = null
    }
  }

  const { getMergedSettings } = await import('./appSettingsMerge')
  const { realPrisma } = await import('./prisma')
  const merged = await getMergedSettings(realPrisma)
  const targetEq = num(merged.targetEquityPct) || 65

  const combinedImpact = await buildCombinedImpact(
    snap,
    salaryPlan,
    deploymentPlan,
    portfolioXRay,
    targetEq
  )

  const executionSummary = computeExecutionSummary(salaryPlan, deploymentPlan, dcaStatus)

  return {
    monthlyContext,
    deploymentContext,
    deploymentPlan,
    deploymentUnavailable,
    deploymentError,
    indiaContext,
    portfolioXRay,
    salaryPlan,
    combinedImpact,
    inactionAnalysis,
    pensionContext,
    realityChecks,
    executionSummary,
    systemHealth: priceHealth.systemHealth,
    dcaStatus
  }
}

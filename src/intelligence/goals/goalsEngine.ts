import type { Account, LifeGoal, MacroPulse, PrismaClient } from '@prisma/client'
import { Prisma } from '@prisma/client'

/** Decimal math (Prisma uses decimal.js under the hood). */
const Decimal = Prisma.Decimal
type Decimal = Prisma.Decimal
import { getPrisma } from '../../lib/prisma'
import { num, d } from '../../lib/money'
import { accountToCzk, accountsToCzk, type FxSnapshot } from '../../lib/accountToCzk'
import { getFXRates } from '../../lib/fetchers'
import { FX_FALLBACK_RATES } from '../../lib/appConstants'
import { indiaMfAllocationPieces } from '../../lib/calculations'
import type { InstrumentLibrary } from '@prisma/client'
import { aiRouterAsk } from '../../lib/integrations/ai/router'
import { envAnthropicApiKey, envOpenaiApiKey } from '../../lib/integrations/env-fallback'
import { getLatestMacroPulse } from '../macro/macroPulse'
import { toAscii } from '../../lib/allocationPlanner'
import { parsePlanAllocations } from '../../lib/allocationPlanSchema'
import type { BuyRow } from '../../lib/allocationRowTypes'
import { loadAllLibrary } from '../../lib/instrumentLibrary'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'

function logGoals(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[Goals] ${msg}`)
}

function logGoalsWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[Goals] ${msg}`)
}

function dec(v: number | string | null | undefined): Decimal {
  if (v == null) return new Decimal(0)
  return new Decimal(v)
}

function decNum(v: Decimal): number {
  const n = v.toNumber()
  return Number.isFinite(n) ? n : 0
}

export type OnTrackStatus = 'ON_TRACK' | 'BEHIND' | 'AHEAD' | 'AT_RISK' | 'COMPLETED'

export interface ScenarioResult {
  label: string
  monthlyContribution: number
  monthsToTarget: number
  completionDate: Date
  totalPaid: number
  totalInterest?: number
}

export interface LoanAnalysis {
  propertyPrice: number
  downPaymentNeeded: number
  loanAmount: number
  monthlyEmi: number
  investmentAmount: number
  investmentReturn: number
  netWorthWithLoan: number
  netWorthWithoutLoan: number
  benefitOfLoan: number
  recommendation: string
  breakEvenRatePct: number
}

export interface GoalProjection {
  goalId: string
  goalName: string
  targetAmountCzk: number
  currentAmountCzk: number
  remainingCzk: number
  monthlyContribution: number
  monthlyNeeded: number
  monthlyDelta: number
  monthsToTarget: number
  projectedCompletionDate: Date
  onTrackStatus: OnTrackStatus
  progressPct: number
  scenarioBase?: ScenarioResult
  scenarioAlt?: ScenarioResult
  loanAnalysis?: LoanAnalysis
}

export interface GoalAllocation {
  goalId: string
  goalName: string
  category: string
  priority: number
  allocatedCzk: number
  monthlyNeeded: number
  reasoning: string
  recommendedVehicle: string
}

export interface GoalAllocationResult {
  totalInvestable: number
  totalAllocated: number
  unallocated: number
  allocations: GoalAllocation[]
  warnings: string[]
}

export interface ScenarioComparison {
  scenario1Label: string
  scenario2Label: string
  goals: {
    goalName: string
    scenario1Months: number
    scenario2Months: number
    monthsSaved: number
    scenario1Date: Date
    scenario2Date: Date
  }[]
  totalWealthScenario1: number
  totalWealthScenario2: number
  wealthDifference: number
  recommendation: string
}

const STRATEGY_VEHICLE: Record<string, string> = {
  CASH_SAVE: 'Czech savings account',
  LIQUID_FUND: 'Sporoinvest or short-term bond fund',
  BALANCED_FUND: 'ERSTE Balanced or Sporobond mix',
  EQUITY_FUND: 'Vanguard S&P500 or Top Stocks',
  LOAN_PLUS_INVEST: 'Invest in Balanced fund, use returns for EMI'
}

const VEHICLE_LIBRARY_HINTS: Record<string, string[]> = {
  'Czech savings account': [],
  'Sporoinvest or short-term bond fund': ['sporoinvest', 'bond', 'short'],
  'ERSTE Balanced or Sporobond mix': ['balanced', 'sporobond', 'erste'],
  'Vanguard S&P500 or Top Stocks': ['vanguard', 's&p', 'top stock', 'equity'],
  'Invest in Balanced fund, use returns for EMI': ['balanced', 'sporobond']
}

export type GoalBalanceContext = {
  fx: FxSnapshot
  accounts: Account[]
  totalLiquidCzk: number
  totalInvestedCzk: number
  totalSavingsCzk: number
  czechSavingsCzk: number
  czechPensionCzk: number
  indiaNreCzk: number
  indiaNroCzk: number
  indiaFdCzk: number
  unlinkedIndiaAccountsCzk: number
  emergencyTargetCzk: number
  vehicleTargetCzk: number
  linkedIdsGlobal: Set<string>
  /** Current-month NOTE row amounts parked toward each goal (savings). */
  parkedNoteCzkByGoalId: Record<string, number>
}

export type GoalCoverageRow = {
  goalName: string
  targetCzk: number
  currentCzk: number
  fundedPct: number
  status: 'FULLY_FUNDED' | 'PARTIALLY_FUNDED' | 'NOT_STARTED'
  surplusCzk: number
}

export interface WealthSnapshot {
  totalNetWorthCzk: number
  czechFundsCzk: number
  czechSavingsCzk: number
  czechPensionCzk: number
  indiaNRECzk: number
  indiaNROCzk: number
  indiaFDCzk: number
  goalCoverage: GoalCoverageRow[]
  totalSleepingCzk: number
  sleepingOpportunityCost: number
  deploymentRecommendation: string
}

function accountTypeUpper(a: Account): string {
  return String(a.type || '').toUpperCase()
}

function isCzechSavingsAccount(a: Account): boolean {
  if (accountTypeUpper(a) !== 'SAVINGS') return false
  const country = String(a.country || 'CZ').toUpperCase()
  const cur = String(a.currency || 'CZK').toUpperCase()
  return country === 'CZ' || cur === 'CZK'
}

function isSavingsTypeAccount(a: Account): boolean {
  return accountTypeUpper(a) === 'SAVINGS'
}

/** CZK balance for goal math — uses balanceCzkSnapshot when set (Shape B). */
function accountCzkBalance(a: Account, fx: FxSnapshot): number {
  const cur = String(a.currency || 'CZK').toUpperCase()
  if (cur === 'CZK') {
    const local = num(a.balanceLocal)
    const snap = a.balanceCzkSnapshot != null ? num(a.balanceCzkSnapshot) : 0
    return Math.max(local, snap)
  }
  try {
    return num(accountToCzk(a, fx))
  } catch {
    return 0
  }
}

function sumAccountsCzk(accounts: Account[], fx: FxSnapshot): number {
  return accounts.reduce((s, a) => s + accountCzkBalance(a, fx), 0)
}

function sumAccountsByIds(ids: string[], accounts: Account[], fx: FxSnapshot): number {
  if (!ids.length) return 0
  const set = new Set(ids)
  return sumAccountsCzk(accounts.filter((a) => set.has(a.id)), fx)
}

/** Build context from accounts + FX only (holdings/invested may be zero until full async build). */
export function synthesizeGoalBalanceContextFromAccounts(
  accounts: Account[],
  fx: FxSnapshot,
  activeGoals: LifeGoal[] = [],
  profileEmergencyTarget = 0
): GoalBalanceContext {
  const czechSavingsCzk = sumAccountsCzk(accounts.filter(isCzechSavingsAccount), fx)
  const totalSavingsCzk = sumAccountsCzk(accounts.filter(isSavingsTypeAccount), fx)

  let czechPensionCzk = 0
  let indiaNreCzk = 0
  let indiaNroCzk = 0
  let indiaFdCzk = 0
  const linkedIdsGlobal = new Set<string>()
  for (const g of activeGoals) {
    for (const id of g.linkedAccountIds ?? []) linkedIdsGlobal.add(id)
  }

  for (const a of accounts) {
    const czk = accountCzkBalance(a, fx)
    const t = accountTypeUpper(a)
    if (t === 'PENSION') czechPensionCzk += czk
    if (t === 'NRE') indiaNreCzk += czk
    if (t === 'NRO') indiaNroCzk += czk
    if (t === 'FIXED_DEPOSIT') indiaFdCzk += czk
  }

  let unlinkedIndiaAccountsCzk = 0
  for (const a of accounts) {
    const t = accountTypeUpper(a)
    if ((t === 'NRE' || t === 'NRO') && !linkedIdsGlobal.has(a.id)) {
      unlinkedIndiaAccountsCzk += accountCzkBalance(a, fx)
    }
  }

  const liquidTypes = new Set(['SAVINGS', 'NRE', 'NRO', 'CASH', 'CURRENT', 'BROKERAGE_CASH'])
  const totalLiquidCzk = sumAccountsCzk(
    accounts.filter((a) => liquidTypes.has(accountTypeUpper(a))),
    fx
  )

  const emergencyGoal = activeGoals.find((g) => g.category === 'EMERGENCY')
  const vehicleGoal = activeGoals.find((g) => g.category === 'VEHICLE')
  const emergencyTargetCzk = emergencyGoal
    ? num(emergencyGoal.targetAmountCzk)
    : profileEmergencyTarget > 0
      ? profileEmergencyTarget
      : 0
  const vehicleTargetCzk = vehicleGoal ? num(vehicleGoal.targetAmountCzk) : 0

  return {
    fx,
    accounts,
    totalLiquidCzk,
    totalInvestedCzk: 0,
    totalSavingsCzk,
    czechSavingsCzk,
    czechPensionCzk,
    indiaNreCzk,
    indiaNroCzk,
    indiaFdCzk,
    unlinkedIndiaAccountsCzk,
    emergencyTargetCzk,
    vehicleTargetCzk,
    linkedIdsGlobal,
    parkedNoteCzkByGoalId: {}
  }
}

export async function buildGoalBalanceContext(prisma?: PrismaClient): Promise<GoalBalanceContext> {
  const db = prisma ?? (await getPrisma())
  const [accounts, holdings, indiaMutualFunds, indiaFixedDeposits, goals, profile] =
    await Promise.all([
      db.account.findMany({ where: { isActive: true } }),
      db.holding.findMany({ where: { status: { not: 'EXITED' } } }),
      db.indiaMutualFund.findMany().catch(() => []),
      db.indiaFixedDeposit.findMany().catch(() => []),
      db.lifeGoal.findMany({ where: { status: 'ACTIVE' } }),
      db.userProfile.findUnique({ where: { id: 'default' } })
    ])

  const fxRaw = await getFXRates().catch(() => ({ ...FX_FALLBACK_RATES }))
  const fx: FxSnapshot = { EURCZK: fxRaw.EURCZK, EURINR: fxRaw.EURINR }

  const czechSavingsCzk = sumAccountsCzk(accounts.filter(isCzechSavingsAccount), fx)
  const totalSavingsCzk = sumAccountsCzk(accounts.filter(isSavingsTypeAccount), fx)

  let czechPensionCzk = 0
  let indiaNreCzk = 0
  let indiaNroCzk = 0
  let indiaFdCzk = 0
  for (const a of accounts) {
    const czk = accountCzkBalance(a, fx)
    const t = accountTypeUpper(a)
    if (t === 'PENSION') czechPensionCzk += czk
    if (t === 'NRE') indiaNreCzk += czk
    if (t === 'NRO') indiaNroCzk += czk
    if (t === 'FIXED_DEPOSIT') indiaFdCzk += czk
  }

  const czechFundsCzk = holdings.reduce((s, h) => s + num(h.currentValueCzk), 0)
  const fxRates = { EURCZK: num(fx.EURCZK), EURINR: num(fx.EURINR) }
  const indiaSlices = indiaMfAllocationPieces(indiaMutualFunds, fxRates)
  const indiaMfCzk = indiaSlices
    ? indiaSlices.equityCzk + indiaSlices.bondsCzk + indiaSlices.cashCzk
    : 0
  for (const fd of indiaFixedDeposits) {
    const einr = num(fx.EURINR)
    if (einr > 0) indiaFdCzk += num(fd.principalInr) * (num(fx.EURCZK) / einr)
  }

  const totalInvestedCzk = czechFundsCzk + indiaMfCzk

  const liquidTypes = new Set(['SAVINGS', 'NRE', 'NRO', 'CASH', 'CURRENT', 'BROKERAGE_CASH'])
  const totalLiquidCzk = sumAccountsCzk(
    accounts.filter((a) => liquidTypes.has(accountTypeUpper(a))),
    fx
  )

  const emergencyGoal = goals.find((g) => g.category === 'EMERGENCY')
  const vehicleGoal = goals.find((g) => g.category === 'VEHICLE')
  const profileEmerg = profile ? num(profile.emergencyFundTarget) : 0
  const emergencyTargetCzk = emergencyGoal
    ? num(emergencyGoal.targetAmountCzk)
    : profileEmerg > 0
      ? profileEmerg
      : 0
  const vehicleTargetCzk = vehicleGoal ? num(vehicleGoal.targetAmountCzk) : 0

  const linkedIdsGlobal = new Set<string>()
  for (const g of goals) {
    for (const id of g.linkedAccountIds ?? []) linkedIdsGlobal.add(id)
  }

  let unlinkedIndiaAccountsCzk = 0
  for (const a of accounts) {
    const t = accountTypeUpper(a)
    if ((t === 'NRE' || t === 'NRO') && !linkedIdsGlobal.has(a.id)) {
      unlinkedIndiaAccountsCzk += accountCzkBalance(a, fx)
    }
  }

  const parkedNoteCzkByGoalId: Record<string, number> = {}
  try {
    const d = new Date()
    const monthYear = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    const plan = await db.allocationPlan.findFirst({
      where: { monthYear },
      orderBy: { generatedAt: 'desc' },
      include: { rows: true }
    })
    if (plan?.rows) {
      const destLower = (s: string | null | undefined) => (s || '').trim().toLowerCase()
      for (const r of plan.rows) {
        if (r.type !== 'NOTE' || !r.destination) continue
        const d = destLower(r.destination)
        const goal = goals.find((g) => {
          const gn = g.name.trim().toLowerCase()
          return gn === d || d.includes(gn) || gn.includes(d)
        })
        if (!goal) continue
        parkedNoteCzkByGoalId[goal.id] =
          (parkedNoteCzkByGoalId[goal.id] ?? 0) + num(r.amountCzk)
      }
    }
  } catch {
    /* non-fatal */
  }

  return {
    fx,
    accounts,
    totalLiquidCzk,
    totalInvestedCzk,
    totalSavingsCzk,
    czechSavingsCzk,
    czechPensionCzk,
    indiaNreCzk,
    indiaNroCzk,
    indiaFdCzk,
    unlinkedIndiaAccountsCzk,
    emergencyTargetCzk,
    vehicleTargetCzk,
    linkedIdsGlobal,
    parkedNoteCzkByGoalId
  }
}

export function computeGoalCurrentAmount(
  goal: LifeGoal,
  accountsOrCtx: Account[] | GoalBalanceContext,
  fx?: FxSnapshot,
  fullCtx?: GoalBalanceContext
): number {
  const accountCount = Array.isArray(accountsOrCtx)
    ? accountsOrCtx.length
    : accountsOrCtx.accounts.length
  // eslint-disable-next-line no-console
  console.log('[GoalBalance] Computing for:', goal.category, 'accounts:', accountCount)

  let ctx: GoalBalanceContext
  if (Array.isArray(accountsOrCtx)) {
    const accounts = accountsOrCtx
    const fxSnap: FxSnapshot = fx ?? { EURCZK: FX_FALLBACK_RATES.EURCZK, EURINR: FX_FALLBACK_RATES.EURINR }
    if (fullCtx) {
      ctx = {
        ...fullCtx,
        accounts,
        fx: fxSnap,
        totalSavingsCzk: sumAccountsCzk(accounts.filter(isSavingsTypeAccount), fxSnap),
        czechSavingsCzk: sumAccountsCzk(accounts.filter(isCzechSavingsAccount), fxSnap),
        totalLiquidCzk: sumAccountsCzk(
          accounts.filter((a) =>
            ['SAVINGS', 'NRE', 'NRO', 'CASH', 'CURRENT', 'BROKERAGE_CASH'].includes(
              accountTypeUpper(a)
            )
          ),
          fxSnap
        )
      }
    } else {
      ctx = synthesizeGoalBalanceContextFromAccounts(accounts, fxSnap)
    }
  } else {
    ctx = accountsOrCtx
  }

  let result: number
  const linked = goal.linkedAccountIds ?? []
  if (linked.length > 0) {
    const linkedSum = sumAccountsByIds(linked, ctx.accounts, ctx.fx)
    if (linkedSum > 0) {
      result = Math.round(linkedSum)
    } else {
      result = computeGoalCurrentAmountFromContext(goal, ctx)
    }
  } else {
    result = computeGoalCurrentAmountFromContext(goal, ctx)
  }

  // eslint-disable-next-line no-console
  console.log('[GoalBalance] Result:', result, 'for', goal.name)
  return result
}

function computeGoalCurrentAmountFromContext(goal: LifeGoal, ctx: GoalBalanceContext): number {
  const cat = String(goal.category || '').toUpperCase()
  switch (cat) {
    case 'EMERGENCY':
      return Math.round(Math.max(ctx.czechSavingsCzk, ctx.totalSavingsCzk > 0 ? ctx.czechSavingsCzk : 0))
    case 'VEHICLE': {
      const parked = ctx.parkedNoteCzkByGoalId?.[goal.id] ?? 0
      return Math.round(parked)
    }
    case 'PROPERTY': {
      const surplus = ctx.totalSavingsCzk - ctx.emergencyTargetCzk - ctx.vehicleTargetCzk
      return Math.round(Math.max(0, surplus))
    }
    case 'MARRIAGE':
      return 0
    case 'WEALTH':
      return Math.round(ctx.totalInvestedCzk + ctx.unlinkedIndiaAccountsCzk)
    default:
      return Math.round(num(goal.currentAmountCzk))
  }
}

function monthsBetween(from: Date, to: Date): number {
  const ms = to.getTime() - from.getTime()
  return Math.max(1, Math.ceil(ms / (30.44 * 24 * 3600 * 1000)))
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date)
  d.setMonth(d.getMonth() + months)
  return d
}

export function monthsRemainingForGoal(goal: LifeGoal, ref: Date = new Date()): number {
  if (goal.targetDate) {
    const td = new Date(goal.targetDate)
    if (td <= ref) return 1
    return monthsBetween(ref, td)
  }
  return 120
}

export type GoalRealitySeverity = 'OK' | 'STRETCH' | 'IMPOSSIBLE'

export interface GoalRealityCheck {
  goalId: string
  goalName: string
  targetDate: string | null
  currentContribution: number
  monthsNeeded: number
  monthsAvailable: number
  isAchievable: boolean
  shortfallMonths: number
  requiredMonthly: number
  recommendedDate: string
  severity: GoalRealitySeverity
  message: string
}

function formatMonthYear(d: Date): string {
  return d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
}

/** Honest timeline check — linear monthly contribution, no compound interest. */
export function checkGoalReality(
  goal: LifeGoal,
  currentAmountCzk: number,
  ref: Date = new Date()
): GoalRealityCheck {
  const target = num(goal.targetAmountCzk)
  const remaining = Math.max(0, target - currentAmountCzk)
  const monthlyContribution = num(goal.monthlyContributionCzk)
  const monthsAvailable = goal.targetDate ? monthsBetween(ref, new Date(goal.targetDate)) : 120
  const monthsNeeded =
    remaining <= 0
      ? 0
      : monthlyContribution > 0
        ? Math.ceil(remaining / monthlyContribution)
        : 9999
  const requiredMonthly =
    monthsAvailable > 0 && remaining > 0 ? Math.ceil(remaining / monthsAvailable) : 0
  const recommendedDate = addMonths(ref, Math.min(monthsNeeded, 600))
  const isAchievable = monthsNeeded <= monthsAvailable
  const shortfallMonths = Math.max(0, monthsNeeded - monthsAvailable)

  let severity: GoalRealitySeverity = 'OK'
  if (remaining <= 0) severity = 'OK'
  else if (monthsNeeded <= monthsAvailable) severity = 'OK'
  else if (monthsNeeded <= monthsAvailable * 1.3) severity = 'STRETCH'
  else severity = 'IMPOSSIBLE'

  const targetLabel = goal.targetDate ? formatMonthYear(new Date(goal.targetDate)) : 'open-ended'
  const recLabel = formatMonthYear(recommendedDate)
  const contribFmt = Math.round(monthlyContribution).toLocaleString('cs-CZ')

  let message: string
  if (severity === 'OK') {
    message =
      remaining <= 0
        ? `${goal.name} is fully funded.`
        : `${goal.name} is on track for ${targetLabel} at ${contribFmt} Kč/month.`
  } else if (severity === 'STRETCH') {
    const actualPct =
      monthsAvailable > 0 ? Math.round((monthsNeeded / monthsAvailable) * 100) : 999
    message = toAscii(
      `Tight: ${goal.name} needs ${monthsNeeded} months at ${contribFmt} Kč/month but only ${monthsAvailable} months until ${targetLabel}. ` +
        `Needs ~${actualPct}% of current contribution pace to hit target date. Recommended: ${recLabel} or ${requiredMonthly.toLocaleString('cs-CZ')} Kč/month.`
    )
  } else {
    message = toAscii(
      `At ${contribFmt} Kč/month, ${goal.name} needs ${monthsNeeded} months. ` +
        `Your target date of ${targetLabel} (${monthsAvailable} months) is not achievable. ` +
        `Recommended realistic date: ${recLabel}. Or increase to ${requiredMonthly.toLocaleString('cs-CZ')} Kč/month.`
    )
  }

  return {
    goalId: goal.id,
    goalName: goal.name,
    targetDate: goal.targetDate ? new Date(goal.targetDate).toISOString() : null,
    currentContribution: Math.round(monthlyContribution),
    monthsNeeded,
    monthsAvailable,
    isAchievable,
    shortfallMonths,
    requiredMonthly,
    recommendedDate: recommendedDate.toISOString(),
    severity,
    message
  }
}

export async function buildGoalRealityChecks(
  prisma?: import('@prisma/client').PrismaClient
): Promise<GoalRealityCheck[]> {
  const { getPrisma } = await import('../../lib/prisma')
  const db = prisma ?? (await getPrisma())
  const goals = await db.lifeGoal.findMany({
    where: { status: { in: ['ACTIVE', 'COMPLETED'] } },
    orderBy: { priority: 'asc' }
  })
  const balanceCtx = await buildGoalBalanceContext(db)
  return goals.map((g) => {
    const current = computeGoalCurrentAmount(g, balanceCtx)
    return checkGoalReality(g, current)
  })
}

function deriveOnTrackStatus(
  remaining: Decimal,
  monthlyContribution: Decimal,
  monthlyNeeded: Decimal,
  progressPct: number
): OnTrackStatus {
  if (remaining.lte(0) || progressPct >= 100) return 'COMPLETED'
  const delta = monthlyContribution.minus(monthlyNeeded)
  if (monthlyNeeded.lte(0)) return 'ON_TRACK'
  const ratio = monthlyContribution.div(monthlyNeeded)
  if (ratio.gte(1.1)) return 'AHEAD'
  if (ratio.gte(0.85)) return 'ON_TRACK'
  if (ratio.gte(0.5)) return 'BEHIND'
  return 'AT_RISK'
}

function computeEmi(loanAmount: number, loanRatePct: number, loanTermYears: number): number {
  if (loanAmount <= 0 || loanTermYears <= 0) return 0
  const monthlyRate = loanRatePct / 100 / 12
  const n = loanTermYears * 12
  if (monthlyRate <= 0) return loanAmount / n
  const pow = Math.pow(1 + monthlyRate, n)
  return (loanAmount * monthlyRate * pow) / (pow - 1)
}

function buildScenario(
  label: string,
  target: Decimal,
  current: Decimal,
  monthlyContribution: Decimal,
  ref: Date
): ScenarioResult {
  const remaining = Decimal.max(target.minus(current), 0)
  let months = 1
  if (monthlyContribution.gt(0)) {
    months = Math.max(1, Math.ceil(decNum(remaining.div(monthlyContribution))))
  } else if (remaining.gt(0)) {
    months = 999
  }
  const completionDate = addMonths(ref, months)
  const totalPaid = decNum(monthlyContribution.mul(months))
  return {
    label,
    monthlyContribution: decNum(monthlyContribution),
    monthsToTarget: months,
    completionDate,
    totalPaid
  }
}

function buildLoanAnalysis(goal: LifeGoal, currentAmountCzk: number): LoanAnalysis | undefined {
  if (!goal.loanEnabled) return undefined
  const target = num(goal.targetAmountCzk)
  const downPct = num(goal.downPaymentPct) || 20
  const downPaymentNeeded = target
  const propertyPrice = downPct > 0 ? target / (downPct / 100) : target
  const loanAmount = num(goal.loanAmountCzk) || Math.max(0, propertyPrice - downPaymentNeeded)
  const loanRatePct = num(goal.loanRatePct) || 5
  const loanTermYears = goal.loanTermYears ?? 25
  const monthlyEmi = computeEmi(loanAmount, loanRatePct, loanTermYears)
  const expectedReturnPct = num(goal.expectedReturnPct) || 8
  const excessSaved = Math.max(0, currentAmountCzk - downPaymentNeeded)
  const investmentAmount = excessSaved
  const investmentReturn =
    investmentAmount * Math.pow(1 + expectedReturnPct / 100, loanTermYears) - investmentAmount
  const netWorthWithoutLoan = propertyPrice
  const netWorthWithLoan = propertyPrice + investmentAmount + investmentReturn
  const benefitOfLoan = netWorthWithLoan - netWorthWithoutLoan
  const breakEvenRatePct =
    investmentAmount > 0 && loanTermYears > 0
      ? (Math.pow(propertyPrice / investmentAmount, 1 / loanTermYears) - 1) * 100
      : expectedReturnPct
  const recommendation =
    benefitOfLoan > 0
      ? `Loan + invest may add ~${Math.round(benefitOfLoan).toLocaleString('cs-CZ')} Kč net worth vs cash purchase if returns hold at ${expectedReturnPct}% p.a.`
      : 'Cash purchase is simpler; loan leverage does not improve projected net worth at current assumptions.'
  return {
    propertyPrice,
    downPaymentNeeded,
    loanAmount,
    monthlyEmi,
    investmentAmount,
    investmentReturn,
    netWorthWithLoan,
    netWorthWithoutLoan,
    benefitOfLoan,
    recommendation,
    breakEvenRatePct
  }
}

export function calculateGoalProjection(
  goal: LifeGoal,
  currentAmountCzk: number,
  monthlyContributionCzk: number,
  alternativeMonthlyContributionCzk?: number
): GoalProjection {
  const ref = new Date()
  const target = dec(num(goal.targetAmountCzk))
  const current = dec(currentAmountCzk)
  const remaining = Decimal.max(target.minus(current), 0)
  const monthsLeft = monthsRemainingForGoal(goal, ref)
  const monthlyNeeded = remaining.gt(0) ? remaining.div(monthsLeft) : new Decimal(0)
  const monthlyContribution = dec(monthlyContributionCzk)
  const monthlyDelta = monthlyContribution.minus(monthlyNeeded)
  let monthsToTarget = monthsLeft
  if (monthlyContribution.gt(0) && remaining.gt(0)) {
    monthsToTarget = Math.max(1, Math.ceil(decNum(remaining.div(monthlyContribution))))
  } else if (remaining.lte(0)) {
    monthsToTarget = 0
  }
  const projectedCompletionDate = remaining.lte(0) ? ref : addMonths(ref, monthsToTarget)
  const progressPct = target.gt(0) ? decNum(current.div(target).mul(100)) : 100
  const onTrackStatus = deriveOnTrackStatus(remaining, monthlyContribution, monthlyNeeded, progressPct)

  const projection: GoalProjection = {
    goalId: goal.id,
    goalName: goal.name,
    targetAmountCzk: decNum(target),
    currentAmountCzk: decNum(current),
    remainingCzk: decNum(remaining),
    monthlyContribution: decNum(monthlyContribution),
    monthlyNeeded: decNum(monthlyNeeded),
    monthlyDelta: decNum(monthlyDelta),
    monthsToTarget,
    projectedCompletionDate,
    onTrackStatus,
    progressPct: Math.min(100, Math.round(progressPct * 10) / 10)
  }

  projection.scenarioBase = buildScenario('Current contribution', target, current, monthlyContribution, ref)
  if (alternativeMonthlyContributionCzk != null && alternativeMonthlyContributionCzk > 0) {
    projection.scenarioAlt = buildScenario(
      'Alternative contribution',
      target,
      current,
      dec(alternativeMonthlyContributionCzk),
      ref
    )
  }

  projection.loanAnalysis = buildLoanAnalysis(goal, currentAmountCzk)
  return projection
}

export function recommendedVehicleForStrategy(strategy: string): string {
  return STRATEGY_VEHICLE[strategy.toUpperCase()] ?? STRATEGY_VEHICLE.BALANCED_FUND
}

export function resolveIsinForVehicle(vehicle: string, lib: InstrumentLibrary[]): string | undefined {
  const hints = VEHICLE_LIBRARY_HINTS[vehicle] ?? vehicle.toLowerCase().split(/\s+/).filter((w) => w.length > 3)
  if (!hints.length) return undefined
  const scored = lib
    .filter((i) => i.availableInGeorge)
    .map((i) => {
      const name = `${i.name} ${i.isin}`.toLowerCase()
      let score = 0
      for (const h of hints) {
        if (name.includes(h.toLowerCase())) score += 1
      }
      return { i, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
  return scored[0]?.i.isin
}

export type GoalSimulationParams = {
  fundIsin: string | null
  expectedAnnualReturn: number
  annualVolatility: number
  source: string
  return1yrSource?: string
  warning?: string
}

export async function getGoalSimulationParams(
  goal: LifeGoal,
  prisma?: PrismaClient
): Promise<GoalSimulationParams> {
  const db = prisma ?? (await getPrisma())
  const defaults: GoalSimulationParams = {
    fundIsin: null,
    expectedAnnualReturn: 8,
    annualVolatility: 15,
    source: 'DEFAULT_CONSERVATIVE'
  }

  try {
    const lib = await loadAllLibrary()
    let isin: string | undefined

    const plan = await db.allocationPlan.findFirst({
      orderBy: { generatedAt: 'desc' }
    })
    if (plan?.allocations) {
      const rows = parsePlanAllocations(plan.allocations)
      for (const r of rows) {
        if (r.type !== 'BUY' || r.goalId !== goal.id) continue
        const buy = r as BuyRow
        if (buy.isin) {
          isin = buy.isin
          break
        }
      }
    }

    if (!isin) {
      const vehicle = recommendedVehicleForStrategy(String(goal.strategy ?? ''))
      isin = resolveIsinForVehicle(vehicle, lib)
    }

    if (!isin) {
      const strat = String(goal.strategy ?? '').toUpperCase()
      if (strat === 'EQUITY_FUND') isin = 'IE00B3XXRP09'
      else if (strat === 'LIQUID_FUND' || strat === 'CASH_SAVE') {
        return { fundIsin: null, expectedAnnualReturn: 4, annualVolatility: 4, source: 'DEFAULT_CASH' }
      }
    }

    if (!isin) return defaults

    const card = await getFundIntelligenceCard(isin).catch(() => null)

    if (card?.sharpeRatio != null && card.sharpeRatio < 0) {
      return {
        fundIsin: isin,
        expectedAnnualReturn: 8,
        annualVolatility: 15,
        source: 'DEFAULT_CONSERVATIVE_BLOCKED_FUND',
        warning: toAscii(
          `Linked fund ${isin} has negative Sharpe (${card.sharpeRatio.toFixed(2)}). Using conservative defaults.`
        )
      }
    }

    const inst = lib.find((i) => i.isin === isin)
    let expectedAnnualReturn = num(goal.expectedReturnPct) || 8
    let annualVolatility = 15

    const returnFromComputedCard =
      card?.cagr1yr != null && card.cagr1yr > -50 && card.cagr1yr < 80
    const returnFromComputedLibrary =
      inst?.return1yr != null && String(inst.return1yrSource) === 'COMPUTED'

    if (returnFromComputedCard) {
      expectedAnnualReturn = card!.cagr1yr!
    } else if (returnFromComputedLibrary) {
      expectedAnnualReturn = num(inst!.return1yr)
    }

    if (card?.volatility1yr != null && card.volatility1yr > 0) {
      annualVolatility = card.volatility1yr
    } else if (card?.volatility90d != null && card.volatility90d > 0) {
      annualVolatility = card.volatility90d
    }

    const hasComputed =
      card &&
      (card.sharpeRatio != null || card.volatility1yr != null || String(inst?.return1yrSource) === 'COMPUTED')

    const return1yrSource =
      returnFromComputedLibrary && inst?.return1yrSource != null
        ? String(inst.return1yrSource)
        : returnFromComputedCard || returnFromComputedLibrary
          ? 'COMPUTED'
          : undefined

    return {
      fundIsin: isin,
      expectedAnnualReturn: Math.round(expectedAnnualReturn * 10) / 10,
      annualVolatility: Math.round(annualVolatility * 10) / 10,
      source: hasComputed ? `COMPUTED_FROM_${isin}` : `LIBRARY_${isin}`,
      return1yrSource
    }
  } catch {
    return defaults
  }
}

type GoalNeed = {
  goal: LifeGoal
  monthlyNeeded: number
  userFloor: number
  recommendedVehicle: string
}

export async function calculateGoalAllocation(
  investableCzk: number,
  goals: LifeGoal[],
  balanceCtx?: GoalBalanceContext
): Promise<GoalAllocationResult> {
  const warnings: string[] = []
  const investable = dec(investableCzk)
  const ctx = balanceCtx ?? (await buildGoalBalanceContext())
  if (goals.length === 0) {
    return {
      totalInvestable: decNum(investable),
      totalAllocated: 0,
      unallocated: decNum(investable),
      allocations: [],
      warnings: ['No active goals — add goals in Finances or via API.']
    }
  }

  try {
    const active = goals
      .filter((g) => g.status === 'ACTIVE')
      .sort((a, b) => a.priority - b.priority)

    if (active.length === 0) {
      return {
        totalInvestable: decNum(investable),
        totalAllocated: 0,
        unallocated: decNum(investable),
        allocations: [],
        warnings: ['No ACTIVE goals.']
      }
    }

    const needs: GoalNeed[] = active.map((goal) => {
      const current = computeGoalCurrentAmount(goal, ctx)
      const target = num(goal.targetAmountCzk)
      const remaining = Math.max(0, target - current)
      const months = monthsRemainingForGoal(goal)
      const calcNeeded = remaining > 0 ? remaining / months : 0
      const userFloor = num(goal.monthlyContributionCzk)
      const monthlyNeeded = remaining <= 0 ? 0 : Math.max(calcNeeded, userFloor)
      return {
        goal,
        monthlyNeeded,
        userFloor,
        recommendedVehicle: recommendedVehicleForStrategy(goal.strategy)
      }
    })

    const totalNeeded = needs.reduce((s, n) => s.plus(n.monthlyNeeded), new Decimal(0))
    let pool = investable
    const emergencyFloor = investable.mul(0.1)
    const emergencyGoal = needs.find((n) => n.goal.category === 'EMERGENCY')

    const rawAlloc = new Map<string, Decimal>()
    for (const n of needs) {
      rawAlloc.set(n.goal.id, new Decimal(0))
    }

    if (totalNeeded.lte(pool)) {
      for (const n of needs) {
        rawAlloc.set(n.goal.id, dec(n.monthlyNeeded))
      }
      pool = pool.minus(totalNeeded)
      if (pool.gt(0)) {
        const byReturn = [...needs]
          .filter((n) => {
            const current = computeGoalCurrentAmount(n.goal, ctx)
            const target = num(n.goal.targetAmountCzk)
            return !(target > 0 && current >= target)
          })
          .sort(
            (a, b) => num(b.goal.expectedReturnPct) - num(a.goal.expectedReturnPct)
          )
        const top = byReturn[0]
        if (top) {
          rawAlloc.set(top.goal.id, rawAlloc.get(top.goal.id)!.plus(pool))
        }
      }
    } else {
      const p1 = needs.filter((n) => n.goal.priority === 1)
      const rest = needs.filter((n) => n.goal.priority !== 1)
      let remainingPool = pool

      for (const n of p1) {
        const share = dec(n.monthlyNeeded)
        const alloc = Decimal.min(share, remainingPool)
        rawAlloc.set(n.goal.id, alloc)
        remainingPool = remainingPool.minus(alloc)
      }

      if (emergencyGoal && remainingPool.gt(0)) {
        const floor = Decimal.min(emergencyFloor, remainingPool)
        const cur = rawAlloc.get(emergencyGoal.goal.id) ?? new Decimal(0)
        if (cur.lt(floor)) {
          const add = floor.minus(cur)
          const bump = Decimal.min(add, remainingPool)
          rawAlloc.set(emergencyGoal.goal.id, cur.plus(bump))
          remainingPool = remainingPool.minus(bump)
        }
      }

      const restNeeded = rest.reduce((s, n) => s.plus(n.monthlyNeeded), new Decimal(0))
      if (restNeeded.gt(0) && remainingPool.gt(0)) {
        const scale = remainingPool.div(restNeeded)
        for (const n of rest) {
          const cur = rawAlloc.get(n.goal.id) ?? new Decimal(0)
          const add = dec(n.monthlyNeeded).mul(scale)
          rawAlloc.set(n.goal.id, cur.plus(add))
          remainingPool = remainingPool.minus(add)
        }
      }

      if (remainingPool.lt(0)) {
        warnings.push('Investable pool exhausted before all goals were fully funded — priority goals protected.')
      }
    }

    const allocations: GoalAllocation[] = needs.map((n) => {
      const allocated = decNum(rawAlloc.get(n.goal.id) ?? new Decimal(0))
      const currentAmt = computeGoalCurrentAmount(n.goal, ctx)
      const targetAmt = num(n.goal.targetAmountCzk)
      const fullyFunded = currentAmt >= targetAmt && targetAmt > 0
      const reasoning = fullyFunded
        ? `Target already met (${Math.round(currentAmt).toLocaleString('cs-CZ')} Kč saved) — no new allocation this month.`
        : allocated >= n.monthlyNeeded
          ? `Monthly contribution: ${Math.round(n.monthlyNeeded).toLocaleString('cs-CZ')} Kč via ${n.recommendedVehicle}.`
          : `Partial ${Math.round(allocated).toLocaleString('cs-CZ')} Kč of ${Math.round(n.monthlyNeeded).toLocaleString('cs-CZ')} Kč needed — increase investable or reprioritize.`
      return {
        goalId: n.goal.id,
        goalName: n.goal.name,
        category: n.goal.category,
        priority: n.goal.priority,
        allocatedCzk: Math.round(allocated),
        monthlyNeeded: Math.round(n.monthlyNeeded),
        reasoning,
        recommendedVehicle: n.recommendedVehicle
      }
    })

    const totalAllocated = allocations.reduce((s, a) => s + a.allocatedCzk, 0)
    return {
      totalInvestable: decNum(investable),
      totalAllocated,
      unallocated: Math.max(0, decNum(investable) - totalAllocated),
      allocations,
      warnings
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e)
    logGoalsWarn(`calculateGoalAllocation failed: ${m}`)
    return {
      totalInvestable: decNum(investable),
      totalAllocated: 0,
      unallocated: decNum(investable),
      allocations: [],
      warnings: [`Allocation error: ${m}`]
    }
  }
}

/** Future value of monthly contributions: FV = PMT × ((1 + r)^n − 1) / r */
function futureValueOfContributions(
  monthlyPmt: number,
  annualReturnPct: number,
  months: number
): number {
  const pmt = dec(monthlyPmt)
  if (pmt.lte(0) || months <= 0) return 0
  const r = dec(annualReturnPct).div(100).div(12)
  if (r.lte(0)) return decNum(pmt.mul(months))
  const onePlusR = r.plus(1)
  const factor = onePlusR.pow(months).minus(1).div(r)
  return decNum(pmt.mul(factor))
}

export async function calculateScenarios(
  goals: LifeGoal[],
  currentMonthlySavings: number,
  alternativeMonthlySavings: number,
  alternativeLabel: string,
  balanceCtx?: GoalBalanceContext
): Promise<ScenarioComparison> {
  const active = goals.filter((g) => g.status === 'ACTIVE')
  const ctx = balanceCtx ?? (await buildGoalBalanceContext())
  const scenario1Label = 'Current (CZK salary)'
  const scenario2Label = alternativeLabel || 'Alternative scenario'

  const currentTotalInvestable = active.reduce((s, g) => s + num(g.monthlyContributionCzk), 0)
  const baselineTotal =
    currentTotalInvestable > 0 ? currentTotalInvestable : Math.max(0, currentMonthlySavings)
  const scaleFactor =
    baselineTotal > 0 ? alternativeMonthlySavings / baselineTotal : 1

  const perGoal = active.map((goal) => {
    const current = computeGoalCurrentAmount(goal, ctx)
    const baseContrib = num(goal.monthlyContributionCzk)
    const s1Contrib = baseContrib
    const s2Contrib = baseContrib * scaleFactor
    const p1 = calculateGoalProjection(goal, current, s1Contrib)
    const p2 = calculateGoalProjection(goal, current, s2Contrib)
    return {
      goalName: goal.name,
      scenario1Months: p1.monthsToTarget,
      scenario2Months: p2.monthsToTarget,
      monthsSaved: Math.max(0, p1.monthsToTarget - p2.monthsToTarget),
      scenario1Date: p1.projectedCompletionDate,
      scenario2Date: p2.projectedCompletionDate
    }
  })

  const wealthMonths = 120
  let totalWealthScenario1 = 0
  let totalWealthScenario2 = 0
  for (const goal of active) {
    const baseContrib = num(goal.monthlyContributionCzk)
    const rate = num(goal.expectedReturnPct) || 8
    totalWealthScenario1 += futureValueOfContributions(baseContrib, rate, wealthMonths)
    totalWealthScenario2 += futureValueOfContributions(
      baseContrib * scaleFactor,
      rate,
      wealthMonths
    )
  }

  const wealthDifference = totalWealthScenario2 - totalWealthScenario1

  const fastest = perGoal.reduce(
    (a, b) => (b.monthsSaved > a.monthsSaved ? b : a),
    perGoal[0]
  )
  const scalePct = Math.round(scaleFactor * 100)
  const recommendation = fastest
    ? `${scenario2Label} scales investable ~${scalePct}% (${Math.round(baselineTotal).toLocaleString('cs-CZ')} → ${Math.round(alternativeMonthlySavings).toLocaleString('cs-CZ')} Kč/mo). "${fastest.goalName}" ~${fastest.monthsSaved} months sooner. 10-year contribution FV delta ~${Math.round(wealthDifference).toLocaleString('cs-CZ')} Kč across goals.`
    : 'Add active goals to compare scenarios.'

  return {
    scenario1Label,
    scenario2Label,
    goals: perGoal,
    totalWealthScenario1,
    totalWealthScenario2,
    wealthDifference,
    recommendation
  }
}

export async function generateGoalInsights(
  goals: LifeGoal[],
  projections: GoalProjection[],
  macroPulse: MacroPulse | null
): Promise<string[]> {
  const fallback = [
    'Review monthly contributions against each goal’s monthlyNeeded.',
    'Prioritize CRITICAL (priority 1) goals when investable cash is tight.',
    'Align fund strategy with macro rates and your risk profile.'
  ]
  if (goals.length === 0) return fallback

  try {
    const prisma = await getPrisma()
    const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } })
    let wisdomByGoal: Record<string, Awaited<ReturnType<typeof import('../wisdom/wisdomEngine').getWisdomForGoal>>> = {}
    try {
      const { buildWisdomContext, getWisdomForGoal } = await import('../wisdom/wisdomEngine')
      const wctx = await buildWisdomContext(prisma)
      for (const g of goals) {
        wisdomByGoal[g.id] = await getWisdomForGoal(g.id, wctx)
      }
    } catch (e) {
      logGoalsWarn(`Wisdom for goals skipped: ${e instanceof Error ? e.message : String(e)}`)
    }
    const out = await aiRouterAsk(
      {
        system:
          'You are PIE goals coach. Return ONLY a JSON array of 3-5 short actionable insight strings for the user. No markdown. Use financial wisdom insights when provided.',
        fallbackText: JSON.stringify(fallback),
        user: JSON.stringify({
          task: 'Life goals insights',
          financialWisdom: wisdomByGoal,
          goals: goals.map((g) => ({
            id: g.id,
            name: g.name,
            category: g.category,
            priority: g.priority,
            strategy: g.strategy
          })),
          projections: projections.map((p) => ({
            goalId: p.goalId,
            onTrackStatus: p.onTrackStatus,
            monthlyDelta: p.monthlyDelta,
            monthsToTarget: p.monthsToTarget,
            progressPct: p.progressPct
          })),
          macro: macroPulse
            ? {
                cnbRate: macroPulse.cnbRate,
                czechCpi: macroPulse.czechCpi,
                geopoliticalRisk: macroPulse.geopoliticalRisk
              }
            : null,
          profile: profile
            ? {
                age: profile.dateOfBirth
                  ? Math.floor(
                      (Date.now() - new Date(profile.dateOfBirth).getTime()) / (365.25 * 86400000)
                    )
                  : null,
                monthlyNetIncomeCzk: num(profile.monthlyNetIncomeCzk),
                riskProfile: profile.riskProfile
              }
            : null
        }),
        max_tokens: 900,
        temperature: 0.35
      },
      { anthropicKey: envAnthropicApiKey(), openaiKey: envOpenaiApiKey() }
    )
    if (out.isAiFallback) return fallback
    const raw = out.text.trim()
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const parsed = JSON.parse(fence?.[1]?.trim() ?? raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x)).filter((s) => s.length > 0).slice(0, 5)
    }
  } catch (e) {
    logGoalsWarn(`AI insights failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  return fallback
}

export async function resolveGoalCurrentAmountCzk(
  goal: LifeGoal,
  balanceCtx?: GoalBalanceContext
): Promise<number> {
  try {
    const ctx = balanceCtx ?? (await buildGoalBalanceContext())
    const computed = computeGoalCurrentAmount(goal, ctx)
    const manual = num(goal.currentAmountCzk)
    return Math.max(manual, computed)
  } catch (e) {
    logGoalsWarn(`resolveGoalCurrentAmount ${goal.id}: ${e instanceof Error ? e.message : String(e)}`)
    return num(goal.currentAmountCzk)
  }
}

export async function refreshAllGoalProjections(): Promise<void> {
  const prisma = await getPrisma()
  const goals = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' }, orderBy: { priority: 'asc' } })
  if (goals.length === 0) {
    logGoals('No active goals to refresh')
    return
  }

  const macroPulse = await getLatestMacroPulse().catch(() => null)
  const balanceCtx = await buildGoalBalanceContext(prisma)
  const projections: GoalProjection[] = []

  for (const goal of goals) {
    const current = computeGoalCurrentAmount(goal, balanceCtx)
    const monthly = num(goal.monthlyContributionCzk)
    const projection = calculateGoalProjection(goal, current, monthly)
    projections.push(projection)

    await prisma.lifeGoal.update({
      where: { id: goal.id },
      data: {
        currentAmountCzk: d(current),
        projectedCompletionDate: projection.projectedCompletionDate,
        projectedFinalAmountCzk: d(projection.targetAmountCzk),
        onTrackStatus: projection.onTrackStatus,
        monthsToTarget: projection.monthsToTarget,
        monthlyNeeded: d(projection.monthlyNeeded)
      }
    })
  }

  const insights = await generateGoalInsights(goals, projections, macroPulse)
  const now = new Date()
  for (let i = 0; i < goals.length; i++) {
    const insight = insights[i % insights.length] ?? insights[0]
    if (!insight) continue
    await prisma.lifeGoal.update({
      where: { id: goals[i]!.id },
      data: { lastInsight: insight, lastInsightAt: now }
    })
  }

  logGoals(`Refreshed ${goals.length} goal projection(s)`)
}

export async function getWealthSnapshot(prisma?: PrismaClient): Promise<WealthSnapshot> {
  const db = prisma ?? (await getPrisma())
  const ctx = await buildGoalBalanceContext(db)
  const goals = await db.lifeGoal.findMany({ where: { status: 'ACTIVE' }, orderBy: { priority: 'asc' } })

  const holdings = await db.holding.findMany({ where: { status: { not: 'EXITED' } } })
  const fundsOnly = holdings.reduce((s, h) => s + num(h.currentValueCzk), 0)

  const goalCoverage: GoalCoverageRow[] = goals.map((g) => {
    const target = num(g.targetAmountCzk)
    const current = computeGoalCurrentAmount(g, ctx)
    const fundedPct = target > 0 ? Math.min(100, Math.round((current / target) * 1000) / 10) : 100
    const surplus = Math.max(0, current - target)
    let status: GoalCoverageRow['status'] = 'NOT_STARTED'
    if (fundedPct >= 100) status = 'FULLY_FUNDED'
    else if (fundedPct > 0) status = 'PARTIALLY_FUNDED'
    return {
      goalName: g.name,
      targetCzk: Math.round(target),
      currentCzk: Math.round(current),
      fundedPct,
      status,
      surplusCzk: Math.round(surplus)
    }
  })

  const emergencyRow = goalCoverage.find((r) =>
    goals.some((g) => g.name === r.goalName && g.category === 'EMERGENCY')
  )
  const emergTarget = ctx.emergencyTargetCzk
  const totalSleepingCzk = Math.max(0, ctx.totalSavingsCzk - emergTarget)
  const sleepingOpportunityCost = Math.round(totalSleepingCzk * 0.09)

  let deploymentRecommendation = 'Balances are aligned with goal targets — no large idle cash surplus detected.'
  if (totalSleepingCzk > 50_000) {
    const deploy = Math.round(totalSleepingCzk * 0.6)
    const buffer = Math.round(totalSleepingCzk * 0.4)
    deploymentRecommendation =
      `You have ${totalSleepingCzk.toLocaleString('cs-CZ')} Kč in savings above the emergency target (${emergTarget.toLocaleString('cs-CZ')} Kč). ` +
      `Consider deploying about ${deploy.toLocaleString('cs-CZ')} Kč to equity funds (Vanguard S&P500 or Top Stocks) ` +
      `and keeping ${buffer.toLocaleString('cs-CZ')} Kč as buffer. Estimated opportunity cost at 9% vs savings: ~${sleepingOpportunityCost.toLocaleString('cs-CZ')} Kč/year.`
  }
  if (emergencyRow && emergencyRow.status !== 'FULLY_FUNDED') {
    deploymentRecommendation =
      `Prioritize emergency fund (${emergencyRow.fundedPct}% funded, ${emergencyRow.currentCzk.toLocaleString('cs-CZ')} of ${emergencyRow.targetCzk.toLocaleString('cs-CZ')} Kč) before deploying surplus savings.`
  }

  const totalNetWorthCzk = Math.round(
    fundsOnly + ctx.czechSavingsCzk + ctx.czechPensionCzk + ctx.indiaNreCzk + ctx.indiaNroCzk + ctx.indiaFdCzk
  )

  return {
    totalNetWorthCzk,
    czechFundsCzk: Math.round(fundsOnly),
    czechSavingsCzk: Math.round(ctx.czechSavingsCzk),
    czechPensionCzk: Math.round(ctx.czechPensionCzk),
    indiaNRECzk: Math.round(ctx.indiaNreCzk),
    indiaNROCzk: Math.round(ctx.indiaNroCzk),
    indiaFDCzk: Math.round(ctx.indiaFdCzk),
    goalCoverage,
    totalSleepingCzk: Math.round(totalSleepingCzk),
    sleepingOpportunityCost,
    deploymentRecommendation
  }
}

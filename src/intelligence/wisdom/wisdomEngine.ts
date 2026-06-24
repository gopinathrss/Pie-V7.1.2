import type { PrismaClient, LifeGoal } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { getMergedSettings } from '../../lib/appSettingsMerge'
import { getFXRates } from '../../lib/fetchers'
import { FX_FALLBACK_RATES } from '../../lib/appConstants'
import { accountToCzk, accountsToCzk } from '../../lib/accountToCzk'
import {
  calculateAllocation,
  calculateTaxStatus,
  indiaAccountSlicesFromAccounts,
  indiaMfAllocationPieces
} from '../../lib/calculations'
import { monthlyFixedCzk, monthlyIncomeCzk } from '../../lib/allocationPlanner'
import { getLatestMacroPulse } from '../macro/macroPulse'
import { ensureSituationProfile } from '../situation/situationEngine'
import { buildGoalBalanceContext, computeGoalCurrentAmount } from '../goals/goalsEngine'
import {
  asciiFold,
  foldWisdomInsight,
  sortInsightsByUrgency,
  URGENCY_ORDER,
  type WisdomContext,
  type WisdomInsight
} from './wisdomLibrary'
import { loadStrategyWeights } from '../learning/strategyLearning'
import { getAccuracyReport } from '../learning/learningLoop'
import { WISDOM_STRATEGIES, strategyIdsForGoalCategory } from './strategies'

function logWisdom(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[Wisdom] ${msg}`)
}

function logWisdomWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[Wisdom] ${msg}`)
}

function ageFromDob(dob: Date | null | undefined): number {
  if (!dob) return 40
  const ms = Date.now() - new Date(dob).getTime()
  return Math.max(18, Math.floor(ms / (365.25 * 86400000)))
}

function currencyExposurePct(
  holdings: Array<{ currentValueCzk: unknown; currency?: string | null }>,
  currency: string
): number {
  const total = holdings.reduce((s, h) => s + num(h.currentValueCzk as never), 0)
  if (total <= 0) return 0
  const slice = holdings
    .filter((h) => (h.currency || 'CZK').toUpperCase() === currency)
    .reduce((s, h) => s + num(h.currentValueCzk as never), 0)
  return (slice / total) * 100
}

export async function buildWisdomContext(prisma?: PrismaClient): Promise<WisdomContext> {
  const db = prisma ?? (await getPrisma())
  const now = new Date()
  const ref = new Date(now.getFullYear(), now.getMonth(), 15)
  const y = now.getFullYear()
  const mo = now.getMonth() + 1

  const [profile, merged, holdings, accounts, expenses, goals, situation, macro, library, goalBalances] =
    await Promise.all([
      db.userProfile.findUnique({ where: { id: 'default' } }),
      getMergedSettings(db),
      db.holding.findMany({ where: { status: { not: 'EXITED' } } }),
      db.account.findMany({ where: { isActive: true } }),
      db.expenseCommitment.findMany({ where: { active: true } }),
      db.lifeGoal.findMany({ where: { status: 'ACTIVE' } }).catch(() => [] as LifeGoal[]),
      ensureSituationProfile().catch(() => null),
      getLatestMacroPulse().catch(() => null),
      db.instrumentLibrary.findMany().catch(() => []),
      buildGoalBalanceContext(db)
    ])

  const fx = await getFXRates().catch(() => ({ ...FX_FALLBACK_RATES }))
  const fxSnap = {
    EURCZK: num(fx.EURCZK) || FX_FALLBACK_RATES.EURCZK,
    EURINR: num(fx.EURINR) || FX_FALLBACK_RATES.EURINR
  }

  const incomeRows = await db.incomeEvent.findMany().catch(() => [])
  const monthlyIncome = profile
    ? monthlyIncomeCzk(incomeRows, y, mo, profile)
    : 0
  const monthlyExpenses = monthlyFixedCzk(expenses, ref)
  const monthlyInvestable = Math.max(0, monthlyIncome - monthlyExpenses)

  const indiaFunds = await db.indiaMutualFund.findMany().catch(() => [])
  const indiaSlices = indiaMfAllocationPieces(indiaFunds, fxSnap)
  const indiaAccountSlices = indiaAccountSlicesFromAccounts(accounts, fxSnap)
  const allocation = calculateAllocation(
    holdings as never[],
    num(merged.targetEquityPct),
    num(merged.targetBondsPct),
    num(merged.targetCashPct),
    indiaSlices,
    indiaAccountSlices
  )

  const totalPortfolioCzk = holdings.reduce((s, h) => s + num(h.currentValueCzk), 0)
  const liquidTypes = new Set(['SAVINGS', 'NRE', 'NRO', 'CASH', 'CURRENT', 'BROKERAGE_CASH'])
  const liquidAccounts = accounts.filter((a) =>
    liquidTypes.has(String(a.type || '').toUpperCase())
  )
  const liquidCzk = goalBalances
    ? goalBalances.totalLiquidCzk
    : num(accountsToCzk(liquidAccounts, fxSnap))

  const totalSavingsCzk = goalBalances
    ? goalBalances.totalSavingsCzk
    : num(
        accountsToCzk(
          accounts.filter((a) => String(a.type || '').toUpperCase() === 'SAVINGS'),
          fxSnap
        )
      )

  let inrTotalCzk = 0
  for (const a of accounts) {
    if ((a.country || '').toUpperCase() === 'IN' || a.currency === 'INR') {
      inrTotalCzk += num(accountToCzk(a, fxSnap))
    }
  }
  if (indiaSlices) {
    inrTotalCzk += indiaSlices.equityCzk + indiaSlices.bondsCzk + indiaSlices.cashCzk
  }

  const emergencyGoal = goals.find((g) => g.category === 'EMERGENCY')
  const profileTarget = profile ? num(profile.emergencyFundTarget) : 0
  const emergencyFundTargetCzk = goalBalances
    ? goalBalances.emergencyTargetCzk
    : emergencyGoal
      ? num(emergencyGoal.targetAmountCzk)
      : profileTarget || monthlyExpenses * 6
  const emergencyFundCurrentCzk = emergencyGoal
    ? computeGoalCurrentAmount(emergencyGoal, accounts, fxSnap, goalBalances)
    : totalSavingsCzk
  const emergencyFundPct =
    emergencyFundTargetCzk > 0
      ? Math.min(100, (emergencyFundCurrentCzk / emergencyFundTargetCzk) * 100)
      : 100
  const surplusSavingsCzk = Math.max(0, totalSavingsCzk - emergencyFundTargetCzk)

  let holdingsApproachingTaxFree = 0
  let holdingsAlreadyTaxFree = 0
  let taxFreeHoldingsValueCzk = 0
  const approachingTaxFreeNames: string[] = []

  for (const h of holdings) {
    if (h.status !== 'ACTIVE') continue
    const tax = calculateTaxStatus(h, now)
    const val = num(h.currentValueCzk)
    if (tax.isTaxFree) {
      holdingsAlreadyTaxFree += 1
      taxFreeHoldingsValueCzk += val
    } else if (tax.daysUntilTaxFree > 0 && tax.daysUntilTaxFree <= 90) {
      holdingsApproachingTaxFree += 1
      approachingTaxFreeNames.push(asciiFold(h.name))
      taxFreeHoldingsValueCzk += val * 0.1
    }
  }

  const libByIsin = new Map(library.map((i) => [i.isin, i]))
  const ters: number[] = []
  for (const h of holdings) {
    const lib = libByIsin.get(h.isin)
    if (lib?.terPct != null) ters.push(num(lib.terPct))
  }
  const avgTerPct = ters.length ? ters.reduce((a, b) => a + b, 0) / ters.length : 0
  const maxTerPct = ters.length ? Math.max(...ters) : 0

  const ctx: WisdomContext = {
    totalPortfolioCzk,
    equityPct: allocation.equityPct,
    bondsPct: allocation.bondsPct,
    cashPct: allocation.cashPct,
    holdingsCount: holdings.filter((h) => h.status === 'ACTIVE').length,

    monthlyIncomeCzk: monthlyIncome,
    monthlyExpensesCzk: monthlyExpenses,
    monthlyInvestableCzk: monthlyInvestable,

    liquidCzk,
    totalSavingsCzk,
    surplusSavingsCzk,
    inrTotalCzk,
    eurExposurePct: currencyExposurePct(holdings, 'EUR'),
    usdExposurePct: currencyExposurePct(holdings, 'USD'),

    goals,
    emergencyFundPct,
    emergencyFundTargetCzk,
    emergencyFundCurrentCzk,
    hasPropertyGoal: goals.some((g) => g.category === 'PROPERTY'),
    hasCarGoal: goals.some((g) => g.category === 'VEHICLE'),

    jobSearchActive: situation?.jobSearchActive ?? false,
    expectedCurrencyShift: situation?.expectedCurrencyShift ?? null,
    monthsToTransition: situation?.transitionRiskMonths ?? 3,

    cnbRate: macro?.cnbRate ?? null,
    ecbRate: macro?.ecbRate ?? null,
    geopoliticalRisk: macro?.geopoliticalRisk ?? 'UNKNOWN',
    czkEurTrend: macro?.czkEurTrend ?? 'flat',
    eurInrTrend: macro?.eurInrTrend ?? 'flat',
    sp500Trend30d: macro?.sp500Trend30d ?? 'flat',
    czechCpi: macro?.czechCpi ?? null,

    holdingsApproachingTaxFree,
    holdingsAlreadyTaxFree,
    taxFreeHoldingsValueCzk,
    approachingTaxFreeNames,

    ageKnown: !!profile?.dateOfBirth,
    ageYears: ageFromDob(profile?.dateOfBirth),
    riskProfile: merged.riskProfile || profile?.riskProfile || 'MODERATE',
    taxResidency: profile?.taxResidency ?? 'CZ',

    avgTerPct,
    maxTerPct
  }

  return ctx
}

/** Merge overlapping book-derived insights per product rules. */
export function deduplicateOverlappingInsights(insights: WisdomInsight[]): WisdomInsight[] {
  let list = insights.map((i) => ({ ...i }))
  const find = (id: string) => list.find((i) => i.strategyId === id)
  const remove = (id: string) => {
    list = list.filter((i) => i.strategyId !== id)
  }

  const sleeping = find('sleeping-money-alert')
  const assets = find('assets-vs-liabilities')
  if (sleeping && assets) {
    const keepSleeping = URGENCY_ORDER[sleeping.urgency] <= URGENCY_ORDER[assets.urgency]
    const kept = keepSleeping ? sleeping : assets
    const dropped = keepSleeping ? assets : sleeping
    kept.action = `${kept.action} Note (${dropped.strategyName}): ${dropped.action}`
    remove(dropped.strategyId)
  }

  const margin = find('margin-of-safety')
  const mrMarket = find('mr-market-bipolar')
  if (margin && mrMarket) {
    mrMarket.action = `${mrMarket.action} ${margin.action}`
    remove('margin-of-safety')
  }

  return sortInsightsByUrgency(list)
}

export function runApplicableStrategies(context: WisdomContext): WisdomInsight[] {
  const insights: WisdomInsight[] = []
  for (const strategy of WISDOM_STRATEGIES) {
    try {
      if (!strategy.applicabilityCheck(context)) continue
      const row = strategy.generateInsight(context)
      if (row) insights.push(foldWisdomInsight(row))
    } catch (e) {
      logWisdomWarn(`${strategy.id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return deduplicateOverlappingInsights(insights)
}

export async function getApplicableStrategies(
  context?: WisdomContext
): Promise<WisdomInsight[]> {
  const ctx = context ?? (await buildWisdomContext())
  const all = runApplicableStrategies(ctx)
  let weights: Record<string, number> = {}
  try {
    weights = await loadStrategyWeights()
  } catch {
    weights = {}
  }
  const sorted = [...all].sort((a, b) => {
    const urgencyCmp = URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency]
    if (urgencyCmp !== 0) return urgencyCmp
    return (weights[b.strategyId] ?? 1) - (weights[a.strategyId] ?? 1)
  })
  logWisdom(`${sorted.length} insight(s) from ${WISDOM_STRATEGIES.length} strategies`)
  return sorted.slice(0, 5)
}

export async function getWisdomForGoal(
  goalId: string,
  context?: WisdomContext
): Promise<WisdomInsight[]> {
  const ctx = context ?? (await buildWisdomContext())
  const goal = ctx.goals.find((g) => g.id === goalId)
  if (!goal) return []

  const ids = new Set(strategyIdsForGoalCategory(goal.category))
  const all = runApplicableStrategies(ctx).filter((i) => ids.has(i.strategyId))
  return all.slice(0, 5)
}

export async function buildLearningCalibrationSnippet(): Promise<string> {
  try {
    const rep = await getAccuracyReport()
    if (rep.evaluatedTotal < 5) return ''
    const acc = rep.overallAccuracy != null ? `${rep.overallAccuracy.toFixed(0)}%` : 'n/a'
    const best = rep.trackRecord.bestCall ? asciiFold(rep.trackRecord.bestCall).slice(0, 160) : ''
    return asciiFold(
      `PIE learning: ${rep.evaluatedTotal} evaluated recommendations; blended accuracy ~${acc}. Standout: ${best}. Calibration: ${rep.trackRecord.confidenceCalibration}.`
    )
  } catch {
    return ''
  }
}

export async function getWisdomSummaryText(
  context?: WisdomContext,
  maxInsights = 3
): Promise<string> {
  const ctx = context ?? (await buildWisdomContext())
  const top = (await getApplicableStrategies(ctx)).slice(0, maxInsights)
  const base =
    top.length === 0
      ? 'No specific wisdom rules triggered this month.'
      : asciiFold(
          top
            .map(
              (i, idx) =>
                `${idx + 1}. [${i.urgency}] ${i.headline} - ${i.detail} Action: ${i.action}`
            )
            .join('\n')
        )
  const learn = await buildLearningCalibrationSnippet().catch(() => '')
  return learn ? `${base}\n\n${learn}` : base
}

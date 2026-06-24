import type { PrismaClient } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num, type MoneyInput } from '../../lib/money'
import { calculateTaxStatus } from '../../lib/calculations'
import { accountToCzk, type FxSnapshot } from '../../lib/accountToCzk'
import { getFXRates } from '../../lib/fetchers'
import { getLatestMacroPulse } from '../macro/macroPulse'

/** Row shape for SituationProfile — matches prisma/schema.prisma (run prisma generate after migrate). */
export type SituationProfile = {
  id: string
  jobSearchActive: boolean
  jobSearchMarkets: string[]
  expectedCurrencyShift: string | null
  expectedJobTransitionMonths: number | null
  transitionRiskMonths: number
  liquidityReserveNeeded: number | null
  inrMonitorEnabled: boolean
  inrAlertThresholdPct: number
  taxWindowAlertsEnabled: boolean
  taxWindowAlertDays: number
  lastEvaluatedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** Row shape for SituationAlert — matches prisma/schema.prisma. */
export type SituationAlert = {
  id: string
  type: string
  severity: string
  title: string
  message: string
  actionable: string | null
  data: unknown
  dismissed: boolean
  createdAt: Date
  expiresAt: Date | null
}

type SituationDb = Pick<PrismaClient, 'holding' | 'account' | 'userProfile' | 'macroPulse' | 'fXRate' | 'indiaMutualFund' | 'indiaFixedDeposit'> & {
  situationProfile: {
    findFirst: (args: unknown) => Promise<SituationProfile | null>
    create: (args: { data: Record<string, unknown> }) => Promise<SituationProfile>
    update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<SituationProfile>
  }
  situationAlert: {
    findFirst: (args: unknown) => Promise<SituationAlert | null>
    findMany: (args: unknown) => Promise<SituationAlert[]>
    create: (args: { data: Record<string, unknown> }) => Promise<SituationAlert>
    update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<SituationAlert>
    updateMany: (args: {
      where: Record<string, unknown>
      data: Record<string, unknown>
    }) => Promise<{ count: number }>
  }
}

async function situationDb(): Promise<SituationDb> {
  return (await getPrisma()) as unknown as SituationDb
}

function logSituation(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[Situation] ${msg}`)
}

function logSituationWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[Situation] ${msg}`)
}

const DEFAULT_PROFILE = {
  jobSearchActive: true,
  jobSearchMarkets: ['Netherlands', 'Germany'],
  expectedCurrencyShift: 'EUR',
  transitionRiskMonths: 3,
  inrMonitorEnabled: true,
  inrAlertThresholdPct: 3.0,
  taxWindowAlertsEnabled: true,
  taxWindowAlertDays: 90
} as const

export type JobTransitionReport = {
  isActive: boolean
  targetMarkets: string[]
  expectedCurrencyShift: string | null
  transitionRiskMonths: number
  liquidityReserveNeeded: number
  currentLiquidCzk: number
  liquidityGap: number
  liquidityStatus: 'SAFE' | 'WARNING' | 'CRITICAL'
  eurExposurePct: number
  recommendedEurExposurePct: number
  currencyPrepAction: string | null
}

export type InrBridgeReport = {
  currentEurInr: number
  trend30d: string
  change30dPct: number | null
  inrTotalCzk: number
  realValueLoss30dCzk: number | null
  recommendation: string
  alertTriggered: boolean
}

export type TaxWindow = {
  holdingName: string
  isin: string
  taxFreeDate: Date
  daysUntilTaxFree: number
  currentValueCzk: number
  action: 'HOLD_FOR_TAX_FREE' | 'CONSIDER_SELL' | 'ALREADY_TAX_FREE'
  message: string
}

export type TaxWindowReport = {
  upcomingWindows: TaxWindow[]
  missedOpportunities: TaxWindow[]
}

export type LiquidityCheck = {
  totalPortfolioCzk: number
  liquidCzk: number
  illiquidCzk: number
  liquidPct: number
  monthsOfRunway: number
  status: 'HEALTHY' | 'MONITOR' | 'ACT'
  message: string
}

export type SituationReport = {
  jobTransition: JobTransitionReport
  inrBridge: InrBridgeReport
  taxWindows: TaxWindowReport
  alerts: SituationAlert[]
  liquidityCheck: LiquidityCheck
  generatedAt: Date
}

function emptyJobTransition(): JobTransitionReport {
  return {
    isActive: false,
    targetMarkets: [],
    expectedCurrencyShift: null,
    transitionRiskMonths: 3,
    liquidityReserveNeeded: 0,
    currentLiquidCzk: 0,
    liquidityGap: 0,
    liquidityStatus: 'SAFE',
    eurExposurePct: 0,
    recommendedEurExposurePct: 30,
    currencyPrepAction: null
  }
}

function emptyInrBridge(): InrBridgeReport {
  return {
    currentEurInr: 0,
    trend30d: 'unknown',
    change30dPct: null,
    inrTotalCzk: 0,
    realValueLoss30dCzk: null,
    recommendation: 'INR monitor unavailable.',
    alertTriggered: false
  }
}

function emptyTaxWindows(): TaxWindowReport {
  return { upcomingWindows: [], missedOpportunities: [] }
}

function emptyLiquidityCheck(): LiquidityCheck {
  return {
    totalPortfolioCzk: 0,
    liquidCzk: 0,
    illiquidCzk: 0,
    liquidPct: 0,
    monthsOfRunway: 0,
    status: 'HEALTHY',
    message: 'Liquidity data unavailable.'
  }
}

export async function ensureSituationProfile(): Promise<SituationProfile> {
  const prisma = await situationDb()
  const existing = await prisma.situationProfile.findFirst({ orderBy: { createdAt: 'asc' } })
  if (existing) return existing
  logSituation('Creating default situation profile')
  return prisma.situationProfile.create({
    data: {
      jobSearchMarkets: [...DEFAULT_PROFILE.jobSearchMarkets],
      jobSearchActive: DEFAULT_PROFILE.jobSearchActive,
      expectedCurrencyShift: DEFAULT_PROFILE.expectedCurrencyShift,
      transitionRiskMonths: DEFAULT_PROFILE.transitionRiskMonths,
      inrMonitorEnabled: DEFAULT_PROFILE.inrMonitorEnabled,
      inrAlertThresholdPct: DEFAULT_PROFILE.inrAlertThresholdPct,
      taxWindowAlertsEnabled: DEFAULT_PROFILE.taxWindowAlertsEnabled,
      taxWindowAlertDays: DEFAULT_PROFILE.taxWindowAlertDays
    }
  })
}

export type SituationProfileInput = {
  jobSearchActive?: boolean
  jobSearchMarkets?: string[]
  expectedCurrencyShift?: string | null
  expectedJobTransitionMonths?: number | null
  transitionRiskMonths?: number
  inrAlertThresholdPct?: number
  inrMonitorEnabled?: boolean
  taxWindowAlertsEnabled?: boolean
  taxWindowAlertDays?: number
}

export async function upsertSituationProfile(input: SituationProfileInput): Promise<SituationProfile> {
  const prisma = await situationDb()
  const existing = await ensureSituationProfile()
  return prisma.situationProfile.update({
    where: { id: existing.id },
    data: {
      jobSearchActive: input.jobSearchActive ?? existing.jobSearchActive,
      jobSearchMarkets: input.jobSearchMarkets ?? existing.jobSearchMarkets,
      expectedCurrencyShift:
        input.expectedCurrencyShift !== undefined
          ? input.expectedCurrencyShift
          : existing.expectedCurrencyShift,
      expectedJobTransitionMonths:
        input.expectedJobTransitionMonths !== undefined
          ? input.expectedJobTransitionMonths
          : existing.expectedJobTransitionMonths,
      transitionRiskMonths: input.transitionRiskMonths ?? existing.transitionRiskMonths,
      inrAlertThresholdPct: input.inrAlertThresholdPct ?? existing.inrAlertThresholdPct,
      inrMonitorEnabled: input.inrMonitorEnabled ?? existing.inrMonitorEnabled,
      taxWindowAlertsEnabled: input.taxWindowAlertsEnabled ?? existing.taxWindowAlertsEnabled,
      taxWindowAlertDays: input.taxWindowAlertDays ?? existing.taxWindowAlertDays
    }
  })
}

function mfValueInr(m: {
  units: MoneyInput
  currentNavInr?: MoneyInput | null
  avgNavInr?: MoneyInput | null
}): number {
  const units = num(m.units)
  const nav = num(m.currentNavInr ?? m.avgNavInr ?? 0)
  return units * nav
}

async function loadPortfolioSlices() {
  const prisma = await situationDb()
  const fxResult = await getFXRates()
  const fx: FxSnapshot = { EURCZK: fxResult.EURCZK, EURINR: fxResult.EURINR }
  const czkPerInr =
    num(fx.EURINR) > 0 && num(fx.EURCZK) > 0 ? num(fx.EURCZK) / num(fx.EURINR) : 0

  const [holdings, accounts, indiaMutualFunds, indiaFixedDeposits, userProfile] = await Promise.all([
    prisma.holding.findMany({ where: { status: { not: 'EXITED' } } }),
    prisma.account.findMany({ where: { isActive: true } }),
    prisma.indiaMutualFund.findMany(),
    prisma.indiaFixedDeposit.findMany(),
    prisma.userProfile.findUnique({ where: { id: 'default' } })
  ])

  let cashHoldingsCzk = 0
  let bondsHoldingsCzk = 0
  let equityHoldingsCzk = 0
  let eurDenominatedCzk = 0
  let czechFundsCzk = 0

  for (const h of holdings) {
    const v = num(h.currentValueCzk)
    czechFundsCzk += v
    const cat = String(h.category || '').toUpperCase()
    if (cat === 'CASH') cashHoldingsCzk += v
    else if (cat === 'BONDS') bondsHoldingsCzk += v
    else equityHoldingsCzk += v
    if (String(h.currency || 'CZK').toUpperCase() === 'EUR') eurDenominatedCzk += v
  }

  let savingsCzk = 0
  let indiaTotalCzk = 0
  for (const a of accounts) {
    const czk = num(accountToCzk({ balanceLocal: a.balanceLocal, currency: a.currency }, fx))
    const t = String(a.type || '').toUpperCase()
    if (t === 'SAVINGS') savingsCzk += czk
    if (t === 'NRE' || t === 'NRO' || t === 'FIXED_DEPOSIT') indiaTotalCzk += czk
    if (String(a.currency || '').toUpperCase() === 'EUR') eurDenominatedCzk += czk
  }

  for (const m of indiaMutualFunds) {
    const inr = mfValueInr(m)
    if (inr > 0 && czkPerInr > 0) indiaTotalCzk += inr * czkPerInr
  }
  for (const fd of indiaFixedDeposits) {
    if (czkPerInr > 0) indiaTotalCzk += num(fd.principalInr) * czkPerInr
  }

  const totalPortfolioCzk = czechFundsCzk + savingsCzk + indiaTotalCzk
  const liquidCzk = cashHoldingsCzk + savingsCzk + bondsHoldingsCzk
  const illiquidCzk = Math.max(0, totalPortfolioCzk - liquidCzk)

  return {
    fx,
    holdings,
    accounts,
    userProfile,
    cashHoldingsCzk,
    bondsHoldingsCzk,
    savingsCzk,
    liquidCzk,
    illiquidCzk,
    totalPortfolioCzk,
    indiaTotalCzk,
    eurDenominatedCzk,
    equityHoldingsCzk
  }
}

function buildJobTransition(
  profile: SituationProfile,
  slices: Awaited<ReturnType<typeof loadPortfolioSlices>>
): JobTransitionReport {
  const monthlyIncome = slices.userProfile ? num(slices.userProfile.monthlyNetIncomeCzk) : 72_000
  const monthlyExpenses = monthlyIncome * 0.7
  const liquidityReserveNeeded = Math.round(profile.transitionRiskMonths * monthlyExpenses)
  const liquidAccountTypes = new Set(['SAVINGS', 'NRE', 'NRO', 'CASH'])
  const currentLiquidCzk = Math.round(
    slices.accounts
      .filter((a) => a.isActive !== false && liquidAccountTypes.has(String(a.type || '').toUpperCase()))
      .reduce((sum, a) => {
        const cur = String(a.currency || 'CZK').toUpperCase()
        if (cur === 'CZK') {
          const local = num(a.balanceLocal)
          const snap = a.balanceCzkSnapshot != null ? num(a.balanceCzkSnapshot) : 0
          return sum + Math.max(local, snap)
        }
        try {
          return sum + num(accountToCzk({ balanceLocal: a.balanceLocal, currency: a.currency }, slices.fx))
        } catch {
          return sum
        }
      }, 0)
  )
  const liquidityGap = currentLiquidCzk - liquidityReserveNeeded

  let liquidityStatus: JobTransitionReport['liquidityStatus'] = 'SAFE'
  if (currentLiquidCzk < liquidityReserveNeeded * 0.5) liquidityStatus = 'CRITICAL'
  else if (currentLiquidCzk < liquidityReserveNeeded) liquidityStatus = 'WARNING'

  const eurExposurePct =
    slices.totalPortfolioCzk > 0
      ? Math.round((slices.eurDenominatedCzk / slices.totalPortfolioCzk) * 1000) / 10
      : 0
  const recommendedEurExposurePct = 30
  let currencyPrepAction: string | null = null
  if (
    profile.jobSearchActive &&
    profile.expectedCurrencyShift === 'EUR' &&
    eurExposurePct < recommendedEurExposurePct
  ) {
    currencyPrepAction =
      `Consider increasing EUR-denominated holdings before income shift. Current EUR exposure: ${eurExposurePct}%. Recommended: ${recommendedEurExposurePct}%+ for EUR salary transition.`
  }

  return {
    isActive: profile.jobSearchActive,
    targetMarkets: profile.jobSearchMarkets,
    expectedCurrencyShift: profile.expectedCurrencyShift,
    transitionRiskMonths: profile.transitionRiskMonths,
    liquidityReserveNeeded,
    currentLiquidCzk,
    liquidityGap,
    liquidityStatus,
    eurExposurePct,
    recommendedEurExposurePct,
    currencyPrepAction
  }
}

async function buildInrBridge(
  profile: SituationProfile,
  inrTotalCzk: number
): Promise<InrBridgeReport> {
  if (!profile.inrMonitorEnabled) {
    return {
      ...emptyInrBridge(),
      inrTotalCzk,
      recommendation: 'INR bridge monitor disabled in situation profile.'
    }
  }

  const macro = await getLatestMacroPulse()
  const currentEurInr = macro?.eurInrToday ?? num((await getFXRates()).EURINR)
  const trend30d = macro?.eurInrTrend ?? 'unknown'

  let change30dPct: number | null = null
  let rate30dAgo: number | null = null

  try {
    const prisma = await situationDb()
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    const oldPulse = await prisma.macroPulse.findFirst({
      where: { fetchedAt: { lte: since }, eurInrToday: { not: null } },
      orderBy: { fetchedAt: 'desc' }
    })
    if (oldPulse?.eurInrToday) {
      rate30dAgo = oldPulse.eurInrToday
    } else {
      const oldFx = await prisma.fXRate.findFirst({
        where: { base: 'EUR', quote: 'INR', fetchedAt: { lte: since } },
        orderBy: { fetchedAt: 'desc' }
      })
      if (oldFx) rate30dAgo = num(oldFx.rate)
    }
    if (rate30dAgo && rate30dAgo > 0 && currentEurInr > 0) {
      change30dPct = ((currentEurInr - rate30dAgo) / rate30dAgo) * 100
    }
  } catch (e) {
    logSituationWarn(`INR 30d history: ${e instanceof Error ? e.message : String(e)}`)
  }

  const realValueLoss30dCzk =
    change30dPct != null && change30dPct > 0 && inrTotalCzk > 0
      ? Math.round(inrTotalCzk * (change30dPct / 100))
      : null

  const threshold = profile.inrAlertThresholdPct
  const alertTriggered =
    trend30d === 'weakening' || (change30dPct != null && change30dPct >= threshold)

  let recommendation = 'INR/EUR stable — no action required.'
  if (alertTriggered) {
    recommendation =
      'INR is weakening vs EUR. Review India FD maturity dates; consider repatriating maturing FDs to CZK/EUR rather than rolling over.'
  } else if (trend30d === 'strengthening') {
    recommendation = 'INR strengthening vs EUR — India holdings retain EUR purchasing power.'
  }

  return {
    currentEurInr,
    trend30d,
    change30dPct: change30dPct != null ? Math.round(change30dPct * 100) / 100 : null,
    inrTotalCzk: Math.round(inrTotalCzk),
    realValueLoss30dCzk,
    recommendation,
    alertTriggered
  }
}

function buildTaxWindows(
  holdings: Array<{
    name: string
    isin: string
    currentValueCzk: unknown
    taxFreeDate: Date | null
  }>,
  alertDays: number,
  alertsEnabled: boolean
): {
  report: TaxWindowReport
  alertCandidates: Array<{
    type: string
    severity: string
    title: string
    message: string
    actionable?: string | null
    data?: object
    expiresAt?: Date | null
  }>
} {
  const now = new Date()
  const upcomingWindows: TaxWindow[] = []
  const missedOpportunities: TaxWindow[] = []
  const alertCandidates: Array<{
    type: string
    severity: string
    title: string
    message: string
    actionable?: string | null
    data?: object
    expiresAt?: Date | null
  }> = []

  for (const h of holdings) {
    if (!h.taxFreeDate) continue
    const tax = calculateTaxStatus(h, now)
    const valueCzk = num(h.currentValueCzk as Parameters<typeof num>[0])
    const dateStr = tax.taxFreeDate.toISOString().slice(0, 10)

    if (tax.daysUntilTaxFree <= 0) {
      const tw: TaxWindow = {
        holdingName: h.name,
        isin: h.isin,
        taxFreeDate: tax.taxFreeDate,
        daysUntilTaxFree: tax.daysUntilTaxFree,
        currentValueCzk: valueCzk,
        action: 'ALREADY_TAX_FREE',
        message: `Tax-free since ${dateStr}. Any sale now is exempt from Czech capital gains.`
      }
      if (tax.daysUntilTaxFree < -365) missedOpportunities.push(tw)
    } else if (tax.daysUntilTaxFree <= alertDays) {
      const tw: TaxWindow = {
        holdingName: h.name,
        isin: h.isin,
        taxFreeDate: tax.taxFreeDate,
        daysUntilTaxFree: tax.daysUntilTaxFree,
        currentValueCzk: valueCzk,
        action: 'HOLD_FOR_TAX_FREE',
        message: `Tax-free in ${tax.daysUntilTaxFree} days (${dateStr}). Hold to avoid capital gains tax.`
      }
      upcomingWindows.push(tw)
      if (alertsEnabled) {
        alertCandidates.push({
          type: 'TAX_WINDOW_APPROACHING',
          severity: 'INFO',
          title: `Tax window: ${h.name}`,
          message: tw.message,
          actionable: 'Avoid selling before tax-free date unless rebalancing urgently requires it.',
          data: { isin: h.isin, daysUntilTaxFree: tax.daysUntilTaxFree },
          expiresAt: tax.taxFreeDate
        })
      }
    }
  }

  upcomingWindows.sort((a, b) => a.daysUntilTaxFree - b.daysUntilTaxFree)
  return { report: { upcomingWindows, missedOpportunities }, alertCandidates }
}

function buildLiquidityCheck(
  slices: Awaited<ReturnType<typeof loadPortfolioSlices>>,
  monthlyExpenses: number
): LiquidityCheck {
  const { totalPortfolioCzk, liquidCzk, illiquidCzk } = slices
  const liquidPct =
    totalPortfolioCzk > 0 ? Math.round((liquidCzk / totalPortfolioCzk) * 1000) / 10 : 0
  const monthsOfRunway =
    monthlyExpenses > 0 ? Math.round((liquidCzk / monthlyExpenses) * 10) / 10 : 0

  let status: LiquidityCheck['status'] = 'HEALTHY'
  let message = `Liquid reserve covers ${monthsOfRunway} months of core expenses.`
  if (monthsOfRunway < 1) {
    status = 'ACT'
    message = 'Less than 1 month of liquid runway — prioritise cash and near-cash this month.'
  } else if (monthsOfRunway < 3) {
    status = 'MONITOR'
    message = `Only ${monthsOfRunway} months liquid runway — monitor while job transition is active.`
  }

  return {
    totalPortfolioCzk: Math.round(totalPortfolioCzk),
    liquidCzk: Math.round(liquidCzk),
    illiquidCzk: Math.round(illiquidCzk),
    liquidPct,
    monthsOfRunway,
    status,
    message
  }
}

async function persistAlerts(
  candidates: Array<{
    type: string
    severity: string
    title: string
    message: string
    actionable?: string | null
    data?: object
    expiresAt?: Date | null
  }>
): Promise<SituationAlert[]> {
  const prisma = await situationDb()
  const out: SituationAlert[] = []

  for (const c of candidates) {
    const existing = await prisma.situationAlert.findFirst({
      where: {
        type: c.type,
        title: c.title,
        dismissed: false,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
      }
    })
    if (existing) {
      out.push(existing)
      continue
    }
    const row = await prisma.situationAlert.create({
      data: {
        type: c.type,
        severity: c.severity,
        title: c.title,
        message: c.message,
        actionable: c.actionable ?? null,
        data: c.data ?? undefined,
        expiresAt: c.expiresAt ?? null
      }
    })
    out.push(row)
  }

  return out
}

function jobTransitionLiquidityMessage(jt: JobTransitionReport): string {
  return (
    `You need ${jt.liquidityReserveNeeded.toLocaleString('cs-CZ')} CZK liquid for ${jt.transitionRiskMonths} month transition. ` +
    `Currently ${jt.currentLiquidCzk.toLocaleString('cs-CZ')} CZK available. ` +
    `Gap: ${Math.abs(jt.liquidityGap).toLocaleString('cs-CZ')} CZK.`
  )
}

function liquidityAlertChangedSignificantly(
  alert: SituationAlert,
  jt: JobTransitionReport
): boolean {
  if (/0\s+CZK\s+available/i.test(alert.message) && jt.currentLiquidCzk > 0) {
    return true
  }
  const prev =
    alert.data && typeof alert.data === 'object' && !Array.isArray(alert.data)
      ? (alert.data as Record<string, unknown>)
      : null
  const prevCurrent =
    prev && typeof prev.currentLiquidCzk === 'number' ? prev.currentLiquidCzk : null
  const prevNeeded =
    prev && typeof prev.liquidityReserveNeeded === 'number' ? prev.liquidityReserveNeeded : null
  if (prevCurrent == null || prevNeeded == null) {
    return alert.message !== jobTransitionLiquidityMessage(jt)
  }
  const currentDelta =
    prevCurrent === 0
      ? jt.currentLiquidCzk === 0
        ? 0
        : 1
      : Math.abs(jt.currentLiquidCzk - prevCurrent) / Math.abs(prevCurrent)
  const neededDelta =
    prevNeeded === 0
      ? jt.liquidityReserveNeeded === 0
        ? 0
        : 1
      : Math.abs(jt.liquidityReserveNeeded - prevNeeded) / Math.abs(prevNeeded)
  return currentDelta > 0.1 || neededDelta > 0.1
}

/** Refresh or auto-dismiss stale JOB_TRANSITION_LIQUIDITY rows after account-based liquid recompute. */
async function reconcileJobTransitionLiquidityAlerts(
  jobTransition: JobTransitionReport
): Promise<void> {
  const prisma = await situationDb()

  if (jobTransition.currentLiquidCzk >= jobTransition.liquidityReserveNeeded) {
    const { count } = await prisma.situationAlert.updateMany({
      where: { type: 'JOB_TRANSITION_LIQUIDITY', dismissed: false },
      data: { dismissed: true }
    })
    if (count > 0) {
      logSituation(
        `Auto-dismissed ${count} JOB_TRANSITION_LIQUIDITY alert(s) — liquid ${jobTransition.currentLiquidCzk} >= reserve ${jobTransition.liquidityReserveNeeded} CZK`
      )
    }
    return
  }

  const existing = await prisma.situationAlert.findMany({
    where: {
      type: 'JOB_TRANSITION_LIQUIDITY',
      dismissed: false,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
    }
  })

  for (const alert of existing) {
    if (!liquidityAlertChangedSignificantly(alert, jobTransition)) continue

    const severity =
      jobTransition.liquidityStatus === 'CRITICAL' ? 'ACTION_REQUIRED' : 'WARNING'
    await prisma.situationAlert.update({
      where: { id: alert.id },
      data: {
        severity,
        message: jobTransitionLiquidityMessage(jobTransition),
        data: jobTransition as unknown as object
      }
    })
    logSituation(`Updated JOB_TRANSITION_LIQUIDITY alert ${alert.id}`)
  }
}

export async function getActiveSituationAlerts(): Promise<SituationAlert[]> {
  const prisma = await situationDb()
  return prisma.situationAlert.findMany({
    where: {
      dismissed: false,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }]
    },
    orderBy: { createdAt: 'desc' }
  })
}

export async function dismissSituationAlert(id: string): Promise<SituationAlert | null> {
  const prisma = await situationDb()
  try {
    return await prisma.situationAlert.update({
      where: { id },
      data: { dismissed: true }
    })
  } catch {
    return null
  }
}

/**
 * Evaluates user life-situation signals. Never throws — returns partial report on failure.
 */
export async function evaluateSituation(): Promise<SituationReport> {
  const generatedAt = new Date()
  let jobTransition = emptyJobTransition()
  let inrBridge = emptyInrBridge()
  let taxWindows = emptyTaxWindows()
  let liquidityCheck = emptyLiquidityCheck()
  let alerts: SituationAlert[] = []

  try {
    const profile = await ensureSituationProfile()
    const slices = await loadPortfolioSlices()
    const monthlyIncome = slices.userProfile ? num(slices.userProfile.monthlyNetIncomeCzk) : 72_000
    const monthlyExpenses = monthlyIncome * 0.7

    jobTransition = buildJobTransition(profile, slices)
    await reconcileJobTransitionLiquidityAlerts(jobTransition)
    inrBridge = await buildInrBridge(profile, slices.indiaTotalCzk)
    liquidityCheck = buildLiquidityCheck(slices, monthlyExpenses)

    const taxResult = buildTaxWindows(
      slices.holdings.map((h) => ({
        name: h.name,
        isin: h.isin,
        currentValueCzk: h.currentValueCzk,
        taxFreeDate: h.taxFreeDate
      })),
      profile.taxWindowAlertDays,
      profile.taxWindowAlertsEnabled
    )
    taxWindows = taxResult.report

    const alertCandidates: Array<{
      type: string
      severity: string
      title: string
      message: string
      actionable?: string | null
      data?: object
      expiresAt?: Date | null
    }> = [...taxResult.alertCandidates]

    if (
      profile.jobSearchActive &&
      (jobTransition.liquidityStatus === 'WARNING' ||
        jobTransition.liquidityStatus === 'CRITICAL')
    ) {
      const sev = jobTransition.liquidityStatus === 'CRITICAL' ? 'ACTION_REQUIRED' : 'WARNING'
      alertCandidates.push({
        type: 'JOB_TRANSITION_LIQUIDITY',
        severity: sev,
        title: 'Job transition liquidity check',
        message: jobTransitionLiquidityMessage(jobTransition),
        actionable: 'Prioritise cash/short-bond allocation this month',
        data: jobTransition as unknown as object,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      })
    }

    if (jobTransition.currencyPrepAction) {
      alertCandidates.push({
        type: 'CURRENCY_SHIFT_PREP',
        severity: 'INFO',
        title: 'EUR salary transition preparation',
        message: jobTransition.currencyPrepAction,
        actionable: 'Review EUR-denominated funds and cash before income currency shift.',
        data: {
          eurExposurePct: jobTransition.eurExposurePct,
          recommendedEurExposurePct: jobTransition.recommendedEurExposurePct
        },
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
      })
    }

    if (inrBridge.alertTriggered) {
      const pct = inrBridge.change30dPct ?? 0
      alertCandidates.push({
        type: 'INR_WEAKENING',
        severity: 'WARNING',
        title: 'INR weakening vs EUR',
        message: `INR has ${pct >= 0 ? 'weakened' : 'moved'} ${Math.abs(pct).toFixed(1)}% vs EUR in 30 days (trend: ${inrBridge.trend30d}). Your India holdings (${inrBridge.inrTotalCzk.toLocaleString('cs-CZ')} CZK equivalent)${inrBridge.realValueLoss30dCzk != null ? ` have lost ~${inrBridge.realValueLoss30dCzk.toLocaleString('cs-CZ')} CZK in EUR purchasing power` : ''}.`,
        actionable: inrBridge.recommendation,
        data: inrBridge as unknown as object,
        expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
      })
    }

    await persistAlerts(alertCandidates)
    alerts = await getActiveSituationAlerts()

    const prisma = await situationDb()
    await prisma.situationProfile.update({
      where: { id: profile.id },
      data: {
        liquidityReserveNeeded: jobTransition.liquidityReserveNeeded,
        lastEvaluatedAt: generatedAt
      }
    })

    logSituation(
      `Evaluated — liquidity=${jobTransition.liquidityStatus} inrAlert=${inrBridge.alertTriggered} alerts=${alerts.length}`
    )
  } catch (e) {
    logSituationWarn(`evaluateSituation partial failure: ${e instanceof Error ? e.message : String(e)}`)
    try {
      alerts = await getActiveSituationAlerts()
    } catch {
      alerts = []
    }
  }

  return {
    jobTransition,
    inrBridge,
    taxWindows,
    alerts,
    liquidityCheck,
    generatedAt
  }
}

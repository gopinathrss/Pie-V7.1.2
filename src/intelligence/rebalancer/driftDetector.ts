import type { FundIntelligenceCard, Holding, InstrumentLibrary } from '@prisma/client'
import { toAscii } from '../../lib/allocationPlanner'
import {
  calculateAllocation,
  calculateTaxStatus,
  mapCategoryToBuckets
} from '../../lib/calculations'
import { num } from '../../lib/money'
import { scoreInstrument } from '../../lib/instrumentLibrary'
import { resolveFundWithConviction } from '../funds/fundConviction'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'
import { costBasisCzk } from '../../lib/sellEngine/taxFreeExit'

export const DEFAULT_DRIFT_THRESHOLD_PP = 10
export const MICRO_HOLDING_MAX_CZK = 2000
const CZ_GAIN_TAX = 0.15

export type RebalanceUrgency = 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE'
export type ConsolidationFlag = 'MICRO_HOLDING' | 'HIGH_OVERLAP' | 'UPGRADE_AVAILABLE'
export type RebalancePlanMode = 'CONTRIBUTION_REBALANCING' | 'SELL_BUY_REBALANCING'

export interface TaxWindowCheck {
  isTaxFree: boolean
  daysUntilTaxFree: number
  taxFreeDate: string
  recommendation: string
  estimatedTaxCzk: number
}

export interface RebalanceRecommendation {
  type: 'SELL' | 'BUY' | 'CONSOLIDATE' | 'UPGRADE'
  isin: string
  fundName: string
  action: string
  amountCzk: number
  reasoning: string
  taxWindowSafe: boolean
  taxImpactCzk: number
  convictionScore: number
  priority: number
}

export interface ConsolidationRecommendation {
  type: ConsolidationFlag
  isin: string
  fundName: string
  currentValueCzk: number
  monthlySipCzk: number
  recommendation: string
  taxImpactCzk: number
  taxWindowSafe: boolean
  betterFundIsin?: string
  betterFundName?: string
  betterFundScore?: number
  heldScore?: number
}

export interface DriftAnalysis {
  currentEquityPct: number
  targetEquityPct: number
  equityDriftPp: number
  currentBondsPct: number
  targetBondsPct: number
  bondDriftPp: number
  currentCashPct: number
  targetCashPct: number
  cashDriftPp: number
  needsRebalancing: boolean
  driftThreshold: number
  urgency: RebalanceUrgency
  recommendations: RebalanceRecommendation[]
  taxCheck: TaxWindowCheck
  estimatedTrades: number
  estimatedTaxImpact: number
  totalPortfolioCzk: number
}

export interface RebalancePlanAction {
  type: 'REDIRECT_SIP' | 'SELL_MICRO' | 'BUY' | 'SELL'
  from?: string
  to?: string
  isin?: string
  fundName?: string
  monthlyCzk?: number
  amountCzk?: number
  taxCzk?: number
  reason: string
  conviction?: number
}

export interface RebalancePlan {
  mode: RebalancePlanMode
  reason: string
  actions: RebalancePlanAction[]
  microHoldingActions: RebalancePlanAction[]
  projectedDriftAfter: { equityPct: number; bondsPct: number; cashPct: number }
  estimatedMonthsToBalance: number
  preferredEquityIsin?: string
  preferredEquityName?: string
  equityContributionWeight: number
}

export interface TaxSituationSummary {
  allInWindow: boolean
  taxFreeDate: string | null
  daysUntilTaxFree: number
  message: string
}

export interface FullRebalancerAnalysis {
  drift: DriftAnalysis
  taxSituation: TaxSituationSummary
  consolidation: ConsolidationRecommendation[]
  rebalancePlan: RebalancePlan
}

function bucketForHolding(h: Holding): 'EQUITY' | 'BONDS' | 'CASH' {
  const w = mapCategoryToBuckets(h.category)
  if (w.eq >= 0.5 && w.bd < 0.5) return 'EQUITY'
  if (w.bd >= 0.5) return 'BONDS'
  return 'CASH'
}

function maxAbsDriftPp(d: { equityDriftPp: number; bondDriftPp: number; cashDriftPp: number }): number {
  return Math.max(Math.abs(d.equityDriftPp), Math.abs(d.bondDriftPp), Math.abs(d.cashDriftPp))
}

function urgencyFromDrift(maxDrift: number, threshold: number): RebalanceUrgency {
  if (maxDrift <= 5) return 'NONE'
  if (maxDrift < threshold) return 'LOW'
  if (maxDrift < 15) return 'MEDIUM'
  return 'HIGH'
}

/** Czech tax window for a single holding. */
export function checkTaxWindow(holding: Holding, today = new Date()): TaxWindowCheck {
  const tax = calculateTaxStatus(holding, today)
  const days = Math.max(0, tax.daysUntilTaxFree)
  const value = num(holding.currentValueCzk)
  const basis = costBasisCzk(holding as Holding & { cashflows?: { amountCzk: unknown; type: string }[] })
  const actualGain = basis > 0 ? value - basis : 0
  const taxableGain = actualGain > 0 ? actualGain : 0
  const estimatedTaxCzk =
    tax.isTaxFree || days <= 0 || taxableGain <= 0
      ? 0
      : Math.round(taxableGain * CZ_GAIN_TAX)

  let recommendation: string
  if (tax.isTaxFree || days <= 0) {
    recommendation = toAscii('TAX_FREE_NOW — safe to sell')
  } else if (days <= 90) {
    recommendation = toAscii(`WAIT — tax-free in ${days} days`)
  } else {
    recommendation = toAscii('IN_WINDOW — selling now incurs tax')
  }

  return {
    isTaxFree: tax.isTaxFree,
    daysUntilTaxFree: days,
    taxFreeDate: tax.taxFreeDate.toISOString().slice(0, 10),
    recommendation,
    estimatedTaxCzk
  }
}

function portfolioTaxSummary(holdings: Holding[]): TaxSituationSummary {
  const cz = holdings.filter((h) => h.status === 'ACTIVE' && (h.country || 'CZ').toUpperCase() === 'CZ')
  if (!cz.length) {
    return {
      allInWindow: true,
      taxFreeDate: null,
      daysUntilTaxFree: 0,
      message: toAscii('No active Czech fund holdings.')
    }
  }
  const checks = cz.map((h) => checkTaxWindow(h))
  const maxDays = Math.max(...checks.map((c) => c.daysUntilTaxFree))
  const allInWindow = checks.every((c) => !c.isTaxFree && c.daysUntilTaxFree > 0)
  const earliest = checks.reduce((a, b) =>
    a.daysUntilTaxFree >= b.daysUntilTaxFree ? b : a
  )
  const taxFreeDate = earliest.taxFreeDate

  let message: string
  if (allInWindow && maxDays > 90) {
    message = toAscii(
      `All holdings are within the 3-year Czech tax window. Tax-free from ${taxFreeDate} (~${maxDays} days). ` +
        'Selling now incurs capital gains tax. Prefer contribution rebalancing or micro-holding sells only.'
    )
  } else if (checks.some((c) => c.isTaxFree)) {
    message = toAscii('Some holdings are tax-free — sell+buy rebalancing is available for those positions.')
  } else {
    message = toAscii(
      `Tax window: earliest tax-free date ${taxFreeDate} (${maxDays} days).`
    )
  }

  return { allInWindow, taxFreeDate, daysUntilTaxFree: maxDays, message }
}

export function detectConsolidationOpportunities(
  holdings: Holding[],
  library: InstrumentLibrary[],
  cardsByIsin: Map<string, FundIntelligenceCard | null>
): ConsolidationRecommendation[] {
  const active = holdings.filter((h) => h.status === 'ACTIVE' && (h.country || 'CZ').toUpperCase() === 'CZ')
  const out: ConsolidationRecommendation[] = []

  for (const h of active) {
    const value = num(h.currentValueCzk)
    const sip = num(h.monthlySipCzk)
    const tax = checkTaxWindow(h)
    const heldScore = library.find((i) => i.isin === h.isin)?.score != null
      ? num(library.find((i) => i.isin === h.isin)!.score)
      : null

    if (value > 0 && value < MICRO_HOLDING_MAX_CZK && sip === 0) {
      out.push({
        type: 'MICRO_HOLDING',
        isin: h.isin,
        fundName: h.name,
        currentValueCzk: Math.round(value),
        monthlySipCzk: sip,
        recommendation: toAscii(
          `Small orphan holding (${Math.round(value)} CZK, no SIP) — consider selling or redirecting to a larger position.`
        ),
        taxImpactCzk: tax.estimatedTaxCzk,
        taxWindowSafe: tax.isTaxFree || value < MICRO_HOLDING_MAX_CZK,
        heldScore: heldScore ?? undefined
      })
    }
  }

  const equityHoldings = active.filter((h) => bucketForHolding(h) === 'EQUITY')
  for (let i = 0; i < equityHoldings.length; i++) {
    for (let j = i + 1; j < equityHoldings.length; j++) {
      const a = equityHoldings[i]!
      const b = equityHoldings[j]!
      const cardA = cardsByIsin.get(a.isin)
      const mapA = (cardA?.correlationMap ?? null) as Record<string, { corr?: number } | number> | null
      if (!mapA) continue
      const entry = mapA[b.isin]
      const corr =
        typeof entry === 'number'
          ? entry
          : entry && typeof entry === 'object' && 'corr' in entry
            ? num(entry.corr)
            : null
      if (corr != null && Math.abs(corr) > 0.85) {
        out.push({
          type: 'HIGH_OVERLAP',
          isin: a.isin,
          fundName: a.name,
          currentValueCzk: Math.round(num(a.currentValueCzk)),
          monthlySipCzk: num(a.monthlySipCzk),
          recommendation: toAscii(
            `${a.name} and ${b.name} are ${Math.round(Math.abs(corr) * 100)}% correlated — limited diversification benefit.`
          ),
          taxImpactCzk: 0,
          taxWindowSafe: false
        })
      }
    }
  }

  for (const h of active) {
    const cat = (h.category || 'MIXED').toUpperCase()
    const libCat = library.filter((i) => (i.category || '').toUpperCase() === cat)
    if (!libCat.length) continue
    const heldInst = library.find((i) => i.isin === h.isin)
    const heldScore: number | null =
      heldInst == null ? null : heldInst.score != null ? num(heldInst.score) : null
    if (heldScore == null || heldScore === 0) {
      // Czech fund not in library — can't compare scores; only MICRO_HOLDING may flag
      continue
    }
    const sorted = [...libCat].sort(
      (a, b) => num(b.score ?? scoreInstrument(b)) - num(a.score ?? scoreInstrument(a))
    )
    const best = sorted[0]
    if (!best || best.isin === h.isin) continue
    const bestScore = num(best.score ?? scoreInstrument(best))
    if (bestScore < heldScore + 15) continue
    const terDiff =
      heldInst?.terPct != null && best.terPct != null
        ? Math.abs(num(heldInst.terPct) - num(best.terPct))
        : 0
    if (terDiff <= 0.2 && bestScore < heldScore + 15) continue

    const tax = checkTaxWindow(h)
    if (!tax.isTaxFree && num(h.currentValueCzk) >= MICRO_HOLDING_MAX_CZK) continue

    out.push({
      type: 'UPGRADE_AVAILABLE',
      isin: h.isin,
      fundName: h.name,
      currentValueCzk: Math.round(num(h.currentValueCzk)),
      monthlySipCzk: num(h.monthlySipCzk),
      recommendation: toAscii(
        `A better fund exists: ${best.name} (score ${Math.round(bestScore)}) vs your ${h.name} (score ${Math.round(heldScore)}).`
      ),
      taxImpactCzk: tax.estimatedTaxCzk,
      taxWindowSafe: tax.isTaxFree,
      betterFundIsin: best.isin,
      betterFundName: best.name,
      betterFundScore: Math.round(bestScore),
      heldScore: Math.round(heldScore)
    })
  }

  return out
}

async function pickPreferredEquityFund(
  library: InstrumentLibrary[],
  holdings: Holding[]
): Promise<{ isin: string; name: string; conviction: number } | null> {
  const eqLib = library.filter((i) => (i.category || '').toUpperCase() === 'EQUITY')
  for (const inst of [...eqLib].sort((a, b) => num(b.score ?? 0) - num(a.score ?? 0))) {
    const pick = await resolveFundWithConviction(inst.isin, library, holdings, getFundIntelligenceCard, {
      category: 'EQUITY'
    })
    if (pick?.conviction.canRecommend) {
      return {
        isin: pick.inst.isin,
        name: pick.inst.name,
        conviction: pick.conviction.conviction
      }
    }
  }
  return null
}

export function buildDriftAnalysis(
  holdings: Holding[],
  targetEquityPct: number,
  targetBondsPct: number,
  targetCashPct: number,
  driftThreshold = DEFAULT_DRIFT_THRESHOLD_PP
): DriftAnalysis {
  const czHoldings = holdings.filter(
    (h) => h.status === 'ACTIVE' && (h.country || 'CZ').toUpperCase() === 'CZ'
  )
  const alloc = calculateAllocation(czHoldings, targetEquityPct, targetBondsPct, targetCashPct, null, null)
  const totalPortfolioCzk = alloc.equityCzk + alloc.bondsCzk + alloc.cashCzk

  const equityDriftPp = Math.round((alloc.equityPct - targetEquityPct) * 10) / 10
  const bondDriftPp = Math.round((alloc.bondsPct - targetBondsPct) * 10) / 10
  const cashDriftPp = Math.round((alloc.cashPct - targetCashPct) * 10) / 10

  const maxDrift = maxAbsDriftPp({ equityDriftPp, bondDriftPp, cashDriftPp })
  const needsRebalancing = maxDrift > driftThreshold
  const urgency = needsRebalancing ? urgencyFromDrift(maxDrift, driftThreshold) : 'NONE'

  const taxChecks = czHoldings.map((h) => checkTaxWindow(h))
  const aggregateTax: TaxWindowCheck = {
    isTaxFree: taxChecks.every((t) => t.isTaxFree),
    daysUntilTaxFree: taxChecks.length
      ? Math.max(...taxChecks.map((t) => t.daysUntilTaxFree))
      : 0,
    taxFreeDate:
      taxChecks.length > 0
        ? taxChecks.reduce((a, b) => (a.daysUntilTaxFree <= b.daysUntilTaxFree ? a : b)).taxFreeDate
        : new Date().toISOString().slice(0, 10),
    recommendation: portfolioTaxSummary(czHoldings).message,
    estimatedTaxCzk: taxChecks.reduce((s, t) => s + t.estimatedTaxCzk, 0)
  }

  const recommendations: RebalanceRecommendation[] = []
  let priority = 1
  if (equityDriftPp < -driftThreshold) {
    const gapCzk = Math.round((Math.abs(equityDriftPp) / 100) * totalPortfolioCzk)
    recommendations.push({
      type: 'BUY',
      isin: '',
      fundName: toAscii('Equity sleeve'),
      action: toAscii(`Increase equity by ~${gapCzk} CZK via new contributions`),
      amountCzk: gapCzk,
      reasoning: toAscii(
        `Equity ${alloc.equityPct.toFixed(1)}% vs target ${targetEquityPct}% (${equityDriftPp.toFixed(1)}pp under).`
      ),
      taxWindowSafe: true,
      taxImpactCzk: 0,
      convictionScore: 0,
      priority: priority++
    })
  }
  if (bondDriftPp > driftThreshold) {
    const gapCzk = Math.round((bondDriftPp / 100) * totalPortfolioCzk)
    recommendations.push({
      type: 'SELL',
      isin: '',
      fundName: toAscii('Bond sleeve'),
      action: toAscii(`Reduce bond overweight by ~${gapCzk} CZK (when tax-free)`),
      amountCzk: gapCzk,
      reasoning: toAscii(
        `Bonds ${alloc.bondsPct.toFixed(1)}% vs target ${targetBondsPct}% (+${bondDriftPp.toFixed(1)}pp).`
      ),
      taxWindowSafe: aggregateTax.isTaxFree,
      taxImpactCzk: aggregateTax.estimatedTaxCzk,
      convictionScore: 0,
      priority: priority++
    })
  }

  return {
    currentEquityPct: alloc.equityPct,
    targetEquityPct,
    equityDriftPp,
    currentBondsPct: alloc.bondsPct,
    targetBondsPct,
    bondDriftPp,
    currentCashPct: alloc.cashPct,
    targetCashPct,
    cashDriftPp,
    needsRebalancing,
    driftThreshold,
    urgency,
    recommendations,
    taxCheck: aggregateTax,
    estimatedTrades: recommendations.length,
    estimatedTaxImpact: aggregateTax.estimatedTaxCzk,
    totalPortfolioCzk: Math.round(totalPortfolioCzk)
  }
}

export function generateRebalancePlan(
  holdings: Holding[],
  monthlyInvestable: number,
  drift: DriftAnalysis,
  consolidation: ConsolidationRecommendation[],
  preferredEquity: { isin: string; name: string; conviction: number } | null
): RebalancePlan {
  const micro = consolidation.filter((c) => c.type === 'MICRO_HOLDING')
  const taxSituation = portfolioTaxSummary(
    holdings.filter((h) => h.status === 'ACTIVE' && (h.country || 'CZ').toUpperCase() === 'CZ')
  )

  const microHoldingActions: RebalancePlanAction[] = micro.map((m) => ({
    type: 'SELL_MICRO' as const,
    isin: m.isin,
    fundName: m.fundName,
    amountCzk: m.currentValueCzk,
    taxCzk: m.taxImpactCzk,
    reason: toAscii(
      `Sub-${MICRO_HOLDING_MAX_CZK} CZK, no SIP. Tax ~${m.taxImpactCzk} CZK. Simplify portfolio.`
    )
  }))

  const allInWindow = taxSituation.allInWindow && taxSituation.daysUntilTaxFree > 90
  const mode: RebalancePlanMode =
    allInWindow && !drift.taxCheck.isTaxFree ? 'CONTRIBUTION_REBALANCING' : 'SELL_BUY_REBALANCING'

  const equityGapCzk = Math.max(
    0,
    Math.round((Math.abs(Math.min(0, drift.equityDriftPp)) / 100) * drift.totalPortfolioCzk)
  )
  const monthlyEquity =
    monthlyInvestable > 0
      ? Math.round(
          monthlyInvestable *
            (drift.equityDriftPp < -drift.driftThreshold ? 0.9 : drift.equityDriftPp < 0 ? 0.65 : 0.4)
        )
      : 0

  let estimatedMonths = 0
  if (equityGapCzk > 0 && monthlyEquity > 0) {
    estimatedMonths = Math.max(1, Math.ceil(equityGapCzk / monthlyEquity))
  } else if (drift.needsRebalancing) {
    estimatedMonths = 12
  }

  const projectedEquity =
    drift.totalPortfolioCzk > 0 && monthlyEquity > 0
      ? Math.min(
          drift.targetEquityPct,
          drift.currentEquityPct +
            (monthlyEquity * Math.min(estimatedMonths, 3)) / drift.totalPortfolioCzk * 100
        )
      : drift.currentEquityPct

  const actions: RebalancePlanAction[] = []
  if (preferredEquity && monthlyEquity > 0 && drift.equityDriftPp < 0) {
    actions.push({
      type: 'REDIRECT_SIP',
      from: toAscii('spread across multiple funds'),
      to: `${preferredEquity.isin} (${preferredEquity.name})`,
      isin: preferredEquity.isin,
      fundName: preferredEquity.name,
      monthlyCzk: monthlyEquity,
      reason: toAscii(
        `Closes equity gap (~${equityGapCzk} CZK) in ~${estimatedMonths} month(s) via contributions.`
      ),
      conviction: preferredEquity.conviction
    })
  }

  const equityWeight =
    drift.equityDriftPp < -drift.driftThreshold ? 0.9 : drift.equityDriftPp < 0 ? 0.65 : 0.4

  return {
    mode,
    reason:
      mode === 'CONTRIBUTION_REBALANCING'
        ? toAscii(
            'All holdings within Czech tax window. Use new contributions to close drift without selling larger positions.'
          )
        : toAscii('Tax-free or micro positions allow selective sells.'),
    actions,
    microHoldingActions,
    projectedDriftAfter: {
      equityPct: Math.round(projectedEquity * 10) / 10,
      bondsPct: Math.round(Math.max(0, drift.currentBondsPct - 2) * 10) / 10,
      cashPct: Math.round(Math.max(0, drift.currentCashPct - 2) * 10) / 10
    },
    estimatedMonthsToBalance: estimatedMonths,
    preferredEquityIsin: preferredEquity?.isin,
    preferredEquityName: preferredEquity?.name,
    equityContributionWeight: equityWeight
  }
}

export async function runFullRebalancerAnalysis(opts: {
  holdings: Holding[]
  library: InstrumentLibrary[]
  targetEquityPct: number
  targetBondsPct: number
  targetCashPct: number
  monthlyInvestable: number
  driftThreshold?: number
}): Promise<FullRebalancerAnalysis> {
  const drift = buildDriftAnalysis(
    opts.holdings,
    opts.targetEquityPct,
    opts.targetBondsPct,
    opts.targetCashPct,
    opts.driftThreshold ?? DEFAULT_DRIFT_THRESHOLD_PP
  )

  const cz = opts.holdings.filter(
    (h) => h.status === 'ACTIVE' && (h.country || 'CZ').toUpperCase() === 'CZ'
  )
  const cardsByIsin = new Map<string, FundIntelligenceCard | null>()
  for (const h of cz) {
    try {
      cardsByIsin.set(h.isin, await getFundIntelligenceCard(h.isin))
    } catch {
      cardsByIsin.set(h.isin, null)
    }
  }

  const consolidation = detectConsolidationOpportunities(opts.holdings, opts.library, cardsByIsin)
  const preferredEquity = await pickPreferredEquityFund(opts.library, opts.holdings)
  const rebalancePlan = generateRebalancePlan(
    opts.holdings,
    opts.monthlyInvestable,
    drift,
    consolidation,
    preferredEquity
  )

  const taxSituation = portfolioTaxSummary(cz)

  return { drift, taxSituation, consolidation, rebalancePlan }
}

/** Contribution split weights for monthly planner (equity/bonds/cash). */
export function contributionWeightsFromDrift(drift: DriftAnalysis): {
  equity: number
  bonds: number
  cash: number
} {
  if (!drift.needsRebalancing) {
    return {
      equity: drift.targetEquityPct / 100,
      bonds: drift.targetBondsPct / 100,
      cash: drift.targetCashPct / 100
    }
  }
  let eq = drift.targetEquityPct / 100
  let bd = drift.targetBondsPct / 100
  let ca = drift.targetCashPct / 100
  if (drift.equityDriftPp < -drift.driftThreshold) eq = 0.9
  if (drift.bondDriftPp > drift.driftThreshold) bd = Math.max(0.05, bd * 0.5)
  if (drift.cashDriftPp > drift.driftThreshold) ca = Math.max(0.05, ca * 0.5)
  const t = eq + bd + ca
  if (t <= 0) return { equity: 0.65, bonds: 0.25, cash: 0.1 }
  return { equity: eq / t, bonds: bd / t, cash: ca / t }
}

/** Micro-holding SELL rows for monthly plan (tax-safe only). */
export function microHoldingSellRows(
  holdings: Holding[],
  consolidation: ConsolidationRecommendation[]
): import('../../lib/allocationRowTypes').SellRow[] {
  const rows: import('../../lib/allocationRowTypes').SellRow[] = []
  for (const m of consolidation.filter((c) => c.type === 'MICRO_HOLDING')) {
    const h = holdings.find((x) => x.isin === m.isin)
    if (!h) continue
    const tax = checkTaxWindow(h)
    if (!tax.isTaxFree && m.currentValueCzk >= MICRO_HOLDING_MAX_CZK) continue
    rows.push({
      type: 'SELL',
      source: m.fundName,
      isin: m.isin,
      sellSubtype: 'REBALANCE_DRIFT',
      amountCzk: m.currentValueCzk,
      taxImpactCzk: m.taxImpactCzk,
      currentValueCzk: m.currentValueCzk,
      reason: toAscii(
        `${m.recommendation} Estimated tax ~${m.taxImpactCzk} CZK. Smart Rebalancer micro-holding cleanup.`
      ),
      executionStatus: 'PENDING',
      currency: 'CZK'
    })
  }
  return rows
}

import type { FundIntelligenceCard, Holding, InstrumentLibrary } from '@prisma/client'
import { toAscii } from '../../lib/allocationPlanner'
import { MIN_CONVICTION_TO_RECOMMEND } from '../../lib/appConstants'
import { isGeorgeUserConfirmed } from '../../lib/instrumentLibrary'
import { num } from '../../lib/money'
import type { CorrelationMapJson } from './fundIntelligence'

export { MIN_CONVICTION_TO_RECOMMEND }

export const MSCI_EUROPE_ISIN = 'IE00B4X0QJ59'

export type FundConvictionOpts = {
  priceHistoryDays?: number
  jobTransitionActive?: boolean
}

export interface FundConviction {
  isin: string
  score: number
  dataQuality: number
  sharpeRatio: number | null
  maxDrawdownPct: number | null
  correlationWithExisting: number
  conviction: number
  convictionReason: string
  canRecommend: boolean
  warning?: string
}

function corrValue(entry: number | { corr: number; source?: string } | undefined): number | null {
  if (entry == null) return null
  if (typeof entry === 'number') return entry
  if (typeof entry === 'object' && 'corr' in entry) return num(entry.corr)
  return null
}

/** Max Pearson correlation vs active holdings (from card correlationMap). */
export function computeMaxCorrelationWithHoldings(
  isin: string,
  existingHoldings: Holding[],
  card: FundIntelligenceCard | null
): number {
  const map = (card?.correlationMap ?? null) as CorrelationMapJson | null
  if (!map) return 0.35
  let max = 0
  for (const h of existingHoldings) {
    if (h.status === 'EXITED' || h.isin === isin) continue
    const c = corrValue(map[h.isin])
    if (c != null) max = Math.max(max, Math.abs(c))
  }
  return max
}

/** Provisional EUR equity pick when bond sleeves fail quality gate (currency gap only). */
export function provisionalEuropeCurrencyConviction(
  instrument: InstrumentLibrary,
  card: FundIntelligenceCard | null,
  existingHoldings: Holding[],
  jobTransitionActive = false
): FundConviction {
  const isin = instrument.isin.trim().toUpperCase()
  const sharpe = card?.sharpeRatio ?? null
  if (sharpe != null && sharpe < 0) {
    return computeFundConviction(instrument, card, existingHoldings, { jobTransitionActive })
  }
  if (!jobTransitionActive || isin !== MSCI_EUROPE_ISIN) {
    return computeFundConviction(instrument, card, existingHoldings, { jobTransitionActive })
  }
  const maxCorr = card
    ? computeMaxCorrelationWithHoldings(isin, existingHoldings, card)
    : 0.35
  return {
    isin,
    score: num(instrument.score),
    dataQuality: card?.dataQuality ?? 50,
    sharpeRatio: sharpe,
    maxDrawdownPct: card?.maxDrawdownPct ?? null,
    correlationWithExisting: Math.round(maxCorr * 100) / 100,
    conviction: 60,
    convictionReason: toAscii(
      'APPROVED (EUR sleeve exception): MSCI Europe for currency diversification during job transition; conviction 60.'
    ),
    canRecommend: true,
    warning: sharpe == null
      ? toAscii('Sharpe not yet computed from price history — review before executing')
      : undefined
  }
}

function applyEuropeJobTransitionException(
  result: FundConviction,
  jobTransitionActive?: boolean
): FundConviction {
  if (
    !jobTransitionActive ||
    result.isin !== MSCI_EUROPE_ISIN ||
    result.conviction < 60 ||
    result.conviction >= MIN_CONVICTION_TO_RECOMMEND ||
    (result.sharpeRatio != null && result.sharpeRatio < 0)
  ) {
    return result
  }
  return {
    ...result,
    conviction: 60,
    canRecommend: true,
    convictionReason: toAscii(
      'APPROVED (EUR sleeve exception): MSCI Europe for EUR exposure during job transition; conviction 60 minimum.'
    ),
    warning:
      result.warning ??
      toAscii('EUR exception at conviction 60 — job transition active')
  }
}

export function computeFundConviction(
  instrument: InstrumentLibrary,
  card: FundIntelligenceCard | null,
  existingHoldings: Holding[],
  opts?: FundConvictionOpts | number
): FundConviction {
  const normalizedOpts: FundConvictionOpts =
    typeof opts === 'number' ? { priceHistoryDays: opts } : opts ?? {}
  try {
    const result = computeFundConvictionInner(
      instrument,
      card,
      existingHoldings,
      normalizedOpts.priceHistoryDays
    )
    return applyEuropeJobTransitionException(result, normalizedOpts.jobTransitionActive)
  } catch {
    const isin = instrument.isin.trim().toUpperCase()
    return {
      isin,
      score: num(instrument.score),
      dataQuality: 0,
      sharpeRatio: null,
      maxDrawdownPct: null,
      correlationWithExisting: 0.35,
      conviction: 40,
      convictionReason: toAscii('Conviction computation failed — cautious default'),
      canRecommend: false,
      warning: toAscii('Limited fund data — verify before executing')
    }
  }
}

function blockedConviction(
  instrument: InstrumentLibrary,
  card: FundIntelligenceCard | null,
  existingHoldings: Holding[],
  opts: {
    conviction: number
    convictionReason: string
    warning: string
    sharpe: number | null
  }
): FundConviction {
  const isin = instrument.isin.trim().toUpperCase()
  const maxCorr = card
    ? computeMaxCorrelationWithHoldings(isin, existingHoldings, card)
    : 0.35
  return {
    isin,
    score: num(instrument.score),
    dataQuality: card?.dataQuality ?? 0,
    sharpeRatio: opts.sharpe,
    maxDrawdownPct: card?.maxDrawdownPct ?? null,
    correlationWithExisting: Math.round(maxCorr * 100) / 100,
    conviction: opts.conviction,
    convictionReason: toAscii(opts.convictionReason),
    canRecommend: false,
    warning: toAscii(opts.warning)
  }
}

function computeBaseWithoutSharpe(
  card: FundIntelligenceCard,
  isin: string,
  existingHoldings: Holding[]
): { base: number; maxCorr: number; dataQuality: number; maxDd: number | null } {
  const dataQuality = card.dataQuality ?? 0
  const maxDd = card.maxDrawdownPct ?? null
  const maxCorr = computeMaxCorrelationWithHoldings(isin, existingHoldings, card)
  let base = 0
  if (dataQuality >= 80) base += 25
  else if (dataQuality >= 60) base += 15
  else base += 5
  if (maxDd != null) {
    if (maxDd <= 10) base += 25
    else if (maxDd <= 20) base += 15
    else if (maxDd <= 35) base += 5
  } else {
    base += 10
  }
  if (maxCorr < 0.7) base += 20
  else if (maxCorr < 0.85) base += 10
  return { base, maxCorr, dataQuality, maxDd }
}

function approvedReason(
  sharpe: number | null,
  maxDd: number | null,
  historyDays?: number,
  conviction?: number
): string {
  const parts: string[] = ['APPROVED']
  if (sharpe != null) parts.push(`Sharpe ${sharpe.toFixed(2)}`)
  if (maxDd != null) parts.push(`drawdown ${maxDd.toFixed(1)}%`)
  if (historyDays != null && historyDays > 0) parts.push(`${historyDays} days data`)
  if (conviction != null) parts.push(`Conviction ${conviction}/100`)
  return toAscii(parts.join(': ') + '.')
}

function computeFundConvictionInner(
  instrument: InstrumentLibrary,
  card: FundIntelligenceCard | null,
  existingHoldings: Holding[],
  priceHistoryDays?: number
): FundConviction {
  const isin = instrument.isin.trim().toUpperCase()
  const fundLabel = instrument.name || isin

  if (!isGeorgeUserConfirmed(instrument)) {
    return blockedConviction(instrument, card, existingHoldings, {
      conviction: 0,
      sharpe: card?.sharpeRatio ?? null,
      convictionReason: toAscii(
        'George availability not user-confirmed — verify in Library before BUY recommendations'
      ),
      warning: toAscii(
        `${fundLabel} is unverified on George — click "I checked George" in Library before deploying`
      )
    })
  }

  if (!instrument.availableInGeorge) {
    return blockedConviction(instrument, card, existingHoldings, {
      conviction: 0,
      sharpe: card?.sharpeRatio ?? null,
      convictionReason: 'Not available in George Czech broker',
      warning: `${fundLabel} is not listed as available in George — not suitable for George BUY recommendations.`
    })
  }

  if (!card) {
    return {
      isin,
      score: num(instrument.score),
      dataQuality: 0,
      sharpeRatio: null,
      maxDrawdownPct: null,
      correlationWithExisting: 0.35,
      conviction: 40,
      convictionReason: toAscii('No fund intelligence card — cautious default'),
      canRecommend: false,
      warning: toAscii('Limited fund data — verify before executing')
    }
  }

  const sharpe = card.sharpeRatio ?? null
  const maxDd = card.maxDrawdownPct ?? null
  const dataQuality = card.dataQuality ?? 0
  const maxCorr = computeMaxCorrelationWithHoldings(isin, existingHoldings, card)

  if (sharpe != null && sharpe < 0) {
    return blockedConviction(instrument, card, existingHoldings, {
      conviction: 0,
      sharpe,
      convictionReason: `BLOCKED: Negative Sharpe (${sharpe.toFixed(2)}). Fund lost value risk-adjusted over last 12 months. Seeking alternative.`,
      warning: `${fundLabel} lost value on risk-adjusted basis over the last year. Not suitable for deployment.`
    })
  }

  const { base: baseWithoutSharpe } = computeBaseWithoutSharpe(card, isin, existingHoldings)

  if (sharpe != null && sharpe < 0.3) {
    return blockedConviction(instrument, card, existingHoldings, {
      conviction: Math.min(45, baseWithoutSharpe),
      sharpe,
      convictionReason: `BLOCKED: Very weak Sharpe (${sharpe.toFixed(2)}). Below minimum conviction threshold for deployment.`,
      warning: toAscii('Below minimum conviction threshold for deployment')
    })
  }

  let base = baseWithoutSharpe
  if (sharpe != null) {
    if (sharpe >= 1.2) base += 30
    else if (sharpe >= 0.8) base += 20
    else if (sharpe >= 0.5) base += 10
  } else {
    base += 10
  }

  const conviction = Math.min(100, base)
  let warning: string | undefined
  if (conviction < MIN_CONVICTION_TO_RECOMMEND) {
    if (dataQuality < 60) {
      warning = toAscii('Insufficient data to recommend with confidence')
    } else if (sharpe != null && sharpe < 0.5) {
      warning = toAscii('Poor risk-adjusted returns — better options available')
    } else if (maxCorr > 0.85) {
      warning = toAscii(
        'High correlation with existing holdings — no real diversification benefit'
      )
    } else {
      warning = toAscii('Low conviction — review before executing')
    }
  }

  const convictionReason = conviction >= MIN_CONVICTION_TO_RECOMMEND
    ? approvedReason(sharpe, maxDd, priceHistoryDays, conviction)
    : toAscii(
        `Low conviction ${conviction}/100` +
          (sharpe != null ? `; Sharpe ${sharpe.toFixed(2)}` : '') +
          (maxDd != null ? `; drawdown ${maxDd.toFixed(1)}%` : '')
      )

  return {
    isin,
    score: num(instrument.score),
    dataQuality,
    sharpeRatio: sharpe,
    maxDrawdownPct: maxDd,
    correlationWithExisting: Math.round(maxCorr * 100) / 100,
    conviction,
    convictionReason,
    canRecommend: conviction >= MIN_CONVICTION_TO_RECOMMEND,
    warning
  }
}

/** Pick ISIN with conviction >= MIN_CONVICTION_TO_RECOMMEND, or best alternative in same category. */
export async function resolveFundWithConviction(
  isin: string | undefined,
  library: InstrumentLibrary[],
  holdings: Holding[],
  getCard: (i: string) => Promise<FundIntelligenceCard | null>,
  opts?: { category?: string; jobTransitionActive?: boolean }
): Promise<{ inst: InstrumentLibrary; conviction: FundConviction } | null> {
  const normalized = (isin || '').trim().toUpperCase()
  const cat = opts?.category?.toUpperCase()
  let pool = library.slice()
  if (cat) pool = pool.filter((i) => (i.category ?? '').toUpperCase() === cat)
  pool = [...pool].sort((a, b) => num(b.score ?? 0) - num(a.score ?? 0))

  const tryInst = async (inst: InstrumentLibrary) => {
    const card = await getCard(inst.isin).catch(() => null)
    return {
      inst,
      conviction: computeFundConviction(inst, card, holdings, {
        jobTransitionActive: opts?.jobTransitionActive
      })
    }
  }

  if (normalized) {
    const primary = pool.find((i) => i.isin === normalized)
    if (primary) {
      const pick = await tryInst(primary)
      if (pick.conviction.canRecommend) return pick
    }
  }

  for (const inst of pool) {
    const pick = await tryInst(inst)
    if (pick.conviction.canRecommend) return pick
  }

  return null
}

export function formatConvictionForPlan(
  conviction: FundConviction,
  priceHistoryDays?: number
): string {
  if (!conviction.canRecommend && conviction.convictionReason.startsWith('BLOCKED')) {
    return conviction.convictionReason
  }
  if (conviction.canRecommend && conviction.convictionReason.startsWith('APPROVED')) {
    return conviction.convictionReason
  }
  const parts = [`Confidence ${conviction.conviction}/100`]
  if (conviction.sharpeRatio != null) {
    parts.push(`Sharpe ${conviction.sharpeRatio.toFixed(2)}`)
  }
  if (conviction.maxDrawdownPct != null) {
    parts.push(`drawdown ${conviction.maxDrawdownPct.toFixed(1)}%`)
  }
  if (priceHistoryDays != null && priceHistoryDays > 0) {
    parts.push(`real data from ${priceHistoryDays} days`)
  }
  if (conviction.warning) parts.push(`Note: ${conviction.warning}`)
  return toAscii(parts.join(' — '))
}

import type { InstrumentLibrary, Prisma } from '@prisma/client'
import { getPrisma } from './prisma'
import { d, num } from './money'
import { CNB_POLICY_RATE_FALLBACK_ANNUAL_PCT } from './appConstants'
import { toAscii } from './allocationPlanner'
import { fetchFallbackPrice, type FallbackQuote } from './libraryPriceFallback'

export type LastPriceSource =
  | 'SEEDED'
  | 'YAHOO'
  | 'JUSTETF'
  | 'EXTRAETF'
  | 'INVESTING'
  | 'NAV_SYNC'
  | 'UNAVAILABLE'

const PRICE_FETCH_TIMEOUT_MS = 5000
const STAGGER_MS = 1500
const RETRY_DELAYS_MS = [2000, 5000, 10000]
const MIN_PRICE_HISTORY_FOR_RETURNS = 200
const MIN_PRICE_HISTORY_FOR_METRICS = 90
const YAHOO_UA = 'Mozilla/5.0 (PIE-V7 Library)'

export type ReturnSource = 'COMPUTED' | 'SEEDED' | 'SEEDED_STALE'

export type LibraryMetricsSnapshot = {
  sharpeRatio: number | null
  maxDrawdownPct: number | null
  drawdownRecoveryDays: number | null
  volatility30d: number | null
  volatility90d: number | null
  volatility1yr: number | null
  dataQuality: number
}

/** Alternate Yahoo tickers when primary exchange listing fails. */
export const TICKER_ALTERNATES: Record<string, string[]> = {
  IE00B3XXRP09: ['VUSA.DE', 'VUSA.L', 'VUSD.L', 'VUSA.AS'],
  IE00B4L5Y983: ['IWDA.L', 'SWDA.DE', 'SWDA.L', 'IWDA.AS'],
  IE00B4L5YC18: ['IEMA.L', 'IEMA.DE', 'EIMI.L'],
  IE00B52MJY50: ['CSPXJ.L', 'CSPXJ.DE'],
  IE00B5BMR087: ['CSPX.L', 'CSPX.DE', 'CSP1.DE'],
  IE00B2Q88X52: ['IGLN.L', 'SGLN.L', 'IGLN.DE'],
  IE00BKM4GZ66: ['EIMI.DE', 'EIMI.L', 'EMIM.L'],
  IE00B44Z5B48: ['IEMA.DE', 'IEMA.L', 'IDFE.L'],
  IE00B3F81H35: ['IEAC.DE', 'IEAC.L'],
  IE00B3F81409: ['IHYG.DE', 'IHYG.L'],
  IE00BK5BQT80: ['VWCE.DE', 'VWRA.L', 'VWCE.AS'],
  IE00B3VVMM84: ['VWRL.DE', 'VWRL.L', 'VGWL.L'],
  IE00B53QG562: ['CNDX.DE', 'CNDX.L', 'CNX1.DE', 'NQDX.L', 'CNDX.AS', 'EQQQ.L', 'QDVE.DE'],
  IE00B4X0QJ59: ['IMEA.DE', 'IMEU.L', 'SMEA.L'],
  IE00B52VJ196: ['IMEU.DE', 'IMEU.L'],
  IE00BYWQWR46: ['AGGH.DE', 'AGGG.L'],
  IE00B14X4T88: ['IBGX.DE', 'IBGX.L'],
  IE00B4WXJJ64: ['CRPH.DE', 'CRPH.L'],
  IE00B1FZS350: ['IBTM.DE', 'IBTM.L'],
  IE00B66F4759: ['IJPA.DE', 'IJPD.L'],
  IE00B3RBWM25: ['VEVE.DE', 'VEVE.L', 'VHYL.L'],
  IE00B1C2PL88: ['SE15.DE', 'SE15.L'],
  IE00B8X9K012: ['IWDH.DE', 'IWDH.L', 'IWDH.AS', 'IWDH.MI', 'H4ZJ.DE'],
  IE00B6TLBW47: ['SUWS.DE', 'SUSD.L'],
  IE00BFY0GT14: ['WLDS.DE', 'WLDS.L'],
  IE00BZ163G84: ['WLDS.L', 'WDSC.L'],
  /** Amundi MSCI World II — LCWL/LCWD listings stale on Yahoo; MEUD.PA (Amundi MSCI World EUR) streams live. */
  LU1681043599: ['MEUD.PA', 'LCWD.L', 'LCWL.L', 'LCWL.DE', 'LCWL.AS'],
  LU0908500753: ['500ESG.PA', 'ESGE.L'],
  IE00B0M91N52: ['COMM.DE', 'COMM.L'],
  IE00B14X4S71: ['IFFF.DE', 'IAPD.L'],
  IE00B1C1HY88: ['XBLC.DE', 'XBLC.L']
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function subDays(base: Date, days: number): Date {
  return new Date(base.getTime() - days * 86400000)
}

function startOfUtcDay(dt: Date): Date {
  return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()))
}

function mean(vals: number[]): number {
  if (!vals.length) return 0
  return vals.reduce((a, b) => a + b, 0) / vals.length
}

function std(vals: number[]): number {
  if (vals.length < 2) return 0
  const m = mean(vals)
  const v = vals.reduce((s, x) => s + (x - m) ** 2, 0) / vals.length
  return Math.sqrt(v)
}

function dailyReturnsFromPrices(prices: number[]): number[] {
  const rets: number[] = []
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1]!
    const cur = prices[i]!
    if (prev > 0 && cur > 0) rets.push(cur / prev - 1)
  }
  return rets
}

/** Daily move above this threshold is treated as a bad tick (same rule for returns and drawdown). */
export const OUTLIER_DAILY_RETURN_THRESHOLD = 0.2

export function isBadOrOutlierDailyMove(prevPrice: number, curPrice: number): boolean {
  if (prevPrice <= 0 || curPrice <= 0) return true
  return Math.abs(curPrice / prevPrice - 1) > OUTLIER_DAILY_RETURN_THRESHOLD
}

/** Daily returns with outlier filter (>20% move = bad tick). */
function dailyReturnsFromPriceSeries(
  series: Array<{ date: Date; price: number }>,
  isin: string
): number[] {
  const rets: number[] = []
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1]!.price
    const cur = series[i]!.price
    if (prev <= 0 || cur <= 0) continue
    const dailyReturn = cur / prev - 1
    if (Math.abs(dailyReturn) > OUTLIER_DAILY_RETURN_THRESHOLD) {
      // eslint-disable-next-line no-console
      console.warn(
        `[metrics] ${isin}: outlier daily return ${dailyReturn.toFixed(4)} on ${series[i]!.date.toISOString().slice(0, 10)} — skipping`
      )
      continue
    }
    rets.push(dailyReturn)
  }
  return rets
}

/**
 * Price series for max drawdown: carry forward the last good close on outlier/bad-tick days
 * so a single corrupted quote cannot produce a ~99% drawdown while Sharpe uses cleaned returns.
 */
export function drawdownPricesFromSeries(
  series: Array<{ date: Date; price: number }>
): number[] {
  if (!series.length) return []
  const out: number[] = [series[0]!.price]
  let lastGood = series[0]!.price
  for (let i = 1; i < series.length; i++) {
    const cur = series[i]!.price
    if (isBadOrOutlierDailyMove(lastGood, cur)) {
      out.push(lastGood)
    } else {
      lastGood = cur
      out.push(cur)
    }
  }
  return out
}

/** ISINs whose seed ticker often fails on Yahoo — try alternates first. */
const TRY_ALTERNATES_FIRST = new Set(['LU1681043599'])

export function tickersForInstrument(inst: Pick<InstrumentLibrary, 'isin' | 'ticker'>): string[] {
  const isin = inst.isin.trim().toUpperCase()
  const primary = inst.ticker?.trim()
  const alts = TICKER_ALTERNATES[isin] ?? []
  const list = TRY_ALTERNATES_FIRST.has(isin)
    ? [...alts, primary]
    : [primary, ...alts]
  return [...new Set(list.filter((t): t is string => !!t))]
}

async function yahooGet(url: string): Promise<Response | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), PRICE_FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': YAHOO_UA }
    })
    return res.ok ? res : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

type YahooQuoteExtras = {
  yearHigh: number | null
  yearLow: number | null
}

async function fetchYahooChartPrice(ticker: string): Promise<{ price: number; date: Date } | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`
  const res = await yahooGet(url)
  if (!res) return null
  try {
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketPrice?: number; regularMarketTime?: number }
          indicators?: { quote?: Array<{ close?: (number | null)[] }> }
        }>
      }
    }
    const result = json.chart?.result?.[0]
    const metaPrice = result?.meta?.regularMarketPrice
    if (typeof metaPrice === 'number' && metaPrice > 0) {
      const ts = result?.meta?.regularMarketTime
      return { price: metaPrice, date: ts ? new Date(ts * 1000) : new Date() }
    }
    const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter(
      (c): c is number => typeof c === 'number' && c > 0
    )
    if (!closes.length) return null
    return { price: closes[closes.length - 1]!, date: new Date() }
  } catch {
    return null
  }
}

async function fetchYahooQuote(
  ticker: string
): Promise<{ price: number; date: Date } & YahooQuoteExtras | null> {
  const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(ticker)}`
  const res = await yahooGet(url)
  if (!res) return null
  try {
    const json = (await res.json()) as {
      quoteResponse?: {
        result?: Array<{
          regularMarketPrice?: number
          regularMarketTime?: number
          fiftyTwoWeekHigh?: number
          fiftyTwoWeekLow?: number
        }>
      }
    }
    const row = json.quoteResponse?.result?.[0]
    const price = row?.regularMarketPrice
    if (typeof price !== 'number' || price <= 0) return null
    const ts = row?.regularMarketTime
    return {
      price,
      date: ts ? new Date(ts * 1000) : new Date(),
      yearHigh: typeof row?.fiftyTwoWeekHigh === 'number' ? row.fiftyTwoWeekHigh : null,
      yearLow: typeof row?.fiftyTwoWeekLow === 'number' ? row.fiftyTwoWeekLow : null
    }
  } catch {
    return null
  }
}

async function fetchYahooPriceOnce(
  ticker: string
): Promise<{ price: number; date: Date; ticker: string; extras: YahooQuoteExtras } | null> {
  const chart = await fetchYahooChartPrice(ticker)
  if (chart) {
    const quote = await fetchYahooQuote(ticker)
    return {
      price: chart.price,
      date: chart.date,
      ticker,
      extras: {
        yearHigh: quote?.yearHigh ?? null,
        yearLow: quote?.yearLow ?? null
      }
    }
  }
  const quote = await fetchYahooQuote(ticker)
  if (!quote) return null
  return {
    price: quote.price,
    date: quote.date,
    ticker,
    extras: { yearHigh: quote.yearHigh, yearLow: quote.yearLow }
  }
}

export type InstrumentPriceQuote = {
  price: number
  date: Date
  ticker: string
  lastPriceSource: LastPriceSource
  extras: YahooQuoteExtras
}

/** Retry with backoff; tries all ticker variants per attempt. */
export async function fetchPriceWithRetry(
  tickers: string[],
  _isin: string,
  maxRetries = 3
): Promise<InstrumentPriceQuote | null> {
  const list = [...new Set(tickers.filter(Boolean))]
  if (!list.length) return null

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 10000)
    for (const ticker of list) {
      const hit = await fetchYahooPriceOnce(ticker)
      if (hit) {
        return {
          price: hit.price,
          date: hit.date,
          ticker: hit.ticker,
          lastPriceSource: 'YAHOO',
          extras: hit.extras
        }
      }
      await sleep(STAGGER_MS)
    }
  }
  return null
}

function fallbackToQuote(fb: FallbackQuote): InstrumentPriceQuote {
  return {
    price: fb.price,
    date: fb.date,
    ticker: fb.source,
    lastPriceSource: fb.source,
    extras: fb.extras
  }
}

/** Yahoo first, then justETF / extraETF / investing.com fallbacks. */
export async function fetchInstrumentPrice(
  isin: string,
  tickers: string[]
): Promise<InstrumentPriceQuote | null> {
  const yahoo = await fetchPriceWithRetry(tickers, isin)
  if (yahoo) return yahoo
  await sleep(STAGGER_MS)
  const fb = await fetchFallbackPrice(isin)
  if (fb) return fallbackToQuote(fb)
  return null
}

export async function markInstrumentPriceUnavailable(inst: InstrumentLibrary): Promise<void> {
  const prisma = await getPrisma()
  await prisma.instrumentLibrary.update({
    where: { id: inst.id },
    data: {
      lastPriceSource: 'UNAVAILABLE',
      score: null,
      scoreProvisional: false,
      availableInGeorge: false,
      return1yrSource: inst.return1yrSource === 'COMPUTED' ? 'COMPUTED' : 'SEEDED_STALE'
    }
  })
  const { recordInstrumentRefreshAttempt } = await import('./priceRefreshHealth')
  await recordInstrumentRefreshAttempt(inst, 'UNAVAILABLE')
  // eslint-disable-next-line no-console
  console.warn(
    `[LibraryMetrics] ${inst.isin} marked UNAVAILABLE — no live price; score cleared, excluded from recommendations`
  )
}

export async function countPriceHistory(isin: string): Promise<number> {
  const prisma = await getPrisma()
  return prisma.priceHistory.count({ where: { isin: isin.trim().toUpperCase() } })
}

async function storeInstrumentPrice(inst: InstrumentLibrary, quote: InstrumentPriceQuote): Promise<void> {
  const prisma = await getPrisma()
  const isin = inst.isin.trim().toUpperCase()
  const day = startOfUtcDay(quote.date)
  const priceDec = d(quote.price)
  const srcLabel =
    quote.lastPriceSource === 'YAHOO'
      ? toAscii(`YAHOO_${quote.ticker}`)
      : toAscii(quote.lastPriceSource)

  await prisma.instrumentLibrary.update({
    where: { id: inst.id },
    data: {
      lastPrice: priceDec,
      lastPriceDate: quote.date,
      lastPriceSource: quote.lastPriceSource,
      ...(quote.extras.yearHigh != null ? { yearHigh: d(quote.extras.yearHigh) } : {}),
      ...(quote.extras.yearLow != null ? { yearLow: d(quote.extras.yearLow) } : {}),
      ...(quote.extras.yearHigh != null ? { yearHighDate: quote.date } : {}),
      ...(quote.extras.yearLow != null ? { yearLowDate: quote.date } : {})
    }
  })

  await prisma.priceHistory.upsert({
    where: { isin_date: { isin, date: day } },
    create: {
      isin,
      date: day,
      price: priceDec,
      currency: toAscii(inst.currency || 'EUR'),
      source: srcLabel
    },
    update: {
      price: priceDec,
      currency: toAscii(inst.currency || 'EUR'),
      source: srcLabel
    }
  })

  const { recordInstrumentRefreshAttempt } = await import('./priceRefreshHealth')
  await recordInstrumentRefreshAttempt(
    { ...inst, lastPriceDate: quote.date, consecutiveFailures: inst.consecutiveFailures ?? 0 },
    'OK'
  )
}

/** NAV / Erste prices → same pipeline as ETF library prices. */
export async function syncNavToPriceHistory(
  isin: string,
  nav: Prisma.Decimal | number,
  currency: string,
  source: string,
  date: Date = new Date()
): Promise<void> {
  const prisma = await getPrisma()
  const normalized = isin.trim().toUpperCase()
  const day = startOfUtcDay(date)
  const priceDec = d(nav)
  await prisma.priceHistory.upsert({
    where: { isin_date: { isin: normalized, date: day } },
    create: {
      isin: normalized,
      date: day,
      price: priceDec,
      currency: toAscii(currency),
      source: toAscii(source)
    },
    update: { price: priceDec, currency: toAscii(currency), source: toAscii(source) }
  })
  const lib = await prisma.instrumentLibrary.findUnique({ where: { isin: normalized } })
  if (lib) {
    await prisma.instrumentLibrary.update({
      where: { id: lib.id },
      data: {
        lastPrice: priceDec,
        lastPriceDate: date,
        lastPriceSource: 'NAV_SYNC'
      }
    })
  }
}

type HistoricalPoint = { date: Date; price: number }

async function fetchYahooHistoricalChart(
  ticker: string,
  range: '1y' | '2y' | '5y' = '2y'
): Promise<HistoricalPoint[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=${range}`
  const res = await yahooGet(url)
  if (!res) return []
  try {
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[]
          indicators?: { quote?: Array<{ close?: (number | null)[] }> }
        }>
      }
    }
    const result = json.chart?.result?.[0]
    const timestamps = result?.timestamp ?? []
    const closes = result?.indicators?.quote?.[0]?.close ?? []
    const out: HistoricalPoint[] = []
    for (let i = 0; i < timestamps.length; i++) {
      const c = closes[i]
      const ts = timestamps[i]
      if (typeof c !== 'number' || c <= 0 || typeof ts !== 'number') continue
      out.push({ date: startOfUtcDay(new Date(ts * 1000)), price: c })
    }
    return out
  } catch {
    return []
  }
}

/** Bulk-import daily closes from Yahoo chart API (up to ~2y per call). */
export async function importHistoricalPrices(
  isin: string,
  _days = 730
): Promise<{ rows: number; ticker: string | null; error?: string }> {
  const prisma = await getPrisma()
  const normalized = isin.trim().toUpperCase()
  const inst = await prisma.instrumentLibrary.findUnique({ where: { isin: normalized } })
  if (!inst) return { rows: 0, ticker: null, error: 'not_in_library' }

  const tickers = tickersForInstrument(inst)
  let points: HistoricalPoint[] = []
  let usedTicker: string | null = null

  let bestStale: { ticker: string; points: HistoricalPoint[] } | null = null

  for (const ticker of tickers) {
    for (const range of ['2y', '5y'] as const) {
      const batch = await fetchYahooHistoricalChart(ticker, range)
      if (batch.length < 60) continue
      const latest = batch[batch.length - 1]!
      const ageDays = (Date.now() - latest.date.getTime()) / 86400000
      if (ageDays <= 14) {
        points = batch
        usedTicker = ticker
        break
      }
      if (!bestStale || latest.date > bestStale.points[bestStale.points.length - 1]!.date) {
        bestStale = { ticker, points: batch }
      }
    }
    if (usedTicker) break
    await sleep(STAGGER_MS)
  }

  if (!usedTicker && bestStale) {
    points = bestStale.points
    usedTicker = bestStale.ticker
  }

  if (!points.length || !usedTicker) {
    const quote = await fetchInstrumentPrice(normalized, tickers)
    if (quote) {
      await storeInstrumentPrice(inst, quote)
      usedTicker = quote.ticker
      points = await fetchYahooHistoricalChart(usedTicker, '2y')
      if (points.length < 60) {
        points = await fetchYahooHistoricalChart(usedTicker, '5y')
      }
    }
  }

  if (!points.length || !usedTicker) {
    await markInstrumentPriceUnavailable(inst)
    return { rows: 0, ticker: tickers[0] ?? null, error: 'yahoo_history_failed' }
  }

  const currency = toAscii(inst.currency || 'EUR')
  const source = toAscii(`YAHOO_HIST_${usedTicker}`)
  const CHUNK = 200
  for (let i = 0; i < points.length; i += CHUNK) {
    const slice = points.slice(i, i + CHUNK)
    await prisma.priceHistory.createMany({
      data: slice.map((p) => ({
        isin: normalized,
        date: p.date,
        price: d(p.price),
        currency,
        source
      })),
      skipDuplicates: true
    })
  }
  const rowCount = points.length

  const latest = points[points.length - 1]!
  let seriesHigh = latest.price
  let seriesLow = latest.price
  for (const p of points) {
    if (p.price > seriesHigh) seriesHigh = p.price
    if (p.price < seriesLow) seriesLow = p.price
  }

  const quote = await fetchYahooQuote(usedTicker)
  const yearHigh = quote?.yearHigh ?? seriesHigh
  const yearLow = quote?.yearLow ?? seriesLow

  await prisma.instrumentLibrary.update({
    where: { id: inst.id },
    data: {
      lastPrice: d(latest.price),
      lastPriceDate: latest.date,
      lastPriceSource: 'YAHOO',
      ticker: usedTicker,
      yearHigh: d(yearHigh),
      yearLow: d(yearLow),
      yearHighDate: latest.date,
      yearLowDate: latest.date
    }
  })

  return { rows: rowCount, ticker: usedTicker }
}

export type ApplyLibraryMetricsResult = {
  isin: string
  historyCount: number
  metricsWritten: boolean
  sharpeRatio: number | null
  maxDrawdownPct: number | null
  dataQuality: number | null
  failureReason?: string
}

/** Recompute returns, fund metrics, and library score for one instrument. */
export async function applyLibraryMetricsForInstrument(
  inst: InstrumentLibrary
): Promise<ApplyLibraryMetricsResult> {
  const prisma = await getPrisma()
  const isin = inst.isin.trim().toUpperCase()
  const returns = await computeReturnsFromPriceHistory(isin)
  const historyCount = await countPriceHistory(isin)

  const updateData: Prisma.InstrumentLibraryUpdateInput = {
    returnsComputedAt: new Date()
  }

  if (returns.return1yrSource && returns.return1yrSource !== 'SEEDED') {
    updateData.return1yrSource = returns.return1yrSource
  } else if (inst.return1yrSource !== 'COMPUTED') {
    updateData.return1yrSource = returns.return1yrSource ?? inst.return1yrSource
  }

  if (returns.return3yrSource && returns.return3yrSource !== 'SEEDED') {
    updateData.return3yrSource = returns.return3yrSource
  } else if (inst.return3yrSource !== 'COMPUTED') {
    updateData.return3yrSource = returns.return3yrSource ?? inst.return3yrSource
  }

  if (returns.return1yrSource === 'COMPUTED' && returns.return1yr != null) {
    updateData.return1yr = returns.return1yr
    updateData.return1yrAsof = returns.return1yrAsof ?? new Date()
  } else if (returns.return1yrSource === 'SEEDED_STALE' && inst.return1yrSource !== 'COMPUTED') {
    updateData.return1yrSource = 'SEEDED_STALE'
  }

  if (returns.return3yrSource === 'COMPUTED' && returns.return3yr != null) {
    updateData.return3yr = returns.return3yr
  } else if (returns.return3yrSource === 'SEEDED_STALE' && inst.return3yrSource !== 'COMPUTED') {
    updateData.return3yrSource = 'SEEDED_STALE'
  }

  const computed = await computeFundMetrics(isin)
  const metrics = computed ?? {
    sharpeRatio: null,
    maxDrawdownPct: null,
    drawdownRecoveryDays: null,
    volatility30d: null,
    volatility90d: null,
    volatility1yr: null,
    dataQuality: 0
  }

  const metricsWritten =
    computed != null &&
    (computed.sharpeRatio != null ||
      computed.maxDrawdownPct != null ||
      computed.volatility30d != null)

  let failureReason: string | undefined
  if (!metricsWritten && historyCount >= MIN_PRICE_HISTORY_FOR_METRICS) {
    failureReason = 'computeFundMetrics_returned_null'
    // eslint-disable-next-line no-console
    console.error(
      `[FundIntelligence] FAILED isin=${isin} reason=${failureReason} priceRows=${historyCount}`
    )
  }

  const { computeDataQualityForCard } = await import('../intelligence/funds/fundIntelligence')
  const card = await prisma.fundIntelligenceCard.findUnique({ where: { isin } })
  const fresh = await prisma.instrumentLibrary.findUnique({ where: { id: inst.id } })
  const dataQuality =
    card && fresh ? computeDataQualityForCard(card, fresh, historyCount) : metrics.dataQuality
  metrics.dataQuality = dataQuality

  if (card) {
    await prisma.fundIntelligenceCard.update({
      where: { isin },
      data: { dataQuality: Math.round(dataQuality) }
    })
  }

  const { score, provisional } = computeLibraryScore(fresh ?? inst, metrics)
  updateData.score = score
  updateData.scoreUpdatedAt = new Date()
  updateData.scoreProvisional = provisional

  await prisma.instrumentLibrary.update({ where: { id: inst.id }, data: updateData })

  return {
    isin,
    historyCount,
    metricsWritten,
    sharpeRatio: card?.sharpeRatio ?? computed?.sharpeRatio ?? null,
    maxDrawdownPct: card?.maxDrawdownPct ?? computed?.maxDrawdownPct ?? null,
    dataQuality: Math.round(dataQuality),
    failureReason
  }
}

export async function importLibraryPriceHistory(options?: {
  isin?: string
  runMetrics?: boolean
}): Promise<{
  imported: number
  failed: Array<{ isin: string; tickers: string[]; reason: string }>
  metricsApplied: number
}> {
  const prisma = await getPrisma()
  const normalized = options?.isin?.trim().toUpperCase()
  const instruments = normalized
    ? await prisma.instrumentLibrary.findMany({ where: { isin: normalized } })
    : await prisma.instrumentLibrary.findMany()

  const failed: Array<{ isin: string; tickers: string[]; reason: string }> = []
  let imported = 0
  let metricsApplied = 0

  for (let i = 0; i < instruments.length; i++) {
    const inst = instruments[i]!
    if (i > 0) await sleep(STAGGER_MS)
    const tickers = tickersForInstrument(inst)
    try {
      const r = await importHistoricalPrices(inst.isin, 730)
      const histCount = await countPriceHistory(inst.isin)
      if (r.error || (r.rows < 60 && histCount < 60)) {
        if (r.error === 'yahoo_history_failed') {
          failed.push({
            isin: inst.isin,
            tickers,
            reason: 'unavailable_no_price'
          })
        } else {
          failed.push({
            isin: inst.isin,
            tickers,
            reason: r.error ?? `only_${Math.max(r.rows, histCount)}_rows`
          })
        }
        continue
      }
      imported++
      if (options?.runMetrics !== false) {
        await applyLibraryMetricsForInstrument(inst)
        metricsApplied++
      }
    } catch (e) {
      failed.push({
        isin: inst.isin,
        tickers,
        reason: e instanceof Error ? e.message : String(e)
      })
    }
  }

  if (options?.runMetrics !== false && imported > 0) {
    try {
      const holdings = await prisma.holding.findMany({
        where: { status: 'ACTIVE' },
        select: { isin: true }
      })
      const libIsins = instruments.map((x) => x.isin)
      const allIsins = [...new Set([...libIsins, ...holdings.map((h) => h.isin)])]
      const { computeCorrelationMatrix } = await import('../intelligence/funds/fundIntelligenceV2')
      await computeCorrelationMatrix(allIsins)
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn('[LibraryMetrics] correlation matrix after import:', e)
    }
  }

  return { imported, failed, metricsApplied }
}

export async function fetchAndStorePricesForLibrary(): Promise<{
  fetched: number
  failed: Array<{ isin: string; ticker: string | null; reason: string; tickersTried?: string[] }>
}> {
  const prisma = await getPrisma()
  const instruments = await prisma.instrumentLibrary.findMany()
  let fetched = 0
  const failed: Array<{
    isin: string
    ticker: string | null
    reason: string
    tickersTried?: string[]
  }> = []

  for (let i = 0; i < instruments.length; i++) {
    const inst = instruments[i]!
    const isin = inst.isin.trim().toUpperCase()
    const tickers = tickersForInstrument(inst)
    if (!tickers.length) {
      failed.push({ isin, ticker: null, reason: 'no_ticker', tickersTried: [] })
      continue
    }
    if (i > 0) await sleep(STAGGER_MS)

    try {
      const hadPrice = inst.lastPrice != null
      const historyBefore = await countPriceHistory(isin)
      const quote = await fetchInstrumentPrice(isin, tickers)
      if (!quote) {
        await markInstrumentPriceUnavailable(inst)
        failed.push({
          isin,
          ticker: inst.ticker,
          reason: 'all_sources_failed',
          tickersTried: tickers
        })
        continue
      }
      await storeInstrumentPrice(inst, quote)
      fetched++

      if (!hadPrice || historyBefore < 60) {
        await sleep(STAGGER_MS)
        const hist = await importHistoricalPrices(isin, 730)
        if (hist.rows >= 60) {
          const refreshed = await prisma.instrumentLibrary.findUnique({ where: { id: inst.id } })
          if (refreshed) await applyLibraryMetricsForInstrument(refreshed)
        }
      }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      // eslint-disable-next-line no-console
      console.warn(`[LibraryMetrics] price fetch failed ${isin}: ${reason}`)
      const { recordInstrumentRefreshAttempt } = await import('./priceRefreshHealth')
      await recordInstrumentRefreshAttempt(inst, 'FAILED').catch(() => null)
      failed.push({
        isin,
        ticker: inst.ticker,
        reason,
        tickersTried: tickers
      })
    }
  }

  const { finalizePriceRefreshRun } = await import('./priceRefreshHealth')
  await finalizePriceRefreshRun({ fetched, failed }).catch(() => null)

  return { fetched, failed }
}

export async function computeReturnsFromPriceHistory(isin: string): Promise<{
  return1yr?: number | null
  return3yr?: number | null
  return1yrSource?: ReturnSource
  return3yrSource?: ReturnSource
  return1yrAsof?: Date
}> {
  const prisma = await getPrisma()
  const normalized = isin.trim().toUpperCase()
  const inst = await prisma.instrumentLibrary.findUnique({ where: { isin: normalized } })
  if (!inst) return {}

  const historyCount = await countPriceHistory(normalized)
  const today = new Date()
  const currentPrice = inst.lastPrice != null ? num(inst.lastPrice) : null

  const price1yrAgo = await prisma.priceHistory.findFirst({
    where: {
      isin: normalized,
      date: { gte: subDays(today, 375), lte: subDays(today, 355) }
    },
    orderBy: { date: 'desc' }
  })
  const price3yrAgo = await prisma.priceHistory.findFirst({
    where: {
      isin: normalized,
      date: { gte: subDays(today, 1110), lte: subDays(today, 1080) }
    },
    orderBy: { date: 'desc' }
  })

  const existing1Src = (inst.return1yrSource || 'SEEDED').toUpperCase()
  const existing3Src = (inst.return3yrSource || 'SEEDED').toUpperCase()

  let return1yr: number | null = inst.return1yr != null ? num(inst.return1yr) : null
  let return3yr: number | null = inst.return3yr != null ? num(inst.return3yr) : null
  let return1yrSource: ReturnSource =
    existing1Src === 'COMPUTED' ? 'COMPUTED' : (existing1Src as ReturnSource) || 'SEEDED'
  let return3yrSource: ReturnSource =
    existing3Src === 'COMPUTED' ? 'COMPUTED' : (existing3Src as ReturnSource) || 'SEEDED'

  if (historyCount < MIN_PRICE_HISTORY_FOR_RETURNS) {
    if (return1yrSource !== 'COMPUTED') return1yrSource = 'SEEDED_STALE'
    if (return3yrSource !== 'COMPUTED') return3yrSource = 'SEEDED_STALE'
    return { return1yr, return3yr, return1yrSource, return3yrSource }
  }

  if (currentPrice && price1yrAgo) {
    const past = num(price1yrAgo.price)
    if (past > 0) {
      return1yr = num(d(currentPrice).div(d(past)).minus(1).mul(100))
      return1yrSource = 'COMPUTED'
    }
  }
  if (currentPrice && price3yrAgo) {
    const past = num(price3yrAgo.price)
    if (past > 0) {
      const ratio = d(currentPrice).div(d(past)).toNumber()
      return3yr = num(d(Math.pow(ratio, 1 / 3)).minus(1).mul(100))
      return3yrSource = 'COMPUTED'
    }
  }

  return {
    return1yr,
    return3yr,
    return1yrSource,
    return3yrSource,
    return1yrAsof: return1yrSource === 'COMPUTED' ? today : inst.return1yrAsof ?? undefined
  }
}

export type ExtremeReturnTick = { date: string; dailyReturn: number }

/** Scan full price series for extreme single-day moves (audit / regression guard). */
export function scanExtremeDailyReturns(
  series: Array<{ date: Date; price: number }>,
  threshold = 0.5
): ExtremeReturnTick[] {
  const hits: ExtremeReturnTick[] = []
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1]!.price
    const cur = series[i]!.price
    if (prev <= 0 || cur <= 0) continue
    const dailyReturn = cur / prev - 1
    if (Math.abs(dailyReturn) > threshold) {
      hits.push({
        date: series[i]!.date.toISOString().slice(0, 10),
        dailyReturn
      })
    }
  }
  return hits
}

/** Confirm outlier filter excludes bad ticks from Sharpe returns and drawdown carry-forward. */
export function verifyOutliersExcludedFromMetrics(
  series: Array<{ date: Date; price: number }>,
  isin: string
): { ok: boolean; failures: string[] } {
  const failures: string[] = []
  if (series.length < 2) return { ok: true, failures }

  const rets = dailyReturnsFromPriceSeries(series, isin)
  const ddPrices = drawdownPricesFromSeries(series)
  let lastGood = series[0]!.price

  for (let i = 1; i < series.length; i++) {
    const cur = series[i]!.price
    const date = series[i]!.date.toISOString().slice(0, 10)
    if (isBadOrOutlierDailyMove(lastGood, cur)) {
      if (ddPrices[i] !== lastGood) {
        failures.push(
          `${isin} ${date}: drawdown should carry-forward ${lastGood.toFixed(4)}, got ${ddPrices[i]?.toFixed(4)}`
        )
      }
      const implied = lastGood > 0 ? cur / lastGood - 1 : 0
      if (Math.abs(implied) > OUTLIER_DAILY_RETURN_THRESHOLD) {
        const inRets = rets.some((r) => Math.abs(r - implied) < 1e-6)
        if (inRets) {
          failures.push(`${isin} ${date}: outlier still in Sharpe returns`)
        }
      }
    } else {
      lastGood = cur
      if (ddPrices[i] !== cur) {
        failures.push(`${isin} ${date}: drawdown should use ${cur.toFixed(4)}, got ${ddPrices[i]?.toFixed(4)}`)
      }
    }
  }
  return { ok: failures.length === 0, failures }
}

async function latestCnbRate(): Promise<number> {
  const prisma = await getPrisma()
  const pulse = await prisma.macroPulse.findFirst({ orderBy: { fetchedAt: 'desc' } })
  return pulse?.cnbRate != null ? num(pulse.cnbRate) : CNB_POLICY_RATE_FALLBACK_ANNUAL_PCT
}

async function priceSeries(isin: string, tradingDays: number): Promise<Array<{ date: Date; price: number }>> {
  const normalized = isin.trim().toUpperCase()
  const prisma = await getPrisma()
  const rows = await prisma.priceHistory.findMany({
    where: { isin: normalized },
    orderBy: { date: 'asc' },
    select: { date: true, price: true }
  })
  // eslint-disable-next-line no-console
  console.log(`[metrics] ${normalized}: ${rows.length} price rows`)

  const byDay = new Map<number, number>()
  for (const r of rows) {
    const day = startOfUtcDay(r.date).getTime()
    const p = num(r.price)
    if (p > 0) byDay.set(day, p)
  }
  const deduped = [...byDay.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, price]) => ({ date: new Date(t), price }))

  if (deduped.length < 30) {
    // eslint-disable-next-line no-console
    console.log(`[metrics] ${normalized}: insufficient data after dedup (${deduped.length}), skipping`)
    return []
  }
  return deduped.slice(-tradingDays)
}

/** Full deduped price history (no trailing window) — audit / outlier scans. */
export async function loadFullDedupedPriceSeries(
  isin: string
): Promise<Array<{ date: Date; price: number }>> {
  const normalized = isin.trim().toUpperCase()
  const prisma = await getPrisma()
  const rows = await prisma.priceHistory.findMany({
    where: { isin: normalized },
    orderBy: { date: 'asc' },
    select: { date: true, price: true }
  })
  const byDay = new Map<number, number>()
  for (const r of rows) {
    const day = startOfUtcDay(r.date).getTime()
    const p = num(r.price)
    if (p > 0) byDay.set(day, p)
  }
  return [...byDay.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, price]) => ({ date: new Date(t), price }))
}

function computeMaxDrawdown(prices: number[]): { maxDrawdown: number; peakIdx: number; troughIdx: number } {
  let maxDrawdown = 0
  let peak = prices[0] ?? 0
  let peakIdx = 0
  let troughIdx = 0
  let bestPeakIdx = 0
  for (let i = 0; i < prices.length; i++) {
    const price = prices[i]!
    if (price > peak) {
      peak = price
      peakIdx = i
    }
    const dd = peak > 0 ? (peak - price) / peak : 0
    if (dd > maxDrawdown) {
      maxDrawdown = dd
      bestPeakIdx = peakIdx
      troughIdx = i
    }
  }
  return { maxDrawdown, peakIdx: bestPeakIdx, troughIdx }
}

function computeRecoveryDays(prices: number[], peakIdx: number, troughIdx: number): number | null {
  if (troughIdx <= peakIdx) return null
  const peakPrice = prices[peakIdx]!
  for (let i = troughIdx + 1; i < prices.length; i++) {
    if (prices[i]! >= peakPrice) return i - troughIdx
  }
  return null
}

function annualizedVol(dailyRets: number[]): number | null {
  if (dailyRets.length < 5) return null
  return num(d(std(dailyRets)).mul(Math.sqrt(252)).mul(100))
}

/** Reject NaN/Infinity before Prisma Float writes (silent no-ops otherwise). */
function finiteMetric(v: number | null | undefined): number | undefined {
  if (v == null || !Number.isFinite(v)) return undefined
  return v
}

async function persistMetricsToCard(
  isin: string,
  fundName: string,
  metrics: Omit<LibraryMetricsSnapshot, 'dataQuality'>,
  opts?: { dataQuality?: number }
): Promise<void> {
  const prisma = await getPrisma()
  const sharpe = finiteMetric(metrics.sharpeRatio)
  const maxDd = finiteMetric(metrics.maxDrawdownPct)
  const vol30 = finiteMetric(metrics.volatility30d)
  const vol90 = finiteMetric(metrics.volatility90d)
  const vol1y = finiteMetric(metrics.volatility1yr)
  const recovery =
    metrics.drawdownRecoveryDays != null && Number.isFinite(metrics.drawdownRecoveryDays)
      ? Math.round(metrics.drawdownRecoveryDays)
      : undefined

  const metricPayload = {
    sharpeRatio: sharpe,
    maxDrawdownPct: maxDd,
    drawdownRecoveryDays: recovery,
    volatility30d: vol30,
    volatility90d: vol90,
    volatility1yr: vol1y,
    metricsComputedAt: new Date(),
    ...(opts?.dataQuality != null && Number.isFinite(opts.dataQuality)
      ? { dataQuality: Math.round(opts.dataQuality) }
      : {})
  }

  await prisma.fundIntelligenceCard.upsert({
    where: { isin },
    create: {
      isin,
      fundName,
      ...metricPayload,
      dataSource: ['price-history-metrics']
    },
    update: metricPayload
  })
}

export async function computeFundMetrics(isin: string): Promise<LibraryMetricsSnapshot | null> {
  const normalized = isin.trim().toUpperCase()
  try {
    const prisma = await getPrisma()
    const inst = await prisma.instrumentLibrary.findUnique({ where: { isin: normalized } })
    const count = await countPriceHistory(normalized)

    let maxDrawdownPct: number | null = null
    let drawdownRecoveryDays: number | null = null
    let sharpeRatio: number | null = null
    let volatility30d: number | null = null
    let volatility90d: number | null = null
    let volatility1yr: number | null = null
    let computeFailureReason: string | null = null

    if (count >= MIN_PRICE_HISTORY_FOR_METRICS) {
      try {
        const series252 = await priceSeries(normalized, 252)
        const series90 = await priceSeries(normalized, 90)
        const prices252 = series252.map((p) => p.price)
        // eslint-disable-next-line no-console
        console.log(
          `[metrics] ${normalized}: series252=${series252.length} series90=${series90.length} priceRows=${count}`
        )
        if (prices252.length >= MIN_PRICE_HISTORY_FOR_METRICS) {
          const drawdownPrices252 = drawdownPricesFromSeries(series252)
          const { maxDrawdown, peakIdx, troughIdx } = computeMaxDrawdown(drawdownPrices252)
          maxDrawdownPct = finiteMetric(maxDrawdown * 100) ?? null
          drawdownRecoveryDays = computeRecoveryDays(drawdownPrices252, peakIdx, troughIdx)

          const daily252 = dailyReturnsFromPriceSeries(series252, normalized)
          const daily90 = dailyReturnsFromPriceSeries(series90, normalized)
          const daily30 = daily252.slice(-30)

          const cnb = await latestCnbRate()
          if (!Number.isFinite(cnb)) {
            // eslint-disable-next-line no-console
            console.error(
              `[metrics] ${normalized}: CNB risk-free rate invalid (${cnb}) — using fallback ${CNB_POLICY_RATE_FALLBACK_ANNUAL_PCT}%`
            )
          }
          const riskFreeAnnual = Number.isFinite(cnb) ? cnb : CNB_POLICY_RATE_FALLBACK_ANNUAL_PCT
          const riskFreeDaily = d(riskFreeAnnual).div(100).div(252).toNumber()
          const avgDaily = mean(daily252)
          const stdDaily = std(daily252)
          // eslint-disable-next-line no-console
          console.log(
            `[metrics] ${normalized}: dailyReturns=${daily252.length} avgDaily=${avgDaily.toFixed(6)} stdDaily=${stdDaily.toFixed(6)} cnb=${riskFreeAnnual}%`
          )
          if (stdDaily > 0 && daily252.length >= 20) {
            const rawSharpe = num(
              d(avgDaily).minus(riskFreeDaily).div(stdDaily).mul(Math.sqrt(252))
            )
            sharpeRatio = finiteMetric(rawSharpe) ?? null
            if (sharpeRatio == null) {
              // eslint-disable-next-line no-console
              console.error(
                `[metrics] ${normalized}: Sharpe computed non-finite (raw=${rawSharpe}) — dropped`
              )
            }
          } else {
            computeFailureReason = `sharpe_skipped_std=${stdDaily.toFixed(6)}_n=${daily252.length}`
            // eslint-disable-next-line no-console
            console.warn(`[metrics] ${normalized}: Sharpe skipped — ${computeFailureReason}`)
          }
          volatility30d = annualizedVol(daily30)
          volatility90d = annualizedVol(daily90)
          volatility1yr = annualizedVol(daily252)
          // eslint-disable-next-line no-console
          console.log(
            `[metrics] ${normalized}: maxDrawdownPct=${maxDrawdownPct?.toFixed(2) ?? 'null'} sharpe=${sharpeRatio?.toFixed(3) ?? 'null'} vol30=${volatility30d?.toFixed(2) ?? 'null'}`
          )
        } else {
          computeFailureReason = `series252_too_short_${prices252.length}`
          // eslint-disable-next-line no-console
          console.error(`[FundIntelligence] FAILED isin=${normalized} reason=${computeFailureReason}`)
        }
      } catch (e) {
        computeFailureReason = e instanceof Error ? e.message : String(e)
        // eslint-disable-next-line no-console
        console.error(
          `[FundIntelligence] FAILED isin=${normalized} reason=price_history_exception detail=${computeFailureReason}`
        )
      }
    } else if (inst?.yearHigh != null && inst.lastPrice != null) {
      try {
        const high = num(inst.yearHigh)
        const last = num(inst.lastPrice)
        if (high > 0 && last > 0) {
          maxDrawdownPct = num(d(high).minus(last).div(high).mul(100))
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error(
          `[metrics] ${normalized} year-high fallback failed:`,
          e instanceof Error ? e.message : String(e)
        )
      }
    }

    if (maxDrawdownPct == null && sharpeRatio == null && volatility30d == null) {
      const reason =
        computeFailureReason ??
        (count < MIN_PRICE_HISTORY_FOR_METRICS
          ? `insufficient_price_rows_${count}`
          : 'all_metrics_null')
      // eslint-disable-next-line no-console
      console.error(
        `[FundIntelligence] FAILED isin=${normalized} reason=${reason} priceRows=${count}`
      )
      return null
    }

    const metrics: LibraryMetricsSnapshot = {
      sharpeRatio,
      maxDrawdownPct,
      drawdownRecoveryDays,
      volatility30d,
      volatility90d,
      volatility1yr,
      dataQuality: 0
    }

    await persistMetricsToCard(normalized, inst?.name ?? normalized, metrics)

    return metrics
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    // eslint-disable-next-line no-console
    console.error(`[FundIntelligence] FAILED isin=${normalized} reason=outer_exception detail=${detail}`)
    return null
  }
}

export function computeLibraryScore(
  instrument: InstrumentLibrary,
  metrics: LibraryMetricsSnapshot & { dataQuality: number }
): { score: number; provisional: boolean } {
  let score = 0
  let totalWeight = 0
  let provisional = false

  if (metrics.sharpeRatio != null) {
    const sharpeScore = Math.min(100, Math.max(0, (metrics.sharpeRatio / 1.5) * 100))
    score += sharpeScore * 0.4
    totalWeight += 0.4
  } else {
    const r3 = num(instrument.return3yr ?? instrument.return1yr ?? 0)
    const cagrProxy = Math.min(100, Math.max(0, (r3 / 15) * 100))
    score += cagrProxy * 0.4
    totalWeight += 0.4
    provisional = true
  }

  const ter = num(instrument.terPct ?? 1)
  const terScore = Math.max(30, 100 - ter * 70)
  score += terScore * 0.2
  totalWeight += 0.2

  if (metrics.maxDrawdownPct != null) {
    const drawdownScore = Math.max(0, 100 - (metrics.maxDrawdownPct / 60) * 100)
    score += drawdownScore * 0.2
    totalWeight += 0.2
  }

  score += metrics.dataQuality * 0.1
  totalWeight += 0.1

  const aum = num(instrument.fundSizeM)
  const sizeScore = Math.min(100, Math.max(20, (aum / 10000) * 100))
  score += sizeScore * 0.1
  totalWeight += 0.1

  const finalScore = totalWeight > 0 ? Math.round(score / totalWeight) : 0
  return { score: finalScore, provisional }
}

export type YahooFundSummaryMeta = {
  totalAssetsRaw: number | null
  /** Annual expense ratio as decimal, e.g. 0.0007 for 0.07% */
  expenseRatioAnnual: number | null
}

/** Yahoo quoteSummary fund metadata (AUM + expense ratio). Best-effort; returns null if all tickers fail. */
export async function fetchYahooFundSummary(isin: string): Promise<YahooFundSummaryMeta | null> {
  const prisma = await getPrisma()
  const normalized = isin.trim().toUpperCase()
  const inst = await prisma.instrumentLibrary.findUnique({ where: { isin: normalized } })
  if (!inst) return null
  const tickers = tickersForInstrument(inst)
  for (let i = 0; i < tickers.length; i++) {
    const t = tickers[i]!
    if (i > 0) await sleep(800)
    try {
      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(t)}?modules=summaryDetail%2CfundProfile`
      const res = await fetch(url, {
        headers: { 'User-Agent': YAHOO_UA },
        signal: AbortSignal.timeout(12_000)
      })
      if (!res.ok) continue
      const j = (await res.json()) as {
        quoteSummary?: {
          result?: Array<{
            summaryDetail?: { totalAssets?: { raw?: number } }
            fundProfile?: { fees?: { expenseRatio?: { raw?: number } } }
          }>
        }
      }
      const r0 = j.quoteSummary?.result?.[0]
      const totalAssetsRaw =
        r0?.summaryDetail?.totalAssets?.raw != null && Number.isFinite(r0.summaryDetail.totalAssets.raw)
          ? Number(r0.summaryDetail.totalAssets.raw)
          : null
      const expenseRatioAnnual =
        r0?.fundProfile?.fees?.expenseRatio?.raw != null && Number.isFinite(r0.fundProfile.fees.expenseRatio.raw)
          ? Number(r0.fundProfile.fees.expenseRatio.raw)
          : null
      if (totalAssetsRaw != null || expenseRatioAnnual != null) {
        return { totalAssetsRaw, expenseRatioAnnual }
      }
    } catch {
      /* try next ticker */
    }
  }
  return null
}

/**
 * Refresh AUM (fundSizeM = millions of instrument currency units from Yahoo totalAssets) and lastMetadataRefresh.
 * Does not rename funds. Logs size moves; logs TER mismatch vs DB without auto-updating TER.
 */
export async function refreshFundMetadata(isin: string): Promise<boolean> {
  const prisma = await getPrisma()
  const normalized = isin.trim().toUpperCase()
  const inst = await prisma.instrumentLibrary.findUnique({ where: { isin: normalized } })
  if (!inst) return false
  const meta = await fetchYahooFundSummary(normalized)
  if (!meta) return false

  const prevSizeM = inst.fundSizeM != null ? num(inst.fundSizeM) : null
  let fundSizeM: number | undefined
  if (meta.totalAssetsRaw != null && meta.totalAssetsRaw > 0) {
    fundSizeM = Math.round((meta.totalAssetsRaw / 1_000_000) * 1000) / 1000
  }

  const dbTer = inst.terPct != null ? num(inst.terPct) : null
  const yahooTerPct =
    meta.expenseRatioAnnual != null && Number.isFinite(meta.expenseRatioAnnual)
      ? meta.expenseRatioAnnual * 100
      : null
  if (dbTer != null && yahooTerPct != null && Math.abs(dbTer - yahooTerPct) > 0.08) {
    // eslint-disable-next-line no-console
    console.log(
      `[Library] ${normalized}: TER check Yahoo ${yahooTerPct.toFixed(3)}% vs DB ${dbTer.toFixed(3)}% (no auto-update)`
    )
  }

  await prisma.instrumentLibrary.update({
    where: { isin: normalized },
    data: {
      ...(fundSizeM != null ? { fundSizeM } : {}),
      lastMetadataRefresh: new Date()
    }
  })

  if (prevSizeM != null && fundSizeM != null && Math.abs(prevSizeM - fundSizeM) > 1) {
    // eslint-disable-next-line no-console
    console.log(
      `[Library] ${normalized}: size updated ${Math.round(prevSizeM)}M->${Math.round(fundSizeM)}M (Yahoo AUM)`
    )
  }
  return true
}

export async function runLibraryMetricsWeekly(): Promise<{
  updated: number
  errors: number
  metricsWritten: number
  metricsFailed: number
}> {
  const prisma = await getPrisma()
  const instruments = await prisma.instrumentLibrary.findMany()
  let updated = 0
  let errors = 0
  let metricsWritten = 0
  let metricsFailed = 0

  for (const inst of instruments) {
    try {
      const r = await applyLibraryMetricsForInstrument(inst)
      await refreshFundMetadata(inst.isin).catch(() => null)
      updated++
      if (r.metricsWritten) metricsWritten++
      else if (r.failureReason) metricsFailed++
    } catch (e) {
      errors++
      // eslint-disable-next-line no-console
      console.error(
        `[FundIntelligence] FAILED isin=${inst.isin} reason=weekly_exception detail=${e instanceof Error ? e.message : String(e)}`
      )
    }
  }
  // eslint-disable-next-line no-console
  console.log(
    `[LibraryMetrics] weekly done: instruments=${instruments.length} updated=${updated} metricsWritten=${metricsWritten} metricsFailed=${metricsFailed} errors=${errors}`
  )
  return { updated, errors, metricsWritten, metricsFailed }
}

export async function refreshAllLibraryScoresFromMetrics(): Promise<{ updated: number; errors: number }> {
  return runLibraryMetricsWeekly()
}

export function formatLastPriceAge(lastPriceDate: Date | null | undefined): string {
  if (!lastPriceDate) return 'never'
  const ms = Date.now() - new Date(lastPriceDate).getTime()
  const days = Math.floor(ms / 86400000)
  if (days <= 0) return 'today'
  if (days === 1) return '1 day ago'
  return `${days} days ago`
}

export async function queueLibraryPriceRefreshIfStale(): Promise<void> {
  const prisma = await getPrisma()
  const instruments = await prisma.instrumentLibrary.findMany({
    select: { isin: true, lastPriceDate: true }
  })
  const sevenDaysMs = 7 * 86400000
  const needsRefresh = instruments.some((i) => {
    if (!i.lastPriceDate) return true
    return Date.now() - new Date(i.lastPriceDate).getTime() > sevenDaysMs
  })
  if (!needsRefresh) return

  setTimeout(() => {
    void fetchAndStorePricesForLibrary()
      .then((r) => {
        // eslint-disable-next-line no-console
        console.log(
          `[LibraryMetrics] startup price refresh: ${r.fetched} ok, ${r.failed.length} failed`
        )
      })
      .catch((e) => {
        // eslint-disable-next-line no-console
        console.warn('[LibraryMetrics] startup price refresh error:', e)
      })
  }, 30_000)
}

export async function needsLibraryPriceRefresh(): Promise<boolean> {
  const prisma = await getPrisma()
  const instruments = await prisma.instrumentLibrary.findMany({
    select: { lastPriceDate: true }
  })
  const oneDayMs = 24 * 3600000
  return instruments.some((i) => {
    if (!i.lastPriceDate) return true
    return Date.now() - new Date(i.lastPriceDate).getTime() > oneDayMs
  })
}

const OUTCOME_EWMA_ALPHA = 0.3

type OutcomeScoreInput = {
  isin: string | null
  outcomeScore: number | null
  evaluatedAt: Date | null
}

function ewmaOutcomeScore(previous: number | null, newScore: number, alpha = OUTCOME_EWMA_ALPHA): number {
  if (previous == null || !Number.isFinite(previous)) return newScore
  return alpha * newScore + (1 - alpha) * previous
}

export type FundAccuracyRow = {
  isin: string
  fundName: string
  timesRecommended: number
  timesEvaluated: number
  avgScore: number | null
  outcomeScore: number | null
  computedScore: number | null
  underperformWarning: string | null
}

/**
 * EWMA outcome scores on InstrumentLibrary; blends into library score (70% computed / 30% outcome).
 */
export async function updateFundScoresFromOutcomes(
  outcomes: OutcomeScoreInput[]
): Promise<{ updated: number; skipped: number }> {
  let updated = 0
  let skipped = 0
  try {
    const prisma = await getPrisma()
    const byIsin = new Map<string, number[]>()

    for (const o of outcomes) {
      if (!o.isin || o.evaluatedAt == null || o.outcomeScore == null) continue
      const list = byIsin.get(o.isin) ?? []
      list.push(o.outcomeScore)
      byIsin.set(o.isin, list)
    }

    for (const [isin, scores] of byIsin) {
      try {
        const inst = await prisma.instrumentLibrary.findUnique({ where: { isin } })
        if (!inst) {
          skipped += 1
          continue
        }

        const instOut = inst as typeof inst & {
          outcomeScore?: number | null
          outcomeCount?: number
        }
        let outcomeScore = instOut.outcomeScore ?? null
        let outcomeCount = instOut.outcomeCount ?? 0
        for (const s of scores) {
          outcomeScore = ewmaOutcomeScore(outcomeScore, s)
          outcomeCount += 1
        }

        const computedScore = inst.score != null ? num(inst.score) : null
        const finalScore =
          outcomeScore != null && computedScore != null
            ? Math.round(computedScore * 0.7 + outcomeScore * 0.3)
            : computedScore != null
              ? Math.round(computedScore)
              : outcomeScore != null
                ? Math.round(outcomeScore)
                : null

        await prisma.instrumentLibrary.update({
          where: { id: inst.id },
          data: {
            outcomeScore,
            outcomeCount,
            outcomeUpdatedAt: new Date(),
            ...(finalScore != null
              ? { score: finalScore, scoreUpdatedAt: new Date() }
              : {})
          }
        })
        updated += 1
      } catch (e) {
        skipped += 1
        // eslint-disable-next-line no-console
        console.warn(
          `[LibraryMetrics] updateFundScoresFromOutcomes ${isin}: ${e instanceof Error ? e.message : String(e)}`
        )
      }
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(
      `[LibraryMetrics] updateFundScoresFromOutcomes: ${e instanceof Error ? e.message : String(e)}`
    )
  }
  return { updated, skipped }
}

export async function buildFundAccuracyRows(
  outcomes: Array<{
    isin: string | null
    fundName: string
    outcomeScore: number | null
    evaluatedAt: Date | null
  }>
): Promise<FundAccuracyRow[]> {
  const prisma = await getPrisma()
  const byIsin = new Map<
    string,
    { fundName: string; recommended: number; evaluated: number; scores: number[] }
  >()

  for (const o of outcomes) {
    if (!o.isin) continue
    const bucket = byIsin.get(o.isin) ?? {
      fundName: o.fundName,
      recommended: 0,
      evaluated: 0,
      scores: []
    }
    bucket.recommended += 1
    if (o.evaluatedAt != null && o.outcomeScore != null) {
      bucket.evaluated += 1
      bucket.scores.push(o.outcomeScore)
    }
    byIsin.set(o.isin, bucket)
  }

  const rows: FundAccuracyRow[] = []
  for (const [isin, bucket] of byIsin) {
    const inst = await prisma.instrumentLibrary.findUnique({ where: { isin } }).catch(() => null)
    const avgScore =
      bucket.scores.length > 0
        ? Math.round((bucket.scores.reduce((a, b) => a + b, 0) / bucket.scores.length) * 10) / 10
        : null
    const outcomeScore =
      (inst as { outcomeScore?: number | null } | null)?.outcomeScore ?? null
    const computedScore = inst?.score != null ? Math.round(num(inst.score)) : null
    const lowOutcomes = bucket.scores.filter((s) => s < 40).length
    const underperformWarning =
      bucket.evaluated >= 3 && lowOutcomes >= 3
        ? "PIE's recommendations for this fund have underperformed. Review allocation."
        : null

    rows.push({
      isin,
      fundName: inst?.name ?? bucket.fundName,
      timesRecommended: bucket.recommended,
      timesEvaluated: bucket.evaluated,
      avgScore,
      outcomeScore: outcomeScore != null ? Math.round(outcomeScore * 10) / 10 : null,
      computedScore,
      underperformWarning
    })
  }

  rows.sort((a, b) => b.timesRecommended - a.timesRecommended)
  return rows
}

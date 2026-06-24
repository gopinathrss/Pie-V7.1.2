import type { FundIntelligenceCard, Holding, InstrumentLibrary, Prisma } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { aiRouterAsk } from '../../lib/integrations/ai/router'
import { ERSTE_FUND_SLUGS, KNOWN_FUNDS, type FundKnowledgeProfile } from './fundKnowledgeBase'
import { enrichFundWithComposition, computeCorrelationMatrix } from './fundIntelligenceV2'

export {
  enrichFundWithComposition,
  computeCorrelationMatrix,
  computePortfolioDiversification
} from './fundIntelligenceV2'
export type { PortfolioDiversification, CompositionData } from './fundIntelligenceV2'

const FETCH_TIMEOUT_MS = 12_000
const BUILD_DELAY_MS = 500

type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH'
type GeoPrimary = 'US' | 'EUROPE' | 'INDIA' | 'GLOBAL' | 'CZECH'

type TopHolding = { name: string; weight: number }

type CardDraft = {
  isin: string
  fundName: string
  assetClass?: string
  geographyPrimary?: string
  geographyBreakdown?: Record<string, number>
  sectorBreakdown?: Record<string, number>
  currencyExposure?: string
  topHoldings?: TopHolding[]
  cagr1yr?: number
  cagr3yr?: number
  cagr5yr?: number
  maxDrawdownPct?: number
  drawdownRecoveryDays?: number
  sharpeRatio?: number
  terPct?: number
  fundSizeM?: number
  volatility30d?: number
  volatility90d?: number
  volatility1yr?: number
  metricsComputedAt?: Date
  beta?: number
  concentrationRisk?: string
  correlationWithPortfolio?: number
  overlapRisk?: string
  overlapDetails?: string
  correlationMap?: Record<string, number | { corr: number; source: string }>
  diversificationScore?: number
  concentrationDetail?: string
  aiSummary?: string
  aiSummaryGeneratedAt?: Date
  dataSource: string[]
  fetchErrors: string[]
}

function logFund(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[FundIntelligence] ${msg}`)
}

function logFundWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[FundIntelligence] ${msg}`)
}

function logFundError(msg: string): void {
  // eslint-disable-next-line no-console
  console.error(`[FundIntelligence] ${msg}`)
}

/** Price-history Sharpe / drawdown — written by libraryMetrics; must not be wiped on card rebuild. */
async function enrichPriceHistoryMetrics(
  isin: string,
  draft: CardDraft,
  existing: FundIntelligenceCard | null
): Promise<void> {
  try {
    const { computeFundMetrics } = await import('../../lib/libraryMetrics')
    const m = await computeFundMetrics(isin)
    if (m) {
      if (m.sharpeRatio != null) draft.sharpeRatio = m.sharpeRatio
      if (m.maxDrawdownPct != null) draft.maxDrawdownPct = m.maxDrawdownPct
      if (m.drawdownRecoveryDays != null) draft.drawdownRecoveryDays = m.drawdownRecoveryDays
      if (m.volatility30d != null) draft.volatility30d = m.volatility30d
      if (m.volatility90d != null) draft.volatility90d = m.volatility90d
      if (m.volatility1yr != null) draft.volatility1yr = m.volatility1yr
      draft.metricsComputedAt = new Date()
      if (!draft.dataSource.includes('price-history-metrics')) {
        draft.dataSource.push('price-history-metrics')
      }
      logFund(
        `Price metrics ${isin}: sharpe=${m.sharpeRatio?.toFixed(3) ?? 'null'} maxDd=${m.maxDrawdownPct?.toFixed(2) ?? 'null'}%`
      )
      return
    }
    if (existing) {
      if (draft.sharpeRatio == null && existing.sharpeRatio != null) {
        draft.sharpeRatio = num(existing.sharpeRatio)
      }
      if (draft.maxDrawdownPct == null && existing.maxDrawdownPct != null) {
        draft.maxDrawdownPct = num(existing.maxDrawdownPct)
      }
      if (draft.drawdownRecoveryDays == null && existing.drawdownRecoveryDays != null) {
        draft.drawdownRecoveryDays = existing.drawdownRecoveryDays
      }
      if (draft.volatility30d == null && existing.volatility30d != null) {
        draft.volatility30d = num(existing.volatility30d)
      }
      if (draft.volatility90d == null && existing.volatility90d != null) {
        draft.volatility90d = num(existing.volatility90d)
      }
      if (draft.volatility1yr == null && existing.volatility1yr != null) {
        draft.volatility1yr = num(existing.volatility1yr)
      }
      if (existing.metricsComputedAt) draft.metricsComputedAt = existing.metricsComputedAt
      logFundWarn(`Price metrics ${isin}: recompute returned null — preserved existing card metrics`)
      return
    }
    logFundError(`FAILED isin=${isin} reason=price_metrics_unavailable_no_existing_card`)
  } catch (e) {
    logFundError(
      `FAILED isin=${isin} reason=price_metrics_exception detail=${e instanceof Error ? e.message : String(e)}`
    )
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function mergeProfile(draft: CardDraft, patch: FundKnowledgeProfile, source: string): void {
  if (patch.assetClass && !draft.assetClass) draft.assetClass = patch.assetClass
  if (patch.geographyPrimary && !draft.geographyPrimary) draft.geographyPrimary = patch.geographyPrimary
  if (patch.geographyBreakdown && !draft.geographyBreakdown) {
    draft.geographyBreakdown = patch.geographyBreakdown
  }
  if (patch.sectorBreakdown && !draft.sectorBreakdown) draft.sectorBreakdown = patch.sectorBreakdown
  if (patch.currencyExposure && !draft.currencyExposure) draft.currencyExposure = patch.currencyExposure
  if (patch.topHoldings?.length && !draft.topHoldings?.length) draft.topHoldings = patch.topHoldings
  if (patch.concentrationRisk && !draft.concentrationRisk) draft.concentrationRisk = patch.concentrationRisk
  if (patch.beta != null && draft.beta == null) draft.beta = patch.beta
  if (!draft.dataSource.includes(source)) draft.dataSource.push(source)
}

function categoryToAssetClass(category: string | null | undefined): string | undefined {
  const c = (category || '').toUpperCase()
  if (c === 'EQUITY' || c === 'BONDS' || c === 'CASH' || c === 'MIXED') return c
  if (c === 'COMMODITY') return 'MIXED'
  return undefined
}

function currencyToExposure(currency: string | null | undefined): string | undefined {
  const c = (currency || '').toUpperCase()
  if (['CZK', 'USD', 'EUR', 'INR'].includes(c)) return c
  return undefined
}

async function loadDbSources(
  isin: string,
  draft: CardDraft,
  holding: Holding | null,
  library: InstrumentLibrary | null,
  navStats: {
    cagr1y: Prisma.Decimal | null
    cagr3y: Prisma.Decimal | null
    cagr5y: Prisma.Decimal | null
    maxDrawdownAll: Prisma.Decimal | null
    sharpe3y: Prisma.Decimal | null
    recoveryMonths: number | null
    volatility1y: Prisma.Decimal | null
  } | null
): Promise<void> {
  try {
    if (holding) {
      draft.fundName = holding.name || draft.fundName
      if (!draft.assetClass) draft.assetClass = categoryToAssetClass(holding.category)
      if (!draft.currencyExposure) draft.currencyExposure = currencyToExposure(holding.currency)
    }
    if (library) {
      draft.fundName = library.name || draft.fundName
      if (!draft.assetClass) draft.assetClass = categoryToAssetClass(library.category)
      if (library.terPct != null) draft.terPct = num(library.terPct)
      if (library.fundSizeM != null) draft.fundSizeM = num(library.fundSizeM)
      if (library.return1yr != null && draft.cagr1yr == null) draft.cagr1yr = num(library.return1yr)
      if (library.return3yr != null && draft.cagr3yr == null) draft.cagr3yr = num(library.return3yr)
      if (library.return5yr != null && draft.cagr5yr == null) draft.cagr5yr = num(library.return5yr)
      if (!draft.currencyExposure) draft.currencyExposure = currencyToExposure(library.currency)
    }
    if (navStats) {
      if (navStats.cagr1y != null) draft.cagr1yr = num(navStats.cagr1y)
      if (navStats.cagr3y != null) draft.cagr3yr = num(navStats.cagr3y)
      if (navStats.cagr5y != null) draft.cagr5yr = num(navStats.cagr5y)
      if (navStats.maxDrawdownAll != null) draft.maxDrawdownPct = num(navStats.maxDrawdownAll)
      if (navStats.sharpe3y != null) draft.sharpeRatio = num(navStats.sharpe3y)
      if (navStats.recoveryMonths != null) draft.drawdownRecoveryDays = navStats.recoveryMonths * 30
      if (navStats.volatility1y != null && draft.volatility30d == null) {
        draft.volatility30d = num(navStats.volatility1y)
      }
    }
    draft.dataSource.push('library')
  } catch (e) {
    draft.fetchErrors.push(`library: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function fetchYahooChart(
  ticker: string,
  range: '1y' | '5y' = '1y'
): Promise<{ closes: number[]; timestamps: number[] } | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1d`
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (PIE-V7 FundIntelligence)' }
    })
    if (!res.ok) return null
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[]
          indicators?: { quote?: Array<{ close?: (number | null)[] }> }
        }>
      }
    }
    const result = json.chart?.result?.[0]
    const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter(
      (c): c is number => typeof c === 'number' && !Number.isNaN(c)
    )
    const timestamps = result?.timestamp ?? []
    if (closes.length < 10) return null
    return { closes, timestamps }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function computeVolatility30dFromCloses(closes: number[]): number | null {
  const slice = closes.slice(-31)
  if (slice.length < 5) return null
  const rets: number[] = []
  for (let i = 1; i < slice.length; i++) {
    const prev = slice[i - 1]!
    const cur = slice[i]!
    if (prev > 0) rets.push((cur - prev) / prev)
  }
  if (rets.length < 3) return null
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length
  return Math.sqrt(variance) * Math.sqrt(252) * 100
}

function computeBeta(fundCloses: number[], benchCloses: number[]): number | null {
  const n = Math.min(fundCloses.length, benchCloses.length)
  if (n < 20) return null
  const f = fundCloses.slice(-n)
  const b = benchCloses.slice(-n)
  const fR: number[] = []
  const bR: number[] = []
  for (let i = 1; i < n; i++) {
    if (f[i - 1]! > 0 && b[i - 1]! > 0) {
      fR.push((f[i]! - f[i - 1]!) / f[i - 1]!)
      bR.push((b[i]! - b[i - 1]!) / b[i - 1]!)
    }
  }
  if (fR.length < 10) return null
  const meanF = fR.reduce((a, x) => a + x, 0) / fR.length
  const meanB = bR.reduce((a, x) => a + x, 0) / bR.length
  let cov = 0
  let varB = 0
  for (let i = 0; i < fR.length; i++) {
    cov += (fR[i]! - meanF) * (bR[i]! - meanB)
    varB += (bR[i]! - meanB) ** 2
  }
  if (varB <= 0) return null
  return cov / varB
}

async function enrichFromYahoo(
  draft: CardDraft,
  holding: Holding | null,
  library: InstrumentLibrary | null
): Promise<void> {
  try {
    const ticker =
      holding?.navSourceId && holding.navSourceType === 'YAHOO'
        ? holding.navSourceId
        : library?.ticker ?? null
    if (!ticker) return

    const benchTicker = (holding?.country || library?.domicile || '').toUpperCase() === 'CZ' ? '^PX' : '^GSPC'
    const [fundChart, benchChart] = await Promise.all([
      fetchYahooChart(ticker, '1y'),
      fetchYahooChart(benchTicker, '1y')
    ])
    if (!fundChart) return

    const vol = computeVolatility30dFromCloses(fundChart.closes)
    if (vol != null) draft.volatility30d = vol

    if (benchChart) {
      const beta = computeBeta(fundChart.closes, benchChart.closes)
      if (beta != null) draft.beta = Math.round(beta * 100) / 100
    }
    draft.dataSource.push('yahoo')
  } catch (e) {
    draft.fetchErrors.push(`yahoo: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function enrichFromAmfiNav(draft: CardDraft, isin: string): Promise<void> {
  try {
    const prisma = await getPrisma()
    const rows = await prisma.navHistory.findMany({
      where: { isin, source: { contains: 'AMFI' } },
      orderBy: { date: 'asc' },
      take: 400
    })
    if (rows.length < 20) return
    const closes = rows.map((r) => num(r.nav)).filter((n) => n > 0)
    const vol = computeVolatility30dFromCloses(closes)
    if (vol != null && draft.volatility30d == null) draft.volatility30d = vol
    draft.dataSource.push('amfi')
  } catch (e) {
    draft.fetchErrors.push(`amfi: ${e instanceof Error ? e.message : String(e)}`)
  }
}

function parsePctBlock(html: string, label: string): Record<string, number> | null {
  const section = new RegExp(`${label}[\\s\\S]{0,800}?`, 'i').exec(html)
  if (!section) return null
  const out: Record<string, number> = {}
  const re = /([A-Za-zÀ-ž][A-Za-zÀ-ž\s]{2,30})\s*([\d.,]+)\s*%/g
  let m: RegExpExecArray | null
  while ((m = re.exec(section[0]!)) !== null) {
    const name = m[1]!.trim()
    const v = parseFloat(m[2]!.replace(',', '.'))
    if (Number.isFinite(v) && v > 0 && v <= 100) out[name] = v
  }
  return Object.keys(out).length ? out : null
}

function parseTopHoldings(html: string): TopHolding[] | null {
  const holdings: TopHolding[] = []
  const re = /([A-Z][A-Za-z0-9&.\-\s]{2,40})\s+([\d.,]+)\s*%/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null && holdings.length < 10) {
    const name = m[1]!.trim()
    const weight = parseFloat(m[2]!.replace(',', '.'))
    if (Number.isFinite(weight) && weight > 0.1 && weight < 50) {
      holdings.push({ name, weight })
    }
  }
  return holdings.length ? holdings : null
}

async function enrichFromErstePage(
  draft: CardDraft,
  isin: string,
  holding: Holding | null
): Promise<void> {
  if (holding?.navSourceType !== 'ERSTE' && !isin.startsWith('CZ')) return
  try {
    const slug =
      ERSTE_FUND_SLUGS[isin] ??
      (holding?.name
        ? holding.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
        : null)
    if (!slug) return

    const url = `https://www.investicnicentrum.cz/fondy/${slug}`
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
    let html: string
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (PIE-V7 FundIntelligence)' }
      })
      if (!res.ok) return
      html = await res.text()
    } finally {
      clearTimeout(timer)
    }

    const geo =
      parsePctBlock(html, 'země|region|geograph|allocation') ??
      parsePctBlock(html, 'country')
    const sector = parsePctBlock(html, 'sektor|sector')
    const top = parseTopHoldings(html)

    if (geo && !draft.geographyBreakdown) draft.geographyBreakdown = geo
    if (sector && !draft.sectorBreakdown) draft.sectorBreakdown = sector
    if (top?.length && !draft.topHoldings?.length) draft.topHoldings = top.slice(0, 10)
    if (geo || sector || top?.length) draft.dataSource.push('erste')
  } catch (e) {
    draft.fetchErrors.push(`erste: ${e instanceof Error ? e.message : String(e)}`)
  }
}

function computeConcentrationRisk(
  sectorBreakdown?: Record<string, number>,
  topHoldings?: TopHolding[]
): RiskLevel {
  if (topHoldings?.length) {
    const maxH = Math.max(...topHoldings.map((h) => h.weight))
    const top3 = topHoldings
      .slice()
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3)
      .reduce((s, h) => s + h.weight, 0)
    if (maxH > 10 || top3 > 25) return 'HIGH'
  }
  if (sectorBreakdown) {
    const maxSector = Math.max(...Object.values(sectorBreakdown))
    if (maxSector > 35) return 'HIGH'
    const sorted = Object.values(sectorBreakdown).sort((a, b) => b - a)
    const top3 = sorted.slice(0, 3).reduce((a, b) => a + b, 0)
    if (top3 > 25) return 'MEDIUM'
  }
  return 'LOW'
}

function inferGeographyFromName(name: string): GeoPrimary | undefined {
  const n = name.toLowerCase()
  if (/s&p|nasdaq|usa|us |america/.test(n)) return 'US'
  if (/europe|euro|stoxx|euro stoxx/.test(n)) return 'EUROPE'
  if (/india|nifty|sensex|nse/.test(n)) return 'INDIA'
  if (/czech|česk|sporo|cz bond/.test(n)) return 'CZECH'
  if (/world|global|msci|all-world|developed/.test(n)) return 'GLOBAL'
  return undefined
}

type OverlapPeer = {
  isin: string
  fundName: string
  assetClass?: string | null
  geographyPrimary?: string | null
}

function estimateCorrelation(self: CardDraft, other: OverlapPeer): number {
  const aClass = (self.assetClass || '').toUpperCase()
  const bClass = (other.assetClass || '').toUpperCase()
  if (aClass !== bClass) return 0.2

  const geoA = (self.geographyPrimary || '').toUpperCase()
  const geoB = (other.geographyPrimary || '').toUpperCase()
  if (geoA && geoB && geoA === geoB) return 0.8
  if (geoA && geoB && geoA !== geoB) return 0.5
  return 0.65
}

function computePortfolioOverlap(
  draft: CardDraft,
  isin: string,
  peers: OverlapPeer[],
  holdingsByIsin: Map<string, Holding>
): void {
  let maxCorr = 0
  let peer: OverlapPeer | null = null

  for (const card of peers) {
    if (card.isin === isin) continue
    const c = estimateCorrelation(draft, card)
    if (c > maxCorr) {
      maxCorr = c
      peer = card
    }
  }

  draft.correlationWithPortfolio = Math.round(maxCorr * 100) / 100

  let overlapRisk: RiskLevel = 'LOW'
  if (maxCorr > 0.75) overlapRisk = 'HIGH'
  else if (maxCorr >= 0.45) overlapRisk = 'MEDIUM'
  draft.overlapRisk = overlapRisk

  if (peer) {
    const peerHolding = holdingsByIsin.get(peer.isin)
    const peerName = peerHolding?.name ?? peer.fundName
    draft.overlapDetails =
      `Estimated correlation ${(maxCorr * 100).toFixed(0)}% with ${peerName} ` +
      `(both ${draft.assetClass ?? '?'} / ${draft.geographyPrimary ?? '?'} vs ${peer.geographyPrimary ?? '?'}). ` +
      'Rule-based estimate — not from price-series overlap.'
  } else {
    draft.overlapDetails = 'No peer holdings for overlap estimate.'
  }
}

function fingerprintForAi(draft: CardDraft): string {
  return JSON.stringify({
    assetClass: draft.assetClass,
    geographyPrimary: draft.geographyPrimary,
    sectorBreakdown: draft.sectorBreakdown,
    cagr3yr: draft.cagr3yr,
    concentrationRisk: draft.concentrationRisk,
    overlapRisk: draft.overlapRisk
  })
}

async function generateAiSummary(
  draft: CardDraft,
  existing: FundIntelligenceCard | null
): Promise<void> {
  const fp = fingerprintForAi(draft)
  if (existing?.aiSummary && existing.aiSummaryGeneratedAt && existing.aiSummary.length > 40) {
    const prevFp = JSON.stringify({
      assetClass: existing.assetClass,
      geographyPrimary: existing.geographyPrimary,
      sectorBreakdown: existing.sectorBreakdown,
      cagr3yr: existing.cagr3yr,
      concentrationRisk: existing.concentrationRisk,
      overlapRisk: existing.overlapRisk
    })
    if (prevFp === fp) {
      draft.aiSummary = existing.aiSummary
      draft.aiSummaryGeneratedAt = existing.aiSummaryGeneratedAt
      return
    }
  }

  try {
    const payload = {
      fundName: draft.fundName,
      isin: draft.isin,
      assetClass: draft.assetClass,
      geographyPrimary: draft.geographyPrimary,
      geographyBreakdown: draft.geographyBreakdown,
      sectorBreakdown: draft.sectorBreakdown,
      currencyExposure: draft.currencyExposure,
      topHoldings: draft.topHoldings,
      cagr1yr: draft.cagr1yr,
      cagr3yr: draft.cagr3yr,
      cagr5yr: draft.cagr5yr,
      maxDrawdownPct: draft.maxDrawdownPct,
      terPct: draft.terPct,
      volatility30d: draft.volatility30d,
      beta: draft.beta,
      concentrationRisk: draft.concentrationRisk,
      overlapRisk: draft.overlapRisk,
      overlapDetails: draft.overlapDetails
    }
    const out = await aiRouterAsk({
      system:
        'You are PIE (Personal Investment Engine), a concise investment analyst for a Czech-based investor with India NRE exposure.',
      user:
        `In 2-3 sentences, summarize this fund for a moderate-risk investor in Czech Republic with CZK salary and India NRE exposure. ` +
        `Be specific about risks and what portfolio role this fund plays. Fund data: ${JSON.stringify(payload)}`,
      max_tokens: 280,
      temperature: 0.3
    })
    if (!out.isAiFallback && out.text.trim().length > 10) {
      draft.aiSummary = out.text.trim()
      draft.aiSummaryGeneratedAt = new Date()
      draft.dataSource.push('ai')
    }
  } catch (e) {
    draft.fetchErrors.push(`ai: ${e instanceof Error ? e.message : String(e)}`)
  }
}

export type CorrelationMapEntry = { corr: number; source: 'COMPUTED' | 'ESTIMATED' }
export type CorrelationMapJson = Record<string, number | CorrelationMapEntry>

function correlationMapHasComputed(map: CorrelationMapJson | null | undefined): boolean {
  if (!map) return false
  return Object.values(map).some((v) => {
    if (typeof v === 'object' && v != null && 'source' in v) return v.source === 'COMPUTED'
    return false
  })
}

function normalizeCorrelationMap(raw: unknown): CorrelationMapJson | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  return raw as CorrelationMapJson
}

/** Honest 0–100 score: only awards weight when data is real or present. */
export function computeDataQualityForCard(
  card: FundIntelligenceCard,
  library: InstrumentLibrary | null,
  priceHistoryRows: number
): number {
  const return1Src = (library?.return1yrSource ?? 'SEEDED').toUpperCase()
  const return3Src = (library?.return3yrSource ?? 'SEEDED').toUpperCase()
  const corrMap = normalizeCorrelationMap(card.correlationMap)
  const lastPrice = library?.lastPrice != null ? num(library.lastPrice) : null
  const lastPriceDate = library?.lastPriceDate
  const lastPriceFresh =
    lastPrice != null &&
    lastPriceDate != null &&
    Date.now() - new Date(lastPriceDate).getTime() < 7 * 86400000

  const priceSource = (library?.lastPriceSource ?? 'SEEDED').toUpperCase()
  const priceUnavailable = priceSource === 'UNAVAILABLE'

  const checks: Array<{ weight: number; ok: boolean }> = [
    { weight: 10, ok: return1Src === 'COMPUTED' },
    { weight: 10, ok: return3Src === 'COMPUTED' },
    { weight: 15, ok: card.maxDrawdownPct != null },
    { weight: 15, ok: card.sharpeRatio != null },
    { weight: 10, ok: card.volatility30d != null },
    { weight: 10, ok: card.sectorBreakdown != null },
    { weight: 10, ok: card.topHoldings != null },
    { weight: 10, ok: correlationMapHasComputed(corrMap) },
    { weight: 5, ok: lastPriceFresh && !priceUnavailable },
    { weight: 5, ok: priceHistoryRows > 200 }
  ]
  let score = checks.reduce((s, c) => s + (c.ok ? c.weight : 0), 0)
  if (priceUnavailable) score = Math.max(0, score - 20)
  return score
}

function computeDataQuality(draft: CardDraft, library: InstrumentLibrary | null, priceHistoryRows: number): number {
  const pseudo: FundIntelligenceCard = {
    id: '',
    isin: draft.isin,
    fundName: draft.fundName,
    assetClass: draft.assetClass ?? null,
    geographyPrimary: draft.geographyPrimary ?? null,
    geographyBreakdown: draft.geographyBreakdown ?? null,
    sectorBreakdown: draft.sectorBreakdown ?? null,
    currencyExposure: draft.currencyExposure ?? null,
    topHoldings: draft.topHoldings ?? null,
    cagr1yr: draft.cagr1yr ?? null,
    cagr3yr: draft.cagr3yr ?? null,
    cagr5yr: draft.cagr5yr ?? null,
    maxDrawdownPct: draft.maxDrawdownPct ?? null,
    drawdownRecoveryDays: draft.drawdownRecoveryDays ?? null,
    sharpeRatio: draft.sharpeRatio ?? null,
    terPct: draft.terPct ?? null,
    fundSizeM: draft.fundSizeM ?? null,
    volatility30d: draft.volatility30d ?? null,
    volatility90d: null,
    volatility1yr: null,
    beta: draft.beta ?? null,
    metricsComputedAt: null,
    concentrationRisk: draft.concentrationRisk ?? null,
    correlationWithPortfolio: draft.correlationWithPortfolio ?? null,
    overlapRisk: draft.overlapRisk ?? null,
    overlapDetails: draft.overlapDetails ?? null,
    correlationMap: (draft.correlationMap ?? null) as Prisma.JsonValue,
    diversificationScore: draft.diversificationScore ?? null,
    concentrationDetail: draft.concentrationDetail ?? null,
    aiSummary: draft.aiSummary ?? null,
    aiSummaryGeneratedAt: draft.aiSummaryGeneratedAt ?? null,
    dataSource: draft.dataSource,
    dataQuality: 0,
    lastRefreshedAt: new Date(),
    createdAt: new Date()
  }
  return computeDataQualityForCard(pseudo, library, priceHistoryRows)
}

export type FundIntelligenceApiExtras = {
  dataQuality: number
  dataQualityBreakdown: {
    hasComputedReturns: boolean
    hasDrawdown: boolean
    hasSharpe: boolean
    hasRealCorrelations: boolean
    priceHistoryDays: number
    lastPriceAge: string
  }
  returnSource: {
    return1yr: ReturnSourceLabel
    return3yr: ReturnSourceLabel
    asOf: Date | null
  }
  metricsComputed: Date | null
  scoreProvisional?: boolean
}

type ReturnSourceLabel = 'COMPUTED' | 'SEEDED' | 'SEEDED_STALE'

export async function enrichFundIntelligenceApiResponse(
  card: FundIntelligenceCard
): Promise<FundIntelligenceApiExtras> {
  const prisma = await getPrisma()
  const library = await prisma.instrumentLibrary.findUnique({ where: { isin: card.isin } })
  const priceHistoryDays = await prisma.priceHistory.count({ where: { isin: card.isin } })
  const { formatLastPriceAge } = await import('../../lib/libraryMetrics')
  const return1 = (library?.return1yrSource ?? 'SEEDED').toUpperCase() as ReturnSourceLabel
  const return3 = (library?.return3yrSource ?? 'SEEDED').toUpperCase() as ReturnSourceLabel
  return {
    dataQuality: computeDataQualityForCard(card, library, priceHistoryDays),
    dataQualityBreakdown: {
      hasComputedReturns: return1 === 'COMPUTED' || return3 === 'COMPUTED',
      hasDrawdown: card.maxDrawdownPct != null,
      hasSharpe: card.sharpeRatio != null,
      hasRealCorrelations: correlationMapHasComputed(normalizeCorrelationMap(card.correlationMap)),
      priceHistoryDays,
      lastPriceAge: formatLastPriceAge(library?.lastPriceDate)
    },
    returnSource: {
      return1yr: return1,
      return3yr: return3,
      asOf: library?.return1yrAsof ?? null
    },
    metricsComputed: card.metricsComputedAt ?? null,
    scoreProvisional: library?.scoreProvisional ?? false
  }
}

async function draftToPrismaData(
  draft: CardDraft,
  library: InstrumentLibrary | null
): Promise<Prisma.FundIntelligenceCardCreateInput> {
  const prisma = await getPrisma()
  const priceHistoryRows = await prisma.priceHistory.count({ where: { isin: draft.isin } })
  return {
    isin: draft.isin,
    fundName: draft.fundName,
    assetClass: draft.assetClass ?? null,
    geographyPrimary: draft.geographyPrimary ?? null,
    geographyBreakdown: draft.geographyBreakdown ?? undefined,
    sectorBreakdown: draft.sectorBreakdown ?? undefined,
    currencyExposure: draft.currencyExposure ?? null,
    topHoldings: draft.topHoldings ?? undefined,
    cagr1yr: draft.cagr1yr ?? null,
    cagr3yr: draft.cagr3yr ?? null,
    cagr5yr: draft.cagr5yr ?? null,
    maxDrawdownPct: draft.maxDrawdownPct ?? null,
    drawdownRecoveryDays: draft.drawdownRecoveryDays ?? null,
    sharpeRatio: draft.sharpeRatio ?? null,
    terPct: draft.terPct ?? null,
    fundSizeM: draft.fundSizeM ?? null,
    volatility30d: draft.volatility30d ?? null,
    volatility90d: draft.volatility90d ?? null,
    volatility1yr: draft.volatility1yr ?? null,
    metricsComputedAt: draft.metricsComputedAt ?? null,
    beta: draft.beta ?? null,
    concentrationRisk: draft.concentrationRisk ?? null,
    correlationWithPortfolio: draft.correlationWithPortfolio ?? null,
    overlapRisk: draft.overlapRisk ?? null,
    overlapDetails: draft.overlapDetails ?? null,
    correlationMap: draft.correlationMap ?? undefined,
    diversificationScore: draft.diversificationScore ?? null,
    concentrationDetail: draft.concentrationDetail ?? null,
    aiSummary: draft.aiSummary ?? null,
    aiSummaryGeneratedAt: draft.aiSummaryGeneratedAt ?? null,
    dataSource: draft.dataSource,
    dataQuality: computeDataQuality(draft, library, priceHistoryRows),
    lastRefreshedAt: new Date()
  }
}

export async function buildFundIntelligenceCard(isin: string): Promise<FundIntelligenceCard> {
  const prisma = await getPrisma()
  const normalizedIsin = isin.trim().toUpperCase()

  const [holding, library, navStats, existing] = await Promise.all([
    prisma.holding.findFirst({
      where: { isin: normalizedIsin, status: { not: 'EXITED' } },
      orderBy: { updatedAt: 'desc' }
    }),
    prisma.instrumentLibrary.findUnique({ where: { isin: normalizedIsin } }),
    prisma.historicalNavStats.findUnique({ where: { isin: normalizedIsin } }),
    prisma.fundIntelligenceCard.findUnique({ where: { isin: normalizedIsin } })
  ])

  const draft: CardDraft = {
    isin: normalizedIsin,
    fundName: holding?.name ?? library?.name ?? normalizedIsin,
    dataSource: [],
    fetchErrors: []
  }

  await loadDbSources(normalizedIsin, draft, holding, library, navStats)

  const known = KNOWN_FUNDS[normalizedIsin]
  if (known) mergeProfile(draft, known, 'knowledge-base')

  if (!draft.geographyPrimary) {
    draft.geographyPrimary = inferGeographyFromName(draft.fundName)
  }

  await Promise.all([
    enrichFromYahoo(draft, holding, library),
    enrichFromAmfiNav(draft, normalizedIsin),
    enrichFromErstePage(draft, normalizedIsin, holding)
  ])

  const composition = await enrichFundWithComposition(normalizedIsin)
  if (composition.sectorBreakdown) draft.sectorBreakdown = composition.sectorBreakdown
  if (composition.geographyBreakdown) draft.geographyBreakdown = composition.geographyBreakdown
  if (composition.topHoldings?.length) draft.topHoldings = composition.topHoldings
  if (composition.diversificationScore != null) draft.diversificationScore = composition.diversificationScore
  if (composition.concentrationDetail) draft.concentrationDetail = composition.concentrationDetail
  if (!draft.dataSource.includes('composition-v2')) draft.dataSource.push('composition-v2')

  if (!draft.concentrationRisk) {
    draft.concentrationRisk = computeConcentrationRisk(draft.sectorBreakdown, draft.topHoldings)
  }

  const peerCards = await prisma.fundIntelligenceCard.findMany({
    where: { isin: { not: normalizedIsin } }
  })
  const activeHoldings = await prisma.holding.findMany({
    where: { status: 'ACTIVE', isin: { not: normalizedIsin } }
  })
  const holdingsByIsin = new Map(activeHoldings.map((h) => [h.isin, h]))

  const peerMap = new Map<string, OverlapPeer>()
  for (const c of peerCards) {
    peerMap.set(c.isin, {
      isin: c.isin,
      fundName: c.fundName,
      assetClass: c.assetClass,
      geographyPrimary: c.geographyPrimary
    })
  }
  for (const h of activeHoldings) {
    if (peerMap.has(h.isin)) continue
    const known = KNOWN_FUNDS[h.isin]
    peerMap.set(h.isin, {
      isin: h.isin,
      fundName: h.name,
      assetClass: categoryToAssetClass(h.category) ?? known?.assetClass ?? null,
      geographyPrimary: known?.geographyPrimary ?? inferGeographyFromName(h.name) ?? null
    })
  }

  computePortfolioOverlap(draft, normalizedIsin, [...peerMap.values()], holdingsByIsin)

  const allIsins = [
    normalizedIsin,
    ...activeHoldings.map((h) => h.isin),
    ...peerCards.map((c) => c.isin)
  ]
  const corrMatrix = await computeCorrelationMatrix(allIsins)
  draft.correlationMap = corrMatrix[normalizedIsin]

  await generateAiSummary(draft, existing)

  await enrichPriceHistoryMetrics(normalizedIsin, draft, existing)

  const data = await draftToPrismaData(draft, library)
  const { createdAt: _c, ...updateData } = data
  const row = await prisma.fundIntelligenceCard.upsert({
    where: { isin: normalizedIsin },
    create: data,
    update: updateData
  })

  logFund(
    `Card ${normalizedIsin} quality=${row.dataQuality} sources=[${row.dataSource.join(',')}]` +
      (draft.fetchErrors.length ? ` warnings=${draft.fetchErrors.length}` : '')
  )
  return row
}

export async function getFundIntelligenceCard(isin: string): Promise<FundIntelligenceCard | null> {
  const prisma = await getPrisma()
  const normalized = isin.trim().toUpperCase()
  const existing = await prisma.fundIntelligenceCard.findUnique({ where: { isin: normalized } })
  if (existing) return existing
  try {
    return await buildFundIntelligenceCard(normalized)
  } catch (e) {
    logFundWarn(`build failed ${normalized}: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

export type BuildAllResult = {
  built: number
  failed: Array<{ isin: string; error: string }>
  sourcesUsed: Record<string, number>
}

export async function buildAllFundIntelligenceCards(): Promise<BuildAllResult> {
  const prisma = await getPrisma()
  const holdingIsins = await prisma.holding.findMany({
    where: { status: 'ACTIVE' },
    select: { isin: true },
    distinct: ['isin']
  })
  const indiaIsins = await prisma.indiaMutualFund.findMany({
    where: { isin: { not: null } },
    select: { isin: true }
  })
  const libraryIsins = await prisma.instrumentLibrary.findMany({ select: { isin: true } })

  const isinSet = new Set<string>()
  for (const h of holdingIsins) isinSet.add(h.isin.trim().toUpperCase())
  for (const i of indiaIsins) {
    if (i.isin) isinSet.add(i.isin.trim().toUpperCase())
  }
  for (const l of libraryIsins) isinSet.add(l.isin.trim().toUpperCase())

  const result: BuildAllResult = { built: 0, failed: [], sourcesUsed: {} }
  const isins = [...isinSet]
  const BATCH = 5
  const BETWEEN_BATCH_MS = 500

  for (let offset = 0; offset < isins.length; offset += BATCH) {
    const batch = isins.slice(offset, offset + BATCH)
    await Promise.all(
      batch.map(async (isin) => {
        try {
          const card = await buildFundIntelligenceCard(isin)
          result.built++
          for (const src of card.dataSource) {
            result.sourcesUsed[src] = (result.sourcesUsed[src] ?? 0) + 1
          }
        } catch (e) {
          result.failed.push({ isin, error: e instanceof Error ? e.message : String(e) })
          logFundWarn(`Failed ${isin}: ${result.failed[result.failed.length - 1]!.error}`)
        }
      })
    )
    if (offset + BATCH < isins.length) {
      await sleep(BETWEEN_BATCH_MS)
    }
  }

  logFund(`Built ${result.built} cards, ${result.failed.length} failed`)
  return result
}

export async function ensureMissingFundIntelligenceCards(): Promise<void> {
  const prisma = await getPrisma()
  const active = await prisma.holding.findMany({
    where: { status: 'ACTIVE' },
    select: { isin: true },
    distinct: ['isin']
  })
  const existing = await prisma.fundIntelligenceCard.findMany({ select: { isin: true } })
  const have = new Set(existing.map((c) => c.isin))
  const missing = active.map((h) => h.isin).filter((i) => !have.has(i))
  if (missing.length === 0) return
  logFund(`Building ${missing.length} missing fund intelligence card(s) on startup`)
  for (const isin of missing) {
    try {
      await buildFundIntelligenceCard(isin)
    } catch (e) {
      logFundWarn(`Startup card ${isin}: ${e instanceof Error ? e.message : String(e)}`)
    }
    await sleep(BUILD_DELAY_MS)
  }
}

export type FundCompareResult = {
  fund1: FundIntelligenceCard
  fund2: FundIntelligenceCard
  correlation: number
  overlapRisk: RiskLevel
  recommendation: string
}

export async function compareFundIntelligenceCards(
  isin1: string,
  isin2: string
): Promise<FundCompareResult | null> {
  const [c1, c2] = await Promise.all([
    getFundIntelligenceCard(isin1),
    getFundIntelligenceCard(isin2)
  ])
  if (!c1 || !c2) return null

  const draft1: CardDraft = {
    isin: c1.isin,
    fundName: c1.fundName,
    assetClass: c1.assetClass ?? undefined,
    geographyPrimary: c1.geographyPrimary ?? undefined,
    dataSource: [],
    fetchErrors: []
  }
  const peer2: OverlapPeer = {
    isin: c2.isin,
    fundName: c2.fundName,
    assetClass: c2.assetClass,
    geographyPrimary: c2.geographyPrimary
  }
  const correlation = estimateCorrelation(draft1, peer2)
  let overlapRisk: RiskLevel = 'LOW'
  if (correlation > 0.75) overlapRisk = 'HIGH'
  else if (correlation >= 0.45) overlapRisk = 'MEDIUM'

  let recommendation = 'Funds appear complementary for diversification.'
  if (overlapRisk === 'HIGH') {
    recommendation =
      `High overlap risk — both funds behave similarly (${(correlation * 100).toFixed(0)}% estimated correlation). ` +
      'Consider holding one core position rather than both.'
  } else if (overlapRisk === 'MEDIUM') {
    recommendation =
      'Moderate overlap — acceptable if intentional (e.g. core + satellite), but monitor combined equity exposure.'
  }

  return { fund1: c1, fund2: c2, correlation, overlapRisk, recommendation }
}

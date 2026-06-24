import type { MacroPulse } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'

const FETCH_TIMEOUT_MS = 12_000
const STALE_HOURS = 26
const TREND_THRESHOLD_PCT = 0.5

/** Latest known CPI fallbacks when APIs are unavailable. */
const FALLBACK_CZECH_CPI = 2.8
const FALLBACK_INDIA_CPI = 5.2

const GEOPOLITICAL_KEYWORDS = ['war', 'sanctions', 'tariff', 'crisis', 'conflict'] as const

const WORLD_NEWS_RSS_FEEDS = [
  'https://feeds.reuters.com/reuters/worldNews',
  'https://rss.nytimes.com/services/xml/rss/nyt/World.xml',
  'https://feeds.bbci.co.uk/news/world/rss.xml'
] as const

const CNB_REPO_RATES_JSON_URL =
  'https://www.cnb.cz/api/en/financial-markets/money-market/repo-rates/'

const FRED_REGISTER_URL = 'https://fred.stlouisfed.org/docs/api/api_key.html'

type SectionKey = 'equity' | 'rates' | 'inflation' | 'currency' | 'currencyTrends' | 'geopolitical'

const SECTION_DEDUCTIONS: Record<SectionKey, number> = {
  equity: 20,
  rates: 20,
  inflation: 15,
  currency: 10,
  currencyTrends: 25,
  geopolitical: 10
}

/** Partial penalties (not full section failures). */
const RSS_ALL_FAILED_DEDUCTION = 5
const FRED_MISSING_DEDUCTION = 10

let fredMissingLogged = false

type EquityQuote = {
  level: number
  change1d: number | null
  trend30d: 'up' | 'down' | 'flat'
}

type FetchState = {
  fetchErrors: string[]
  failedSections: Set<SectionKey>
  extraDeductions: number
}

/** One-time startup hint when FRED is not configured. */
export function logFredKeyMissingOnce(): void {
  if (fredMissingLogged) return
  if (process.env.FRED_API_KEY?.trim()) return
  fredMissingLogged = true
  logMacro(
    `FRED_API_KEY not set — Fed rate and US CPI will be skipped. Register free at: ${FRED_REGISTER_URL}`
  )
}

function isFredConfigured(): boolean {
  return Boolean(process.env.FRED_API_KEY?.trim())
}

function applyFredMissingPenalty(state: FetchState): void {
  if (isFredConfigured()) return
  state.extraDeductions += FRED_MISSING_DEDUCTION
}

function logMacro(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[MacroPulse] ${msg}`)
}

function logMacroWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[MacroPulse] ${msg}`)
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (PIE-V7 MacroPulse)',
        Accept: 'application/json',
        ...(init?.headers ?? {})
      }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

async function fetchText(url: string): Promise<string> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (PIE-V7 MacroPulse)' }
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchYahooIndex(ticker: string): Promise<EquityQuote | null> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=1mo&interval=1d`
  const json = await fetchJson<{
    chart?: {
      result?: Array<{
        meta?: { regularMarketPrice?: number; chartPreviousClose?: number }
        indicators?: { quote?: Array<{ close?: (number | null)[] }> }
      }>
    }
  }>(url)

  const result = json.chart?.result?.[0]
  if (!result) return null

  const closes = (result.indicators?.quote?.[0]?.close ?? []).filter(
    (c): c is number => typeof c === 'number' && !Number.isNaN(c)
  )
  if (closes.length < 2) return null

  const level = result.meta?.regularMarketPrice ?? closes[closes.length - 1]!
  const prev = closes[closes.length - 2]!
  const change1d = prev > 0 ? ((level - prev) / prev) * 100 : null

  const first = closes[0]!
  const last = closes[closes.length - 1]!
  let trend30d: 'up' | 'down' | 'flat' = 'flat'
  if (first > 0) {
    const pct = ((last - first) / first) * 100
    if (pct > 1) trend30d = 'up'
    else if (pct < -1) trend30d = 'down'
  }

  return { level, change1d, trend30d }
}

async function fetchEquityMarkets(state: FetchState): Promise<{
  sp500Level?: number
  sp500Change1d?: number
  sp500Trend30d?: string
  stoxx50Level?: number
  stoxx50Change1d?: number
  sensexLevel?: number
  sensexChange1d?: number
}> {
  const out: {
    sp500Level?: number
    sp500Change1d?: number
    sp500Trend30d?: string
    stoxx50Level?: number
    stoxx50Change1d?: number
    sensexLevel?: number
    sensexChange1d?: number
  } = {}
  try {
    const [sp, stoxx, sensex] = await Promise.all([
      fetchYahooIndex('^GSPC'),
      fetchYahooIndex('^STOXX50E'),
      fetchYahooIndex('^BSESN')
    ])
    if (sp) {
      out.sp500Level = sp.level
      if (sp.change1d != null) out.sp500Change1d = sp.change1d
      out.sp500Trend30d = sp.trend30d
    }
    if (stoxx) {
      out.stoxx50Level = stoxx.level
      if (stoxx.change1d != null) out.stoxx50Change1d = stoxx.change1d
    }
    if (sensex) {
      out.sensexLevel = sensex.level
      if (sensex.change1d != null) out.sensexChange1d = sensex.change1d
    }
    if (!sp && !stoxx && !sensex) throw new Error('All equity indices failed')
  } catch (e) {
    state.fetchErrors.push(`equity: ${e instanceof Error ? e.message : String(e)}`)
    state.failedSections.add('equity')
  }
  return out
}

/** Headline inflation from CNB homepage widget. */
async function fetchCnbCpiFromHomepage(): Promise<number | null> {
  const html = await fetchText('https://www.cnb.cz/en/')
  const cpiMatch = html.match(/inflationBox-graph[^>]*data-value="([\d.,]+)"/i)
  if (!cpiMatch?.[1]) return null
  const n = parseFloat(cpiMatch[1].replace(',', '.'))
  return Number.isFinite(n) && n > 0 && n < 30 ? n : null
}

function parseCnbRepoRateFromHomepageHtml(html: string): number | null {
  const repoBlock = html.match(
    /circlesInfo-percent[^>]*>([\d.,]+)%<\/p>\s*<p class="circlesInfo-text">2W repo rate/i
  )
  if (!repoBlock?.[1]) return null
  const n = parseFloat(repoBlock[1].replace(',', '.'))
  return Number.isFinite(n) && n >= 0 && n < 30 ? n : null
}

function extractRepoRateFromCnbJson(json: unknown): number | null {
  const tryNum = (v: unknown): number | null => {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 30) return v
    if (typeof v === 'string') {
      const n = parseFloat(v.replace(',', '.'))
      return Number.isFinite(n) && n >= 0 && n < 30 ? n : null
    }
    return null
  }

  const walk = (node: unknown, depth = 0): number | null => {
    if (depth > 8 || node == null) return null
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item, depth + 1)
        if (found != null) return found
      }
      return null
    }
    if (typeof node !== 'object') return null

    const obj = node as Record<string, unknown>
    const keyHint = (k: string) =>
      /repo|2t|two.?week|twoweek|policy/i.test(k) && !/lombard|discount/i.test(k)

    for (const [k, v] of Object.entries(obj)) {
      if (keyHint(k)) {
        const n = tryNum(v)
        if (n != null) return n
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'object' && v != null) {
        const nested = walk(v, depth + 1)
        if (nested != null) return nested
      }
    }
    if ('rate' in obj || 'value' in obj) {
      const n = tryNum(obj.rate) ?? tryNum(obj.value)
      if (n != null) return n
    }
    return null
  }

  return walk(json)
}

async function fetchCnbRepoRateFromJsonApi(): Promise<number | null> {
  try {
    const json = await fetchJson<unknown>(CNB_REPO_RATES_JSON_URL)
    return extractRepoRateFromCnbJson(json)
  } catch {
    return null
  }
}

/** Primary: homepage scrape; fallback: CNB repo-rates JSON API. */
async function fetchCnbRepoRate(): Promise<number | null> {
  let repoRate: number | null = null
  let source: 'homepage-scrape' | 'repo-rates-api' | null = null

  try {
    const html = await fetchText('https://www.cnb.cz/en/')
    repoRate = parseCnbRepoRateFromHomepageHtml(html)
    if (repoRate != null) source = 'homepage-scrape'
  } catch {
    /* try JSON fallback */
  }

  if (repoRate == null) {
    repoRate = await fetchCnbRepoRateFromJsonApi()
    if (repoRate != null) source = 'repo-rates-api'
  }

  if (source) {
    logMacro(`CNB rate source: ${source}`)
  }
  return repoRate
}

async function fetchFedRate(): Promise<number | null> {
  const key = process.env.FRED_API_KEY?.trim()
  if (!key) return null
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=FEDFUNDS&api_key=${encodeURIComponent(key)}&limit=1&sort_order=desc&file_type=json`
  const json = await fetchJson<{
    observations?: Array<{ value?: string }>
  }>(url)
  const raw = json.observations?.[0]?.value
  if (!raw || raw === '.') return null
  const n = parseFloat(raw)
  return Number.isFinite(n) ? n : null
}

async function fetchEcbMrr(): Promise<number | null> {
  const url =
    'https://data-api.ecb.europa.eu/service/data/FM/B.U2.EUR.4F.KR.MRR_FR.LEV?format=jsondata&lastNObservations=1'
  const json = await fetchJson<{
    dataSets?: Array<{ series?: Record<string, { observations?: Record<string, number[]> }> }>
  }>(url)
  const series = json.dataSets?.[0]?.series
  if (!series) return null
  const firstKey = Object.keys(series)[0]
  const obs = firstKey ? series[firstKey]?.observations : undefined
  if (!obs) return null
  const obsKey = Object.keys(obs)[0]
  const val = obsKey ? obs[obsKey]?.[0] : undefined
  return typeof val === 'number' && val >= 0 ? val : null
}

async function fetchInterestRates(state: FetchState): Promise<{
  cnbRate?: number
  fedRate?: number
  ecbRate?: number
}> {
  const out: { cnbRate?: number; fedRate?: number; ecbRate?: number } = {}
  let anyOk = false
  try {
    const cnb = await fetchCnbRepoRate()
    if (cnb != null) {
      out.cnbRate = cnb
      anyOk = true
    }
  } catch (e) {
    state.fetchErrors.push(`rates.cnb: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (isFredConfigured()) {
    try {
      const fed = await fetchFedRate()
      if (fed != null) {
        out.fedRate = fed
        anyOk = true
      }
    } catch (e) {
      state.fetchErrors.push(`rates.fed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  try {
    const ecb = await fetchEcbMrr()
    if (ecb != null) {
      out.ecbRate = ecb
      anyOk = true
    }
  } catch (e) {
    state.fetchErrors.push(`rates.ecb: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (!anyOk) state.failedSections.add('rates')
  return out
}

async function fetchFredSeries(seriesId: string): Promise<number | null> {
  const key = process.env.FRED_API_KEY?.trim()
  if (!key) return null
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(seriesId)}&api_key=${encodeURIComponent(key)}&limit=1&sort_order=desc&file_type=json`
  const json = await fetchJson<{ observations?: Array<{ value?: string }> }>(url)
  const raw = json.observations?.[0]?.value
  if (!raw || raw === '.') return null
  const n = parseFloat(raw)
  return Number.isFinite(n) ? n : null
}

async function fetchInflation(state: FetchState): Promise<{
  czechCpi?: number
  czechCpiStale: boolean
  usCpi?: number
  usCpiStale: boolean
  indiaCpi?: number
  indiaCpiStale: boolean
}> {
  const out = {
    czechCpiStale: false,
    usCpiStale: false,
    indiaCpiStale: true
  } as {
    czechCpi?: number
    czechCpiStale: boolean
    usCpi?: number
    usCpiStale: boolean
    indiaCpi?: number
    indiaCpiStale: boolean
  }

  let anyOk = false

  try {
    const cpi = await fetchCnbCpiFromHomepage()
    if (cpi != null) {
      out.czechCpi = cpi
      anyOk = true
    } else {
      out.czechCpi = FALLBACK_CZECH_CPI
      out.czechCpiStale = true
      anyOk = true
      state.fetchErrors.push('inflation.czech: using fallback CPI')
    }
  } catch {
    out.czechCpi = FALLBACK_CZECH_CPI
    out.czechCpiStale = true
    anyOk = true
    state.fetchErrors.push('inflation.czech: using fallback CPI')
  }

  if (!isFredConfigured()) {
    out.usCpiStale = true
  } else {
    try {
      const us = await fetchFredSeries('CPIAUCSL')
      if (us != null) {
        out.usCpi = us
        anyOk = true
      } else {
        out.usCpiStale = true
        state.fetchErrors.push('inflation.us: no FRED observation')
      }
    } catch (e) {
      out.usCpiStale = true
      state.fetchErrors.push(`inflation.us: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  out.indiaCpi = FALLBACK_INDIA_CPI
  out.indiaCpiStale = true
  anyOk = true

  if (!anyOk) state.failedSections.add('inflation')
  return out
}

function trendFromTodayVsAvg(today: number, avg: number): 'strengthening' | 'weakening' | 'stable' {
  if (avg <= 0) return 'stable'
  const pct = ((today - avg) / avg) * 100
  if (pct > TREND_THRESHOLD_PCT) return 'weakening'
  if (pct < -TREND_THRESHOLD_PCT) return 'strengthening'
  return 'stable'
}

async function fetchCurrencyFromDb(state: FetchState): Promise<{
  czkEurToday?: number
  eurInrToday?: number
  czkEurTrend?: string
  eurInrTrend?: string
}> {
  const prisma = await getPrisma()
  const since = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000)

  const [czkEurRows, czkInrRows] = await Promise.all([
    prisma.fXRate.findMany({
      where: { base: 'CZK', quote: 'EUR', fetchedAt: { gte: since } },
      orderBy: { fetchedAt: 'asc' }
    }),
    prisma.fXRate.findMany({
      where: { base: 'CZK', quote: 'INR', fetchedAt: { gte: since } },
      orderBy: { fetchedAt: 'asc' }
    })
  ])

  const out: {
    czkEurToday?: number
    eurInrToday?: number
    czkEurTrend?: string
    eurInrTrend?: string
  } = {}

  if (czkEurRows.length === 0) {
    state.fetchErrors.push('currency: no CZK/EUR FXRate rows in last 30d')
    state.failedSections.add('currency')
    state.failedSections.add('currencyTrends')
    return out
  }

  const czkEurToday = num(czkEurRows[czkEurRows.length - 1]!.rate)
  const czkEurAvg =
    czkEurRows.reduce((s, r) => s + num(r.rate), 0) / Math.max(czkEurRows.length, 1)
  out.czkEurToday = czkEurToday
  out.czkEurTrend = trendFromTodayVsAvg(czkEurToday, czkEurAvg)

  if (czkInrRows.length === 0) {
    state.fetchErrors.push('currency: no CZK/INR FXRate rows for EUR/INR trend')
    state.failedSections.add('currencyTrends')
    return out
  }

  const czkInrToday = num(czkInrRows[czkInrRows.length - 1]!.rate)
  const czkInrAvg =
    czkInrRows.reduce((s, r) => s + num(r.rate), 0) / Math.max(czkInrRows.length, 1)

  const eurInrToday = czkEurToday / Math.max(czkInrToday, 1e-9)
  const eurInrAvg = czkEurAvg / Math.max(czkInrAvg, 1e-9)
  out.eurInrToday = eurInrToday
  out.eurInrTrend = trendFromTodayVsAvg(eurInrToday, eurInrAvg)

  if (!out.czkEurTrend || !out.eurInrTrend) {
    state.failedSections.add('currencyTrends')
  }

  return out
}

function parseGeopoliticalRisk(xml: string): {
  risk: 'LOW' | 'ELEVATED' | 'HIGH' | 'UNKNOWN'
  keywords: string[]
} {
  const titles: string[] = []
  const itemRe = /<item[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/gi
  let m: RegExpExecArray | null
  while ((m = itemRe.exec(xml)) !== null) {
    titles.push(m[1]!.replace(/<[^>]+>/g, '').trim().toLowerCase())
  }

  const cutoff = Date.now() - 48 * 60 * 60 * 1000
  const pubRe = /<pubDate>([^<]+)<\/pubDate>/gi
  const recentTitles: string[] = []
  let idx = 0
  let pub: RegExpExecArray | null
  while ((pub = pubRe.exec(xml)) !== null && idx < titles.length) {
    const t = Date.parse(pub[1]!)
    if (!Number.isNaN(t) && t >= cutoff) recentTitles.push(titles[idx] ?? '')
    idx++
  }
  const scan = recentTitles.length > 0 ? recentTitles : titles.slice(0, 40)

  const hitSet = new Set<string>()
  for (const title of scan) {
    for (const kw of GEOPOLITICAL_KEYWORDS) {
      if (title.includes(kw)) hitSet.add(kw)
    }
  }
  const keywords = [...hitSet]
  const hits = keywords.length
  const risk: 'LOW' | 'ELEVATED' | 'HIGH' = hits >= 3 ? 'HIGH' : hits >= 1 ? 'ELEVATED' : 'LOW'
  return { risk, keywords }
}

async function fetchWorldNewsRssXml(): Promise<{ xml: string; feedUrl: string }> {
  const errors: string[] = []
  for (const feedUrl of WORLD_NEWS_RSS_FEEDS) {
    try {
      const xml = await fetchText(feedUrl)
      return { xml, feedUrl }
    } catch (e) {
      errors.push(`${feedUrl}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  throw new Error(errors.join('; '))
}

async function fetchGeopolitical(state: FetchState): Promise<{
  geopoliticalRisk?: string
  riskKeywords: string[]
}> {
  try {
    const { xml, feedUrl } = await fetchWorldNewsRssXml()
    const { risk, keywords } = parseGeopoliticalRisk(xml)
    logMacro(`Geopolitical RSS source: ${feedUrl}`)
    return { geopoliticalRisk: risk, riskKeywords: keywords }
  } catch {
    state.fetchErrors.push('rss-all-failed')
    state.extraDeductions += RSS_ALL_FAILED_DEDUCTION
    return { geopoliticalRisk: 'UNKNOWN', riskKeywords: [] }
  }
}

function computeDataQuality(failed: Set<SectionKey>, extraDeductions: number): number {
  let score = 100
  for (const section of failed) {
    score -= SECTION_DEDUCTIONS[section] ?? 0
  }
  score -= extraDeductions
  return Math.max(0, score)
}

function buildSummaryFromPulse(p: MacroPulse): string {
  const parts: string[] = []

  if (p.sp500Level != null) {
    const ch = p.sp500Change1d != null ? ` ${p.sp500Change1d >= 0 ? '+' : ''}${p.sp500Change1d.toFixed(1)}% today` : ''
    const tr = p.sp500Trend30d ? `, ${p.sp500Trend30d} 30d trend` : ''
    parts.push(`Global equities (S&P500${ch}${tr})`)
  }

  const rates: string[] = []
  if (p.cnbRate != null) rates.push(`CNB ${p.cnbRate.toFixed(2)}%`)
  if (p.fedRate != null) rates.push(`Fed ${p.fedRate.toFixed(2)}%`)
  if (p.ecbRate != null) rates.push(`ECB ${p.ecbRate.toFixed(2)}%`)
  if (rates.length) parts.push(rates.join(', '))

  if (p.czechCpi != null) {
    parts.push(`Czech CPI ${p.czechCpi.toFixed(1)}%${p.czechCpiStale ? ' (stale)' : ''}`)
  }

  if (p.czkEurTrend) {
    parts.push(`CZK vs EUR: ${p.czkEurTrend}`)
  }
  if (p.eurInrTrend) {
    parts.push(`EUR/INR: ${p.eurInrTrend}`)
  }

  if (p.geopoliticalRisk) {
    const kw =
      p.riskKeywords.length > 0 ? ` (${p.riskKeywords.slice(0, 3).join(', ')})` : ''
    parts.push(`Geopolitical risk: ${p.geopoliticalRisk}${kw}`)
  }

  if (parts.length === 0) return 'Macro pulse: limited data available.'
  return parts.join('. ') + '.'
}

export async function getLatestMacroPulse(): Promise<MacroPulse | null> {
  const prisma = await getPrisma()
  return prisma.macroPulse.findFirst({ orderBy: { fetchedAt: 'desc' } })
}

export async function isMacroPulseStale(): Promise<boolean> {
  const latest = await getLatestMacroPulse()
  if (!latest) return true
  const ageH = (Date.now() - latest.fetchedAt.getTime()) / 3_600_000
  return ageH > STALE_HOURS
}

export async function getMacroSummaryText(): Promise<string> {
  const latest = await getLatestMacroPulse()
  if (!latest) return 'Macro pulse: no snapshot stored yet.'
  return buildSummaryFromPulse(latest)
}

export async function fetchAndStoreMacroPulse(): Promise<MacroPulse> {
  logFredKeyMissingOnce()
  const state: FetchState = { fetchErrors: [], failedSections: new Set(), extraDeductions: 0 }
  applyFredMissingPenalty(state)

  const [equity, rates, inflation, currency, geopolitical] = await Promise.all([
    fetchEquityMarkets(state),
    fetchInterestRates(state),
    fetchInflation(state),
    fetchCurrencyFromDb(state),
    fetchGeopolitical(state)
  ])

  const dataQuality = computeDataQuality(state.failedSections, state.extraDeductions)
  if (dataQuality < 40) {
    logMacroWarn('Macro pulse too incomplete to use')
  }

  const prisma = await getPrisma()
  const row = await prisma.macroPulse.create({
    data: {
      ...equity,
      ...rates,
      fedRate: rates.fedRate ?? null,
      czechCpi: inflation.czechCpi,
      czechCpiStale: inflation.czechCpiStale,
      usCpi: inflation.usCpi ?? null,
      usCpiStale: inflation.usCpiStale,
      indiaCpi: inflation.indiaCpi,
      indiaCpiStale: inflation.indiaCpiStale,
      ...currency,
      geopoliticalRisk: geopolitical.geopoliticalRisk,
      riskKeywords: geopolitical.riskKeywords,
      fetchSuccess: state.fetchErrors.length === 0,
      fetchErrors: state.fetchErrors,
      dataQuality
    }
  })

  logMacro(
    `Stored pulse id=${row.id} dataQuality=${dataQuality} errors=${state.fetchErrors.length}`
  )
  return row
}

/** Startup helper: fetch if no fresh pulse exists. */
export async function ensureMacroPulseIfStale(): Promise<void> {
  logFredKeyMissingOnce()
  try {
    if (await isMacroPulseStale()) {
      logMacro('Stale or missing — fetching on startup')
      await fetchAndStoreMacroPulse()
    }
  } catch (e) {
    logMacroWarn(`Startup fetch failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

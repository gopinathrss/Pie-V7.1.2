import { toAscii } from './allocationPlanner'

const FETCH_TIMEOUT_MS = 8000
const UA = 'Mozilla/5.0 (PIE-V7 Library)'

export type FallbackQuoteExtras = {
  yearHigh: number | null
  yearLow: number | null
}

export type FallbackQuote = {
  price: number
  date: Date
  source: 'JUSTETF' | 'EXTRAETF' | 'INVESTING'
  extras: FallbackQuoteExtras
}

async function httpGet(url: string): Promise<string | null> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: 'text/html,application/json' },
      redirect: 'follow'
    })
    if (!res.ok) return null
    return await res.text()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function parseNavFromEmbeddedJson(html: string): number | null {
  const nav = html.match(/"nav"\s*:\s*([0-9]+(?:\.[0-9]+)?)/)
  if (!nav) return null
  const p = Number(nav[1])
  return Number.isFinite(p) && p > 0 && p < 1_000_000 ? p : null
}

/** extraETF profile pages embed NAV in page JSON (justETF affiliate data). */
export async function fetchExtraEtfPrice(isin: string): Promise<FallbackQuote | null> {
  const normalized = isin.trim().toUpperCase()
  const html = await httpGet(`https://extraetf.com/de/etf-profile/${normalized}`)
  if (!html || html.length < 5000) return null
  const price = parseNavFromEmbeddedJson(html)
  if (price == null) return null
  return {
    price,
    date: new Date(),
    source: 'EXTRAETF',
    extras: { yearHigh: null, yearLow: null }
  }
}

/** justETF profile (live quote is JS-heavy; use when profile resolves and embeds nav). */
export async function fetchJustEtfPrice(isin: string): Promise<FallbackQuote | null> {
  const normalized = isin.trim().toUpperCase()
  const html = await httpGet(`https://www.justetf.com/en/etf-profile.html?isin=${normalized}`)
  if (!html) return null
  if (/search\.html\?query=/i.test(html) && !/etf-profile\.html\?isin=/i.test(html.slice(0, 500))) {
    return null
  }
  const price = parseNavFromEmbeddedJson(html)
  if (price == null) {
    const m = html.match(/"last"\s*:\s*([0-9]+(?:\.[0-9]+)?)/)
    if (!m) return null
    const p = Number(m[1])
    if (!Number.isFinite(p) || p <= 0) return null
    return {
      price: p,
      date: new Date(),
      source: 'JUSTETF',
      extras: { yearHigh: null, yearLow: null }
    }
  }
  return {
    price,
    date: new Date(),
    source: 'JUSTETF',
    extras: { yearHigh: null, yearLow: null }
  }
}

/** investing.com search → first instrument page → last price field. */
export async function fetchInvestingComPrice(isin: string): Promise<FallbackQuote | null> {
  const normalized = isin.trim().toUpperCase()
  const searchHtml = await httpGet(
    `https://www.investing.com/search/?q=${encodeURIComponent(normalized)}`
  )
  if (!searchHtml) return null

  const slugMatch = searchHtml.match(
    new RegExp(`href="(/etfs/[^"]*${normalized.slice(-6)}[^"]*)"`, 'i')
  )
  const generic = searchHtml.match(/href="(\/etfs\/[a-z0-9][a-z0-9-]{4,40})"/i)
  const path = slugMatch?.[1] ?? generic?.[1]
  if (!path || path.includes('world-etfs') || path.includes('major-etfs')) return null

  const page = await httpGet(`https://www.investing.com${path}`)
  if (!page) return null

  const last =
    page.match(/data-test="instrument-price-last"[^>]*>([0-9.,]+)/)?.[1] ??
    page.match(/"last_numeric"\s*:\s*([0-9.]+)/)?.[1] ??
    page.match(/"last"\s*:\s*"([0-9.]+)"/)?.[1]
  if (!last) return null
  const price = Number(String(last).replace(/,/g, ''))
  if (!Number.isFinite(price) || price <= 0) return null

  return {
    price,
    date: new Date(),
    source: 'INVESTING',
    extras: { yearHigh: null, yearLow: null }
  }
}

/** Last-resort chain after Yahoo exhausts all tickers. */
export async function fetchFallbackPrice(isin: string): Promise<FallbackQuote | null> {
  const normalized = toAscii(isin.trim().toUpperCase())
  const chain = [fetchJustEtfPrice, fetchExtraEtfPrice, fetchInvestingComPrice]
  for (const fn of chain) {
    try {
      const q = await fn(normalized)
      if (q) return q
    } catch {
      /* try next */
    }
  }
  return null
}

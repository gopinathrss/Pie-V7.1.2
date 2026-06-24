import type { FundIntelligenceCard, Holding } from '@prisma/client'
import { Prisma } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { KNOWN_FUNDS } from './fundKnowledgeBase'

export type CompositionData = {
  sectorBreakdown?: Record<string, number>
  geographyBreakdown?: Record<string, number>
  topHoldings?: Array<{ name: string; weight: number; isin?: string }>
  diversificationScore?: number
  concentrationDetail?: string
}

export type PortfolioDiversificationGap = {
  type: 'GEOGRAPHIC' | 'SECTOR' | 'CURRENCY' | 'CORRELATION'
  description: string
  severity: 'HIGH' | 'MEDIUM' | 'LOW'
  fixedBy: string[]
}

export type PortfolioConcentration = {
  type: string
  current: number
  recommended: number
  description: string
}

export type PortfolioDiversification = {
  overallScore: number
  geographicScore: number
  sectorScore: number
  currencyScore: number
  assetClassScore: number
  gaps: PortfolioDiversificationGap[]
  concentrations: PortfolioConcentration[]
}

/** Extended composition profiles (ERSTE + flagship ETFs) — merged at build time. */
const V2_COMPOSITION: Record<string, CompositionData & { concentrationDetail: string }> = {
  CZ0008472248: {
    geographyBreakdown: { USA: 55, EU: 25, EM: 15, Other: 5 },
    sectorBreakdown: {
      Technology: 28,
      Financials: 18,
      Healthcare: 12,
      Consumer: 14,
      Energy: 8,
      Industrial: 12,
      Other: 8
    },
    topHoldings: [
      { name: 'Apple', weight: 5.2 },
      { name: 'Microsoft', weight: 4.8 },
      { name: 'Amazon', weight: 3.1 },
      { name: 'Meta', weight: 2.4 },
      { name: 'Alphabet', weight: 2.2 }
    ],
    diversificationScore: 62,
    concentrationDetail: 'Global equity mix. Top holdings spread across US mega-caps.'
  },
  CZ0008472271: {
    geographyBreakdown: { CZ: 85, SK: 10, Other: 5 },
    sectorBreakdown: { 'Money Market': 70, 'Short Bond': 30 },
    diversificationScore: 45,
    concentrationDetail: 'Czech money-market style fund. Low internal diversification by design.'
  },
  CZ0008476009: {
    geographyBreakdown: { CZ: 40, SK: 20, AT: 15, EU: 25 },
    sectorBreakdown: { Government: 45, Corporate: 35, Financial: 20 },
    diversificationScore: 71,
    concentrationDetail: 'Regional bond fund with government and corporate mix.'
  },
  CZ0008476058: {
    geographyBreakdown: { CZ: 50, EU: 35, Other: 15 },
    sectorBreakdown: { Financial: 35, Industrial: 25, Consumer: 20, Technology: 10, Other: 10 },
    diversificationScore: 68,
    concentrationDetail: 'Corporate bond sleeve. Diversified across European issuers.'
  },
  IE00B3XXRP09: {
    geographyBreakdown: { USA: 100 },
    sectorBreakdown: {
      Technology: 31,
      Healthcare: 13,
      Financials: 12,
      ConsumerDisc: 11,
      Industrial: 9,
      CommServices: 9,
      ConsumerStaples: 6,
      Energy: 4,
      Materials: 3,
      Utilities: 2,
      RealEstate: 2
    },
    topHoldings: [
      { name: 'Apple', weight: 7.2 },
      { name: 'Microsoft', weight: 6.8 },
      { name: 'Nvidia', weight: 6.1 },
      { name: 'Amazon', weight: 3.8 },
      { name: 'Meta', weight: 2.6 },
      { name: 'Alphabet A', weight: 2.1 },
      { name: 'Alphabet C', weight: 1.8 },
      { name: 'Berkshire', weight: 1.7 },
      { name: 'Broadcom', weight: 1.6 },
      { name: 'Tesla', weight: 1.5 }
    ],
    diversificationScore: 52,
    concentrationDetail:
      '500 US companies. Top 10 = 35%. Tech sector = 31%. Pure USD exposure.'
  },
  IE00B3F81H35: {
    geographyBreakdown: { EU: 65, UK: 15, USA: 15, Other: 5 },
    sectorBreakdown: { Financial: 40, Industrial: 25, Utilities: 15, Consumer: 12, Other: 8 },
    diversificationScore: 74,
    concentrationDetail: 'EUR-denominated corporate bonds. Good diversification across European issuers.'
  }
}

function scoreInternalDiversification(
  sector?: Record<string, number>,
  geo?: Record<string, number>,
  top?: Array<{ weight: number }>
): number {
  let score = 50
  const sectors = sector ? Object.values(sector) : []
  if (sectors.length) {
    const maxS = Math.max(...sectors)
    if (maxS > 35) score -= 25
    else if (maxS > 25) score -= 12
    else if (maxS <= 20 && sectors.length >= 5) score += 20
  }
  const geos = geo ? Object.values(geo) : []
  if (geos.length) {
    const maxG = Math.max(...geos)
    if (maxG >= 95) score -= 20
    else if (maxG >= 70) score -= 10
    else if (geos.length >= 3 && maxG <= 50) score += 15
  }
  if (top?.length) {
    const top10 = top.slice(0, 10).reduce((s, h) => s + h.weight, 0)
    if (top10 > 45) score -= 15
    else if (top10 < 30) score += 10
  }
  return Math.max(0, Math.min(100, Math.round(score)))
}

function pearson(a: number[], b: number[]): number | null {
  const n = Math.min(a.length, b.length)
  if (n < 20) return null
  const xs = a.slice(-n)
  const bs = b.slice(-n)
  const meanA = xs.reduce((s, v) => s + v, 0) / n
  const meanB = bs.reduce((s, v) => s + v, 0) / n
  let nume = 0
  let denA = 0
  let denB = 0
  for (let i = 0; i < n; i++) {
    const da = xs[i]! - meanA
    const db = bs[i]! - meanB
    nume += da * db
    denA += da * da
    denB += db * db
  }
  const den = Math.sqrt(denA * denB)
  if (den <= 0) return null
  return Math.max(-1, Math.min(1, nume / den))
}

function fallbackCorrelation(catA: string, catB: string, geoA: string, geoB: string): number {
  const eq = (c: string) => c === 'EQUITY' || c === 'MIXED'
  const bd = (c: string) => c === 'BONDS'
  const ca = (c: string) => c === 'CASH'
  if (eq(catA) && eq(catB)) {
    return geoA === geoB || (geoA === 'US' && geoB === 'US') ? 0.75 : 0.5
  }
  if ((eq(catA) && bd(catB)) || (bd(catA) && eq(catB))) return -0.1
  if ((eq(catA) && ca(catB)) || (ca(catA) && eq(catB))) return 0.05
  if (bd(catA) && bd(catB)) return 0.6
  return 0.35
}

async function priceReturnsAligned(
  isinA: string,
  isinB: string,
  days = 90
): Promise<{ a: number[]; b: number[]; overlap: number }> {
  const prisma = await getPrisma()
  const since = new Date(Date.now() - days * 86400000)
  const [rowsA, rowsB] = await Promise.all([
    prisma.priceHistory.findMany({
      where: { isin: isinA, date: { gte: since } },
      orderBy: { date: 'asc' },
      select: { date: true, price: true }
    }),
    prisma.priceHistory.findMany({
      where: { isin: isinB, date: { gte: since } },
      orderBy: { date: 'asc' },
      select: { date: true, price: true }
    })
  ])
  const mapB = new Map(rowsB.map((r) => [r.date.toISOString().slice(0, 10), num(r.price)]))
  const pricesA: number[] = []
  const pricesB: number[] = []
  for (const r of rowsA) {
    const key = r.date.toISOString().slice(0, 10)
    const pb = mapB.get(key)
    if (pb == null || pb <= 0) continue
    const pa = num(r.price)
    if (pa <= 0) continue
    pricesA.push(pa)
    pricesB.push(pb)
  }
  const retsA: number[] = []
  const retsB: number[] = []
  for (let i = 1; i < pricesA.length; i++) {
    const p0a = pricesA[i - 1]!
    const p0b = pricesB[i - 1]!
    if (p0a > 0 && p0b > 0) {
      retsA.push(pricesA[i]! / p0a - 1)
      retsB.push(pricesB[i]! / p0b - 1)
    }
  }
  return { a: retsA, b: retsB, overlap: retsA.length }
}

async function navReturns(isin: string, days = 35): Promise<number[]> {
  const prisma = await getPrisma()
  const since = new Date(Date.now() - days * 86400000)
  const priceRows = await prisma.priceHistory.findMany({
    where: { isin, date: { gte: since } },
    orderBy: { date: 'asc' },
    select: { price: true }
  })
  if (priceRows.length >= 10) {
    const rets: number[] = []
    for (let i = 1; i < priceRows.length; i++) {
      const p = num(priceRows[i - 1]!.price)
      const c = num(priceRows[i]!.price)
      if (p > 0) rets.push((c - p) / p)
    }
    return rets
  }
  const rows = await prisma.navHistory.findMany({
    where: { isin, date: { gte: since } },
    orderBy: { date: 'asc' },
    select: { nav: true }
  })
  const rets: number[] = []
  for (let i = 1; i < rows.length; i++) {
    const p = num(rows[i - 1]!.nav)
    const c = num(rows[i]!.nav)
    if (p > 0) rets.push((c - p) / p)
  }
  return rets
}

/** Fetch composition for a fund (knowledge base + library; Yahoo optional when ticker exists). */
export async function enrichFundWithComposition(isin: string): Promise<CompositionData> {
  const normalized = isin.trim().toUpperCase()
  const prisma = await getPrisma()
  const [library, holding] = await Promise.all([
    prisma.instrumentLibrary.findUnique({ where: { isin: normalized } }),
    prisma.holding.findFirst({ where: { isin: normalized, status: 'ACTIVE' } })
  ])

  const out: CompositionData = {}
  const kb = V2_COMPOSITION[normalized] ?? KNOWN_FUNDS[normalized]
  if (kb) {
    if ('sectorBreakdown' in kb && kb.sectorBreakdown) out.sectorBreakdown = { ...kb.sectorBreakdown }
    if ('geographyBreakdown' in kb && kb.geographyBreakdown) {
      out.geographyBreakdown = { ...kb.geographyBreakdown }
    }
    if ('topHoldings' in kb && kb.topHoldings) {
      out.topHoldings = kb.topHoldings.map((h) => ({ ...h }))
    }
    if ('concentrationDetail' in kb && kb.concentrationDetail) {
      out.concentrationDetail = kb.concentrationDetail
    }
    if ('diversificationScore' in kb && kb.diversificationScore != null) {
      out.diversificationScore = kb.diversificationScore
    }
  }

  const ticker =
    holding?.navSourceType === 'YAHOO' && holding.navSourceId
      ? holding.navSourceId
      : library?.ticker ?? null
  if (ticker && !out.sectorBreakdown) {
    try {
      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=topHoldings%2CfundProfile`
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (PIE-V7)' },
        signal: AbortSignal.timeout(10_000)
      })
      if (res.ok) {
        const j = (await res.json()) as {
          quoteSummary?: {
            result?: Array<{
              topHoldings?: { holdings?: Array<{ holdingName?: string; holdingPercent?: { raw?: number } }> }
            }>
          }
        }
        const holdings = j.quoteSummary?.result?.[0]?.topHoldings?.holdings ?? []
        if (holdings.length > 0) {
          out.topHoldings = holdings.slice(0, 10).map((h) => ({
            name: String(h.holdingName ?? 'Holding'),
            weight: Math.round((h.holdingPercent?.raw ?? 0) * 1000) / 10
          }))
        }
      }
    } catch {
      /* optional Yahoo holdings */
    }
  }

  if (out.diversificationScore == null) {
    out.diversificationScore = scoreInternalDiversification(
      out.sectorBreakdown,
      out.geographyBreakdown,
      out.topHoldings
    )
  }
  if (!out.concentrationDetail) {
    const topPct = out.topHoldings?.slice(0, 10).reduce((s, h) => s + h.weight, 0) ?? 0
    const maxSec = out.sectorBreakdown
      ? Math.max(...Object.values(out.sectorBreakdown))
      : 0
    out.concentrationDetail = toAscii(
      `Top 10 holdings ~${topPct.toFixed(0)}% of fund. Largest sector ${maxSec.toFixed(0)}%.`
    )
  }
  return out
}

function cardMeta(card: FundIntelligenceCard | null, isin: string) {
  return {
    category: (card?.assetClass ?? 'MIXED').toUpperCase(),
    geo: (card?.geographyPrimary ?? 'GLOBAL').toUpperCase()
  }
}

export type CorrelationCell = { corr: number; source: 'COMPUTED' | 'ESTIMATED' }

/** Pearson correlations for pairs; updates each card's correlationMap in DB. */
export async function computeCorrelationMatrix(
  isins: string[]
): Promise<Record<string, Record<string, CorrelationCell | number>>> {
  const prisma = await getPrisma()
  const unique = [...new Set(isins.map((i) => i.trim().toUpperCase()).filter(Boolean))]
  const cards = await prisma.fundIntelligenceCard.findMany({
    where: { isin: { in: unique } }
  })
  const cardByIsin = new Map(cards.map((c) => [c.isin, c]))

  const matrix: Record<string, Record<string, CorrelationCell | number>> = {}
  for (const a of unique) {
    matrix[a] = { [a]: { corr: 1, source: 'COMPUTED' } }
    const metaA = cardMeta(cardByIsin.get(a) ?? null, a)
    for (const b of unique) {
      if (a === b) continue
      const metaB = cardMeta(cardByIsin.get(b) ?? null, b)
      const aligned = await priceReturnsAligned(a, b, 90)
      let corr = aligned.overlap >= 60 ? pearson(aligned.a, aligned.b) : null
      let source: 'COMPUTED' | 'ESTIMATED' = 'COMPUTED'
      if (corr == null) {
        corr = fallbackCorrelation(metaA.category, metaB.category, metaA.geo, metaB.geo)
        source = 'ESTIMATED'
      }
      matrix[a]![b] = { corr: Math.round((corr ?? 0) * 100) / 100, source }
    }
  }

  const existing = await prisma.fundIntelligenceCard.findMany({
    where: { isin: { in: unique } },
    select: { isin: true }
  })
  const existingSet = new Set(existing.map((c) => c.isin))
  for (const isin of unique) {
    const map = matrix[isin]
    if (!map || !existingSet.has(isin)) continue
    try {
      await prisma.fundIntelligenceCard.update({
        where: { isin },
        data: { correlationMap: map as Prisma.InputJsonValue }
      })
    } catch {
      /* correlationMap field requires prisma generate after migration */
    }
  }
  return matrix
}

function normalizeGeoWeights(
  holdings: Array<{ value: number; geo: Record<string, number> }>
): Record<string, number> {
  const total = holdings.reduce((s, h) => s + h.value, 0) || 1
  const out: Record<string, number> = {}
  for (const h of holdings) {
    const w = h.value / total
    for (const [k, pct] of Object.entries(h.geo)) {
      out[k] = (out[k] ?? 0) + w * (pct / 100)
    }
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0) || 1
  for (const k of Object.keys(out)) out[k] = Math.round((out[k]! / sum) * 1000) / 10
  return out
}

function normalizeSectorWeights(
  holdings: Array<{ value: number; sector: Record<string, number> }>
): Record<string, number> {
  const total = holdings.reduce((s, h) => s + h.value, 0) || 1
  const out: Record<string, number> = {}
  for (const h of holdings) {
    const w = h.value / total
    for (const [k, pct] of Object.entries(h.sector)) {
      out[k] = (out[k] ?? 0) + w * (pct / 100)
    }
  }
  const sum = Object.values(out).reduce((a, b) => a + b, 0) || 1
  for (const k of Object.keys(out)) out[k] = Math.round((out[k]! / sum) * 1000) / 10
  return out
}

function geoScore(geoPct: Record<string, number>): number {
  const vals = Object.values(geoPct)
  if (!vals.length) return 40
  const max = Math.max(...vals)
  const n = Object.keys(geoPct).length
  if (max >= 95) return 20
  if (n >= 4 && max <= 40) return 100
  if (n >= 3 && max <= 50) return 80
  if (n >= 2) return 50
  return 30
}

function sectorScore(sectorPct: Record<string, number>): number {
  const vals = Object.values(sectorPct)
  if (!vals.length) return 50
  const max = Math.max(...vals)
  let score = 80
  if (max > 35) score -= 30
  else if (max > 25) score -= 15
  if (max <= 20 && Object.keys(sectorPct).length >= 5) score = 80
  return Math.max(0, Math.min(100, score))
}

function currencyScore(currencies: Record<string, number>): number {
  const n = Object.keys(currencies).filter((k) => currencies[k]! > 2).length
  if (n >= 3) return 85
  if (n === 2) return 60
  if (n === 1) return 30
  return 40
}

function assetClassScore(classes: Record<string, number>): number {
  const eq = classes.EQUITY ?? 0
  const bd = classes.BONDS ?? 0
  const ca = classes.CASH ?? 0
  if (eq >= 95) return 40
  if (eq >= 60 && bd >= 20 && ca >= 5) return 100
  if (eq >= 50 && bd >= 25) return 80
  if (bd >= 70 && eq < 30) return 55
  return 50
}

function toAscii(s: string): string {
  return String(s).replace(/[^\x00-\x7F]/g, '')
}

/** Portfolio-level diversification from holdings + intelligence cards. */
export async function computePortfolioDiversification(
  holdings?: Holding[]
): Promise<PortfolioDiversification> {
  const prisma = await getPrisma()
  const active =
    holdings ??
    (await prisma.holding.findMany({ where: { status: 'ACTIVE' } }))
  const isins = active.map((h) => h.isin)
  const cards = await prisma.fundIntelligenceCard.findMany({
    where: { isin: { in: isins } }
  })
  const cardMap = new Map(cards.map((c) => [c.isin, c]))

  const geoHold: Array<{ value: number; geo: Record<string, number> }> = []
  const secHold: Array<{ value: number; sector: Record<string, number> }> = []
  const currencies: Record<string, number> = {}
  const classes: Record<string, number> = {}
  let total = 0

  for (const h of active) {
    const v = num(h.currentValueCzk)
    if (v <= 0) continue
    total += v
    const card = cardMap.get(h.isin)
    const geo =
      (card?.geographyBreakdown as Record<string, number> | null) ??
      (KNOWN_FUNDS[h.isin]?.geographyBreakdown ?? { Other: 100 })
    const sec =
      (card?.sectorBreakdown as Record<string, number> | null) ??
      (KNOWN_FUNDS[h.isin]?.sectorBreakdown ?? { Other: 100 })
    geoHold.push({ value: v, geo })
    secHold.push({ value: v, sector: sec })
    const ccy = (card?.currencyExposure ?? h.currency ?? 'CZK').toUpperCase()
    currencies[ccy] = (currencies[ccy] ?? 0) + v
    const cls = (card?.assetClass ?? h.category ?? 'MIXED').toUpperCase()
    classes[cls] = (classes[cls] ?? 0) + v
  }

  const geoPct = normalizeGeoWeights(geoHold)
  const secPct = normalizeSectorWeights(secHold)
  const ccyPct: Record<string, number> = {}
  for (const [k, v] of Object.entries(currencies)) {
    ccyPct[k] = total > 0 ? Math.round((v / total) * 1000) / 10 : 0
  }
  const clsPct: Record<string, number> = {}
  for (const [k, v] of Object.entries(classes)) {
    clsPct[k] = total > 0 ? Math.round((v / total) * 1000) / 10 : 0
  }

  const geographicScore = geoScore(geoPct)
  const sectorSc = sectorScore(secPct)
  const currencySc = currencyScore(ccyPct)
  const assetClassSc = assetClassScore(clsPct)
  const overallScore = Math.round(
    geographicScore * 0.3 + sectorSc * 0.3 + currencySc * 0.2 + assetClassSc * 0.2
  )

  const gaps: PortfolioDiversificationGap[] = []
  const lib = await prisma.instrumentLibrary.findMany()

  const maxGeo = Math.max(...Object.values(geoPct), 0)
  if (geographicScore < 50) {
    gaps.push({
      type: 'GEOGRAPHIC',
      description: toAscii(`Portfolio is ${maxGeo.toFixed(0)}% concentrated in one region.`),
      severity: geographicScore < 35 ? 'HIGH' : 'MEDIUM',
      fixedBy: lib
        .filter((i) => i.category === 'EQUITY' && i.domicile && i.domicile !== 'US')
        .slice(0, 3)
        .map((i) => i.isin)
    })
  }

  const maxSec = Math.max(...Object.values(secPct), 0)
  if (maxSec > 25) {
    gaps.push({
      type: 'SECTOR',
      description: toAscii(`Technology or dominant sector at ${maxSec.toFixed(0)}% of portfolio.`),
      severity: maxSec > 35 ? 'HIGH' : 'MEDIUM',
      fixedBy: lib
        .filter((i) => i.category === 'BONDS' || i.name.toLowerCase().includes('bond'))
        .slice(0, 3)
        .map((i) => i.isin)
    })
  }

  if (currencySc < 50) {
    gaps.push({
      type: 'CURRENCY',
      description: toAscii('Limited currency diversification in portfolio.'),
      severity: 'MEDIUM',
      fixedBy: lib.filter((i) => i.currency === 'EUR').slice(0, 3).map((i) => i.isin)
    })
  }

  const concentrations: PortfolioConcentration[] = []
  if (maxSec > 25) {
    concentrations.push({
      type: 'Sector',
      current: maxSec,
      recommended: 20,
      description: toAscii('Reduce single-sector concentration below 25%.')
    })
  }
  if (maxGeo > 70) {
    concentrations.push({
      type: 'Geography',
      current: maxGeo,
      recommended: 50,
      description: toAscii('Add non-dominant region exposure.')
    })
  }

  return {
    overallScore,
    geographicScore,
    sectorScore: sectorSc,
    currencyScore: currencySc,
    assetClassScore: assetClassSc,
    gaps,
    concentrations
  }
}

import type { Holding, InstrumentLibrary } from '@prisma/client'
import { getPrisma } from './prisma'
import { num } from './money'
import { scoreInstrument } from './instrumentLibrary'
import { netCashInvestedCzkFromCashflows } from './portfolio'
import { resolveFundWithConviction } from '../intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../intelligence/funds/fundIntelligence'
import { toAscii } from './allocationPlanner'

function navReturnFromHistorical(
  rows: Array<{ date: Date; nav: unknown }>,
  from: Date,
  to: Date
): number | null {
  if (rows.length < 2) return null
  const sorted = [...rows].sort((a, b) => a.date.getTime() - b.date.getTime())
  let startNav: number | null = null
  for (const r of sorted) {
    if (r.date.getTime() >= from.getTime()) {
      startNav = num(r.nav as never)
      break
    }
  }
  if (startNav == null || !(startNav > 0)) {
    startNav = num(sorted[0]!.nav as never)
  }
  let endNav: number | null = null
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i]!.date.getTime() <= to.getTime()) {
      endNav = num(sorted[i]!.nav as never)
      break
    }
  }
  if (endNav == null || !(endNav > 0) || !(startNav > 0)) return null
  return endNav / startNav - 1
}

async function navReturnFromPriceHistory(isin: string, from: Date, to: Date): Promise<number | null> {
  const prisma = await getPrisma()
  const rows = await prisma.priceHistory.findMany({
    where: { isin, date: { gte: from, lte: to } },
    orderBy: { date: 'asc' }
  })
  if (rows.length < 2) return null
  const s = num(rows[0]!.price)
  const e = num(rows[rows.length - 1]!.price)
  if (!(s > 0) || !(e > 0)) return null
  return e / s - 1
}

function pickTopGeorgeInCategory(holding: Holding, library: InstrumentLibrary[]): InstrumentLibrary | null {
  const cat = (holding.category || '').toUpperCase()
  const alts = library
    .filter(
      (l) =>
        (l.category || '').toUpperCase() === cat &&
        l.availableInGeorge &&
        l.isin !== holding.isin
    )
    .map((i) => ({ i, s: i.score != null ? num(i.score) : scoreInstrument(i) }))
    .sort((a, b) => b.s - a.s)
  return alts[0]?.i ?? null
}

export type PersonalBacktestRow = {
  holdingIsin: string
  holdingName: string
  purchaseStartDate: string
  amountInvestedCzk: number
  actualReturnPct: number | null
  altIsin: string | null
  altName: string | null
  altReturnPct: number | null
  missedGainCzk: number | null
  convictionHolding: number | null
  convictionAlt: number | null
  pieNote: string | null
}

/** DB-only: HistoricalNavSummary + PriceHistory + cashflows (no live Yahoo in this path). */
export async function computePersonalBacktestRows(): Promise<PersonalBacktestRow[]> {
  const prisma = await getPrisma()
  const [holdings, library] = await Promise.all([
    prisma.holding.findMany({
      where: { status: 'ACTIVE' },
      include: { cashflows: true }
    }),
    prisma.instrumentLibrary.findMany()
  ])
  const to = new Date()
  const czHoldings = holdings.filter((h) => (h.country || 'CZ').toUpperCase() === 'CZ')
  const out: PersonalBacktestRow[] = []

  for (const h of holdings) {
    const cost = netCashInvestedCzkFromCashflows(h.cashflows)
    const cur = num(h.currentValueCzk)
    const actualReturnPct = cost > 0 ? ((cur - cost) / cost) * 100 : null
    const from = new Date(h.purchaseStartDate)
    const alt = pickTopGeorgeInCategory(h, library)

    let altReturn: number | null = null
    let note: string | null = null

    if (alt) {
      const hist = await prisma.historicalNavSummary.findMany({
        where: { isin: alt.isin, date: { gte: from, lte: to } },
        orderBy: { date: 'asc' }
      })
      altReturn = navReturnFromHistorical(hist, from, to)
      if (altReturn == null) {
        altReturn = await navReturnFromPriceHistory(alt.isin, from, to)
      }
      if (altReturn == null) note = 'Insufficient DB history for alternative in this window.'
    } else {
      note = 'No George-listed alternative in same category.'
    }

    const actualFrac = actualReturnPct != null ? actualReturnPct / 100 : null
    const altFrac = altReturn
    let missed: number | null = null
    if (cost > 0 && actualFrac != null && altFrac != null && Number.isFinite(actualFrac) && Number.isFinite(altFrac)) {
      missed = cost * (altFrac - actualFrac)
    }

    let ch: number | null = null
    let ca: number | null = null
    try {
      const inst = library.find((l) => l.isin === h.isin)
      if (inst) {
        const r = await resolveFundWithConviction(
          h.isin,
          library,
          czHoldings,
          getFundIntelligenceCard,
          { jobTransitionActive: false }
        ).catch(() => null)
        ch = r?.conviction.conviction ?? null
      }
      if (alt) {
        const rA = await resolveFundWithConviction(
          alt.isin,
          library,
          czHoldings,
          getFundIntelligenceCard,
          { jobTransitionActive: false }
        ).catch(() => null)
        ca = rA?.conviction.conviction ?? null
      }
    } catch {
      /* */
    }

    let pieNote: string | null = null
    if (alt && ca != null && ch != null && ca > ch) {
      pieNote = toAscii('Consider directing future contributions toward the higher-conviction alternative if it fits your plan.')
    }

    out.push({
      holdingIsin: h.isin,
      holdingName: h.name,
      purchaseStartDate: from.toISOString().slice(0, 10),
      amountInvestedCzk: Math.round(cost),
      actualReturnPct: actualReturnPct != null ? Math.round(actualReturnPct * 100) / 100 : null,
      altIsin: alt?.isin ?? null,
      altName: alt?.name ?? null,
      altReturnPct: altReturn != null ? Math.round(altReturn * 10000) / 100 : null,
      missedGainCzk: missed != null ? Math.round(missed) : null,
      convictionHolding: ch,
      convictionAlt: ca,
      pieNote: note || pieNote
    })
  }

  return out
}

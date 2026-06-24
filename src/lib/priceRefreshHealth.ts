import type { InstrumentLibrary } from '@prisma/client'
import { toAscii } from './allocationPlanner'
import { computeFundConviction } from '../intelligence/funds/fundConviction'
import { getFundIntelligenceCard } from '../intelligence/funds/fundIntelligence'
import { getPrisma } from './prisma'

export const SP500_ISIN = 'IE00B3XXRP09'

export type PriceRefreshHealthLevel = 'HEALTHY' | 'DEGRADED' | 'CRITICAL'

export type PriceRefreshStatusSnapshot = {
  lastRun: string
  totalInstruments: number
  successCount: number
  failedIsins: string[]
  staleIsins: string[]
  status: PriceRefreshHealthLevel
}

export type SystemHealthSummary = {
  priceRefreshStatus: PriceRefreshHealthLevel
  staleCount: number
  lastRefresh: string | null
  message: string
}

const SEVEN_D_MS = 7 * 86400000
const FOURTEEN_D_MS = 14 * 86400000

function isStale(lastPriceDate: Date | null | undefined, thresholdMs: number): boolean {
  if (!lastPriceDate) return true
  return Date.now() - new Date(lastPriceDate).getTime() > thresholdMs
}

type PriceRefreshInstrument = Pick<InstrumentLibrary, 'isin' | 'lastPriceDate'> & {
  canRecommend?: boolean
}

function isRecommendable(
  inst: PriceRefreshInstrument,
  recommendableIsins?: Set<string>
): boolean {
  if (recommendableIsins != null) {
    return recommendableIsins.has(inst.isin.trim().toUpperCase())
  }
  return inst.canRecommend === true
}

export function computePriceRefreshSnapshot(
  instruments: PriceRefreshInstrument[],
  failedIsins: string[],
  lastRun: Date = new Date(),
  recommendableIsins?: Set<string>
): PriceRefreshStatusSnapshot {
  const failedSet = new Set(failedIsins.map((i) => i.trim().toUpperCase()))
  const staleIsins: string[] = []

  for (const inst of instruments) {
    const isin = inst.isin.trim().toUpperCase()
    if (failedSet.has(isin)) continue
    if (!isRecommendable(inst, recommendableIsins)) continue
    if (isStale(inst.lastPriceDate, SEVEN_D_MS)) staleIsins.push(isin)
  }

  const staleOver14 = instruments
    .filter(
      (i) => isRecommendable(i, recommendableIsins) && isStale(i.lastPriceDate, FOURTEEN_D_MS)
    )
    .map((i) => i.isin.trim().toUpperCase())
  const uniqueFailed = [...failedSet].filter((isin) =>
    recommendableIsins != null ? recommendableIsins.has(isin) : true
  )
  const uniqueStale7 = [...new Set(staleIsins)]

  let status: PriceRefreshHealthLevel = 'HEALTHY'
  if (
    uniqueFailed.length > 3 ||
    staleOver14.length > 0 ||
    uniqueFailed.includes(SP500_ISIN) ||
    staleOver14.includes(SP500_ISIN)
  ) {
    status = 'CRITICAL'
  } else if (uniqueFailed.length >= 1 || uniqueStale7.length >= 1) {
    status = 'DEGRADED'
  }

  const recommendableCount =
    recommendableIsins?.size ??
    instruments.filter((i) => isRecommendable(i, recommendableIsins)).length
  const successCount = Math.max(0, recommendableCount - uniqueFailed.length - uniqueStale7.length)

  return {
    lastRun: lastRun.toISOString(),
    totalInstruments: instruments.length,
    successCount,
    failedIsins: uniqueFailed,
    staleIsins: uniqueStale7,
    status
  }
}

export function systemHealthFromSnapshot(snap: PriceRefreshStatusSnapshot): SystemHealthSummary {
  const staleCount = snap.staleIsins.length
  let message = toAscii('Library prices are up to date.')
  if (snap.status === 'DEGRADED') {
    const n = Math.max(snap.failedIsins.length, staleCount)
    message = toAscii(
      `Price data: ${n} fund(s) have stale prices (>7 days). George unit estimates may be slightly off. Prices refresh automatically Mon-Fri 18:00.`
    )
  } else if (snap.status === 'CRITICAL') {
    const sp500Bad =
      snap.failedIsins.includes(SP500_ISIN) || snap.staleIsins.includes(SP500_ISIN)
    message = sp500Bad
      ? toAscii(
          'Price data critical: Vanguard S&P500 price is stale. Do NOT rely on unit estimates today. Check live price in George before ordering.'
        )
      : toAscii(
          `Price data critical: ${snap.failedIsins.length} failed, ${staleCount} stale (>14 days). Verify live prices in George before ordering.`
        )
  }
  return {
    priceRefreshStatus: snap.status,
    staleCount,
    lastRefresh: snap.lastRun,
    message
  }
}

export async function persistPriceRefreshSnapshot(
  snap: PriceRefreshStatusSnapshot
): Promise<void> {
  const prisma = await getPrisma()
  try {
    await prisma.appSettings.update({
      where: { id: 'default' },
      data: { priceRefreshStatus: snap as object }
    })
  } catch {
    await prisma.appSettings.create({
      data: { id: 'default', priceRefreshStatus: snap as object }
    })
  }
}

export async function loadPriceRefreshSnapshot(): Promise<PriceRefreshStatusSnapshot | null> {
  const prisma = await getPrisma()
  const row = await prisma.appSettings.findUnique({
    where: { id: 'default' },
    select: { priceRefreshStatus: true }
  })
  const raw = row?.priceRefreshStatus
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as PriceRefreshStatusSnapshot
}

export async function loadRecommendableIsins(): Promise<Set<string>> {
  const prisma = await getPrisma()
  const [instruments, holdings] = await Promise.all([
    prisma.instrumentLibrary.findMany(),
    prisma.holding.findMany({ where: { status: { not: 'EXITED' } } })
  ])
  const out = new Set<string>()
  for (const inst of instruments) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (conv.canRecommend) out.add(inst.isin.trim().toUpperCase())
  }
  return out
}

export async function computeLivePriceRefreshHealth(): Promise<{
  snapshot: PriceRefreshStatusSnapshot
  systemHealth: SystemHealthSummary
}> {
  const prisma = await getPrisma()
  const [instruments, recommendableIsins] = await Promise.all([
    prisma.instrumentLibrary.findMany({
      select: { isin: true, lastPriceDate: true, lastRefreshStatus: true }
    }),
    loadRecommendableIsins()
  ])
  const failedIsins = instruments
    .filter((i) => {
      const isin = i.isin.trim().toUpperCase()
      return recommendableIsins.has(isin) && i.lastRefreshStatus === 'FAILED'
    })
    .map((i) => i.isin.trim().toUpperCase())
  const stored = await loadPriceRefreshSnapshot()
  const lastRun = stored?.lastRun ? new Date(stored.lastRun) : new Date()
  const snapshot = computePriceRefreshSnapshot(
    instruments,
    failedIsins,
    lastRun,
    recommendableIsins
  )
  return { snapshot, systemHealth: systemHealthFromSnapshot(snapshot) }
}

export async function recordInstrumentRefreshAttempt(
  inst: InstrumentLibrary,
  outcome: 'OK' | 'FAILED' | 'UNAVAILABLE'
): Promise<void> {
  const prisma = await getPrisma()
  const now = new Date()
  const prevFailures = inst.consecutiveFailures ?? 0
  const stale = isStale(inst.lastPriceDate, SEVEN_D_MS)
  let status = 'OK'
  if (outcome === 'FAILED') status = 'FAILED'
  else if (outcome === 'UNAVAILABLE') status = 'UNAVAILABLE'
  else if (stale) status = 'STALE'

  await prisma.instrumentLibrary.update({
    where: { id: inst.id },
    data: {
      lastRefreshAttempt: now,
      lastRefreshSuccess: outcome === 'OK' ? now : inst.lastRefreshSuccess,
      lastRefreshStatus: status,
      consecutiveFailures: outcome === 'OK' ? 0 : prevFailures + 1
    }
  })
}

export async function finalizePriceRefreshRun(result: {
  fetched: number
  failed: Array<{ isin: string }>
}): Promise<PriceRefreshStatusSnapshot> {
  const prisma = await getPrisma()
  const [instruments, recommendableIsins] = await Promise.all([
    prisma.instrumentLibrary.findMany({
      select: { isin: true, lastPriceDate: true }
    }),
    loadRecommendableIsins()
  ])
  const failedIsins = result.failed.map((f) => f.isin)
  const snapshot = computePriceRefreshSnapshot(
    instruments,
    failedIsins,
    new Date(),
    recommendableIsins
  )
  await persistPriceRefreshSnapshot(snapshot)
  return snapshot
}

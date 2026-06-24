import { toAscii } from './allocationPlanner'

export type RefreshStepStatus = 'SUCCESS' | 'FAILED' | 'SKIPPED'

export type RefreshStepResult = {
  name: string
  status: RefreshStepStatus
  durationMs: number
  detail?: string
  updated?: number
  failed?: number
}

export type MasterRefreshResponse = {
  steps: RefreshStepResult[]
  totalDurationMs: number
  completedAt: string
}

const STEP_MS = 30_000
const TOTAL_MS = 300_000

async function withTimeout<T>(label: string, ms: number, fn: () => Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
  })
  try {
    return await Promise.race([fn(), timeout])
  } finally {
    if (t) clearTimeout(t)
  }
}

export async function runMasterDataRefresh(): Promise<MasterRefreshResponse> {
  const t0 = Date.now()
  const steps: RefreshStepResult[] = []
  const budgetLeft = () => Math.max(0, TOTAL_MS - (Date.now() - t0))

  const runStep = async (
    name: string,
    fn: () => Promise<Partial<RefreshStepResult> & { status?: RefreshStepStatus }>
  ) => {
    const stepStart = Date.now()
    const timeCap = Math.min(STEP_MS, Math.max(1000, budgetLeft()))
    let status: RefreshStepStatus = 'SUCCESS'
    let extra: Partial<RefreshStepResult> = {}
    try {
      if (timeCap <= 0) {
        status = 'SKIPPED'
        extra = { detail: toAscii('Skipped: master refresh total budget exhausted') }
      } else {
        extra = await withTimeout(name, timeCap, fn)
        status = extra.status ?? 'SUCCESS'
      }
    } catch (e: unknown) {
      status = 'FAILED'
      extra = { detail: toAscii(e instanceof Error ? e.message : String(e)) }
    }
    steps.push({
      name: toAscii(name),
      status,
      durationMs: Date.now() - stepStart,
      ...extra
    })
  }

  await runStep('FX rates', async () => {
    const { fetchAllRates } = await import('./currency')
    await fetchAllRates()
    return {}
  })

  await runStep('Library prices', async () => {
    const { fetchAndStorePricesForLibrary } = await import('./libraryMetrics')
    const r = await fetchAndStorePricesForLibrary()
    return { updated: r.fetched, failed: r.failed.length }
  })

  await runStep('Czech NAV', async () => {
    const { refreshAllCzechNavs } = await import('./nav/refreshAll')
    const r = await refreshAllCzechNavs()
    return { updated: r.refreshed, failed: r.failed }
  })

  await runStep('India prices', async () => {
    const { ingestAmfiNavAll } = await import('./amfiIngest')
    const r = await ingestAmfiNavAll()
    if (!r.ok) {
      return {
        status: 'FAILED' as const,
        detail: toAscii(r.error || 'AMFI ingest failed'),
        updated: r.inserted
      }
    }
    return { updated: r.inserted }
  })

  await runStep('Library metrics', async () => {
    const { runLibraryMetricsWeekly } = await import('./libraryMetrics')
    const r = await runLibraryMetricsWeekly()
    return { updated: r.updated, failed: r.errors }
  })

  await runStep('Macro pulse', async () => {
    const { fetchAndStoreMacroPulse } = await import('../intelligence/macro/macroPulse')
    await fetchAndStoreMacroPulse()
    return {}
  })

  await runStep('Situation awareness', async () => {
    const { evaluateSituation } = await import('../intelligence/situation/situationEngine')
    const report = await evaluateSituation()
    return { updated: report.alerts.length }
  })

  return {
    steps,
    totalDurationMs: Date.now() - t0,
    completedAt: new Date().toISOString()
  }
}

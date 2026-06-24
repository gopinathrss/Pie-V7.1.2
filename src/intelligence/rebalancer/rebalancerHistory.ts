import { getPrisma, realPrisma } from '../../lib/prisma'

export type RebalanceHistoryEntry = {
  id: string
  executedAt: string
  actions: unknown[]
  note?: string
}

function parseHistory(raw: unknown): RebalanceHistoryEntry[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((x) => x && typeof x === 'object') as RebalanceHistoryEntry[]
}

export async function listRebalancerHistory(limit = 20): Promise<RebalanceHistoryEntry[]> {
  const row = await (await getPrisma()).appSettings.findUnique({ where: { id: 'default' } })
  const raw = (row as { rebalancerHistory?: unknown } | null)?.rebalancerHistory
  return parseHistory(raw)
    .sort((a, b) => new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime())
    .slice(0, limit)
}

export async function appendRebalancerHistory(
  actions: unknown[],
  note?: string
): Promise<RebalanceHistoryEntry> {
  const entry: RebalanceHistoryEntry = {
    id: `rb_${Date.now()}`,
    executedAt: new Date().toISOString(),
    actions,
    note
  }
  const existing = await listRebalancerHistory(100)
  const next = [entry, ...existing].slice(0, 50)
  await realPrisma.appSettings.update({
    where: { id: 'default' },
    data: { rebalancerHistory: next as object }
  })
  return entry
}

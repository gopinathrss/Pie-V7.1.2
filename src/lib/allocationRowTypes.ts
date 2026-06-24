export type AllocationRowType = 'BUY' | 'SELL' | 'HOLD' | 'RESERVE' | 'NOTE'

export interface AllocationRowBase {
  type: AllocationRowType
  amountCzk: number
  reason: string
  executionStatus: 'PENDING' | 'DONE' | 'SKIPPED'
  executedAt?: string
  executedAmountCzk?: number
  skipReason?: string
  rowKey?: string
  currency?: string
}

/** Trust-layer fields (PIE V7 M3) — optional on BUY rows after enrichment. */
export interface BuyRowTrustFields {
  aiRationale?: string
  confidenceScore?: number
  convictionScore?: number
  dataQualityScore?: number
  sharpeRatio?: number | null
  maxDrawdownPct?: number | null
  evidenceSummary?: string
  riskFlags?: string[]
  scenarioBull?: string
  scenarioBear?: string
  alternativeFund?: string | null
}

export interface BuyRow extends AllocationRowBase, BuyRowTrustFields {
  type: 'BUY'
  destination: string
  isin?: string
  goalId?: string
}

export interface SellRow extends AllocationRowBase {
  type: 'SELL'
  source: string
  isin: string
  sellSubtype: 'TAX_FREE_EXIT' | 'REBALANCE_DRIFT' | 'FD_MATURITY'
  taxImpactCzk: number
  currentValueCzk: number
  unitsToSell?: number
}

export interface HoldRow extends AllocationRowBase {
  type: 'HOLD'
  isin: string
  currentValueCzk: number
  holdReason:
    | 'AT_TARGET'
    | 'TAX_WINDOW_NEAR'
    | 'TAX_WINDOW_HOLD'
    | 'INSUFFICIENT_DATA'
    | 'TACTICAL_HOLD'
  daysToAction?: number
}

export interface ReserveRow extends AllocationRowBase {
  type: 'RESERVE'
  destination: string
  eventId?: string
}

/** Planner note when no fund in category passes conviction gate (not an executable BUY). */
export interface NoteRow extends AllocationRowBase, BuyRowTrustFields {
  type: 'NOTE'
  destination: string
  goalId?: string
}

export type AllocationRow = BuyRow | SellRow | HoldRow | ReserveRow | NoteRow

export type PlanAllocation = AllocationRow

export function ensureRowType(row: unknown): AllocationRow {
  if (!row || typeof row !== 'object') {
    return {
      type: 'BUY',
      destination: '',
      amountCzk: 0,
      reason: '',
      rowKey: 'r0',
      executionStatus: 'PENDING',
      currency: 'CZK'
    }
  }
  const o = row as Record<string, unknown>
  if (!o.type) {
    return {
      ...o,
      type: 'BUY',
      destination: String(o.destination ?? ''),
      amountCzk: Number(o.amountCzk ?? 0),
      reason: String(o.reason ?? ''),
      rowKey: String(o.rowKey ?? 'r0'),
      executionStatus: (o.executionStatus as BuyRow['executionStatus']) || 'PENDING',
      currency: String(o.currency ?? 'CZK'),
      isin: o.isin != null ? String(o.isin) : undefined
    } as BuyRow
  }
  return row as AllocationRow
}

export function isAdherenceRow(raw: unknown): boolean {
  const t = (raw as { type?: string })?.type
  if (t === 'HOLD' || t === 'NOTE') return false
  return true
}

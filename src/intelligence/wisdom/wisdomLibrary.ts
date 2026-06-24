import type { LifeGoal } from '@prisma/client'

export type WisdomCategory =
  | 'LEVERAGE'
  | 'TAX'
  | 'CURRENCY'
  | 'ALLOCATION'
  | 'TIMING'
  | 'COMPOUNDING'
  | 'PROTECTION'
  | 'INCOME'

export type WisdomUrgency = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'

export interface WisdomContext {
  totalPortfolioCzk: number
  equityPct: number
  bondsPct: number
  cashPct: number
  holdingsCount: number

  monthlyIncomeCzk: number
  monthlyExpensesCzk: number
  monthlyInvestableCzk: number

  liquidCzk: number
  /** All savings-type account balances in CZK. */
  totalSavingsCzk: number
  /** Savings above emergency fund target. */
  surplusSavingsCzk: number
  inrTotalCzk: number
  eurExposurePct: number
  usdExposurePct: number

  goals: LifeGoal[]
  emergencyFundPct: number
  emergencyFundTargetCzk: number
  emergencyFundCurrentCzk: number
  hasPropertyGoal: boolean
  hasCarGoal: boolean

  jobSearchActive: boolean
  expectedCurrencyShift: string | null
  monthsToTransition: number

  cnbRate: number | null
  ecbRate: number | null
  geopoliticalRisk: string
  czkEurTrend: string
  eurInrTrend: string
  sp500Trend30d: string
  czechCpi: number | null

  holdingsApproachingTaxFree: number
  holdingsAlreadyTaxFree: number
  taxFreeHoldingsValueCzk: number
  approachingTaxFreeNames: string[]

  /** False when `UserProfile.dateOfBirth` is missing — age-tagged strategies must not fire. */
  ageKnown: boolean
  ageYears: number
  riskProfile: string
  taxResidency: string

  /** Avg TER % across holdings with library match (0 if unknown). */
  avgTerPct: number
  maxTerPct: number
}

export interface WisdomInsight {
  strategyId: string
  strategyName: string
  headline: string
  detail: string
  action: string
  impact: string
  urgency: WisdomUrgency
  numbers: Record<string, number | string>
}

export interface WisdomStrategy {
  id: string
  name: string
  category: WisdomCategory
  shortDescription: string
  fullExplanation: string
  applicabilityCheck: (context: WisdomContext) => boolean
  generateInsight: (context: WisdomContext) => WisdomInsight | null
  urgency: WisdomUrgency
  learnMoreUrl?: string
}

export const URGENCY_ORDER: Record<WisdomUrgency, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3
}

/** Strip diacritics and WIN1252-unsafe punctuation for PostgreSQL on Windows. */
export function asciiFold(s: string): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00d7/g, 'x')
    .replace(/\u2248/g, '~')
    .replace(/\u00f7/g, '/')
    .replace(/ě/gi, 'e')
    .replace(/č/gi, 'c')
    .replace(/ř/gi, 'r')
    .replace(/š/gi, 's')
    .replace(/ž/gi, 'z')
    .replace(/ú/gi, 'u')
    .replace(/ů/gi, 'u')
    .replace(/ť/gi, 't')
    .replace(/ď/gi, 'd')
    .replace(/ň/gi, 'n')
    .replace(/á/gi, 'a')
    .replace(/í/gi, 'i')
    .replace(/é/gi, 'e')
    .replace(/ó/gi, 'o')
    .replace(/ä/gi, 'a')
    .replace(/ö/gi, 'o')
    .replace(/ü/gi, 'u')
}

/** Amount label safe for WIN1252 DB (en-US grouping, regular spaces, ASCII suffix). */
export function fmtCzk(n: number): string {
  const rounded = Math.round(Number(n) || 0)
  const grouped = rounded.toLocaleString('en-US').replace(/\u00a0/g, ' ')
  return `${grouped} Kč`
}

export function foldWisdomInsight(insight: WisdomInsight): WisdomInsight {
  const numbers: Record<string, number | string> = {}
  for (const [k, v] of Object.entries(insight.numbers)) {
    numbers[k] = typeof v === 'string' ? asciiFold(v) : v
  }
  return {
    ...insight,
    strategyName: asciiFold(insight.strategyName),
    headline: asciiFold(insight.headline),
    detail: asciiFold(insight.detail),
    action: asciiFold(insight.action),
    impact: asciiFold(insight.impact),
    numbers
  }
}

export function sortInsightsByUrgency(insights: WisdomInsight[]): WisdomInsight[] {
  return [...insights].sort((a, b) => URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency])
}

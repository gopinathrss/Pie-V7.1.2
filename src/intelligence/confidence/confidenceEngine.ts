import type { MacroPulse, UserProfile } from '@prisma/client'
import {
  calculateConfidence,
  calculateHealth,
  type FXRates,
  type HealthResult
} from '../../lib/calculations'
import { getMergedSettings } from '../../lib/appSettingsMerge'
import { num } from '../../lib/money'
import { realPrisma } from '../../lib/prisma'
import { getLatestMacroPulse, isMacroPulseStale } from '../macro/macroPulse'
const STALE_HOURS = 26

export interface PortfolioConfidenceReport {
  dataQualityScore: number
  macroAwareScore: number
  macroComponent: number
  healthScore: number
  healthGrade: 'A' | 'B' | 'C' | 'D' | 'F'
  reasons: string[]
  macroSnapshot: {
    geopoliticalRisk: string
    sp500Trend: string
    czkEurTrend: string
    cnbRate: number | null
  }
  generatedAt: Date
  isStale: boolean
}

export function healthGradeFromScore(s: number): 'A' | 'B' | 'C' | 'D' | 'F' {
  if (s >= 80) return 'A'
  if (s >= 65) return 'B'
  if (s >= 50) return 'C'
  if (s >= 40) return 'D'
  return 'F'
}

/**
 * Applies macro-environment adjustments on top of the base data-quality confidence score.
 */
export async function calculateMacroAwareConfidence(
  baseDataQuality: number,
  macroPulse: MacroPulse | null,
  macroStale?: boolean
): Promise<{
  score: number
  reasons: string[]
  macroComponent: number
}> {
  const reasons: string[] = []
  const startScore = baseDataQuality
  let score = baseDataQuality

  const stale =
    macroStale ??
    (!macroPulse ||
      (Date.now() - macroPulse.fetchedAt.getTime()) / 3_600_000 > STALE_HOURS)

  if (!macroPulse || stale) {
    score -= 10
    reasons.push('Macro data unavailable or stale (>26h)')
  }

  if (macroPulse) {
    const geo = String(macroPulse.geopoliticalRisk || 'UNKNOWN').toUpperCase()
    if (geo === 'HIGH') {
      score -= 15
      reasons.push('High geopolitical risk — market uncertainty elevated')
    } else if (geo === 'ELEVATED') {
      score -= 8
      reasons.push('Elevated geopolitical risk — moderate uncertainty')
    } else if (geo === 'LOW') {
      score += 3
      reasons.push('Low geopolitical risk — stable environment')
    } else if (geo === 'UNKNOWN') {
      score -= 5
      reasons.push('Geopolitical risk unknown')
    }

    const spTrend = String(macroPulse.sp500Trend30d || '').toLowerCase()
    if (spTrend === 'down') {
      score -= 5
      reasons.push('Equity markets in 30-day downtrend')
    } else if (spTrend === 'up') {
      score += 3
      reasons.push('Equity markets in 30-day uptrend')
    }

    const czkEur = String(macroPulse.czkEurTrend || '').toLowerCase()
    if (czkEur === 'weakening') {
      score -= 5
      reasons.push('CZK weakening vs EUR — Czech portfolio losing value in EUR terms')
    } else if (czkEur === 'strengthening') {
      score += 2
      reasons.push('CZK strengthening vs EUR')
    }

    const eurInr = String(macroPulse.eurInrTrend || '').toLowerCase()
    if (eurInr === 'weakening') {
      score -= 3
      reasons.push('INR weakening vs EUR — India holdings losing real value')
    }

    if (macroPulse.cnbRate != null && macroPulse.cnbRate > 4.5) {
      score -= 3
      reasons.push('High CNB rate environment — bond prices under pressure')
    }
    if (macroPulse.ecbRate != null && macroPulse.ecbRate > 3.5) {
      score -= 3
      reasons.push('High ECB rate — EUR bond prices under pressure')
    }

    if (macroPulse.czechCpi != null) {
      if (macroPulse.czechCpi > 5) {
        score -= 5
        reasons.push('High Czech inflation eroding real returns')
      } else if (macroPulse.czechCpi >= 3) {
        score -= 2
        reasons.push('Elevated Czech inflation (3–5%)')
      }
    }
  }

  score = Math.max(0, Math.min(100, Math.round(score)))
  const macroComponent = score - startScore
  return { score, reasons, macroComponent }
}

export type PortfolioConfidenceOptions = {
  accounts?: unknown[]
  indiaMutualFunds?: unknown[]
  fxRates?: FXRates | null
  targetEquityPct?: number
  targetBondsPct?: number
  targetCashPct?: number
  macroPulse?: MacroPulse | null
  macroStale?: boolean
  holdingsMissingDates?: number
  monthsOfHistory?: number
}

export async function getPortfolioConfidenceReport(
  holdings: unknown[],
  snapshots: unknown[],
  _profile: UserProfile | null,
  priceAgeHours: number,
  fxAgeHours: number,
  options?: PortfolioConfidenceOptions
): Promise<PortfolioConfidenceReport> {
  const merged = await getMergedSettings(realPrisma)
  const te = options?.targetEquityPct ?? num(merged.targetEquityPct)
  const tb = options?.targetBondsPct ?? num(merged.targetBondsPct)
  const tc = options?.targetCashPct ?? num(merged.targetCashPct)

  const holdingsMissingDates =
    options?.holdingsMissingDates ??
    (holdings as Array<{ purchaseStartDate?: Date | null }>).filter((h) => !h.purchaseStartDate).length
  const monthsOfHistory = options?.monthsOfHistory ?? (snapshots as unknown[]).length

  const dataQualityScore = calculateConfidence(
    priceAgeHours,
    fxAgeHours,
    holdingsMissingDates,
    monthsOfHistory
  )

  const macro = options?.macroPulse ?? (await getLatestMacroPulse())
  const macroStale = options?.macroStale ?? (await isMacroPulseStale())
  const macroResult = await calculateMacroAwareConfidence(dataQualityScore, macro, macroStale)

  const health: HealthResult = calculateHealth(
    holdings,
    options?.accounts ?? [],
    snapshots,
    fxAgeHours,
    {
      fxRates: options?.fxRates ?? null,
      indiaMutualFunds: options?.indiaMutualFunds ?? null,
      targetEquityPct: te,
      targetBondsPct: tb,
      targetCashPct: tc
    }
  )

  const reasons = [`Data quality base: ${dataQualityScore}/100`, ...macroResult.reasons]

  return {
    dataQualityScore,
    macroAwareScore: macroResult.score,
    macroComponent: macroResult.macroComponent,
    healthScore: health.score,
    healthGrade: healthGradeFromScore(health.score),
    reasons,
    macroSnapshot: {
      geopoliticalRisk: macro?.geopoliticalRisk ?? 'UNKNOWN',
      sp500Trend: macro?.sp500Trend30d ?? 'unknown',
      czkEurTrend: macro?.czkEurTrend ?? 'unknown',
      cnbRate: macro?.cnbRate ?? null
    },
    generatedAt: new Date(),
    isStale: macroStale
  }
}

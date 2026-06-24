import type { AllocationPlan, PrismaClient } from '@prisma/client'
import type { AllocationRow, BuyRow, SellRow } from '../../lib/allocationRowTypes'
import { getPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { loadAllLibrary } from '../../lib/instrumentLibrary'
import { buildFundAccuracyRows, updateFundScoresFromOutcomes } from '../../lib/libraryMetrics'
import { getLatestMacroPulse } from '../macro/macroPulse'
import { aiRouterAsk } from '../../lib/integrations/ai/router'
import { envAnthropicApiKey, envOpenaiApiKey } from '../../lib/integrations/env-fallback'
import {
  buildStrategyAccuracyRows,
  loadStrategyWeights,
  updateStrategyWeightsFromOutcomes
} from './strategyLearning'
const EVALUATION_AGE_MS = 30 * 24 * 60 * 60 * 1000
const LONG_TERM_RETURN_PCT = 10

export type RecommendationOutcomeV7Row = {
  id: string
  planId: string
  monthYear: string
  isin: string | null
  fundName: string
  action: string
  amountCzk: number
  aiRationale: string | null
  confidenceScore: number | null
  trustScore: number | null
  strategyId: string | null
  predictedReturn: number | null
  evaluatedAt: Date | null
  navAtRecommendation: number | null
  navAt30Days: number | null
  actualReturn30d: number | null
  benchmarkReturn30d: number | null
  outcomeScore: number | null
  outcomeLabel: string | null
  outcomeReason: string | null
  confidenceAccurate: boolean | null
  confidenceError: number | null
  macroCallCorrect: boolean | null
  macroNote: string | null
  createdAt: Date
  updatedAt: Date
}

export type LearningInsightRow = {
  id: string
  periodStart: Date
  periodEnd: Date
  totalRecommendations: number
  evaluatedCount: number
  excellentCount: number
  goodCount: number
  neutralCount: number
  poorCount: number
  badCount: number
  equityAccuracyPct: number | null
  bondAccuracyPct: number | null
  timingAccuracyPct: number | null
  avgConfidenceScore: number | null
  avgActualOutcome: number | null
  calibrationError: number | null
  macroCallAccuracyPct: number | null
  lessons: string[]
  generatedAt: Date
}

type LearningDb = Pick<
  PrismaClient,
  'holding' | 'macroPulse' | 'historicalNavSummary' | 'priceHistory' | 'instrumentLibrary'
> & {
  recommendationOutcomeV7: {
    findMany: (args: unknown) => Promise<RecommendationOutcomeV7Row[]>
    findFirst: (args: unknown) => Promise<RecommendationOutcomeV7Row | null>
    count: (args?: unknown) => Promise<number>
    create: (args: { data: Record<string, unknown> }) => Promise<RecommendationOutcomeV7Row>
    update: (args: { where: { id: string }; data: Record<string, unknown> }) => Promise<RecommendationOutcomeV7Row>
  }
  learningInsight: {
    findMany: (args: unknown) => Promise<LearningInsightRow[]>
    findFirst: (args: unknown) => Promise<LearningInsightRow | null>
    create: (args: { data: Record<string, unknown> }) => Promise<LearningInsightRow>
  }
  allocationPlan: {
    findFirst: (args: unknown) => Promise<{ generatedAt: Date } | null>
  }
}

async function learningDb(): Promise<LearningDb> {
  return (await getPrisma()) as unknown as LearningDb
}

function logLearning(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[LearningLoop] ${msg}`)
}

function logLearningWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[LearningLoop] ${msg}`)
}

function isBuyRow(row: AllocationRow): row is BuyRow {
  return row.type === 'BUY'
}

function isSellRow(row: AllocationRow): row is SellRow {
  return row.type === 'SELL'
}

async function priceAtDate(isin: string, onOrBefore: Date): Promise<number | null> {
  try {
    const prisma = await learningDb()
    const row = await prisma.priceHistory.findFirst({
      where: { isin, date: { lte: onOrBefore } },
      orderBy: { date: 'desc' }
    })
    if (row && num(row.price) > 0) return num(row.price)
  } catch {
    return null
  }
  return null
}

async function latestPriceForIsin(isin: string): Promise<number | null> {
  try {
    const prisma = await learningDb()
    const row = await prisma.priceHistory.findFirst({
      where: { isin },
      orderBy: { date: 'desc' }
    })
    if (row && num(row.price) > 0) return num(row.price)
  } catch {
    return null
  }
  return null
}

async function navForIsin(isin: string | null): Promise<number | null> {
  if (!isin) return null
  try {
    const latest = await latestPriceForIsin(isin)
    if (latest != null) return latest

    const prisma = await learningDb()
    const holding = await prisma.holding.findFirst({
      where: { isin, status: { not: 'EXITED' } }
    })
    if (holding && num(holding.nav) > 0) return num(holding.nav)

    const hist = await prisma.historicalNavSummary.findFirst({
      where: { isin, resolution: 'DAILY' },
      orderBy: { date: 'desc' }
    })
    if (hist) return num(hist.nav)
  } catch {
    return null
  }
  return null
}

function formatEvalNote(
  predicted: number | null,
  actual: number,
  action: string
): string {
  const predStr = predicted != null ? `${predicted.toFixed(1)}%` : 'n/a'
  const actStr = `${actual.toFixed(1)}%`
  if (predicted == null) {
    return `Actual ${actStr} since recommendation (${action}).`
  }
  const err = actual - predicted
  const errStr = err >= 0 ? `+${err.toFixed(1)}` : err.toFixed(1)
  if (actual > predicted) {
    return `Predicted ${predStr}, actual ${actStr} — exceeded by ${Math.abs(err).toFixed(1)}pp`
  }
  if (Math.abs(err) <= 5) {
    return `Predicted ${predStr}, actual ${actStr} — within 5pp (${errStr}pp)`
  }
  return `Predicted ${predStr}, actual ${actStr} (${errStr}pp)`
}

/** Score 0-100 from predicted vs actual return (BUY-focused; SELL uses timing logic). */
export function scoreRecommendationFromReturns(
  action: string,
  actualReturn: number,
  predictedReturn: number | null
): { score: number; label: OutcomeLabel; reason: string } {
  const predicted = predictedReturn ?? LONG_TERM_RETURN_PCT

  if (action === 'SELL') {
    return scoreSellOutcome(actualReturn)
  }

  if (actualReturn < -10) {
    return {
      score: 0,
      label: 'BAD',
      reason: formatEvalNote(predictedReturn, actualReturn, 'BUY')
    }
  }
  if (actualReturn > predicted) {
    return {
      score: 100,
      label: 'EXCELLENT',
      reason: formatEvalNote(predictedReturn, actualReturn, 'BUY')
    }
  }
  if (Math.abs(actualReturn - predicted) <= 5) {
    return {
      score: 75,
      label: 'GOOD',
      reason: formatEvalNote(predictedReturn, actualReturn, 'BUY')
    }
  }
  if (actualReturn > 0) {
    const score = Math.round(75 + Math.min(24, actualReturn * 2))
    return {
      score: Math.min(99, score),
      label: actualReturn > 2 ? 'GOOD' : 'NEUTRAL',
      reason: formatEvalNote(predictedReturn, actualReturn, 'BUY')
    }
  }
  if (actualReturn < 0) {
    return {
      score: 25,
      label: 'POOR',
      reason: formatEvalNote(predictedReturn, actualReturn, 'BUY')
    }
  }
  return {
    score: 50,
    label: 'NEUTRAL',
    reason: formatEvalNote(predictedReturn, actualReturn, 'BUY')
  }
}

export type SimulatedOutcomeSample = {
  outcomeId: string
  fundName: string
  isin: string | null
  action: string
  predictedReturn: number | null
  actualReturn: number | null
  score: number | null
  outcomeReason: string | null
  strategyId: string | null
}

export type SimulateEvaluationResult = {
  wouldEvaluate: number
  sampleResults: SimulatedOutcomeSample[]
  projectedAccuracy: string
}

type OutcomeLabel = 'EXCELLENT' | 'GOOD' | 'NEUTRAL' | 'POOR' | 'BAD'

function scoreBuyOutcome(returnPct: number): { score: number; label: OutcomeLabel; reason: string } {
  if (returnPct > 5) {
    return { score: 90, label: 'EXCELLENT', reason: `Fund gained ${returnPct.toFixed(1)}% in 30 days.` }
  }
  if (returnPct > 2) {
    return { score: 75, label: 'GOOD', reason: `Fund gained ${returnPct.toFixed(1)}% in 30 days.` }
  }
  if (returnPct > 0) {
    return { score: 60, label: 'NEUTRAL', reason: `Fund gained ${returnPct.toFixed(1)}% in 30 days (modest).` }
  }
  if (returnPct > -3) {
    return { score: 40, label: 'POOR', reason: `Fund lost ${Math.abs(returnPct).toFixed(1)}% in 30 days.` }
  }
  return { score: 20, label: 'BAD', reason: `Fund lost ${Math.abs(returnPct).toFixed(1)}% in 30 days.` }
}

function scoreSellOutcome(returnPct: number): { score: number; label: OutcomeLabel; reason: string } {
  if (returnPct <= -3) {
    return {
      score: 80,
      label: 'GOOD',
      reason: `Fund fell ${Math.abs(returnPct).toFixed(1)}% after sell recommendation (correct timing).`
    }
  }
  if (returnPct < 0) {
    return {
      score: 70,
      label: 'GOOD',
      reason: `Fund dipped ${Math.abs(returnPct).toFixed(1)}% after sell (reasonable call).`
    }
  }
  if (returnPct > 5) {
    return {
      score: 30,
      label: 'POOR',
      reason: `Fund rose ${returnPct.toFixed(1)}% after sell (missed upside).`
    }
  }
  return {
    score: 50,
    label: 'NEUTRAL',
    reason: `Fund moved ${returnPct.toFixed(1)}% after sell (inconclusive).`
  }
}

function assessConfidence(
  outcomeScore: number,
  confidenceScore: number | null
): { accurate: boolean | null; error: number | null } {
  if (confidenceScore == null) return { accurate: null, error: null }
  const error = confidenceScore - outcomeScore
  if (outcomeScore >= 70 && confidenceScore >= 70) return { accurate: true, error }
  if (outcomeScore < 50 && confidenceScore >= 70) return { accurate: false, error }
  return { accurate: null, error }
}

function assessMacroCall(
  geoRisk: string | null | undefined,
  actualReturn30d: number | null
): { correct: boolean | null; note: string | null } {
  if (actualReturn30d == null) return { correct: null, note: null }
  const geo = String(geoRisk || '').toUpperCase()
  if (geo === 'ELEVATED' || geo === 'HIGH') {
    if (actualReturn30d < 0) {
      return { correct: true, note: 'Elevated macro risk; fund declined as expected.' }
    }
    if (actualReturn30d > 5) {
      return { correct: false, note: 'Elevated macro risk but fund rose strongly.' }
    }
  }
  if (geo === 'LOW' && actualReturn30d > 0) {
    return { correct: true, note: 'Low geopolitical risk; fund performed positively.' }
  }
  return { correct: null, note: null }
}

async function benchmarkReturn30d(): Promise<number | null> {
  try {
    const prisma = await learningDb()
    const since = new Date(Date.now() - EVALUATION_AGE_MS)
    const old = await prisma.macroPulse.findFirst({
      where: { fetchedAt: { lte: since }, sp500Level: { not: null } },
      orderBy: { fetchedAt: 'desc' }
    })
    const latest = await getLatestMacroPulse()
    if (old?.sp500Level && latest?.sp500Level && old.sp500Level > 0) {
      return ((latest.sp500Level - old.sp500Level) / old.sp500Level) * 100
    }
  } catch {
    return null
  }
  return null
}

async function categoryForIsin(isin: string | null): Promise<'EQUITY' | 'BONDS' | 'OTHER'> {
  if (!isin) return 'OTHER'
  const prisma = await learningDb()
  const h = await prisma.holding.findFirst({ where: { isin } })
  const cat = String(h?.category || 'EQUITY').toUpperCase()
  if (cat === 'BONDS') return 'BONDS'
  if (cat === 'EQUITY') return 'EQUITY'
  return 'OTHER'
}

/** Heuristic strategy link for legacy outcomes missing strategyId. */
function inferStrategyIdFromOutcome(row: RecommendationOutcomeV7Row): string | null {
  const name = (row.fundName || '').toLowerCase()
  const isin = (row.isin || '').toUpperCase()
  const action = String(row.action || '').toUpperCase()

  if (name.includes('emergency')) return 'emergency-buffer-first'
  if (name.includes('marriage')) return 'sip-salary-increase'
  if (name.includes('property') || name.includes('mortgage')) return 'leverage-arbitrage'
  if (name.includes('car') || name.includes('vehicle') || name.includes('down payment')) {
    return 'currency-routing'
  }
  if (
    name.includes('wealth') ||
    name.includes('long-term') ||
    name.includes('long term') ||
    isin === 'IE00B3XXRP09' ||
    name.includes('s&p') ||
    name.includes('vanguard') ||
    name.includes('akciov') ||
    name.includes('top stock')
  ) {
    return 'compounding-patience'
  }
  if (name.includes('gold') || isin.startsWith('IE00B2') || isin.startsWith('IE00B5')) {
    return 'volatility-is-the-price'
  }
  if (name.includes('europe') || isin === 'IE00B4X0QJ59') return 'geographic-diversification'
  if (name.includes('reico') || name.includes('bond')) return 'geographic-diversification'
  if (name.includes('sleeping') || name.includes('cash')) return 'sleeping-money-alert'

  if (action === 'SELL') return 'tax-free-harvest'
  if (action === 'BUY') return 'compounding-patience'
  return null
}

/** Backfill strategyId on V7 outcomes that were recorded before strategy linking. */
export async function backfillStrategyIds(): Promise<number> {
  const prisma = await learningDb()
  const rows = await prisma.recommendationOutcomeV7.findMany({
    where: { strategyId: null }
  })
  let updated = 0
  for (const row of rows) {
    const strategyId = inferStrategyIdFromOutcome(row)
    if (!strategyId) continue
    await prisma.recommendationOutcomeV7.update({
      where: { id: row.id },
      data: { strategyId }
    })
    updated += 1
  }
  logLearning(`Backfilled strategyId on ${updated} outcome(s)`)
  return updated
}

/**
 * Records BUY/SELL rows when a trust-layer plan is generated. Never throws.
 */
export async function recordPlanRecommendations(
  plan: AllocationPlan,
  enrichedAllocations: AllocationRow[]
): Promise<void> {
  try {
    const prisma = await learningDb()
    const existing = await prisma.recommendationOutcomeV7.count({
      where: { planId: plan.id }
    })
    if (existing > 0) {
      logLearning(`Outcomes already recorded for plan ${plan.id} (${existing} rows)`)
      return
    }

    const trustScore = plan.trustScore ?? null
    let created = 0
    let defaultStrategyId: string | null = null
    try {
      const { buildWisdomContext, getApplicableStrategies } = await import('../wisdom/wisdomEngine')
      const ctx = await buildWisdomContext()
      const top = await getApplicableStrategies(ctx)
      defaultStrategyId = top[0]?.strategyId ?? null
    } catch {
      /* non-fatal */
    }

    for (const row of enrichedAllocations) {
      if (!isBuyRow(row) && !isSellRow(row)) continue

      const action = row.type
      const isin = isSellRow(row) ? row.isin : row.isin ?? null
      const fundName = isSellRow(row)
        ? row.source
        : String(row.destination || 'Fund')
      let predictedReturn: number | null = null
      let strategyId: string | null = null
      try {
        const lib = await loadAllLibrary()
        const inst = isin ? lib.find((i) => i.isin === isin) : undefined
        if (inst?.return1yr != null) predictedReturn = num(inst.return1yr)
        if (isBuyRow(row)) {
          if (row.goalId) {
            const { getWisdomForGoal } = await import('../wisdom/wisdomEngine')
            const wisdom = await getWisdomForGoal(row.goalId)
            strategyId = wisdom[0]?.strategyId ?? defaultStrategyId
          } else {
            strategyId = defaultStrategyId
          }
        }
      } catch {
        /* non-fatal */
      }

      const recDate = plan.generatedAt ?? new Date()
      let navAtRecommendation =
        isin != null ? await priceAtDate(isin, recDate) : null
      if (navAtRecommendation == null) navAtRecommendation = await navForIsin(isin)

      await prisma.recommendationOutcomeV7.create({
        data: {
          planId: plan.id,
          monthYear: plan.monthYear,
          isin,
          fundName,
          action,
          amountCzk: row.amountCzk,
          aiRationale: isBuyRow(row) ? row.aiRationale ?? null : row.reason,
          confidenceScore: isBuyRow(row) ? row.confidenceScore ?? null : null,
          trustScore,
          strategyId,
          predictedReturn,
          navAtRecommendation,
          evaluatedAt: null
        }
      })
      created += 1
    }

    logLearning(`Recorded ${created} recommendation outcome(s) for plan ${plan.id}`)
  } catch (e) {
    logLearningWarn(`recordPlanRecommendations failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** Mark a pending outcome as user-executed (dashboard Done), before 30-day NAV check. */
export async function markRecommendationExecuted(
  planId: string,
  isin: string,
  amountCzk: number
): Promise<void> {
  try {
    const prisma = await learningDb()
    const row = await prisma.recommendationOutcomeV7.findFirst({
      where: { planId, isin, evaluatedAt: null },
      orderBy: { createdAt: 'asc' }
    })
    if (!row) return
    await prisma.recommendationOutcomeV7.update({
      where: { id: row.id },
      data: {
        evaluatedAt: new Date(),
        outcomeLabel: 'EXECUTED',
        outcomeReason: `User executed ${Math.round(amountCzk)} CZK via dashboard`,
        outcomeScore: null
      }
    })
    logLearning(`Marked outcome ${row.id} EXECUTED for ${isin}`)
  } catch (e) {
    logLearningWarn(`markRecommendationExecuted failed: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function generateLessonsWithAi(outcomesSummary: object): Promise<string[]> {
  const fallback = [
    'Continue tracking outcomes monthly to improve calibration.',
    'Review bond vs equity accuracy separately when macro rates are elevated.'
  ]
  try {
    const out = await aiRouterAsk(
      {
        system:
          'You are PIE learning analyst. Return ONLY a JSON array of 2-3 short lesson strings. No markdown.',
        fallbackText: JSON.stringify(fallback),
        user: JSON.stringify({
          task: 'Identify key patterns from recommendation outcomes for a moderate-risk Czech investor.',
          outcomesSummary
        }),
        max_tokens: 800,
        temperature: 0.3
      },
      { anthropicKey: envAnthropicApiKey(), openaiKey: envOpenaiApiKey() }
    )
    if (out.isAiFallback) return fallback
    const raw = out.text.trim()
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
    const parsed = JSON.parse(fence?.[1]?.trim() ?? raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x)).filter((s) => s.length > 0).slice(0, 5)
    }
  } catch (e) {
    logLearningWarn(`AI lessons failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  return fallback
}

async function computeActualReturnForOutcome(
  row: RecommendationOutcomeV7Row
): Promise<{ actualReturn: number; priceAtRec: number; priceNow: number } | null> {
  if (!row.isin) return null

  const recDate = row.createdAt
  let priceAtRec = row.navAtRecommendation
  if (priceAtRec == null || priceAtRec <= 0) {
    priceAtRec = await priceAtDate(row.isin, recDate)
  }
  if (priceAtRec == null || priceAtRec <= 0) {
    logLearningWarn(`Skip outcome ${row.id}: no price at recommendation for ${row.isin}`)
    return null
  }

  let priceNow = await latestPriceForIsin(row.isin)
  if (priceNow == null || priceNow <= 0) priceNow = await navForIsin(row.isin)
  if (priceNow == null || priceNow <= 0) {
    logLearningWarn(`Skip outcome ${row.id}: no current price for ${row.isin}`)
    return null
  }

  const actualReturn = ((priceNow - priceAtRec) / priceAtRec) * 100
  return { actualReturn, priceAtRec, priceNow }
}

/**
 * Evaluates recommendations at least 30 days old. Idempotent.
 */
export async function evaluatePastRecommendations(): Promise<LearningInsightRow | null> {
  const prisma = await learningDb()
  const now = new Date()
  const cutoff = new Date(now.getTime() - EVALUATION_AGE_MS)

  const pending = await prisma.recommendationOutcomeV7.findMany({
    where: {
      evaluatedAt: null,
      createdAt: { lte: cutoff }
    }
  })

  if (pending.length === 0) {
    logLearning('No outcomes ready for 30-day evaluation')
    return prisma.learningInsight.findFirst({ orderBy: { generatedAt: 'desc' } })
  }

  const benchmark = await benchmarkReturn30d()
  const macroAtEval = await getLatestMacroPulse()
  const geoRisk = macroAtEval?.geopoliticalRisk

  const evaluatedRows: RecommendationOutcomeV7Row[] = []

  for (const row of pending) {
    try {
      const returns = await computeActualReturnForOutcome(row)
      if (!returns) continue

      const { actualReturn, priceAtRec, priceNow } = returns
      const predicted = row.predictedReturn
      const scored = scoreRecommendationFromReturns(row.action, actualReturn, predicted)

      const conf = assessConfidence(scored.score, row.confidenceScore)
      const macro = assessMacroCall(geoRisk, actualReturn)

      const updated = await prisma.recommendationOutcomeV7.update({
        where: { id: row.id },
        data: {
          evaluatedAt: now,
          navAtRecommendation: priceAtRec,
          navAt30Days: priceNow,
          actualReturn30d: actualReturn,
          benchmarkReturn30d: benchmark,
          outcomeScore: scored.score,
          outcomeLabel: scored.label,
          outcomeReason: scored.reason,
          confidenceAccurate: conf.accurate,
          confidenceError: conf.error,
          macroCallCorrect: macro.correct,
          macroNote: macro.note
        }
      })
      evaluatedRows.push(updated)
    } catch (e) {
      logLearningWarn(`Skip outcome ${row.id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  if (evaluatedRows.length === 0) {
    return prisma.learningInsight.findFirst({ orderBy: { generatedAt: 'desc' } })
  }

  try {
    const allForLearning = await prisma.recommendationOutcomeV7.findMany({})
    await updateStrategyWeightsFromOutcomes(allForLearning)
    await updateFundScoresFromOutcomes(allForLearning)
  } catch (e) {
    logLearningWarn(
      `Post-eval learning updates failed: ${e instanceof Error ? e.message : String(e)}`
    )
  }

  const allEvaluated = await prisma.recommendationOutcomeV7.findMany({
    where: { evaluatedAt: { not: null } }
  })

  let excellent = 0
  let good = 0
  let neutral = 0
  let poor = 0
  let bad = 0
  let confSum = 0
  let confN = 0
  let outcomeSum = 0
  let equityGood = 0
  let equityTotal = 0
  let bondGood = 0
  let bondTotal = 0
  let timingGood = 0
  let macroKnown = 0
  let macroCorrect = 0

  for (const r of allEvaluated) {
    const label = r.outcomeLabel
    if (label === 'EXCELLENT') excellent += 1
    else if (label === 'GOOD') good += 1
    else if (label === 'NEUTRAL') neutral += 1
    else if (label === 'POOR') poor += 1
    else if (label === 'BAD') bad += 1

    if (r.confidenceScore != null && r.outcomeScore != null) {
      confSum += r.confidenceScore
      outcomeSum += r.outcomeScore
      confN += 1
    }

    if (r.outcomeScore != null && r.outcomeScore >= 60) {
      timingGood += 1
    }

    const cat = await categoryForIsin(r.isin)
    if (cat === 'EQUITY') {
      equityTotal += 1
      if (r.outcomeScore != null && r.outcomeScore >= 60) equityGood += 1
    } else if (cat === 'BONDS') {
      bondTotal += 1
      if (r.outcomeScore != null && r.outcomeScore >= 60) bondGood += 1
    }

    if (r.macroCallCorrect != null) {
      macroKnown += 1
      if (r.macroCallCorrect) macroCorrect += 1
    }
  }

  const evaluatedCount = allEvaluated.length
  const totalRecommendations = await prisma.recommendationOutcomeV7.count({})
  const avgConfidenceScore = confN > 0 ? confSum / confN : null
  const avgActualOutcome = confN > 0 ? outcomeSum / confN : null
  const calibrationError =
    avgConfidenceScore != null && avgActualOutcome != null
      ? avgConfidenceScore - avgActualOutcome
      : null

  const outcomesSummary = {
    evaluatedCount,
    excellent,
    good,
    neutral,
    poor,
    bad,
    equityAccuracyPct: equityTotal > 0 ? (equityGood / equityTotal) * 100 : null,
    bondAccuracyPct: bondTotal > 0 ? (bondGood / bondTotal) * 100 : null,
    timingAccuracyPct: evaluatedCount > 0 ? (timingGood / evaluatedCount) * 100 : null,
    calibrationError
  }

  const lessons = await generateLessonsWithAi(outcomesSummary)

  const periodEnd = now
  const periodStart = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000)

  const insight = await prisma.learningInsight.create({
    data: {
      periodStart,
      periodEnd,
      totalRecommendations,
      evaluatedCount,
      excellentCount: excellent,
      goodCount: good,
      neutralCount: neutral,
      poorCount: poor,
      badCount: bad,
      equityAccuracyPct: outcomesSummary.equityAccuracyPct,
      bondAccuracyPct: outcomesSummary.bondAccuracyPct,
      timingAccuracyPct: outcomesSummary.timingAccuracyPct,
      avgConfidenceScore,
      avgActualOutcome,
      calibrationError,
      macroCallAccuracyPct: macroKnown > 0 ? (macroCorrect / macroKnown) * 100 : null,
      lessons
    }
  })

  logLearning(`Learning insight created: ${evaluatedRows.length} newly evaluated`)
  return insight
}

function firstEvaluationIso(rows: RecommendationOutcomeV7Row[]): string | null {
  const pending = rows.filter((r) => r.evaluatedAt == null)
  if (!pending.length) return null
  let earliest: Date | null = null
  for (const r of pending) {
    const evalAt = new Date(r.createdAt.getTime() + EVALUATION_AGE_MS)
    if (!earliest || evalAt < earliest) earliest = evalAt
  }
  return earliest ? earliest.toISOString().slice(0, 10) : null
}

function nextMonthFirstIso(): string {
  const d = new Date()
  d.setMonth(d.getMonth() + 1, 1)
  d.setHours(0, 0, 0, 0)
  return d.toISOString().slice(0, 10)
}

export async function simulateEvaluationDryRun(): Promise<SimulateEvaluationResult> {
  const prisma = await learningDb()
  const pending = await prisma.recommendationOutcomeV7.findMany({
    where: { evaluatedAt: null },
    orderBy: { createdAt: 'asc' }
  })

  const samples: SimulatedOutcomeSample[] = []
  const scores: number[] = []

  for (const row of pending) {
    try {
      const returns = await computeActualReturnForOutcome(row)
      if (!returns) continue
      const scored = scoreRecommendationFromReturns(
        row.action,
        returns.actualReturn,
        row.predictedReturn
      )
      scores.push(scored.score)
      if (samples.length < 5) {
        samples.push({
          outcomeId: row.id,
          fundName: row.fundName,
          isin: row.isin,
          action: row.action,
          predictedReturn: row.predictedReturn,
          actualReturn: Math.round(returns.actualReturn * 10) / 10,
          score: scored.score,
          outcomeReason: scored.reason,
          strategyId: row.strategyId
        })
      }
    } catch (e) {
      logLearningWarn(`simulate skip ${row.id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  let projectedAccuracy = 'Insufficient price history to estimate accuracy.'
  if (scores.length >= 3) {
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length
    const lo = Math.max(0, Math.round(avg - 8))
    const hi = Math.min(100, Math.round(avg + 8))
    projectedAccuracy = `estimated ${lo}-${hi}% based on fund performance since recommendations (${scores.length} priced outcomes)`
  } else if (scores.length > 0) {
    const avg = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
    projectedAccuracy = `estimated ~${avg}% based on ${scores.length} priced outcome(s) (limited sample)`
  }

  return {
    wouldEvaluate: pending.length,
    sampleResults: samples,
    projectedAccuracy
  }
}

export async function getAccuracyReport(): Promise<{
  overall: LearningInsightRow | null
  recentOutcomes: RecommendationOutcomeV7Row[]
  pendingEvaluation: number
  totalTracked: number
  evaluatedTotal: number
  pieRunningDays: number
  firstEvaluationDate: string | null
  nextEvaluationDate: string
  nextEvaluationCount: number
  strategyAccuracy: Awaited<ReturnType<typeof buildStrategyAccuracyRows>>
  fundAccuracy: Awaited<ReturnType<typeof buildFundAccuracyRows>>
  overallAccuracy: number | null
  accuracyTrend: 'IMPROVING' | 'DECLINING' | 'STABLE' | null
  trackRecord: {
    totalMonths: number
    avgAccuracyPct: number
    bestCall: string | null
    worstCall: string | null
    confidenceCalibration: 'OVERCONFIDENT' | 'CALIBRATED' | 'UNDERCONFIDENT'
  }
}> {
  const prisma = await learningDb()
  const overall = await prisma.learningInsight.findFirst({ orderBy: { generatedAt: 'desc' } })

  const sixMonthsAgo = new Date()
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6)

  const recentOutcomes = await prisma.recommendationOutcomeV7.findMany({
    where: { createdAt: { gte: sixMonthsAgo } },
    orderBy: { createdAt: 'desc' }
  })

  const allOutcomes = await prisma.recommendationOutcomeV7.findMany({
    orderBy: { createdAt: 'desc' }
  })
  const pendingEvaluation = allOutcomes.filter((r) => r.evaluatedAt == null).length
  const totalTracked = allOutcomes.length
  const evaluatedTotal = allOutcomes.filter((r) => r.evaluatedAt != null).length
  const firstOutcome = await prisma.recommendationOutcomeV7.findFirst({
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true }
  })
  const firstPlan = await prisma.allocationPlan.findFirst({
    orderBy: { generatedAt: 'asc' },
    select: { generatedAt: true }
  })
  const anchor =
    firstOutcome?.createdAt ?? firstPlan?.generatedAt ?? new Date()
  const pieRunningDays = Math.max(
    0,
    Math.floor((Date.now() - anchor.getTime()) / 86_400_000)
  )

  const monthSet = new Set(recentOutcomes.map((r) => r.monthYear))
  const evaluated = recentOutcomes.filter((r) => r.outcomeScore != null)
  const goodCount = evaluated.filter((r) => (r.outcomeScore ?? 0) >= 60).length
  const avgAccuracyPct =
    evaluated.length > 0 ? Math.round((goodCount / evaluated.length) * 1000) / 10 : 0

  let bestCall: string | null = null
  let worstCall: string | null = null
  let bestScore = -1
  let worstScore = 101
  for (const r of evaluated) {
    const s = r.outcomeScore ?? 50
    if (s > bestScore) {
      bestScore = s
      bestCall = `${r.fundName} (${r.action}, ${r.monthYear}): ${r.outcomeLabel}`
    }
    if (s < worstScore) {
      worstScore = s
      worstCall = `${r.fundName} (${r.action}, ${r.monthYear}): ${r.outcomeLabel}`
    }
  }

  let confidenceCalibration: 'OVERCONFIDENT' | 'CALIBRATED' | 'UNDERCONFIDENT' = 'CALIBRATED'
  const cal = overall?.calibrationError
  if (cal != null) {
    if (cal > 8) confidenceCalibration = 'OVERCONFIDENT'
    else if (cal < -8) confidenceCalibration = 'UNDERCONFIDENT'
  }

  const firstEvaluationDate = firstEvaluationIso(allOutcomes)
  const strategyWeights = await loadStrategyWeights()
  const strategyAccuracy = await buildStrategyAccuracyRows(allOutcomes, strategyWeights)
  const fundAccuracy = await buildFundAccuracyRows(allOutcomes)

  const evaluatedScores = allOutcomes
    .filter((r) => r.outcomeScore != null)
    .map((r) => r.outcomeScore!) 
  const overallAccuracy =
    evaluatedScores.length >= 5
      ? Math.round((evaluatedScores.reduce((a, b) => a + b, 0) / evaluatedScores.length) * 10) / 10
      : null

  let accuracyTrend: 'IMPROVING' | 'DECLINING' | 'STABLE' | null = null
  if (evaluatedScores.length >= 6) {
    const recent = evaluatedScores.slice(0, Math.floor(evaluatedScores.length / 2))
    const older = evaluatedScores.slice(Math.floor(evaluatedScores.length / 2))
    const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length
    const olderAvg = older.reduce((a, b) => a + b, 0) / older.length
    if (recentAvg - olderAvg >= 8) accuracyTrend = 'IMPROVING'
    else if (olderAvg - recentAvg >= 8) accuracyTrend = 'DECLINING'
    else accuracyTrend = 'STABLE'
  }

  return {
    overall,
    recentOutcomes,
    pendingEvaluation,
    totalTracked,
    evaluatedTotal,
    pieRunningDays,
    firstEvaluationDate,
    nextEvaluationDate: firstEvaluationDate ?? nextMonthFirstIso(),
    nextEvaluationCount: pendingEvaluation,
    strategyAccuracy,
    fundAccuracy,
    overallAccuracy,
    accuracyTrend,
    trackRecord: {
      totalMonths: monthSet.size,
      avgAccuracyPct,
      bestCall,
      worstCall,
      confidenceCalibration
    }
  }
}

/**
 * Returns lessons from recent learning insights for trust-layer prompt injection.
 */
export async function getRelevantLessons(currentPlanContext: string): Promise<string[]> {
  try {
    const prisma = await learningDb()
    const insights = await prisma.learningInsight.findMany({
      orderBy: { generatedAt: 'desc' },
      take: 3
    })
    const lessons: string[] = []
    for (const ins of insights) {
      for (const l of ins.lessons) {
        if (l && !lessons.includes(l)) lessons.push(l)
      }
    }
    if (lessons.length === 0) return []

    const ctx = currentPlanContext.toLowerCase()
    const ranked = lessons.sort((a, b) => {
      const aHit = ctx && a.toLowerCase().split(' ').some((w) => w.length > 4 && ctx.includes(w)) ? 1 : 0
      const bHit = ctx && b.toLowerCase().split(' ').some((w) => w.length > 4 && ctx.includes(w)) ? 1 : 0
      return bHit - aHit
    })
    return ranked.slice(0, 5)
  } catch (e) {
    logLearningWarn(`getRelevantLessons failed: ${e instanceof Error ? e.message : String(e)}`)
    return []
  }
}

export async function getLearningInsightsHistory(limit = 12): Promise<LearningInsightRow[]> {
  const prisma = await learningDb()
  return prisma.learningInsight.findMany({
    orderBy: { generatedAt: 'desc' },
    take: limit
  })
}

/** Recent recommendation outcomes for API (last N rows). */
export async function getLearningOutcomes(limit = 50): Promise<RecommendationOutcomeV7Row[]> {
  const prisma = await learningDb()
  return prisma.recommendationOutcomeV7.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit
  })
}

/** Learning insight history for API. */
export async function getLearningInsights(limit = 12): Promise<LearningInsightRow[]> {
  return getLearningInsightsHistory(limit)
}

export async function backfillOutcomesFromExistingPlans(): Promise<number> {
  try {
    const prisma = await getPrisma()
    const plans = await prisma.allocationPlan.findMany({
      where: { trustScore: { not: null } },
      orderBy: { generatedAt: 'desc' },
      take: 20
    })
    let total = 0
    for (const plan of plans) {
      const { parsePlanAllocations } = await import('../../lib/allocationPlanSchema')
      const rows = parsePlanAllocations(plan.allocations)
      const before = await (await learningDb()).recommendationOutcomeV7.count({
        where: { planId: plan.id }
      })
      if (before > 0) continue
      await recordPlanRecommendations(plan, rows)
      const after = await (await learningDb()).recommendationOutcomeV7.count({
        where: { planId: plan.id }
      })
      total += after
    }
    return total
  } catch {
    return 0
  }
}

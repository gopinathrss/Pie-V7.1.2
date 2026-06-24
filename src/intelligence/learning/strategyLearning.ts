import type { PrismaClient } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { ensureAppSettings } from '../../lib/appSettingsMerge'
import { WISDOM_STRATEGIES } from '../wisdom/strategies'

const APP_SETTINGS_ID = 'default'
const MIN_WEIGHT = 0.5
const MAX_WEIGHT = 2.0

export type StrategyWeightMap = Record<string, number>

export type StrategyAccuracyRow = {
  strategyId: string
  strategyName: string
  timesTriggered: number
  timesEvaluated: number
  avgScore: number | null
  weight: number
  trend: 'IMPROVING' | 'DECLINING' | 'STABLE'
}

type OutcomeLike = {
  strategyId: string | null
  outcomeScore: number | null
  evaluatedAt: Date | null
}

function clampWeight(w: number): number {
  return Math.round(Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, w)) * 1000) / 1000
}

function parseWeights(raw: unknown): StrategyWeightMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: StrategyWeightMap = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(v)
    if (Number.isFinite(n) && n > 0) out[k] = clampWeight(n)
  }
  return out
}

export async function loadStrategyWeights(prisma?: PrismaClient): Promise<StrategyWeightMap> {
  try {
    const db = prisma ?? (await getPrisma())
    await ensureAppSettings(db)
    const row = await db.appSettings.findUnique({ where: { id: APP_SETTINGS_ID } })
    const weights = parseWeights((row as { strategyWeights?: unknown } | null)?.strategyWeights)
    for (const s of WISDOM_STRATEGIES) {
      if (weights[s.id] == null) weights[s.id] = 1
    }
    return weights
  } catch {
    const fallback: StrategyWeightMap = {}
    for (const s of WISDOM_STRATEGIES) fallback[s.id] = 1
    return fallback
  }
}

export async function saveStrategyWeights(
  weights: StrategyWeightMap,
  prisma?: PrismaClient
): Promise<void> {
  const db = prisma ?? (await getPrisma())
  await ensureAppSettings(db)
  const clamped: StrategyWeightMap = {}
  for (const [k, v] of Object.entries(weights)) {
    clamped[k] = clampWeight(v)
  }
  await db.appSettings.update({
    where: { id: APP_SETTINGS_ID },
    data: { strategyWeights: clamped as never }
  })
}

function adjustWeight(current: number, score: number): number {
  let w = current
  if (score >= 90) w *= 1.1
  else if (score >= 75) w *= 1.05
  else if (score < 25) w *= 0.9
  else if (score < 50) w *= 0.95
  return clampWeight(w)
}

/**
 * Updates wisdom strategy weights from evaluated recommendation outcomes.
 */
export async function updateStrategyWeightsFromOutcomes(
  outcomes: OutcomeLike[],
  prisma?: PrismaClient
): Promise<StrategyWeightMap> {
  try {
    const evaluated = outcomes.filter((o) => o.evaluatedAt != null && o.strategyId && o.outcomeScore != null)
    if (evaluated.length === 0) return loadStrategyWeights(prisma)

    const weights = await loadStrategyWeights(prisma)
    for (const o of evaluated) {
      const id = String(o.strategyId)
      const prev = weights[id] ?? 1
      weights[id] = adjustWeight(prev, o.outcomeScore!)
    }
    await saveStrategyWeights(weights, prisma)
    return weights
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(
      `[StrategyLearning] updateStrategyWeightsFromOutcomes: ${e instanceof Error ? e.message : String(e)}`
    )
    return loadStrategyWeights(prisma)
  }
}

function trendForScores(scores: number[]): 'IMPROVING' | 'DECLINING' | 'STABLE' {
  if (scores.length < 2) return 'STABLE'
  const mid = Math.floor(scores.length / 2)
  const recent = scores.slice(0, mid)
  const older = scores.slice(mid)
  if (!recent.length || !older.length) return 'STABLE'
  const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length
  const olderAvg = older.reduce((a, b) => a + b, 0) / older.length
  if (recentAvg - olderAvg >= 8) return 'IMPROVING'
  if (olderAvg - recentAvg >= 8) return 'DECLINING'
  return 'STABLE'
}

export async function buildStrategyAccuracyRows(
  outcomes: OutcomeLike[],
  weights?: StrategyWeightMap
): Promise<StrategyAccuracyRow[]> {
  const w = weights ?? (await loadStrategyWeights())
  const byStrategy = new Map<string, { scores: number[]; triggered: number; evaluated: number }>()

  for (const s of WISDOM_STRATEGIES) {
    byStrategy.set(s.id, { scores: [], triggered: 0, evaluated: 0 })
  }

  for (const o of outcomes) {
    if (!o.strategyId) continue
    const bucket = byStrategy.get(o.strategyId)
    if (!bucket) continue
    bucket.triggered += 1
    if (o.evaluatedAt != null && o.outcomeScore != null) {
      bucket.evaluated += 1
      bucket.scores.push(o.outcomeScore)
    }
  }

  return WISDOM_STRATEGIES.map((s) => {
    const bucket = byStrategy.get(s.id) ?? { scores: [], triggered: 0, evaluated: 0 }
    const avgScore =
      bucket.scores.length > 0
        ? Math.round((bucket.scores.reduce((a, b) => a + b, 0) / bucket.scores.length) * 10) / 10
        : null
    return {
      strategyId: s.id,
      strategyName: s.name,
      timesTriggered: bucket.triggered,
      timesEvaluated: bucket.evaluated,
      avgScore,
      weight: w[s.id] ?? 1,
      trend: trendForScores(bucket.scores)
    }
  })
}

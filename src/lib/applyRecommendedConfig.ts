import type { LifeGoal, PrismaClient } from '@prisma/client'
import { toAscii } from './allocationPlanner'
import { num } from './money'
import { checkGoalReality } from '../intelligence/goals/goalsEngine'
import { computeGoalCurrentAmount, buildGoalBalanceContext } from '../intelligence/goals/goalsEngine'
import { getFXRates } from './fetchers'
import { FX_FALLBACK_RATES } from './appConstants'

export type ConfigApplyResult = {
  item: string
  status: string
}

export type ApplyRecommendedConfigResponse = {
  applied: number
  results: ConfigApplyResult[]
  skipped: ConfigApplyResult[]
}

async function findGoal(
  prisma: PrismaClient,
  opts: { category?: string; nameContains: string }
): Promise<LifeGoal | null> {
  const or: Array<Record<string, unknown>> = [
    { name: { contains: opts.nameContains, mode: 'insensitive' } }
  ]
  if (opts.category) {
    or.unshift({ category: opts.category })
  }
  return prisma.lifeGoal.findFirst({
    where: { OR: or, status: { not: 'CANCELLED' } },
    orderBy: { priority: 'asc' }
  })
}

/** Idempotent application of known-good VPS configuration. */
export async function applyRecommendedConfig(prisma: PrismaClient): Promise<ApplyRecommendedConfigResponse> {
  const results: ConfigApplyResult[] = []
  const skipped: ConfigApplyResult[] = []

  const emergency = await findGoal(prisma, { category: 'EMERGENCY', nameContains: 'Emergency' })
  if (emergency && num(emergency.monthlyContributionCzk) !== 0) {
    await prisma.lifeGoal.update({
      where: { id: emergency.id },
      data: { monthlyContributionCzk: 0 }
    })
    results.push({ item: 'Emergency Fund contribution', status: 'set to 0' })
  } else {
    skipped.push({
      item: 'Emergency Fund contribution',
      status: emergency ? 'already 0' : 'goal not found'
    })
  }

  const marriage = await findGoal(prisma, { category: 'MARRIAGE', nameContains: 'Marriage' })
  const marriageDate = new Date('2030-01-31T12:00:00.000Z')
  if (marriage) {
    const cur = marriage.targetDate ? new Date(marriage.targetDate).toISOString().slice(0, 10) : null
    if (cur !== '2030-01-31') {
      await prisma.lifeGoal.update({ where: { id: marriage.id }, data: { targetDate: marriageDate } })
      results.push({ item: 'Marriage Fund date', status: 'Jan 2030' })
    } else {
      skipped.push({ item: 'Marriage Fund date', status: 'already Jan 2030' })
    }
  } else {
    skipped.push({ item: 'Marriage Fund date', status: 'goal not found' })
  }

  const property = await findGoal(prisma, { category: 'PROPERTY', nameContains: 'Property' })
  const propertyDate = new Date('2030-12-31T12:00:00.000Z')
  if (property) {
    const cur = property.targetDate ? new Date(property.targetDate).toISOString().slice(0, 10) : null
    if (cur !== '2030-12-31') {
      await prisma.lifeGoal.update({ where: { id: property.id }, data: { targetDate: propertyDate } })
      results.push({ item: 'Property Down Payment date', status: 'Dec 2030' })
    } else {
      skipped.push({ item: 'Property Down Payment date', status: 'already Dec 2030' })
    }
  } else {
    skipped.push({ item: 'Property Down Payment date', status: 'goal not found' })
  }

  const openai = await prisma.integrationProvider.findFirst({
    where: { OR: [{ key: 'ai.openai' }, { key: 'openai' }] }
  })
  if (openai) {
    if (!openai.isDefault) {
      await prisma.integrationProvider.updateMany({ data: { isDefault: false } })
      await prisma.integrationProvider.update({
        where: { id: openai.id },
        data: { isDefault: true, enabled: true }
      })
      results.push({ item: 'OpenAI default', status: 'enabled' })
    } else {
      skipped.push({ item: 'OpenAI default', status: 'already default' })
    }
  } else {
    skipped.push({ item: 'OpenAI default', status: 'integration not found' })
  }

  return { applied: results.length, results, skipped }
}

export async function shouldAutoApplyRecommendedConfig(prisma: PrismaClient): Promise<boolean> {
  const goals = await prisma.lifeGoal.findMany({ where: { status: { not: 'CANCELLED' } } })
  const fxRaw = await getFXRates().catch(() => ({ ...FX_FALLBACK_RATES }))
  const fx = {
    EURCZK: num(fxRaw.EURCZK) || FX_FALLBACK_RATES.EURCZK,
    EURINR: num(fxRaw.EURINR) || FX_FALLBACK_RATES.EURINR
  }
  const balanceCtx = await buildGoalBalanceContext(prisma)
  const now = new Date()

  for (const g of goals) {
    if (g.category === 'EMERGENCY' && g.status === 'COMPLETED' && num(g.monthlyContributionCzk) > 0) {
      return true
    }
    if (!g.targetDate) continue
    const td = new Date(g.targetDate)
    if (td < now) return true
    const monthsLeft = Math.max(0, Math.ceil((td.getTime() - now.getTime()) / (30.44 * 86400000)))
    if (monthsLeft < 24) {
      const current = computeGoalCurrentAmount(g, balanceCtx)
      const reality = checkGoalReality(g, current)
      if (reality.severity === 'IMPOSSIBLE') return true
    }
  }

  const defaultAi = await prisma.integrationProvider.findFirst({ where: { isDefault: true, enabled: true } })
  if (!defaultAi) return true

  return false
}

export async function maybeAutoApplyRecommendedConfig(prisma: PrismaClient): Promise<ApplyRecommendedConfigResponse | null> {
  try {
    if (!(await shouldAutoApplyRecommendedConfig(prisma))) return null
    return await applyRecommendedConfig(prisma)
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn('[config] auto-apply skipped:', e instanceof Error ? e.message : String(e))
    return null
  }
}

export function formatAutoApplyNote(result: ApplyRecommendedConfigResponse): string {
  if (result.applied === 0) return toAscii('Recommended configuration already applied.')
  const items = result.results.map((r) => `${r.item}: ${r.status}`).join('; ')
  return toAscii(`Auto-applied recommended configuration (${result.applied} items): ${items}`)
}

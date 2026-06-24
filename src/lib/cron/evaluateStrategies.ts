import { getPrisma } from '../prisma'
import { evaluateAllApprovedStrategies } from '../intelligence/sellDecisionEngine'
import { fireAlertWithDedup } from '../alerts/dedup'

function severityFor(overall: string): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
  if (overall === 'STRONG_SELL') return 'HIGH'
  if (overall === 'SOFT_SELL') return 'MEDIUM'
  return 'LOW'
}

export async function runDailyStrategyEvaluation(): Promise<{ evaluated: number; fired: number; errors: number }> {
  const prisma = await getPrisma()
  let results: Awaited<ReturnType<typeof evaluateAllApprovedStrategies>> = []

  try {
    results = await evaluateAllApprovedStrategies(prisma)
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e)
    // eslint-disable-next-line no-console
    console.error('[StrategyEvaluator] evaluateAllApprovedStrategies failed:', msg)
    try {
      await prisma.systemHealth.create({
        data: {
          checkName: 'STRATEGY_EVALUATOR',
          status: 'FAIL',
          message: `Evaluation failed: ${msg.slice(0, 200)}`,
          metadata: { error: msg } as object
        }
      })
    } catch (healthErr) {
      // eslint-disable-next-line no-console
      console.error('[StrategyEvaluator] Could not write systemHealth:', healthErr)
    }
    throw e
  }

  const fired = results.filter((r) => r.decision?.shouldNotify)
  const errors = results.filter((r) => r.error)

  try {
    await prisma.systemHealth.create({
      data: {
        checkName: 'STRATEGY_EVALUATOR',
        status: errors.length > 0 ? 'WARN' : 'PASS',
        message: `Evaluated ${results.length} strategies. ${fired.length} signal(s) fired.${errors.length ? ` ${errors.length} error(s).` : ''}`,
        metadata: {
          evaluated: results.length,
          signalsFired: fired.length,
          errors: errors.map((er) => ({ holdingId: er.holdingId, error: er.error }))
        } as object
      }
    })
  } catch (healthErr) {
    // eslint-disable-next-line no-console
    console.error('[StrategyEvaluator] systemHealth write failed:', healthErr)
  }

  for (const r of fired) {
    const d = r.decision
    if (!d) continue
    const sev = severityFor(d.overallStrength)
    await fireAlertWithDedup({
      alertKey: `strategy:${r.holdingId}`,
      severity: sev,
      category: 'STRATEGY_SIGNAL',
      title: `${d.overallStrength}: ${d.recommendedAction}`,
      message: d.reasoning,
      metadata: {
        holdingId: r.holdingId,
        strategyId: d.strategyId,
        primarySignal: d.primarySignal,
        urgencyDays: d.urgencyDays
      }
    }).catch(() => {})
  }

  return { evaluated: results.length, fired: fired.length, errors: errors.length }
}


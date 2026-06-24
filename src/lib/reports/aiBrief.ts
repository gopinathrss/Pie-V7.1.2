import { aiRouterAsk } from '../integrations/ai/router'
import { envAnthropicApiKey, envOpenaiApiKey } from '../integrations/env-fallback'
import { getLatestMacroPulse } from '../../intelligence/macro/macroPulse'
import { num, type MoneyInput } from '../money'

function asNum(v: unknown): number {
  if (v == null || v === '') return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (typeof v === 'string') return num(v)
  return num(String(v))
}

export type ReportFallbackSection =
  | 'MONTHLY_NARRATIVE'
  | 'FUND_ANALYSIS'
  | 'MARKET_SUMMARY'
  | 'GOAL_SUMMARY'
  | 'EXECUTIVE_SUMMARY'

export type ReportFallbackData = Record<string, unknown>

function fmtCzk(n: unknown): string {
  const v = asNum(n)
  if (!Number.isFinite(v) || v === 0) return '—'
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(v))
}

function pct(n: unknown): string {
  const v = asNum(n)
  if (!Number.isFinite(v)) return '—'
  return `${v.toFixed(1)}%`
}

function trendWord(t: unknown): string {
  const s = String(t || '').toLowerCase()
  if (s === 'up') return 'up'
  if (s === 'down') return 'down'
  return s || 'flat'
}

/**
 * Deterministic report copy when AI is unavailable.
 */
export function getStaticFallback(
  section: ReportFallbackSection,
  data: ReportFallbackData,
  maxSentences = 3
): string {
  switch (section) {
    case 'MONTHLY_NARRATIVE':
    case 'EXECUTIVE_SUMMARY': {
      const income = fmtCzk(data.monthlyIncomeCzk)
      const investable = fmtCzk(data.investableCzk ?? data.netWorthCzk)
      const nw = fmtCzk(data.netWorthCzk)
      const chM = data.changeVsPriorMonthPct != null ? `${data.changeVsPriorMonthPct}%` : '—'
      const headline = String(data.topInsightHeadline || 'review your monthly plan')
      const goals = data.goalCount != null ? String(data.goalCount) : '—'
      const grade = String(data.healthGrade || data.healthScore || '—')
      const parts = [
        `Your portfolio is ${nw} CZK (month-on-month ${chM}). Monthly income context: ${income} CZK; deployable this cycle: ${investable} CZK.`,
        `Portfolio health grade ${grade} with ${goals} active goal(s). Priority focus: ${headline}.`,
        'Core PIE recommendations and allocations remain fully available without AI.'
      ]
      return parts.slice(0, Math.max(1, maxSentences)).join(' ')
    }
    case 'FUND_ANALYSIS': {
      const n = data.holdingsCount != null ? String(data.holdingsCount) : String(data.n ?? '—')
      const top = String(data.topPerformerFund || data.highestCagrFund || '—')
      const eq = data.equityPct != null ? pct(data.equityPct) : '—'
      return `Fund analysis based on ${n} holdings. Top performer: ${top}. Equity allocation: ${eq}.`
    }
    case 'MARKET_SUMMARY': {
      const sp = trendWord(data.sp500Trend30d ?? data.sp500Trend)
      const cnb = data.cnbRate != null ? `${asNum(data.cnbRate)}%` : '—'
      const ecb = data.ecbRate != null ? `${asNum(data.ecbRate)}%` : '—'
      const geo = String(data.geopoliticalRisk || 'UNKNOWN')
      return `S&P500 ${sp}. CNB rate ${cnb}. ECB rate ${ecb}. Geo risk ${geo}.`
    }
    case 'GOAL_SUMMARY': {
      const n = data.activeGoals != null ? String(data.activeGoals) : String(data.n ?? '—')
      const ef = data.emergencyFundPct != null ? pct(data.emergencyFundPct) : '—'
      const goal = String(data.soonestGoal || '—')
      const mo = data.soonestGoalMonths != null ? String(data.soonestGoalMonths) : '—'
      return `${n} active goals. Emergency fund ${ef} funded. Next milestone: ${goal} in ${mo} months.`
    }
    default:
      return 'Report section generated from live PIE data (AI narrative unavailable).'
  }
}

async function macroFallbackData(): Promise<ReportFallbackData> {
  try {
    const pulse = await getLatestMacroPulse()
    if (!pulse) return {}
    return {
      sp500Trend30d: pulse.sp500Trend30d,
      cnbRate: pulse.cnbRate,
      ecbRate: pulse.ecbRate,
      geopoliticalRisk: pulse.geopoliticalRisk
    }
  } catch {
    return {}
  }
}

/**
 * AI-enhanced executive summary; always returns text (template fallback if AI unavailable).
 */
export async function aiExecutiveSummary(
  prompt: string,
  maxSentences: number,
  fallbackOpts?: { section?: ReportFallbackSection; data?: ReportFallbackData }
): Promise<string> {
  const section = fallbackOpts?.section ?? 'EXECUTIVE_SUMMARY'
  const baseData = fallbackOpts?.data ?? {}
  const fallbackText = getStaticFallback(section, baseData, maxSentences)

  const out = await aiRouterAsk(
    {
      system: `You write concise CFO report summaries. Exactly ${maxSentences} sentences. Plain English, no markdown, no bullet characters.`,
      user: prompt.slice(0, 12_000),
      max_tokens: 400,
      temperature: 0.35,
      fallbackText
    },
    { anthropicKey: envAnthropicApiKey(), openaiKey: envOpenaiApiKey() }
  )

  const text = out.text.trim()
  if (out.isAiFallback || text.length < 20) return fallbackText
  return text
}

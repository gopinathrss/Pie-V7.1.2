import type { AllocationPlan, FundIntelligenceCard, MacroPulse } from '@prisma/client'
import type { AllocationRow, BuyRow } from '../../lib/allocationRowTypes'
import { getPrisma, realPrisma } from '../../lib/prisma'
import { num } from '../../lib/money'
import { getMergedSettings } from '../../lib/appSettingsMerge'
import { getPortfolioSummary } from '../../lib/portfolio'
import { calculateAllocation } from '../../lib/calculations'
import {
  getLatestMacroPulse,
  getMacroSummaryText,
  isMacroPulseStale
} from '../macro/macroPulse'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'
import { calculateMacroAwareConfidence } from '../confidence/confidenceEngine'
import { calculateConfidence, computeHoldingsPriceAgeHours } from '../../lib/calculations'
import { getFXRates } from '../../lib/fetchers'
import { aiRouterAsk } from '../../lib/integrations/ai/router'
import type { AiAskResult } from '../../lib/integrations/ai/types'
import { envAnthropicApiKey, envOpenaiApiKey } from '../../lib/integrations/env-fallback'
import { toAscii } from '../../lib/allocationPlanner'

function dedupeRiskFlags(flags: string[] | undefined): string[] | undefined {
  if (!flags?.length) return flags
  const seen = new Set<string>()
  const out: string[] = []
  for (const f of flags) {
    const key = String(f).trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(String(f).trim())
  }
  return out.length ? out : undefined
}

function buildSystemPrompt(monthlyIncomeCzk: number, jobSearchActive: boolean): string {
  const incomeLabel = `${Math.round(monthlyIncomeCzk).toLocaleString('en-US')} CZK/month`
  const jobLine = jobSearchActive
    ? 'He is actively job-searching in Netherlands/Germany — income may shift to EUR in 3-6 months.'
    : 'He is not currently flagged as job-searching; treat liquidity and EUR transition as lower priority unless situation data says otherwise.'
  return `You are PIE, a personal investment advisor for Gopinath Raja.
He is a moderate-risk investor based in Czech Republic, earning ${incomeLabel}.
He holds Czech mutual funds (Erste/George platform) and India NRE/NRO accounts.
${jobLine}
He needs to trust every recommendation with evidence.

For each allocation row provided, generate:
- aiRationale: 2-3 sentences. Why THIS fund for THIS amount THIS month.
  Reference actual macro conditions and fund characteristics.
  Do NOT be generic. Do NOT say 'diversification is important'.
  BE SPECIFIC: name the macro conditions, name the fund's actual stats.
- confidenceScore: 0-100. Be honest. Reduce if macro is uncertain,
  fund data is incomplete, or the choice conflicts with macro signals.
- evidenceSummary: one sentence. What data supports this.
- riskFlags: array of specific risks for this holding right now.
- scenarioBull: one sentence, what happens if markets go up 15%.
- scenarioBear: one sentence, what happens if markets drop 20%.
- alternativeFund: if another fund in the library would be better given current conditions,
  name it and why. Otherwise null.

Also generate for the overall plan:
- overallRationale: 3-4 sentences. Why this month's plan makes sense.
  Reference the user's life situation when provided (job transition, liquidity, INR trend, tax windows).
- planWarnings: array of portfolio-level risks to flag.

Return ONLY valid JSON. No markdown. No explanation outside JSON.
Use this exact top-level shape (key must be "rows", not "buyRows"):
{
  "overallRationale": "...",
  "planWarnings": ["..."],
  "rows": [
    {
      "isin": "IE00...",
      "aiRationale": "...",
      "confidenceScore": 75,
      "evidenceSummary": "...",
      "riskFlags": ["..."],
      "scenarioBull": "...",
      "scenarioBear": "...",
      "alternativeFund": null
    }
  ]
}`
}

type AiTrustRow = {
  isin: string
  aiRationale: string
  confidenceScore: number
  evidenceSummary: string
  riskFlags: string[]
  scenarioBull: string
  scenarioBear: string
  alternativeFund: string | null
}

type AiTrustResponse = {
  overallRationale: string
  planWarnings: string[]
  rows: AiTrustRow[]
  buyRows?: AiTrustRow[]
}

export type EnrichedPlan = {
  macroPulseId: string | null
  macroSummary: string | null
  overallRationale: string | null
  overallConfidence: number | null
  confidenceReason: string | null
  planWarnings: string[]
  trustScore: number | null
  enrichedAllocations: AllocationRow[]
  usedAi: boolean
}

function logTrust(msg: string): void {
  // eslint-disable-next-line no-console
  console.log(`[TrustLayer] ${msg}`)
}

function logTrustWarn(msg: string): void {
  // eslint-disable-next-line no-console
  console.warn(`[TrustLayer] ${msg}`)
}

function isBuyRow(row: AllocationRow): row is BuyRow {
  return row.type === 'BUY'
}

function normalizeAiTrustResponse(parsed: AiTrustResponse): AiTrustResponse {
  if (!parsed.rows && parsed.buyRows) {
    parsed.rows = parsed.buyRows
  }
  return parsed
}

function parseAiJson(text: string): AiTrustResponse | null {
  const trimmed = toAscii(text.trim())
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const raw = fence?.[1]?.trim() ?? trimmed
  const tryParse = (json: string): AiTrustResponse | null => {
    try {
      return normalizeAiTrustResponse(JSON.parse(json) as AiTrustResponse)
    } catch {
      return null
    }
  }
  const direct = tryParse(raw)
  if (direct) return direct
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) {
    return tryParse(raw.slice(start, end + 1))
  }
  return null
}

function buildFallbackRationale(
  row: BuyRow,
  fundCard: FundIntelligenceCard | null,
  macroSummary: string | null
): string {
  const name = fundCard?.fundName ?? row.destination
  const cagr = fundCard?.cagr3yr != null ? `${fundCard.cagr3yr.toFixed(1)}%` : 'n/a'
  const ter = fundCard?.terPct != null ? `${terPct(fundCard.terPct)}%` : 'n/a'
  const macroPart = macroSummary ? `Macro: ${macroSummary}` : 'Macro data unavailable.'
  return (
    `${name} selected based on library score (${cagr} 3yr return, TER ${ter}). ` +
    `${macroPart} AI analysis unavailable — confidence reduced.`
  )
}

function terPct(v: number): string {
  return v.toFixed(2)
}

function macroAgeHours(pulse: MacroPulse | null): number | null {
  if (!pulse) return null
  return (Date.now() - pulse.fetchedAt.getTime()) / 3_600_000
}

function buildConfidenceReason(params: {
  overallConfidence: number
  trustScore: number
  buyCount: number
  cardsWithData: number
  macro: MacroPulse | null
  macroStale: boolean
  aiFailed: boolean
  trustDeductions: string[]
  rowFlags: string[]
}): string {
  const parts: string[] = [
    `Confidence ${params.overallConfidence}/100. Trust score ${params.trustScore}/100.`
  ]
  if (params.buyCount > 0) {
    parts.push(`Fund intelligence available for ${params.cardsWithData} of ${params.buyCount} BUY rows.`)
  }
  if (params.macro) {
    const h = macroAgeHours(params.macro)
    parts.push(
      params.macroStale
        ? `Macro data stale (last fetch ${h != null ? `${Math.round(h)}h` : '?'} ago).`
        : `Macro data fresh (fetched ${h != null ? `${Math.round(h)}h` : '?'} ago).`
    )
  } else {
    parts.push('No macro pulse on file.')
  }
  if (params.trustDeductions.length) {
    parts.push(`Deductions: ${params.trustDeductions.join('; ')}.`)
  }
  if (params.rowFlags.length) {
    parts.push(params.rowFlags.slice(0, 3).join(' '))
  }
  if (params.aiFailed) {
    parts.push('Using rule-based fallback rationale.')
  }
  return parts.join(' ')
}

function applyFallbackRow(
  row: BuyRow,
  card: FundIntelligenceCard | null,
  macroSummary: string | null
): BuyRow {
  const flags: string[] = []
  if (card?.concentrationRisk === 'HIGH') flags.push('High concentration risk')
  if (card?.overlapRisk === 'HIGH') flags.push('High portfolio overlap')
  if (card?.currencyExposure === 'USD') flags.push('USD exposure')
  return {
    ...row,
    aiRationale: buildFallbackRationale(row, card, macroSummary),
    confidenceScore: Math.max(35, Math.min(65, (card?.dataQuality ?? 40) - 5)),
    evidenceSummary: card
      ? `Library + fund card (quality ${card.dataQuality}/100).`
      : 'V6 rule engine only — no fund intelligence card.',
    riskFlags: dedupeRiskFlags(flags),
    scenarioBull: card
      ? `If markets rise ~15%, ${card.fundName} typically tracks its benchmark (${card.geographyPrimary ?? 'global'} equity).`
      : 'Bull case depends on asset class recovery.',
    scenarioBear: card
      ? `A ~20% drawdown could mirror ${card.maxDrawdownPct != null ? `historical ~${card.maxDrawdownPct.toFixed(0)}%` : 'index'} stress.`
      : 'Bear case: principal at risk per fund mandate.',
    alternativeFund: null
  }
}

async function loadPortfolioContext() {
  const summaryWrap = await getPortfolioSummary()
  const summary = summaryWrap.success && summaryWrap.data ? summaryWrap.data : null
  const prisma = await getPrisma()
  const holdings = await prisma.holding.findMany({
    where: { status: { not: 'EXITED' } }
  })
  const merged = await getMergedSettings(realPrisma)
  const allocation =
    summary?.allocation ??
    calculateAllocation(
      holdings as never[],
      merged.targetEquityPct,
      merged.targetBondsPct,
      merged.targetCashPct
    )
  return {
    monthsOfHistory: summary?.xirr?.monthsOfHistory ?? 0,
    totalPortfolioValue: summary?.netWorth?.totalCzk ?? 0,
    currentAllocation: {
      equityPct: allocation.equityPct,
      bondsPct: allocation.bondsPct,
      cashPct: allocation.cashPct
    },
    gapToTarget: {
      equity: merged.targetEquityPct - allocation.equityPct,
      bonds: merged.targetBondsPct - allocation.bondsPct,
      cash: merged.targetCashPct - allocation.cashPct
    },
    holdings: holdings.map((h) => ({
      isin: h.isin,
      name: h.name,
      category: h.category,
      valueCzk: num(h.currentValueCzk)
    }))
  }
}

/**
 * Enriches a generated allocation plan with macro context, fund intelligence, and AI rationale.
 * Never throws — returns fallbacks when AI or data sources fail.
 */
export async function enrichPlanWithTrustLayer(
  plan: AllocationPlan,
  allocations: AllocationRow[]
): Promise<EnrichedPlan> {
  const buyRows = allocations.filter(isBuyRow)
  const macro = await getLatestMacroPulse()
  const macroStale = await isMacroPulseStale()
  let macroSummary: string | null = null
  try {
    macroSummary = toAscii(await getMacroSummaryText())
  } catch {
    macroSummary = macro ? toAscii('Macro pulse stored.') : null
  }

  const portfolioCtx = await loadPortfolioContext()
  const merged = await getMergedSettings(realPrisma)
  const prisma = await getPrisma()
  const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } })
  const monthlyIncomeCzk = profile ? num(profile.monthlyNetIncomeCzk) : 0

  let jobSearchActive = false
  try {
    const { ensureSituationProfile } = await import('../situation/situationEngine')
    const situationProfile = await ensureSituationProfile()
    jobSearchActive = situationProfile.jobSearchActive
  } catch (e) {
    logTrustWarn(
      `Situation profile load skipped for jobSearchActive: ${e instanceof Error ? e.message : String(e)}`
    )
  }

  const fundCards = new Map<string, FundIntelligenceCard | null>()
  for (const row of buyRows) {
    if (!row.isin) continue
    try {
      fundCards.set(row.isin, await getFundIntelligenceCard(row.isin))
    } catch {
      fundCards.set(row.isin, null)
    }
  }

  const rowContexts = buyRows.map((row) => ({
    isin: row.isin ?? '',
    amount: row.amountCzk,
    reason: row.reason,
    destination: row.destination,
    fund: row.isin ? fundCards.get(row.isin) : null
  }))

  let situationReport: Awaited<
    ReturnType<typeof import('../situation/situationEngine').evaluateSituation>
  > | null = null
  try {
    const { evaluateSituation } = await import('../situation/situationEngine')
    situationReport = await evaluateSituation()
  } catch (e) {
    logTrustWarn(`Situation evaluation skipped: ${e instanceof Error ? e.message : String(e)}`)
  }

  const planContextString = `${plan.monthYear} ${plan.investableCzk} trust=${plan.trustScore ?? 'n/a'}`
  let pastLessons: string[] = []
  try {
    const { getRelevantLessons } = await import('../learning/learningLoop')
    pastLessons = await getRelevantLessons(planContextString)
  } catch (e) {
    logTrustWarn(`Learning lessons skipped: ${e instanceof Error ? e.message : String(e)}`)
  }

  const situationContext = situationReport
    ? {
        currentSituationAlerts: situationReport.alerts.map((a) => ({
          type: a.type,
          severity: a.severity,
          title: a.title,
          message: a.message
        })),
        liquidityStatus: situationReport.liquidityCheck.status,
        liquidityMessage: situationReport.liquidityCheck.message,
        jobTransitionActive: situationReport.jobTransition.isActive,
        jobTransitionLiquidityStatus: situationReport.jobTransition.liquidityStatus,
        jobTransitionLiquidityGap: situationReport.jobTransition.liquidityGap,
        inrTrend: situationReport.inrBridge.trend30d,
        inrChange30dPct: situationReport.inrBridge.change30dPct,
        taxWindowsUpcoming: situationReport.taxWindows.upcomingWindows.slice(0, 5)
      }
    : null

  const userPrompt = {
    monthYear: plan.monthYear,
    investableCzk: num(plan.investableCzk),
    macro: macro
      ? {
          summary: macroSummary,
          dataQuality: macro.dataQuality,
          sp500Change1d: macro.sp500Change1d,
          cnbRate: macro.cnbRate,
          czechCpi: macro.czechCpi,
          geopoliticalRisk: macro.geopoliticalRisk,
          czkEurTrend: macro.czkEurTrend,
          eurInrTrend: macro.eurInrTrend
        }
      : null,
    userProfile: {
      riskTolerance: merged.riskProfile,
      monthlyIncome: monthlyIncomeCzk,
      jobSearchActive,
      targetEquity: merged.targetEquityPct,
      targetBonds: merged.targetBondsPct,
      targetCash: merged.targetCashPct
    },
    portfolioContext: portfolioCtx,
    buyRows: rowContexts,
    situation: situationContext
  }

  let aiFailed = true
  let aiParsed: AiTrustResponse | null = null

  let wisdomSummary = ''
  try {
    const { buildWisdomContext, getWisdomSummaryText } = await import('../wisdom/wisdomEngine')
    const wisdomContext = await buildWisdomContext(await getPrisma())
    wisdomSummary = toAscii(await getWisdomSummaryText(wisdomContext, 3))
  } catch (e) {
    logTrustWarn(`Wisdom summary skipped: ${e instanceof Error ? e.message : String(e)}`)
  }

  const baseSystemPrompt = buildSystemPrompt(monthlyIncomeCzk, jobSearchActive)
  const systemWithLessons =
    pastLessons.length > 0
      ? `${baseSystemPrompt}\n\nPast recommendation lessons: ${pastLessons.join('. ')}.`
      : baseSystemPrompt

  const systemWithWisdom = wisdomSummary
    ? `${systemWithLessons}\n\nFinancial wisdom applicable this month:\n${wisdomSummary}\n\nReference these insights in your rationale where relevant. Be specific — use actual numbers from the insights.`
    : systemWithLessons

  const askParams = {
    system: systemWithWisdom,
    user: JSON.stringify(userPrompt),
    max_tokens: 4096,
    temperature: 0.25
  }
  const routerKeys = {
    anthropicKey: envAnthropicApiKey(),
    openaiKey: envOpenaiApiKey()
  }

  // eslint-disable-next-line no-console
  console.log('[TrustLayer] Starting AI enrichment call')
  // eslint-disable-next-line no-console
  console.log('[TrustLayer] OpenAI key configured:', Boolean(envOpenaiApiKey()))
  // eslint-disable-next-line no-console
  console.log('[TrustLayer] Anthropic key configured:', Boolean(envAnthropicApiKey()))
  // eslint-disable-next-line no-console
  console.log('[TrustLayer] aiRouterAsk signature: (params: AiAskParams, keys?: AiRouterKeys)')
  // eslint-disable-next-line no-console
  console.log('[TrustLayer] aiRouterAsk params:', {
    systemLength: askParams.system.length,
    userLength: askParams.user.length,
    max_tokens: askParams.max_tokens,
    temperature: askParams.temperature,
    buyRowCount: buyRows.length,
    keysConfigured: {
      anthropic: Boolean(routerKeys.anthropicKey),
      openai: Boolean(routerKeys.openaiKey)
    }
  })

  let aiResult: AiAskResult | null = null
  try {
    const { bootstrapIntegrationsFromEnvIfNeeded } = await import('../../lib/integrations/store')
    await bootstrapIntegrationsFromEnvIfNeeded(realPrisma)
    aiResult = await aiRouterAsk(askParams, routerKeys)
    // eslint-disable-next-line no-console
    console.log('[TrustLayer] AI call result:', JSON.stringify(aiResult).slice(0, 200))

    if (!aiResult || !aiResult.text || aiResult.isAiFallback) {
      // eslint-disable-next-line no-console
      console.warn('[TrustLayer] AI result empty or missing text field, using fallback')
      // eslint-disable-next-line no-console
      console.log('[TrustLayer] aiResult was:', aiResult)
      logTrustWarn('Fallback triggered: aiResult null or missing text field')
    } else {
      aiParsed = parseAiJson(aiResult.text)
      if (!aiParsed) {
        logTrustWarn('Fallback triggered: parseAiJson returned null (invalid JSON in response)')
        // eslint-disable-next-line no-console
        console.log('[TrustLayer] raw text preview:', aiResult.text.slice(0, 300))
      } else if (!aiParsed.rows?.length) {
        logTrustWarn(
          `Fallback triggered: parsed JSON has no rows (rows=${aiParsed.rows?.length ?? 'undefined'}, buyRows=${aiParsed.buyRows?.length ?? 'undefined'})`
        )
        // eslint-disable-next-line no-console
        console.log('[TrustLayer] aiParsed keys:', Object.keys(aiParsed))
      } else {
        aiFailed = false
        logTrust(`AI enrichment OK — ${aiParsed.rows.length} row(s), provider=${aiResult.provider}`)
      }
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[TrustLayer] Trust-layer setup failed (bootstrap/store):', e)
    logTrustWarn(`Fallback triggered: outer error — ${e instanceof Error ? e.message : String(e)}`)
  }

  const aiByIsin = new Map<string, AiTrustResponse['rows'][0]>()
  if (aiParsed?.rows) {
    for (const r of aiParsed.rows) {
      if (r.isin) aiByIsin.set(r.isin.toUpperCase(), r)
    }
  }

  const enrichedAllocations: AllocationRow[] = allocations.map((row) => {
    if (!isBuyRow(row) || !row.isin) return row
    const card = fundCards.get(row.isin) ?? null
    const ai = aiByIsin.get(row.isin.toUpperCase())
    if (ai) {
      return {
        ...row,
        aiRationale: ai.aiRationale,
        confidenceScore: Math.max(0, Math.min(100, Math.round(ai.confidenceScore))),
        evidenceSummary: ai.evidenceSummary,
        riskFlags: dedupeRiskFlags(ai.riskFlags ?? []),
        scenarioBull: ai.scenarioBull,
        scenarioBear: ai.scenarioBear,
        alternativeFund: ai.alternativeFund
      }
    }
    logTrustWarn(
      `Per-row fallback for ${row.isin}: ${aiFailed ? 'plan-level AI failed' : 'no matching ISIN in AI rows'} (aiByIsin size=${aiByIsin.size})`
    )
    return applyFallbackRow(row, card, macroSummary)
  })

  const buyScores = enrichedAllocations
    .filter(isBuyRow)
    .map((r) => r.confidenceScore ?? 50)
  let overallConfidence =
    buyScores.length > 0
      ? Math.round(buyScores.reduce((a, b) => a + b, 0) / buyScores.length)
      : 50

  const prismaForTrust = await getPrisma()
  const holdingsForAge = await prismaForTrust.holding.findMany({
    where: { status: { not: 'EXITED' } }
  })
  const priceAgeHours = computeHoldingsPriceAgeHours(holdingsForAge)
  const fxResult = await getFXRates()
  const baseDataQuality = calculateConfidence(
    priceAgeHours,
    fxResult.ageHours,
    holdingsForAge.filter((h) => !h.purchaseStartDate).length,
    portfolioCtx.monthsOfHistory
  )
  const macroConfidence = await calculateMacroAwareConfidence(
    baseDataQuality,
    macro,
    macroStale
  )
  let trustScore = macroConfidence.score
  const trustDeductions = [...macroConfidence.reasons]

  let cardPenalty = 0
  for (const card of fundCards.values()) {
    if (card && card.dataQuality < 40) cardPenalty += 10
  }
  if (cardPenalty > 0) {
    const pen = Math.min(20, cardPenalty)
    trustScore -= pen
    trustDeductions.push(`low fund card data quality (−${pen})`)
  }
  if (aiFailed) {
    trustScore -= 25
    trustDeductions.push('AI enrichment unavailable')
  }
  if (portfolioCtx.monthsOfHistory < 3) {
    trustScore -= 10
    trustDeductions.push('under 3 months portfolio history')
  }
  trustScore = Math.max(0, Math.min(100, Math.round(trustScore)))

  if (trustScore < 50) {
    overallConfidence = Math.min(overallConfidence, 60)
  }

  const planWarnings = [...(aiParsed?.planWarnings ?? [])]
  if (macroStale) planWarnings.push('Macro pulse is stale (>26 hours)')
  if (aiFailed) planWarnings.push('AI rationale unavailable — using rule-based fallback')

  const rowFlagSamples: string[] = []
  for (const r of enrichedAllocations.filter(isBuyRow)) {
    if (r.riskFlags?.length) rowFlagSamples.push(r.riskFlags[0]!)
  }

  const confidenceReason = buildConfidenceReason({
    overallConfidence,
    trustScore,
    buyCount: buyRows.length,
    cardsWithData: [...fundCards.values()].filter(Boolean).length,
    macro,
    macroStale,
    aiFailed,
    trustDeductions,
    rowFlags: rowFlagSamples
  })

  const overallRationale = aiFailed
    ? 'Enrichment used rule-based fallbacks — base V6 allocation logic still applies. ' +
      (macroSummary ?? 'Review macro and fund cards for context.')
    : aiParsed?.overallRationale ?? 'Plan generated with trust-layer context.'

  logTrust(
    `Plan ${plan.id} enriched trust=${trustScore} confidence=${overallConfidence} ai=${aiFailed ? 'fallback' : 'live'}`
  )

  const enrichedPlanRecord = {
    ...plan,
    trustScore,
    overallRationale,
    overallConfidence,
    confidenceReason,
    planWarnings
  }

  void import('../learning/learningLoop').then(({ recordPlanRecommendations }) =>
    recordPlanRecommendations(enrichedPlanRecord, enrichedAllocations)
  )

  return {
    macroPulseId: macro?.id ?? null,
    macroSummary,
    overallRationale,
    overallConfidence,
    confidenceReason,
    planWarnings,
    trustScore,
    enrichedAllocations,
    usedAi: !aiFailed
  }
}

export type TrustBreakdown = {
  trustScore: number | null
  overallConfidence: number | null
  confidenceReason: string | null
  macroSnapshot: MacroPulse | null
  macroSummary: string | null
  fundCards: Record<string, FundIntelligenceCard | null>
  planWarnings: string[]
  rowBreakdown: Array<{
    index: number
    type: string
    isin?: string
    destination?: string
    amountCzk: number
    aiRationale?: string
    confidenceScore?: number
    evidenceSummary?: string
    riskFlags?: string[]
    scenarioBull?: string
    scenarioBear?: string
    alternativeFund?: string | null
    reason: string
  }>
  usedAi: boolean
}

export async function getTrustBreakdownForPlan(plan: AllocationPlan): Promise<TrustBreakdown> {
  const { parsePlanAllocations } = await import('../../lib/allocationPlanSchema')
  const rows = parsePlanAllocations(plan.allocations)
  const buyIsins = rows.filter(isBuyRow).map((r) => r.isin).filter(Boolean) as string[]

  const fundCards: Record<string, FundIntelligenceCard | null> = {}
  await Promise.all(
    buyIsins.map(async (isin) => {
      fundCards[isin] = await getFundIntelligenceCard(isin).catch(() => null)
    })
  )

  const macro = plan.macroPulseId
    ? await (await getPrisma()).macroPulse.findUnique({ where: { id: plan.macroPulseId } })
    : await getLatestMacroPulse()

  const rowBreakdown = rows.map((row, index) => {
    const base = {
      index,
      type: row.type,
      amountCzk: row.amountCzk,
      reason: row.reason
    }
    if (!isBuyRow(row)) return base
    return {
      ...base,
      isin: row.isin,
      destination: row.destination,
      aiRationale: row.aiRationale,
      confidenceScore: row.confidenceScore,
      evidenceSummary: row.evidenceSummary,
      riskFlags: row.riskFlags,
      scenarioBull: row.scenarioBull,
      scenarioBear: row.scenarioBear,
      alternativeFund: row.alternativeFund
    }
  })

  return {
    trustScore: plan.trustScore,
    overallConfidence: plan.overallConfidence,
    confidenceReason: plan.confidenceReason,
    macroSnapshot: macro,
    macroSummary: plan.macroSummary,
    fundCards,
    planWarnings: plan.planWarnings ?? [],
    rowBreakdown,
    usedAi: Boolean(plan.overallRationale && !plan.overallRationale.includes('fallback'))
  }
}

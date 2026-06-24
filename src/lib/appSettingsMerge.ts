import type { AppSettings, Prisma, PrismaClient } from '@prisma/client'
import { num, type MoneyInput } from './money'
import {
  INDIA_NIFTY_EXPECTED_RETURN_PCT_DEFAULT,
  INDIA_REPATRIATE_EXPECTED_RETURN_PCT_DEFAULT,
  INVESTABLE_INCOME_FRACTION_FALLBACK_DEFAULT
} from './appConstants'

const DEFAULT_ID = 'default'

/** Ensures `AppSettings` row exists (copies numeric toggles from legacy `Settings` once). */
export async function ensureAppSettings(prisma: PrismaClient): Promise<void> {
  let existing: { id: string } | null = null
  try {
    existing = await prisma.appSettings.findUnique({ where: { id: DEFAULT_ID } })
  } catch {
    return
  }
  if (existing) return
  const leg = await prisma.settings.findFirst({ orderBy: { createdAt: 'asc' } })
  const aiKey =
    leg?.aiProvider === 'anthropic' ? 'ai.anthropic' : leg?.aiProvider === 'openai' ? 'ai.openai' : null
  try {
    await prisma.appSettings.create({
    data: {
      id: DEFAULT_ID,
      themeMode: 'AUTO',
      displayCurrency: 'CZK',
      defaultAiProviderKey: aiKey,
      riskProfile: (leg?.riskProfile && leg.riskProfile.trim()) || 'MODERATE',
      alertsEnabled: leg?.alertsEnabled ?? true,
      monthlyLetterEnabled: leg?.monthlyLetterEnabled ?? true,
      telegramDigestHour: 8,
      telegramDigestMinute: 0,
      telegramPlanNotify: true,
      salaryAutoPlanEnabled: true,
      confidenceEnabled: leg?.confidenceEnabled ?? true,
      taxFreeWindowAllowsBuy: leg?.taxFreeWindowAllowsBuy ?? false,
      targetEquityPct: leg?.targetEquityPct ?? 65,
      targetBondsPct: leg?.targetBondsPct ?? 25,
      targetCashPct: leg?.targetCashPct ?? 10,
      targetWealthCzk: leg?.targetWealthCzk ?? undefined,
      targetDate: leg?.targetDate ?? undefined,
      cronExecutionRetentionDays: leg?.cronExecutionRetentionDays ?? 90,
      systemHealthRetentionDays: leg?.systemHealthRetentionDays ?? 60,
      emailPreviewRetentionDays: leg?.emailPreviewRetentionDays ?? 30,
      alertLogDismissedRetentionDays: leg?.alertLogDismissedRetentionDays ?? 90,
      onboardingComplete: leg?.onboardingComplete ?? false,
      timezone: leg?.timezone ?? 'Europe/Prague',
      autoIngestEmails: leg?.autoIngestEmails ?? false,
      inactionIdleRatePct: 3.0,
      inactionMarketRatePct: 10.0,
      emergencyFundMonths: 6,
      retirementCorpusTargetCzk: 0,
      investableIncomeFractionFallback: INVESTABLE_INCOME_FRACTION_FALLBACK_DEFAULT,
      indiaNiftyExpectedReturnPct: INDIA_NIFTY_EXPECTED_RETURN_PCT_DEFAULT,
      indiaRepatriateExpectedReturnPct: INDIA_REPATRIATE_EXPECTED_RETURN_PCT_DEFAULT
    }
  })
  } catch {
    /* table missing until migration */
  }
}

export type MergedSettings = {
  targetEquityPct: number
  targetBondsPct: number
  targetCashPct: number
  targetWealthCzk: number | null
  targetDate: Date | null
  riskProfile: string
  alertsEnabled: boolean
  monthlyLetterEnabled: boolean
  confidenceEnabled: boolean
  taxFreeWindowAllowsBuy: boolean
  onboardingComplete: boolean
  timezone: string
  cronExecutionRetentionDays: number
  systemHealthRetentionDays: number
  emailPreviewRetentionDays: number
  alertLogDismissedRetentionDays: number
  autoIngestEmails: boolean
  themeMode: string
  displayCurrency: string
  defaultAiProviderKey: string | null
  aiDebugLogging: boolean
  minSellThresholdCzk: number
  /** 0 = unset — no synthetic corpus floor for AI / property heuristics. */
  retirementCorpusTargetCzk: number
  investableIncomeFractionFallback: number
  indiaNiftyExpectedReturnPct: number
  indiaRepatriateExpectedReturnPct: number
}

/** Finances / UserProfile risk wins over AppSettings copy of legacy Settings (Area 2). */
export function mergeRiskProfileLayers(
  userProfileRisk: string | null | undefined,
  appRisk: string | null | undefined,
  legacyRisk: string | null | undefined
): string {
  const u = userProfileRisk?.trim()
  if (u) return u
  const a = appRisk?.trim()
  if (a) return a
  return legacyRisk?.trim() || 'MODERATE'
}

/** Allocation + toggles: AppSettings wins when present; falls back to legacy Settings. */
export async function getMergedSettings(prisma: PrismaClient): Promise<MergedSettings> {
  await ensureAppSettings(prisma)
  let app: AppSettings | null = null
  try {
    app = await prisma.appSettings.findUnique({ where: { id: DEFAULT_ID } })
  } catch {
    app = null
  }
  const userProfilePromise =
    typeof prisma.userProfile?.findUnique === 'function'
      ? prisma.userProfile.findUnique({ where: { id: 'default' } }).catch(() => null)
      : Promise.resolve(null)
  const [leg, userProfile] = await Promise.all([
    prisma.settings.findFirst({ orderBy: { createdAt: 'asc' } }),
    userProfilePromise
  ])
  const mergedRisk = mergeRiskProfileLayers(userProfile?.riskProfile, app?.riskProfile, leg?.riskProfile)
  if (!app) {
    return {
      targetEquityPct: num(leg?.targetEquityPct ?? 65),
      targetBondsPct: num(leg?.targetBondsPct ?? 25),
      targetCashPct: num(leg?.targetCashPct ?? 10),
      targetWealthCzk: leg?.targetWealthCzk != null ? num(leg.targetWealthCzk) : null,
      targetDate: leg?.targetDate ?? null,
      riskProfile: mergedRisk,
      alertsEnabled: leg?.alertsEnabled ?? true,
      monthlyLetterEnabled: leg?.monthlyLetterEnabled ?? true,
      confidenceEnabled: leg?.confidenceEnabled ?? true,
      taxFreeWindowAllowsBuy: leg?.taxFreeWindowAllowsBuy ?? false,
      onboardingComplete: leg?.onboardingComplete ?? false,
      timezone: leg?.timezone || 'Europe/Prague',
      cronExecutionRetentionDays: leg?.cronExecutionRetentionDays ?? 90,
      systemHealthRetentionDays: leg?.systemHealthRetentionDays ?? 60,
      emailPreviewRetentionDays: leg?.emailPreviewRetentionDays ?? 30,
      alertLogDismissedRetentionDays: leg?.alertLogDismissedRetentionDays ?? 90,
      autoIngestEmails: leg?.autoIngestEmails ?? false,
      themeMode: 'AUTO',
      displayCurrency: 'CZK',
      defaultAiProviderKey:
        leg?.aiProvider === 'anthropic' ? 'ai.anthropic' : leg?.aiProvider === 'openai' ? 'ai.openai' : null,
      aiDebugLogging: false,
      minSellThresholdCzk: 1000,
      retirementCorpusTargetCzk: 0,
      investableIncomeFractionFallback: INVESTABLE_INCOME_FRACTION_FALLBACK_DEFAULT,
      indiaNiftyExpectedReturnPct: INDIA_NIFTY_EXPECTED_RETURN_PCT_DEFAULT,
      indiaRepatriateExpectedReturnPct: INDIA_REPATRIATE_EXPECTED_RETURN_PCT_DEFAULT
    }
  }
  const pick = <T>(a: T | null | undefined, b: T | null | undefined, d: T): T =>
    a !== undefined && a !== null ? (a as T) : b !== undefined && b !== null ? (b as T) : d

  return {
    targetEquityPct: num(app.targetEquityPct ?? leg?.targetEquityPct ?? 65),
    targetBondsPct: num(app.targetBondsPct ?? leg?.targetBondsPct ?? 25),
    targetCashPct: num(app.targetCashPct ?? leg?.targetCashPct ?? 10),
    targetWealthCzk: app.targetWealthCzk != null ? num(app.targetWealthCzk) : leg?.targetWealthCzk != null ? num(leg.targetWealthCzk) : null,
    targetDate: app.targetDate ?? leg?.targetDate ?? null,
    riskProfile: mergedRisk,
    alertsEnabled: app.alertsEnabled,
    monthlyLetterEnabled: app.monthlyLetterEnabled,
    confidenceEnabled: app.confidenceEnabled,
    taxFreeWindowAllowsBuy: app.taxFreeWindowAllowsBuy,
    onboardingComplete: pick(app.onboardingComplete, leg?.onboardingComplete, false),
    timezone: app.timezone || leg?.timezone || 'Europe/Prague',
    cronExecutionRetentionDays: app.cronExecutionRetentionDays ?? leg?.cronExecutionRetentionDays ?? 90,
    systemHealthRetentionDays: app.systemHealthRetentionDays ?? leg?.systemHealthRetentionDays ?? 60,
    emailPreviewRetentionDays: app.emailPreviewRetentionDays ?? leg?.emailPreviewRetentionDays ?? 30,
    alertLogDismissedRetentionDays:
      app.alertLogDismissedRetentionDays ?? leg?.alertLogDismissedRetentionDays ?? 90,
    autoIngestEmails: pick(app.autoIngestEmails, leg?.autoIngestEmails, false),
    themeMode: app.themeMode || 'AUTO',
    displayCurrency: app.displayCurrency || 'CZK',
    defaultAiProviderKey: app.defaultAiProviderKey ?? null,
    aiDebugLogging: app.aiDebugLogging ?? false,
    minSellThresholdCzk: (() => {
      const raw = (app as unknown as { minSellThresholdCzk?: MoneyInput | null }).minSellThresholdCzk
      return raw != null ? num(raw) : 1000
    })(),
    retirementCorpusTargetCzk: num(app.retirementCorpusTargetCzk ?? 0),
    investableIncomeFractionFallback:
      app.investableIncomeFractionFallback != null &&
      Number.isFinite(Number(app.investableIncomeFractionFallback))
        ? Number(app.investableIncomeFractionFallback)
        : INVESTABLE_INCOME_FRACTION_FALLBACK_DEFAULT,
    indiaNiftyExpectedReturnPct:
      app.indiaNiftyExpectedReturnPct != null && Number.isFinite(Number(app.indiaNiftyExpectedReturnPct))
        ? Number(app.indiaNiftyExpectedReturnPct)
        : INDIA_NIFTY_EXPECTED_RETURN_PCT_DEFAULT,
    indiaRepatriateExpectedReturnPct:
      app.indiaRepatriateExpectedReturnPct != null &&
      Number.isFinite(Number(app.indiaRepatriateExpectedReturnPct))
        ? Number(app.indiaRepatriateExpectedReturnPct)
        : INDIA_REPATRIATE_EXPECTED_RETURN_PCT_DEFAULT
  }
}

export function appSettingsPatchData(body: Record<string, unknown>): Prisma.AppSettingsUpdateInput {
  const d: Prisma.AppSettingsUpdateInput = {}
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : undefined)
  const bool = (k: string) => (typeof body[k] === 'boolean' ? (body[k] as boolean) : undefined)
  const numOrDec = (k: string) => body[k]

  if (str('themeMode') !== undefined) d.themeMode = str('themeMode')
  if (str('displayCurrency') !== undefined) d.displayCurrency = str('displayCurrency')
  if (body.defaultAiProviderKey !== undefined) {
    const raw = body.defaultAiProviderKey
    d.defaultAiProviderKey = raw == null || raw === '' ? null : String(raw)
  }
  if (str('riskProfile') !== undefined) d.riskProfile = str('riskProfile')
  if (bool('alertsEnabled') !== undefined) d.alertsEnabled = bool('alertsEnabled')
  if (bool('monthlyLetterEnabled') !== undefined) d.monthlyLetterEnabled = bool('monthlyLetterEnabled')
  const dExt = d as Record<string, unknown>
  if (bool('telegramPlanNotify') !== undefined) dExt.telegramPlanNotify = bool('telegramPlanNotify')
  if (bool('salaryAutoPlanEnabled') !== undefined) dExt.salaryAutoPlanEnabled = bool('salaryAutoPlanEnabled')
  if (bool('confidenceEnabled') !== undefined) d.confidenceEnabled = bool('confidenceEnabled')
  if (typeof body.telegramDigestHour === 'number') {
    dExt.telegramDigestHour = Math.min(23, Math.max(0, Math.floor(body.telegramDigestHour)))
  }
  if (typeof body.telegramDigestMinute === 'number') {
    dExt.telegramDigestMinute = Math.min(59, Math.max(0, Math.floor(body.telegramDigestMinute)))
  }
  if (bool('taxFreeWindowAllowsBuy') !== undefined) d.taxFreeWindowAllowsBuy = bool('taxFreeWindowAllowsBuy')
  if (bool('aiDebugLogging') !== undefined) d.aiDebugLogging = bool('aiDebugLogging')
  if (bool('dashboardAuthEnabled') !== undefined) d.dashboardAuthEnabled = bool('dashboardAuthEnabled')
  if (bool('onboardingComplete') !== undefined) d.onboardingComplete = bool('onboardingComplete')
  if (str('timezone') !== undefined) d.timezone = str('timezone')
  if (bool('autoIngestEmails') !== undefined) d.autoIngestEmails = bool('autoIngestEmails')
  if (numOrDec('targetEquityPct') !== undefined) d.targetEquityPct = numOrDec('targetEquityPct') as never
  if (numOrDec('targetBondsPct') !== undefined) d.targetBondsPct = numOrDec('targetBondsPct') as never
  if (numOrDec('targetCashPct') !== undefined) d.targetCashPct = numOrDec('targetCashPct') as never
  if (body.targetWealthCzk !== undefined) d.targetWealthCzk = body.targetWealthCzk as never
  if (body.targetDate !== undefined) d.targetDate = body.targetDate ? new Date(String(body.targetDate)) : null
  if (str('accentColor') !== undefined) {
    const ac = String(body.accentColor).toUpperCase()
    ;(d as Record<string, unknown>).accentColor = ac
  }
  if (body.customCategories !== undefined && Array.isArray(body.customCategories)) {
    ;(d as Record<string, unknown>).customCategories = body.customCategories as never
  }
  if (typeof body.cronExecutionRetentionDays === 'number') d.cronExecutionRetentionDays = body.cronExecutionRetentionDays
  if (typeof body.systemHealthRetentionDays === 'number') d.systemHealthRetentionDays = body.systemHealthRetentionDays
  if (typeof body.emailPreviewRetentionDays === 'number') d.emailPreviewRetentionDays = body.emailPreviewRetentionDays
  if (typeof body.alertLogDismissedRetentionDays === 'number')
    d.alertLogDismissedRetentionDays = body.alertLogDismissedRetentionDays
  if (numOrDec('minSellThresholdCzk') !== undefined) {
    ;(d as Record<string, unknown>).minSellThresholdCzk = numOrDec('minSellThresholdCzk')
  }
  if (typeof body.inactionIdleRatePct === 'number') {
    const v = body.inactionIdleRatePct
    if (v >= 0 && v <= 50) (d as Record<string, unknown>).inactionIdleRatePct = v
  }
  if (typeof body.inactionMarketRatePct === 'number') {
    const v = body.inactionMarketRatePct
    if (v >= 0 && v <= 50) (d as Record<string, unknown>).inactionMarketRatePct = v
  }
  if (typeof body.emergencyFundMonths === 'number') {
    const v = Math.floor(body.emergencyFundMonths)
    if (v >= 1 && v <= 36) (d as Record<string, unknown>).emergencyFundMonths = v
  }
  if (body.retirementCorpusTargetCzk !== undefined && body.retirementCorpusTargetCzk !== null) {
    const v = Number(body.retirementCorpusTargetCzk)
    if (Number.isFinite(v) && v >= 0 && v <= 1_000_000_000) {
      ;(d as Record<string, unknown>).retirementCorpusTargetCzk = v
    }
  }
  if (typeof body.investableIncomeFractionFallback === 'number') {
    const v = body.investableIncomeFractionFallback
    if (v >= 0.05 && v <= 0.95) (d as Record<string, unknown>).investableIncomeFractionFallback = v
  }
  if (typeof body.indiaNiftyExpectedReturnPct === 'number') {
    const v = body.indiaNiftyExpectedReturnPct
    if (v >= 0 && v <= 30) (d as Record<string, unknown>).indiaNiftyExpectedReturnPct = v
  }
  if (typeof body.indiaRepatriateExpectedReturnPct === 'number') {
    const v = body.indiaRepatriateExpectedReturnPct
    if (v >= 0 && v <= 25) (d as Record<string, unknown>).indiaRepatriateExpectedReturnPct = v
  }
  return d
}

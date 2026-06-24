/**
 * Central place for **acceptable** numeric / string defaults used across PIE V7.
 *
 * - Values here are still “hardcoded” until moved to AppSettings / env / DB.
 * - Prefer reading `UserProfile`, `AppSettings`, `MacroPulse`, `FXRate`, or integrations
 *   for anything user- or market-specific.
 *
 * See `docs/HARDCODED-AUDIT.md` for what should become configurable vs what can stay.
 */

/** When `FXRate` rows are missing or fetch fails — conservative stale placeholders. */
export const FX_FALLBACK_RATES = { EURCZK: 24.5, EURINR: 89.0 } as const

/** Shape used by several `.catch(() => …)` fallbacks next to live FX. */
export function fxRatesFallbackResponse(ageHours = 0): {
  EURCZK: number
  EURINR: number
  source: 'fallback'
  ageHours: number
} {
  return { ...FX_FALLBACK_RATES, source: 'fallback', ageHours }
}

/** Inaction cost card: idle cash assumed savings yield (annual, decimal). */
export const INACTION_IDLE_SAVINGS_RATE_ANNUAL = 0.03

/** Inaction cost card: counterfactual “deployed to markets” yield (annual, decimal). Not a forecast. */
export const INACTION_MARKET_ASSUMPTION_RATE_ANNUAL = 0.1

/** Minimum conviction (0–100) before a fund may appear as a BUY recommendation. */
export const MIN_CONVICTION_TO_RECOMMEND = 70

/** If `MacroPulse.cnbRate` is missing — annual % used only inside Sharpe denominator. */
export const CNB_POLICY_RATE_FALLBACK_ANNUAL_PCT = 3.5

/** Legacy NAV import path: constant risk-free subtracted in simplified Sharpe (annual decimal). */
export const LEGACY_NAV_IMPORT_RISK_FREE_ANNUAL = 0.02

/** US-style trading days per year for annualized vol / Sharpe scaling. */
export const TRADING_DAYS_PER_YEAR = 252

/** Default emergency fund target when profile has none — `fixed * multiplier` also used in planner. */
export const EMERGENCY_FUND_MONTHS_OF_FIXED_EXPENSES = 6

/** Excel / dev import defaults when creating a profile from spreadsheet (not production onboarding). */
export const DEV_IMPORT_DEFAULT_DATE_OF_BIRTH_ISO = '1994-05-31'
export const DEV_IMPORT_DEFAULT_EMERGENCY_FUND_CZK = 120_000
export const DEV_IMPORT_DEFAULT_RETIREMENT_AGE = 50
export const DEV_IMPORT_DEFAULT_SALARY_DAY = 15

/**
 * Never use a real person's date of birth as a runtime fallback for projections or AI.
 * Pension / retirement flows must require `UserProfile.dateOfBirth` (see `monthlyCommand`, reports).
 * Dev spreadsheet import may still stamp `DEV_IMPORT_DEFAULT_DATE_OF_BIRTH_ISO` when the sheet omits DOB.
 */

/** Legacy numeric default for dev import only — not for live pension math when profile is incomplete. */
export const PROFILE_FALLBACK_RETIREMENT_AGE = 50

/** AppSettings / India deployment: illustrative Nifty assumption when DB column missing (not personal data). */
export const INDIA_NIFTY_EXPECTED_RETURN_PCT_DEFAULT = 13

/** AppSettings / India deployment: illustrative repatriation return when DB column missing. */
export const INDIA_REPATRIATE_EXPECTED_RETURN_PCT_DEFAULT = 8

/** AppSettings: fraction of net income used for AI SIP estimate when holdings SIP is zero (0.30 = 30%). */
export const INVESTABLE_INCOME_FRACTION_FALLBACK_DEFAULT = 0.3

/** Sleeping-money heuristics — amounts in CZK. */
export const SLEEPING_MONEY_MOVE_CAP_CZK = 200_000
export const SLEEPING_MONEY_EMERGENCY_TARGET_FALLBACK_CZK = 200_000

/** Urgency ladder for sleeping-cash signal (exclusive upper bounds for bands). */
export const SLEEPING_MONEY_URGENCY_INFO_BELOW_CZK = 50_000
export const SLEEPING_MONEY_URGENCY_WARN_BELOW_CZK = 200_000

/** Wealth deployment floor example (CZK) — liquidity buffer logic. */
export const WEALTH_DEPLOYMENT_EXAMPLE_FLOOR_BUFFER_CZK = 75_000

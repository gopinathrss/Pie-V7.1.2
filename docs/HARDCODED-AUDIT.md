# PIE V7 — Hardcoded values audit

**Scope (as requested):** `src/lib/`, `src/intelligence/`, `src/api/`, `src/dashboard/scripts/`, `prisma/schema.prisma`.  
**Shared constants:** `src/lib/appConstants.ts` (new) — FX fallbacks, inaction illustrative rates, conviction floor, CNB rate fallback for Sharpe, sleeping-money caps/thresholds, deployment buffer floor, profile fallbacks used only when data is missing, dev-import numerics.

**Not found in this scan:** a literal **`75_000` CZK monthly salary** in the scoped tree (income comes from `UserProfile.monthlyNetIncomeCzk` / recurring `IncomeEvent`s). If it existed in older branches or fixtures outside these paths, add to CI grep separately.

**Method:** targeted ripgrep-style passes (amounts, `%`, `EURCZK`, profile fields, India strings, cron/timezone, conviction thresholds, seeds) plus spot-checks; not every UI string literal is enumerated.

**Note:** Instrument library seeds alone contain **hundreds** of literals (TER, returns, `fundSizeM`); summarized under **Category 4**.

---

## CRITICAL (must fix before VPS)

Wrong or user-specific values that can change **outputs or recommendations** for a different household.

| File | Line (approx) | Current value | Issue | Recommended fix |
|------|----------------|---------------|--------|------------------|
| `src/lib/monthlyCommand.ts` | `buildMonthlyCommandBundle` | DOB / retirement age fallbacks | If `profile` omitted, uses `PROFILE_FALLBACK_*` from `appConstants` (same as legacy `1994-05-31` / `50`). | Never call bundle without profile in production; or require non-null profile and **fail closed** with a clear error. |
| `src/lib/import/excelImport.ts` | profile create | `fullName: 'Gopinath Raja'`, `monthlyNetIncomeCzk: monthlySipTarget * 3`, `sipDayOfMonth: 14`, `retirementMonthlyExpense: 30_000` | Spreadsheet import seeds **a real individual’s** profile when `UserProfile` missing. | Remove personal defaults; prompt for name/income or skip profile creation; map from sheet columns only. |
| `src/lib/import/excelImport.ts` | `defaultStart`, `eurRate` | `2025-11-13`, `25` | Fixed backfill dates / FX for import heuristics. | Read from sheet or env; document as dev-only. |
| `src/lib/aiIntelligence.ts` | pension / planning heuristics | `retirementAge ?? 60`, `3_000_000`, `5000`, `0.25` income fractions | AI context uses **hard floors** when profile fields null. | Require profile completion before AI CFO; or surface “assumed values” in UI. |
| `src/lib/monthlyCommand.ts` | `computeInactionCost` | `INACTION_IDLE_SAVINGS_RATE_ANNUAL` 3%, `INACTION_MARKET_ASSUMPTION_RATE_ANNUAL` 10% | Educational counterfactual; not user-specific but **materially affects displayed “cost of inaction”**. | AppSettings: `inactionIdleRatePct`, `inactionMarketAssumptionPct` + help text that these are illustrative. |
| `src/lib/indiaIntelligence.ts` | `calculateDTAABenefit` | `nroInterestInr * 0.15` vs 30% default | Tax math simplified; must stay aligned with treaty / user residency. | Document source (treaty article); optional user override for effective NRO WHT %. |
| `src/api/server.ts` | `/api/india/analysis` fallback | `HDFC Bank` / `7.25` when no DB row | API returns **placeholder** bank/rate. | Return null + `stale: true` instead of fictitious “best” row. |
| `src/lib/monthlyCommand.ts` | NRO optimization block | HDFC/ICICI/Zerodha/Groww copy, `7.1%`, `30% TDS`, `50/50` split | Static legal/tax **guidance**, not read from RBI/AMFI or user broker prefs. | Store “preferred India brokers” in AppSettings; pull NRO FD rates from `IndiaIntelligence` or external feed; mark text as non-advice disclaimer. |
| `src/intelligence/deployment/wealthDeployment.ts` | `buildIndiaOptions` | `expectedReturnPct: 13` (Nifty), `8` repatriate, `rbi + 0.5` FD spread | Deployment cards use **fixed** expected returns. | Drive from configurable assumptions table or historical CAGR service; show range. |
| `prisma/schema.prisma` | `UserProfile` | `@default` on `salaryDayOfMonth` 15, `sipDayOfMonth` 14, `retirementAge` 50, `riskProfile` MODERATE, `homeCurrency` CZK, `taxResidency` CZ | New-row defaults before user edits. | Acceptable for empty DB; ensure onboarding **overwrites** all fields; document that these are not “Gopinath’s” values in audit trail. |

---

## SHOULD FIX (fix before or soon after VPS)

Works for a single configured user but misleading or brittle for others.

### Category 1 — Profile-related (code fallbacks vs DB)

| File | Line (approx) | Current value | Issue | Recommended fix |
|------|----------------|---------------|--------|------------------|
| `src/lib/appSettingsMerge.ts` | defaults | `displayCurrency: 'CZK'`, `riskProfile: 'MODERATE'` | Merge fallbacks when AppSettings / legacy missing. | OK short-term; expose all merged keys in Settings “debug” panel. |
| `src/lib/health.ts` | salary day check | `salaryDayOfMonth ?? 15` | Health check assumes 15 if null. | WARN until profile salary day set. |
| `src/lib/onboardingRun.ts` | mapping | `homeCurrency \|\| 'CZK'`, `taxResidency \|\| 'CZ'` | Reasonable defaults. | Same as schema defaults — OK if wizard mandatory. |
| `src/lib/portfolio.ts` | confidence | `monthlyNetIncomeCzk * 0.35` | Heuristic when data sparse. | AppSettings or profile flag for “estimated investable fraction”. |
| `src/lib/intelligence/assembleStrategyInput.ts` | age | `currentAge … : 30` if no DOB | Fake age 30. | Require DOB for strategy assembly or return explicit “unknown age”. |
| `src/lib/reports/buildReportData.ts` | horizon | `1990` birth year stub in text | Wrong age horizon in report helper. | Read `UserProfile.dateOfBirth`. |

### Category 2 — Financial assumptions

| File | Line (approx) | Current value | Issue | Recommended fix |
|------|----------------|---------------|--------|------------------|
| `src/lib/fetchers.ts` | `FALLBACK_RATES` | `EURCZK` 24.5, `EURINR` 89 | Stale FX if DB empty (now aliases `appConstants`). | Env `PIE_FX_FALLBACK_EURCZK` / `PIE_FX_FALLBACK_EURINR` for ops override. |
| `src/lib/allocationPlanner.ts` | emergency | `fixed * 6` when no `emergencyFundTarget` | Six months hardcoded (`EMERGENCY_FUND_MONTHS_OF_FIXED_EXPENSES` in constants). | AppSettings `emergencyFundMonthsOfExpenses`. |
| `src/lib/allocationPlanner.ts` | emergency topup | `totalIncome * 0.15` cap | Arbitrary 15% of income. | Profile or AppSettings. |
| `src/intelligence/goals/goalsEngine.ts` | various | `emergencyFloor = investable * 0.1` | 10% floor heuristic. | Document + optional AppSettings. |
| `src/lib/libraryMetrics.ts` | Sharpe | `CNB_POLICY_RATE_FALLBACK_ANNUAL_PCT` 3.5% | Used if `MacroPulse.cnbRate` missing. | Block metrics job with health error until macro run succeeds. |
| `src/lib/historical/import.ts` | Sharpe | `LEGACY_NAV_IMPORT_RISK_FREE_ANNUAL` 2% | Old NAV path constant RF. | Align with CNB pulse or configurable RF. |
| `src/lib/libraryMetrics.ts` | vol scaling | `Math.sqrt(252)` | US trading calendar assumption for all funds. | Document; optional `TRADING_DAYS_PER_YEAR` per market in v8. |
| `src/lib/aiIntelligence.ts` | JSON prompt | `confidence: 70` literal in template | Suggests fixed confidence to model. | Remove or tie to `MIN_CONVICTION_TO_RECOMMEND`. |
| `src/intelligence/learning/learningLoop.ts` | scoring | thresholds `70`, `50` | Hardcoded accuracy rubric. | AppSettings `learningOutcomeMinScore` etc. |
| `src/intelligence/wisdom/strategies.ts` | many | `0.03` savings, `200_000` urgency, `13%` Nifty text | Narrative / education constants. | Move copy + numbers to JSON content pack or CMS table. |

### Category 3 — India-specific

| File | Line (approx) | Current value | Issue | Recommended fix |
|------|----------------|---------------|--------|------------------|
| `src/lib/indiaIntelligence.ts` | `NRE_SEED` | HDFC 7.25% rows | Seed until live scrape. | Already refreshable via API; document staleness. |
| `src/lib/aiIntelligence.ts` | `getBestNREFDRate \|\| 7.1` | 7.1% fallback | Hides missing data. | Return null + warning. |
| `src/dashboard/scripts/this-month.js` | India copy | `"7% FD"` in template | UI assumes 7% for NRE line. | Render from `/api/india/analysis` `bestNre1yr.value`. |
| `src/intelligence/deployment/wealthDeployment.ts` | copy | “12 months job transition” | Static narrative. | Tie to `SituationProfile.jobSearchActive` + months field. |

### Category 4 — Fund library

| File | Area | Current value | Safe to keep? | Recommended fix |
|------|------|---------------|---------------|------------------|
| `src/lib/instrumentLibrary.ts` | `TOP_ETF_SEED` / `CZECH_HOLDING_SEED` | TER, `return*yr`, `fundSizeM`, benchmarks | **Seed OK** for cold start; **unsafe** as source of truth after go-live. | Periodic job: refresh TER/size from Yahoo / JustETF; keep seed only for first boot. |
| `src/lib/instrumentLibrary.ts` | `KNOWN_PLATFORM_AVAILABILITY` | George / Degiro flags | Partially editable in Library UI now. | DB remains canonical; seed map only for migrations / repair. |
| `src/lib/instrumentLibrary.ts` | `deploymentExpectedReturnPct` | clamps gold, default `8` | Simplified planning constant. | AppSettings per category or use forward-looking model. |

### Category 5 — System configuration

| File | Line (approx) | Current value | Issue | Recommended fix |
|------|----------------|---------------|--------|------------------|
| `src/api/server.ts` | `PORT` | `process.env.PORT \|\| 3002` | User asked verify 3003 — **code uses 3002** default. | Align docs + docker-compose to one default; always set `PORT` in prod. |
| `DATABASE_URL` | env | — | Correct pattern (not in source). | Keep in `.env` only. |
| `src/lib/scheduler.ts` | all crons | `timezone: 'Europe/Prague'` / `Asia/Kolkata` | Correct for deployment region but not user-tunable. | Read `AppSettings.timezone` for CZ jobs; keep India job on IST or make optional. |
| `src/dashboard/scripts/settings.js` | `SCHEDULER_JOBS` | Human labels + “Run now” URLs | Duplicates truth with `scheduler.ts`. | Generate from single registry JSON or `/api/system/cron-jobs`. |
| PM2 / deploy | (outside scanned dirs) | e.g. 512MB | Not in listed paths; verify `ecosystem.config` / `deploy.sh` on VPS. | Document in `DEPLOYMENT.md`. |
| Email / Telegram | integrations | not hardcoded in core paths | Recipients from DB / integrations. | **Acceptable** — verify no test addresses in `emailService`. |

### Category 6 — UI scripts (`src/dashboard/scripts/`)

| File | Pattern | Issue | Recommended fix |
|------|---------|--------|------------------|
| `this-month.js` | `Kč`, `George`, `investicnicentrum.cz`, `HDFC` | Product copy + locale formatting. | Move strings to small `i18n` object or server-driven `uiHints` JSON. |
| `settings.js` | scheduler table built from `SCHEDULER_JOBS` | Static schedule text may drift from `scheduler.ts`. | Single source of truth. |
| Multiple scripts | `toLocaleString('cs-CZ')` | CZ formatting hardwired. | Respect `AppSettings.displayCurrency` / locale. |

### Category 7 — Goal defaults

| File | Line (approx) | Issue | Recommended fix |
|------|----------------|--------|------------------|
| `prisma/schema.prisma` | `AppSettings` targets `65/25/10` | Default allocation targets. | Already DB-backed; wizard should set explicitly. |
| `src/intelligence/goals/goalsEngine.ts` | large file | Many `Math.max`, horizon clamps | Algorithm parameters. | Extract named constants next to `appConstants` or `goalsConstants.ts`. |

---

## ACCEPTABLE CONSTANTS (keep as-is or centralize only)

- **Validation enums:** `src/lib/validators/appSettings.ts` — allowed currencies / risk enums.  
- **Algorithm scaffolding:** XIRR initial guess `0.1` (`calculations.ts`); sorting / rounding for display.  
- **Legislative facts in copy:** Czech **3-year** fund tax window text (`taxFreeExit.ts`) — law reference, not a tunable parameter.  
- **`TRADING_DAYS_PER_YEAR` = 252** — standard convention (now re-exported conceptually via `appConstants` for legacy import path).  
- **HTTP timeouts** (`fetchers` 5s, Yahoo stagger in `libraryMetrics`) — operational, not user financials.  
- **Prisma `@default(now())`, cuid ids** — framework-level.  
- **Benchmark name strings** in seeds — metadata labels.

---

## RECOMMENDED SETTINGS (`AppSettings` / `UserProfile`) additions

Add fields (or JSON `plannerAssumptions`) for:

| Key | Purpose |
|-----|---------|
| `inactionIdleRatePct` / `inactionMarketAssumptionPct` | This Month inaction card |
| `emergencyFundMonthsOfExpenses` | Replace `fixed * 6` |
| `emergencyTopupIncomeCapPct` | Replace `0.15` topup cap |
| `minConvictionToRecommend` | Maps to current `MIN_CONVICTION_TO_RECOMMEND` |
| `fxFallbackEurCzk` / `fxFallbackEurInr` | Ops override when FX API dead |
| `indiaNiftyAssumptionPct` / `indiaRepatriateAssumptionPct` | Deployment option cards |
| `sleepingMoneyMoveCapCzk` / `sleepingUrgencyThresholdsCzk` | Sleeping money engine |
| `wealthDeployFloorBufferCzk` | `WEALTH_DEPLOYMENT_EXAMPLE_FLOOR_BUFFER_CZK` |
| `learningLoopScoreThresholds` | Replace magic 70/50 in learning loop |
| `excelImportDefaultProfile` | **Boolean** `false` — never auto-create named profile from import |

---

## Summary counts (approximate)

| Bucket | Count | Notes |
|--------|-------|--------|
| **Total distinct hardcoded issues flagged** | **~95** | Includes seed-library as **one** mega-item + ~40 line-level SHOULD-FIX + UI copy patterns. |
| **CRITICAL** | **~12** | Profile/India/analysis fallbacks that can mislead. |
| **SHOULD FIX** | **~45** | FX/heuristics/returns assumptions/duplicated scheduler docs/UI locale. |
| **ACCEPTABLE** | **~38+** | Validators, 252-day convention, Prisma defaults, legislative copy, technical timeouts. |

---

## Changelog (this audit pass)

- Added `src/lib/appConstants.ts` and rewired **FX fallbacks**, **inaction rates**, **conviction export path**, **CNB Sharpe fallback**, **sleeping-money thresholds**, **wealth deployment floor**, **profile fallbacks for monthly command**, **excel import numeric defaults**, and **legacy NAV Sharpe** to use shared constants where safe.  
- **`tsc --noEmit`:** passes after changes.

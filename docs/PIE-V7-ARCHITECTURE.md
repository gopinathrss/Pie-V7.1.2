# PIE V7 — Complete Architecture Map

> **Generated from source** (`artha-v7` codebase, v7.0.0).  
> Primary entry: `src/api/server.ts` · Schema: `prisma/schema.prisma` · Planner: `src/lib/allocationPlanner.ts`

---

## 1. SYSTEM OVERVIEW

### Stack

| Layer | Technology |
|--------|------------|
| Runtime | Node.js (scripts use `node` with `--max-old-space-size=512`) |
| Language | TypeScript 6.x (`tsx` for dev, `tsc` → `dist/` for production `start`) |
| HTTP | Express 5.x |
| ORM | Prisma 6.x → PostgreSQL |
| Scheduler | `node-cron` (Europe/Prague default; AMFI job uses Asia/Kolkata) |
| Dashboard | Static HTML + vanilla JS under `src/dashboard/` |
| Charts | ECharts (vendor bundle) |
| Money | `decimal.js` via `src/lib/money.ts` (`num`, `d`, JSON serialization) |
| AI | `aiRouterAsk` (`src/lib/integrations/ai/router`) — Anthropic / OpenAI / Gemini via `IntegrationProvider` |

### Port configuration

- Default: **`PORT=3002`** (`src/api/server.ts` line `const PORT = process.env.PORT || 3002`).
- Dev: `npm run dev` → `tsx src/api/server.ts` with `.env` loaded via `--env-file=.env`.
- Local setups may override (e.g. `3003` in some environments).

### Environment variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `DATABASE_URL` | **Yes** | Personal/live PostgreSQL URL (`prismaProvider` throws if missing) |
| `DATABASE_URL_DEMO` | **Yes** | Separate DB for demo mode; must ≠ `DATABASE_URL` |
| `SESSION_SECRET` | **Yes** (prod) | Dashboard session cookie signing |
| `NODE_ENV` | Optional | `production` enables strict boot contract + static cache |
| `PORT` | Optional | HTTP listen port (default 3002) |
| `PIE_PUBLIC_URL` | Optional | OAuth redirects, emails; dev may infer from request |
| `PIE_SECRET_KEYFILE` / `PIE_SECRET_KEY_PATH` | Recommended | AES-256-GCM envelope for integration secrets |
| `FRED_API_KEY` | Optional | US Fed rate + US CPI in Macro Pulse (penalty if missing) |
| `OPENAI_API_KEY` | Optional | AI (prefer Settings → Integrations) |
| `ANTHROPIC_API_KEY` | Optional | AI / trust layer |
| `GEMINI_API_KEY` | Optional | AI |
| `SMTP_*` / `TELEGRAM_*` | Optional | Alerts, digests, plan-ready email |
| `EXCHANGE_RATE_API_KEY` | Optional | FX fetcher |
| `PIE_GOOGLE_OAUTH_*` | Optional | Gmail API mail |
| `PIE_DASHBOARD_AUTH` | Optional | `0` forces auth off (recovery) |
| `PIE_AUTH_BOOTSTRAP_KEY` | Optional | First-time dashboard password bootstrap |
| `PIE_JOB_SEARCH_ACTIVE` | Optional | Trust-layer AI prompt only (`!== '0'`); **not** the same as `SituationProfile.jobSearchActive` |
| `PIE_HEALTHZ_STRICT_AI` | Optional | `/healthz` fails if no AI provider |
| `PIE_SMTP_INSECURE_TLS` | Optional | Dev SMTP only |
| `ARTHA_TEST_DB_LIVE` | Test only | Enables DB-backed API tests |
| `APP_VERSION` / `APP_NAME` | Optional | Display metadata |

Demo routing: `getPrisma()` in `src/lib/prismaProvider.ts` reads `Settings.demoModeEnabled` (cached 5s) and returns `demoPrisma` or `realPrisma`.

### Startup sequence (`npm run dev` / production listen)

1. **Express app** — JSON body, `serializeJsonBody` on all `res.json`, dashboard auth routes + HTML/API gates.
2. **Route registration** — `registerCfoRoutes`, `registerAppSettingsRoutes`, `registerIntegrationsRoutes`, `registerStrategyRoutes`, `registerCapitalEfficiencyRoutes`, `registerGoalsRoutes`, `registerWisdomRoutes`, `registerInsightsRoutes`, inline routes in `server.ts`, email/OAuth/import routes.
3. **Async IIFE** (skipped when `NODE_ENV=test`):
   - `runBootContract({ realPrisma })` — env, DB `SELECT 1`, `AppSettings` row; **exits process in production on FAIL**.
   - `ensureFreshRatesIfStale()` — FX bootstrap.
   - `ensureMacroPulseIfStale()` — macro snapshot if stale.
   - `ensureMissingFundIntelligenceCards()` — cards for holdings/library ISINs.
   - `bootstrapIntegrationsFromEnvIfNeeded(realPrisma)` — seed integration providers from env.
   - `ensureAppSettings`, `refreshDashboardAuthEnabledFromDb`, `bootstrapSystemHealth`.
   - `seedLibraryWithTopETFs`, `seedNREFDRates`, optional `fetchRBIRate`.
   - **`startScheduler()`** — all cron jobs.
   - **`startTelegramBot()`** — if token present.
   - **`app.listen(PORT)`**.

### Scheduler jobs (`src/lib/scheduler.ts`)

All jobs wrap `runCronJob(name, fn)` → writes `CronExecution` ledger. Timezone **Europe/Prague** unless noted.

| Cron | Job name | What it does |
|------|----------|----------------|
| `0 7 2 * *` | `goals-projections-monthly` | `refreshAllGoalProjections()` for active `LifeGoal` rows |
| `0 3 1 * *` | `learning-loop-monthly` | `evaluatePastRecommendations()` → `LearningInsight` |
| `0 8 * * *` | `situation-awareness-daily` | `evaluateSituation()` → `SituationAlert` persist/dismiss |
| `0 7 * * 1-5` | `macro-pulse-daily` | `fetchAndStoreMacroPulse()` → `MacroPulse` |
| `0 6 * * 0` | `fund-intelligence-weekly` | `buildAllFundIntelligenceCards()` |
| `30 16 * * 1-5` | `fx-refresh-weekday` | `fetchAllRates()` → `FXRate` |
| `0 6 * * 1-5` | `morning-job-weekday` | `runMorningJob()` — FX, prices, triggers |
| `0 23 * * *` | `daily-snapshot` | `createDailySnapshot()` → `Snapshot` |
| `30 7 * * *` | `evaluate-strategies` | `runDailyStrategyEvaluation()` → `StrategySignal` |
| `0 */6 * * *` | `monitor-profit-caps` | `runCapProximityCheck()` |
| `0 6 1 * *` | `monthly-letter` | `generateAndSendMonthlyLetter()` if enabled |
| `0 2 * * 0` | `weekly-backup` | `runWeeklyBackup()` |
| `0 9 1 * *` | `eom-journal` | Advisor journal EOM review note |
| `0 6 * * *` | `salary-auto-plan` | On `salaryDayOfMonth + 1`: `generateMonthlyPlan(AUTO_CRON)` + email |
| `0 8 * * *` | `daily-digest` | Telegram/email digest |
| `30 14 * * *` | `amfi-navall-ingest` | **Asia/Kolkata** — India MF NAV |
| `0 17 * * 1-5` | `nav-refresh-czech` | `refreshAllCzechNavs()` |
| `0 2 1 * *` | `library-scores-monthly` | `refreshAllLibraryScores()` |
| `0 2 * * *` | `outcome-evaluation-daily` | `evaluatePendingOutcomes()` (legacy `RecommendationOutcome`) |
| `0 9-21 * * *` | `email-ingestion` | `runEmailIngestion()` hourly |
| `0 3 1 1,4,7,10 *` | `historical-nav-refresh-quarterly` | Bulk historical NAV import |
| `20 6 1 * *` | `monthly-report-smart` | Smart report generate + deliver |
| `30 6 1 1,4,7,10 *` | `quarterly-report-smart` | Quarterly report |
| `0 7 1 4 *` | `tax-year-report-smart` | Tax-year report (April) |
| `0 3 * * 0` | `prune-old-rows` | TTL prune cron/health/email previews/dismissed alerts |

---

## 2. DATABASE SCHEMA

Prisma datasource: `DATABASE_URL`. **39 models** (+ enums). Below: purpose + key fields/relations.

### Core portfolio

| Model | Purpose | Key fields / relations |
|-------|---------|-------------------------|
| **Holding** | Czech/fund positions | `isin`, `units`, `nav`, `currentValueCzk`, `category`, `taxFreeDate`, `status`; → `Cashflow[]`, `FundStrategy?` |
| **Cashflow** | SIP/lump flows per holding | `holdingId`, `date`, `amountCzk`, `type` |
| **Account** | Bank/savings/NRE/NRO/FD | `type`, `balanceLocal`, `balanceCzkSnapshot`, `currency`, `accountRole`, `interestTiers`; Shape B rules |
| **Instrument** | Legacy instrument catalog | `isin`, returns, `terPct` |
| **InstrumentLibrary** | Planner library + scores | `isin`, `category`, `score`, `return*`, `availableInGeorge` |
| **Snapshot** | Daily net worth snapshot | `date`, `netWorthCzk`, allocation %, `healthScore`, `confidenceScore` |
| **FXRate** | CZK per quote currency | `base`, `quote`, `rate`, `stale`, `fetchedAt` |
| **NavHistory** | Point-in-time NAV | `isin`, `date`, `nav` |
| **PriceHistory** | Generic price history | `isin`, `date`, `price` |

### CFO / planning

| Model | Purpose | Key fields / relations |
|-------|---------|-------------------------|
| **UserProfile** | Single user (`id=default`) | `monthlyNetIncomeCzk`, `emergencyFundTarget`, `salaryDayOfMonth`, `sipDayOfMonth` |
| **IncomeEvent** | Income lines | `date`, `amountCzk`, `recurring` |
| **ExpenseCommitment** | Fixed monthly costs | `amountCzk`, `frequency`, `active`, `startDate` |
| **UpcomingEvent** | Reserved future spend | `eventDate`, `budgetCzk`, `reservedCzk` |
| **AllocationPlan** | Monthly plan header | `monthYear`, `investableCzk`, `allocations` JSON, trust fields, `macroPulseId`; → `AllocationPlanRow[]`, `RecommendationOutcome[]` |
| **AllocationPlanRow** | Normalized plan rows (typed) | `type` PlanRowKind, `amountCzk`, `reason`, `isin`, `executionStatus` |
| **SipExecution** | Tracked executions | Links `planId`, `isin`, `status` |
| **RecommendationOutcome** | Legacy 30/90d outcome tracking | `planId`, `rowKey`, `status`, gain at 30/90d |
| **AdvisorJournal** | Human/系统 notes | `category`, `content`, `relatedIsin` |

### Life goals (V7)

| Model | Purpose | Key fields / relations |
|-------|---------|-------------------------|
| **LifeGoal** | User-defined goals | `category`, `targetAmountCzk`, `currentAmountCzk`, `strategy`, projections fields |
| **GoalContribution** | Per-month planned/actual | `goalId`, `monthYear`, `plannedCzk`, `actualCzk` |

### Intelligence (V7)

| Model | Purpose | Key fields / relations |
|-------|---------|-------------------------|
| **MacroPulse** | Daily macro snapshot | Indices, rates, CPI, FX trends, `geopoliticalRisk`, `dataQuality`, `fetchErrors` |
| **FundIntelligenceCard** | Per-ISIN fund card | Performance, risk, overlap, `aiSummary`, `dataQuality` |
| **SituationProfile** | Life situation config | `jobSearchActive`, `transitionRiskMonths`, INR/tax toggles |
| **SituationAlert** | Persisted situation alerts | `type`, `severity`, `message`, `dismissed`, `expiresAt` |
| **RecommendationOutcomeV7** | Learning loop outcomes | 30d eval, `confidenceAccurate`, `macroCallCorrect` |
| **LearningInsight** | Aggregated learning periods | Counts by outcome label, `lessons[]` |
| **BacktestLesson** | Historical lesson per ISIN | `narrative`, `linkedPlanId` |

### Strategy engine

| Model | Purpose | Key fields / relations |
|-------|---------|-------------------------|
| **FundStrategy** | Approved per-holding strategy | `monthlySipCzk`, caps, `status`, `holdingId` unique |
| **StrategySignal** | Fired signals | `signalType`, `strength`, `reasoning` |

### India lane

| Model | Purpose |
|-------|---------|
| **IndiaMutualFund** | User MF schemes (AMFI code, units, NAV INR) |
| **IndiaFixedDeposit** | FD ladder |
| **IndiaIntelligence** | RBI rates, FD benchmarks |

### App / ops

| Model | Purpose |
|-------|---------|
| **Settings** | Legacy settings + demo flag + SMTP/IMAP |
| **AppSettings** | V5.2 canonical UI settings (`id` singleton pattern via merge) |
| **IntegrationProvider** / **IntegrationStatus** | AI, SMTP, etc. |
| **EmailIngestionPreview** | Parsed email queue |
| **AlertLog** | System alerts with dedupe key |
| **CronExecution** | Cron run ledger |
| **SystemHealth** | Health check history |
| **AIMemory** | `/api/intelligence/ask` history |
| **GeneratedReport** | HTML reports by token |
| **MonthlyLetter** | Monthly letter content |
| **MacroData** | Legacy key/value macro |
| **HistoricalNavSummary/Stats/Return** | Tier-2/3 NAV analytics |
| **BacktestRun** | Cached backtest runs |

Enums: `AccountRole`, `PlanRowKind`, `StrategyStatus`, `SignalType`, etc.

---

## 3. API ROUTES — COMPLETE INVENTORY

Convention: most JSON APIs return `{ success, data?, error?, demo? }`. Money fields serialized as JSON numbers via `serializeJsonBody`.

### `src/api/server.ts` (core + intelligence inline)

| Method | Path | DB / logic | AI? |
|--------|------|------------|-----|
| GET | `/api/debug/memory` | — | No (dev only) |
| GET | `/`, `/this-month`, … | Static HTML | No |
| GET | `/healthz` | Health checks | No |
| GET | `/api/overview` | Holdings, allocation, goals projections, top insights | No |
| GET | `/api/holdings` | `Holding` | No |
| GET | `/api/alerts` | `AlertLog` | No |
| GET | `/api/snapshots` | `Snapshot` | No |
| POST | `/api/snapshots/trigger` | Creates snapshot | No |
| GET/POST | `/api/settings` | `Settings` | No |
| CRUD | `/api/accounts` | `Account` | No |
| CRUD | `/api/holdings` | `Holding` | No |
| POST | `/api/nav/refresh` | NAV refresh | No |
| CRUD | `/api/cashflows` | `Cashflow` | No |
| GET | `/api/system/status` | Aggregated status | No |
| POST | `/api/refresh` | Trigger refresh job | No |
| GET | `/api/library` | `InstrumentLibrary` | No |
| GET | `/api/library/compare/:holdingId` | Compare fund | No |
| POST | `/api/intelligence/ask` | `AIMemory` | **Yes** |
| GET | `/api/intelligence/history` | `AIMemory` | No |
| POST | `/api/intelligence/feedback` | Updates memory | No |
| GET | `/api/intelligence/learning/*` | Learning loop read APIs | No |
| POST | `/api/intelligence/learning/evaluate` | Runs evaluation | No |
| GET | `/api/intelligence/fund/:isin` | `FundIntelligenceCard` | No |
| GET | `/api/intelligence/funds` | All cards | No |
| POST | `/api/intelligence/funds/refresh` | Rebuild cards | Optional AI in card build |
| GET/POST | `/api/intelligence/situation*` | `SituationProfile`, `SituationAlert` | No |
| GET | `/api/intelligence/confidence` | Confidence report | No |
| GET/POST | `/api/macro/pulse*` | `MacroPulse` | No |
| GET | `/api/india/rates`, `/api/india/analysis` | India intelligence | No |
| POST | `/api/settings/test-email` | SMTP test | No |
| GET/POST | `/api/settings/backup/*` | Export/import | No |
| POST | `/api/settings/portfolio-fresh-start` | Wipe portfolio tables | No |
| POST | `/api/scheduler/run-now` | Manual cron trigger | No |
| GET/POST | `/api/currency/*` | `FXRate` | No |
| POST | `/api/library/reseed` | Reseed library | No |

### `src/api/cfoRoutes.ts` (CFO + this-month + India + outcomes)

| Method | Path | DB / logic | AI? |
|--------|------|------------|-----|
| GET | `/api/setup-status` | Onboarding flags | No |
| POST | `/api/onboarding/complete` | Marks onboarding | No |
| GET | `/api/health` | Extended health | No |
| GET/PUT | `/api/profile` | `UserProfile` | No |
| CRUD | `/api/income`, `/api/expenses`, `/api/events` | CFO tables | No |
| GET | `/api/this-month` | Plan + profile + trust summary | No |
| GET | `/api/this-month/trust-breakdown` | Trust decomposition | No |
| GET | `/api/this-month/adherence` | Adherence stats | No |
| GET | `/api/this-month/history` | Plan outcomes history | No |
| DELETE | `/api/this-month/plan/:id` | Delete PROPOSED plan | No |
| PATCH | `/api/this-month/plan/:planId/row/:rowIndex` | Row DONE/SKIPPED | No |
| POST | `/api/this-month/plan/:planId/mark-all-done` | Bulk DONE | No |
| POST | `/api/this-month/generate-now` | **`generateMonthlyPlan`** | Enrichment uses AI |
| CRUD | `/api/sip-executions`, `/api/advisor-journal` | Executions, journal | No |
| GET/POST | `/api/reports/*` | `GeneratedReport` | Report gen may use AI |
| CRUD | `/api/india/mf`, `/api/india/fd` | India models | No |
| POST | `/api/india/refresh-nav`, `/api/india/amfi/*` | AMFI ingest | No |
| POST | `/api/outcomes/evaluate` | Legacy outcomes | No |
| GET | `/api/outcomes/*`, `/api/lessons/*` | Outcomes, lessons | No |
| POST | `/api/backtest/*`, `/api/patterns/*` | Backtest, patterns | No |
| POST | `/api/holdings/refresh-nav` | NAV | No |
| POST | `/api/library/refresh-scores` | Library scores | No |

### `src/api/goalsRoutes.ts`

| Method | Path | DB / logic | AI? |
|--------|------|------------|-----|
| GET | `/api/goals` | `LifeGoal` + **computed** `currentAmountCzk` | No |
| POST/PUT/PATCH/DELETE | `/api/goals` | CRUD goals | No |
| GET | `/api/goals/wealth-snapshot` | `getWealthSnapshot()` | No |
| GET | `/api/goals/scenarios` | Salary scenarios | No |
| GET | `/api/goals/allocation` | `calculateGoalAllocation` | No |
| GET | `/api/goals/insights` | Per-goal wisdom | No |
| POST | `/api/goals/refresh` | `refreshAllGoalProjections` | No |
| GET | `/api/goals/:id/projection` | Single projection | No |

### `src/api/wisdomRoutes.ts`

| Method | Path | DB / logic | AI? |
|--------|------|------------|-----|
| GET | `/api/wisdom` | Top strategies + context | No |
| GET | `/api/wisdom/summary` | Text summary | No |
| GET | `/api/wisdom/goal/:goalId` | Goal-filtered wisdom | No |

### `src/api/insightsRoutes.ts`

| Method | Path | DB / logic | AI? |
|--------|------|------------|-----|
| GET | `/api/insights` | `getSmartInsights()` (in-memory cache) | Optional AI narrative |
| POST | `/api/insights/refresh` | Force rebuild | Same |
| POST | `/api/insights/:id/dismiss` | In-memory dismiss set | No |
| POST | `/api/insights/:id/acted` | In-memory acted set | No |

### Other route modules

- **`strategyRoutes.ts`** — `/api/strategies/*` propose/approve/evaluate/signals.
- **`capitalEfficiencyRoutes.ts`** — `/api/capital-efficiency`, account interest tiers/role.
- **`appSettingsRoutes.ts`** — theme, merged app settings.
- **`integrationsRoutes.ts`** — provider CRUD/test.
- **`dashboardAuthRoutes.ts`** — login/bootstrap/reset.
- **`googleMailOAuthRoutes.ts`** — OAuth mail.
- **`emailIngestionRoutes.ts`** — ingestion previews.
- **`excelImportRoutes.ts`** — Excel import.

---

## 4. INTELLIGENCE MODULES

### M1: Macro Pulse Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/macro/macroPulse.ts` |
| **Sources** | Yahoo Finance charts (`^GSPC`, `^STOXX50E`, `^BSESN`); CNB repo JSON API; FRED (if `FRED_API_KEY`); ECB fallback constants; RSS (Reuters, NYT, BBC) for geopolitical keywords; internal FX from `getFXRates` / pulse store |
| **Fetches** | Equity levels/1d/30d trend; CNB/ECB/Fed rates; Czech/US/India CPI; CZK/EUR and EUR/INR trends; geopolitical risk level + keywords |
| **dataQuality** | Starts at 100; subtracts per failed section (`equity` 20, `rates` 20, `inflation` 15, `currency` 10, `currencyTrends` 25, `geopolitical` 10); extra −10 if FRED missing; −5 if all RSS fail |
| **Trigger** | Boot: `ensureMacroPulseIfStale()`; cron weekdays 07:00; manual `POST /api/macro/pulse/refresh` |
| **DB** | **`MacroPulse`** (append-only snapshots) |
| **API** | `GET /api/macro/pulse`, `/history`, `POST /refresh`; used in overview, trust layer, smart insights |

### M2: Fund Intelligence Cards

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/funds/fundIntelligence.ts` (+ `fundKnowledgeBase.ts`) |
| **Sources** | `InstrumentLibrary`, `HistoricalNavStats`, holdings overlap math, Erste slugs / known fund profiles, optional **AI** for `aiSummary` |
| **Build** | `buildFundIntelligenceCard(isin)` → upsert **`FundIntelligenceCard`** with `dataQuality` from failed groups (classification/performance/risk/portfolio/ai) |
| **Trigger** | Boot `ensureMissingFundIntelligenceCards()`; cron Sunday 06:00; `POST /api/intelligence/funds/refresh` |
| **API** | `GET /api/intelligence/fund/:isin`, `/funds`, compare routes |

### M3: Trust Layer Recommendation Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/recommendations/trustLayer.ts` |
| **Flow** | After base plan saved: `enrichPlanWithTrustLayer(plan, allocations)` |
| **Reads** | `MacroPulse`, `FundIntelligenceCard` per BUY ISIN, portfolio summary, `getMergedSettings`, `UserProfile`, **`evaluateSituation()`**, `getRelevantLessons()`, **`buildWisdomContext` + `getWisdomSummaryText(3)`** |
| **AI** | `aiRouterAsk` with JSON schema for per-row `aiRationale`, `confidenceScore`, scenarios; fallback heuristics if AI fails |
| **Writes** | Updates **`AllocationPlan`**: `macroPulseId`, `macroSummary`, `overallRationale`, `overallConfidence`, `confidenceReason`, `planWarnings`, `trustScore`, enriched `allocations` JSON + **`AllocationPlanRow`** |
| **API** | Indirect via `/api/this-month`; `GET /api/this-month/trust-breakdown` |

### M4: Confidence Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/confidence/confidenceEngine.ts` (+ `src/lib/calculations.ts` `calculateConfidence`) |
| **Role** | `calculateMacroAwareConfidence()` adjusts portfolio confidence using macro pulse quality/geopolitics; `getPortfolioConfidenceReport()` for dashboard |
| **API** | `GET /api/intelligence/confidence`; embedded in overview / insights grade |

### M5: Situation Awareness Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/situation/situationEngine.ts` |
| **Reads** | `SituationProfile`, `Account` (liquid types), `Holding`, FX, India totals, tax dates on holdings |
| **Writes** | **`SituationAlert`** (JOB_TRANSITION_LIQUIDITY, INR_WEAKENING, tax windows, etc.); updates profile `liquidityReserveNeeded`, `lastEvaluatedAt` |
| **Liquid CZK** | Sum active `SAVINGS|NRE|NRO|CASH` from `balanceLocal` / `balanceCzkSnapshot` (not goal DB field) |
| **Trigger** | Cron daily 08:00; `POST /api/intelligence/situation/evaluate` |
| **API** | `GET /api/intelligence/situation`, `/situation/alerts`, profile POST, dismiss alert |

### M6: Learning Loop

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/learning/learningLoop.ts` |
| **Reads** | `RecommendationOutcomeV7`, plans, NAV history |
| **Writes** | Updates outcomes at 30d; **`LearningInsight`** monthly aggregates; lessons feed trust layer via `getRelevantLessons()` |
| **Trigger** | Cron 1st of month 03:00; API `POST /api/intelligence/learning/evaluate` |
| **Note** | Legacy **`RecommendationOutcome`** still maintained by planner (`generateMonthlyPlan`); separate from V7 table |

### Goals Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/goals/goalsEngine.ts` |
| **Key exports** | `buildGoalBalanceContext`, `computeGoalCurrentAmount`, `calculateGoalAllocation`, `calculateGoalProjection`, `calculateScenarios`, `refreshAllGoalProjections`, `getWealthSnapshot` |
| **Balance** | Maps EMERGENCY → Czech `SAVINGS`; WEALTH → holdings + unlinked India; uses live **`Account`** balances |
| **Planner hook** | `buildMonthlyPlanPayload` calls `calculateGoalAllocation(investable, activeGoals)` → BUY rows with `goalId` |
| **API** | All `/api/goals/*` |

### Financial Wisdom Library

| Item | Detail |
|------|--------|
| **Files** | `src/intelligence/wisdom/wisdomEngine.ts`, `strategies.ts`, `wisdomLibrary.ts` |
| **Strategies (16)** | See table below |
| **Runtime** | `buildWisdomContext()` → `runApplicableStrategies()` → max 5 insights; `asciiFold` for DB safety |

| ID | applicabilityCheck (summary) |
|----|------------------------------|
| `emergency-buffer-first` | `emergencyFundPct < 100` |
| `sleeping-money-alert` | `totalSavingsCzk > emergencyTarget * 1.5` |
| `leverage-arbitrage` | `hasPropertyGoal && monthlyIncome > 60k` |
| `tax-free-harvest` | holdings approaching or at tax-free |
| `currency-routing` | `jobSearchActive && eurExposurePct < 20` |
| `inr-depreciation-hedge` | `inrTotalCzk > 100k` && EUR/INR weakening |
| `age-based-allocation` | always true |
| `sip-salary-increase` | always true |
| `rule-of-72` | always true |
| `liquidity-ladder` | `liquidCzk < monthlyExpenses * 6` |
| `property-rent-ratio` | `hasPropertyGoal` |
| `systematic-withdrawal` | `hasPropertyGoal && portfolio > 500k` |
| `expense-ratio-drag` | `holdingsCount > 0 && maxTerPct > 0.5` |
| `geographic-diversification` | `usdExposurePct > 50` or `equityPct > 80` |
| `income-protection` | `jobSearchActive` or `ageYears < 40` |
| `compounding-patience` | always true |

### Smart Insights Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/insights/smartInsights.ts` |
| **Sources** | Wisdom, situation alerts, goals (macro), learning accuracy, fund cards, optional AI monthly narrative |
| **Cache** | In-process `Map` TTL 1h; dismiss/acted sets **not persisted** across restart |
| **API** | `/api/insights`, `/refresh`, dismiss/acted |

---

## 5. MONTHLY PLAN GENERATION — FULL FLOW

```
POST /api/this-month/generate-now
  → cfoRoutes: reject if PROPOSED/CONFIRMED exists for monthYear
  → generateMonthlyPlan(monthYear, 'MANUAL')
```

### Phase A — `buildMonthlyPlanPayload` (`allocationPlanner.ts`)

1. **Load context**: `UserProfile`, `IncomeEvent[]`, `ExpenseCommitment[]`, `UpcomingEvent[]`, `Holding[]`, `InstrumentLibrary`, `Account[]`, `IndiaMutualFund[]`, merged `AppSettings`, approved `FundStrategy` map, prior plan allocations (continuity).
2. **Income**: `monthlyIncomeCzk(events, year, month, profile)` for plan month.
3. **Expenses**: `monthlyFixedCzk(commitments, refDate)` — active commitments with `startDate <= endOfRefMonth`.
4. **Reserved**: `reservedForEventsCzk(events, ref)`.
5. **Emergency top-up**: Compare savings+NRE liquid accounts to emergency target (goal or profile); `emergencyTopup = min(gap/12, 15% income)`.
6. **Investable**: `totalIncome - fixed - reservedEvents - emergencyTopup`.
7. **Sells** (add proceeds to investable): tax-free exits, FD maturity, rebalance drift sells (`detectRebalanceSells` with `minSellThresholdCzk`).
8. **BUY/HOLD/RESERVE rows**:
   - If **active `LifeGoal`s**: `calculateGoalAllocation(investable, goals)` → BUY per goal (`resolveIsinForVehicle`, `goalId`, `reasoning`).
   - Else legacy sleeve logic: equity/bond library picks, emergency/spending cash lines, approved strategy SIP overrides, HOLD rows via `generateHoldRows`.
9. **ASCII sanitize** all string fields on rows (`toAscii`).
10. Return payload: `{ monthYear, totalAvailableCzk, fixedExpensesCzk, reservedEventsCzk, investableCzk, emergencyTopupCzk, allocations[] }`.

### Phase B — `generateMonthlyPlan` persistence

1. `continuity = computeContinuityMeta(prevRows, newAllocations)`.
2. **Transaction**:
   - `allocationPlan.create` PROPOSED with JSON allocations.
   - For each BUY+ISIN: `extractLesson` → append lesson narrative to `reason`.
   - `allocationPlan.update` allocations; `replacePlanRows` → **`AllocationPlanRow`** table.
   - Create **`RecommendationOutcome`** per BUY/SELL row (legacy).
3. **Trust layer** (`enrichPlanWithTrustLayer`):
   - Load macro, fund cards, situation report, wisdom summary, past lessons.
   - **AI** prompt → enrich BUY rows + plan-level rationale/confidence.
   - `calculateMacroAwareConfidence` for overall confidence.
   - Update plan + replace rows again with enriched allocations.
4. On trust failure: plan kept with `trustScore: 0` and warning row.

### What is saved

| Store | Content |
|-------|---------|
| `AllocationPlan` | Header + full JSON `allocations` + trust/macro fields + `continuity` |
| `AllocationPlanRow` | Normalized queryable rows |
| `RecommendationOutcome` | Tracking rows for learning/outcomes pipeline |

---

## 6. DATA FLOW DIAGRAM (text)

```
External APIs                    PostgreSQL                         Intelligence
─────────────                    ──────────                         ────────────
Yahoo/FRED/CNB/RSS  ──► MacroPulse ───────────────► Trust Layer AI prompt
Erste/Yahoo/AMFI    ──► NavHistory / Holdings ───► Fund Cards ────► Trust Layer
Exchange rate API   ──► FXRate ─────────────────► Goals balance / liquid CZK
                              │
User input ──► Income/Expense/Events/Accounts/Goals
                              │
                              ▼
                    buildMonthlyPlanPayload
                              │
                              ▼
                    AllocationPlan (JSON + Rows)
                              │
                              ▼
                    enrichPlanWithTrustLayer (AI)
                              │
                              ▼
Dashboard /this-month ◄── GET /api/this-month
         /goals ◄────────── GET /api/goals (+ allocation)
         /overview ◄─────── GET /api/overview (+ insights)
```

---

## 7. WIRING MAP

| Module | Reads | Writes | Exposes | Consumed by |
|--------|-------|--------|---------|--------------|
| **Macro Pulse** | External APIs, FX | `MacroPulse` | `/api/macro/*` | Trust layer, wisdom context, overview, insights |
| **Fund Intelligence** | Library, holdings, history, AI | `FundIntelligenceCard` | `/api/intelligence/fund*` | Trust layer, smart insights, library compare |
| **Trust Layer** | Plan rows, macro, cards, situation, wisdom, lessons | `AllocationPlan` fields + rows | via `/api/this-month` | UI this-month, overview trust |
| **Confidence** | Holdings, macro, settings | — (computed) | `/api/intelligence/confidence` | Overview, insights grade |
| **Situation** | Profile, accounts, holdings, FX | `SituationAlert`, profile | `/api/intelligence/situation*` | Smart insights, trust AI prompt |
| **Learning** | `RecommendationOutcomeV7`, NAV | `LearningInsight`, outcomes | `/api/intelligence/learning/*` | Trust prompt, insights |
| **Goals** | Accounts, holdings, goals, FX | `LifeGoal` projections (refresh) | `/api/goals/*` | **Planner BUY rows**, goals UI, wisdom |
| **Wisdom** | Profile, holdings, accounts, goals, macro | — | `/api/wisdom/*` | Trust prompt, insights, goals insights |
| **Smart Insights** | All above | In-memory cache only | `/api/insights` | Overview strip, sidebar badge |

---

## 8. KNOWN ISSUES AND GAPS

| Category | Issue |
|----------|--------|
| **Dual outcome tables** | `RecommendationOutcome` (planner) vs `RecommendationOutcomeV7` (learning loop) — different pipelines |
| **Job search flag split** | `SituationProfile.jobSearchActive` vs hardcoded `PIE_JOB_SEARCH_ACTIVE` in trust AI user prompt |
| **Insights persistence** | Dismiss/acted IDs lost on server restart (in-memory `Set`) |
| **Demo isolation** | Must use separate `DATABASE_URL_DEMO`; boot seeds always on `realPrisma` |
| **WIN1252 / PostgreSQL on Windows** | `toAscii()` strips non-ASCII before DB strings; Czech locale formatting in UI uses `cs-CZ` in places |
| **Stale alerts** | Situation alerts can linger until `evaluateSituation` runs (reconcile logic added for JOB_TRANSITION_LIQUIDITY) |
| **Goal `currentAmountCzk` DB** | API overrides with computed value; DB column may stay 0 until `refresh` |
| **Hardcoded prompts** | Trust layer system prompt assumes 72k CZK income in narrative |
| **TODOs in code** | Very few formal TODOs; grep mostly finds unrelated strings |
| **Trust failure mode** | Plan usable without AI enrichment; `overallConfidence` may be null |

---

## 9. UI PAGES MAP

| Route | HTML | JS | Main APIs | Notes |
|-------|------|-----|-----------|-------|
| `/` | `index.html` | `overview.js`, `intelligenceUi.js` | `/api/overview`, `/api/insights`, `/api/goals`, `/api/this-month` | Smart insight strip, goals mini-bar |
| `/this-month` | `this-month.html` | `this-month.js` | `/api/this-month`, goals, wisdom, situation, macro | **Action panel**, trust panel, row adherence |
| `/goals` | `goals.html` | `goals.js` | `/api/goals`, `/allocation`, `/scenarios` | What-to-do lines per goal |
| `/finances` | `finances.html` | `finances.js` | income/expenses/events | CFO editor |
| `/portfolio` | `portfolio.html` | `portfolio.js` | holdings, strategies | |
| `/accounts` | `accounts.html` | accounts JS | `/api/accounts` | Shape B balances |
| `/india` | `india.html` | `india.js` | `/api/india/*` | MF/FD |
| `/intelligence` | `intelligence.html` | `intelligence.js` | learning, funds, ask | |
| `/settings` | `settings.html` | `settings.js` | settings, app-settings, integrations | Profile merged here |
| `/library` | `library.html` | library JS | `/api/library` | |
| `/reports` | `reports.html` | reports JS | `/api/reports` | |
| `/tax-calendar` | `tax-calendar.html` | tax JS | holdings tax dates | |
| `/alerts` | `alerts.html` | alerts JS | `/api/alerts` | |
| `/onboarding` | `onboarding.html` | `onboarding.js` | profile POST | |
| `/backtest`, `/patterns`, `/help` | respective HTML | respective JS | backtest/patterns APIs | |

Shared: `sidebar.js`, `shell.js`, `pageHealth.js`, `theme.js`, `styles/*.css`.

---

## 10. DEPLOYMENT CHECKLIST

1. **Env**: Set `DATABASE_URL`, `DATABASE_URL_DEMO` (distinct DBs), `SESSION_SECRET`, `NODE_ENV=production`, `PIE_PUBLIC_URL`, `PIE_SECRET_KEY_PATH`.
2. **Build**: `npm run build` → run `node dist/api/server.js` or `npm start`.
3. **DB**: `npm run db:deploy` or `db:deploy:all` on host; verify migrations applied.
4. **Boot**: Confirm boot contract passes (logs `=== PIE V6 boot contract ===`).
5. **Seed**: Library seed runs on boot; ensure holdings/accounts exist or import via Excel/onboarding.
6. **Scheduler**: Verify `CronExecution` rows appear after 24h; critical jobs: macro weekdays, situation daily, salary-auto-plan, NAV weekdays.
7. **AI**: Configure at least one integration provider for trust enrichment (optional but expected).
8. **FRED**: Set `FRED_API_KEY` for full macro quality score.
9. **SMTP/Telegram**: Optional for plan-ready and digests.
10. **Reverse proxy**: Trust `proxy` (Express `trust proxy: 1`); HTTPS termination at Caddy/NGINX.
11. **Demo**: Never point demo URL at production DB (`docs/F6_1_DEMO_ISOLATION.md`).
12. **Post-deploy smoke**: `GET /healthz`, `GET /api/this-month`, `POST /api/this-month/generate-now` (if no plan), `GET /api/insights`.

---

## Appendix: Key file index

| Area | Path |
|------|------|
| Server | `src/api/server.ts` |
| CFO / this-month | `src/api/cfoRoutes.ts` |
| Goals API | `src/api/goalsRoutes.ts` |
| Wisdom API | `src/api/wisdomRoutes.ts` |
| Insights API | `src/api/insightsRoutes.ts` |
| Planner | `src/lib/allocationPlanner.ts` |
| Scheduler | `src/lib/scheduler.ts` |
| Prisma | `prisma/schema.prisma` |
| Demo DB | `src/lib/prismaProvider.ts` |
| Boot | `src/lib/bootContract.ts` |

*End of PIE V7 architecture map.*

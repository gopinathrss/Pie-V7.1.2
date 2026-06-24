# PIE V7 — Complete Architecture Map

> **Generated from source** (`artha-v7` v7.0.0). Last reviewed against codebase: May 2026.  
> Primary entry: `src/api/server.ts` · Schema: `prisma/schema.prisma`

---

## 1. SYSTEM OVERVIEW

### Stack

| Layer | Technology |
|-------|------------|
| Runtime | Node.js (dev uses `tsx`; `package.json` does not pin `engines`) |
| Language | TypeScript 6.x |
| HTTP | Express 5.x |
| ORM | Prisma 6.x → PostgreSQL |
| Scheduling | `node-cron` (timezone `Europe/Prague`; AMFI job uses `Asia/Kolkata`) |
| Dashboard | Static HTML/CSS/vanilla JS under `src/dashboard/` |
| Charts | ECharts (`/vendor/echarts`) |
| AI | Anthropic / OpenAI / Gemini via `src/lib/integrations/ai/router.ts` |

### Port configuration

- Default: **`3002`** (`process.env.PORT || 3002` in `server.ts`)
- Dev: `npm run dev` → `tsx src/api/server.ts` with `--env-file=.env`
- Production: `npm run build` then `npm start` → `dist/api/server.js`

### Environment variables

Values below are **masked**; see `.env.example` for local templates.

| Variable | Required | Purpose |
|----------|----------|---------|
| `DATABASE_URL` | **Yes** (prod boot contract) | Personal Postgres for Prisma |
| `DATABASE_URL_DEMO` | **Yes** (boot contract) | Separate DB when demo mode is on |
| `NODE_ENV` | Optional | `production` enables strict boot contract exit |
| `PORT` | Optional | HTTP listen port (default 3002) |
| `SESSION_SECRET` | **Yes in prod** (≥24 chars) | Dashboard session + OAuth state |
| `PIE_PUBLIC_URL` | Recommended prod | OAuth redirect base, report links |
| `FRED_API_KEY` | Optional | US Fed rate + US CPI in macro pulse |
| `ANTHROPIC_API_KEY` | Optional* | AI (trust layer, ask, insights narrative) |
| `OPENAI_API_KEY` | Optional* | AI fallback |
| `GEMINI_API_KEY` | Optional | AI provider |
| `ANTHROPIC_MODEL` | Optional | Default `claude-3-5-sonnet-20241022` |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | Optional | Email (also in `Settings` table) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Optional | Daily digest bot |
| `EXCHANGE_RATE_API_KEY` | Optional | FX fetcher |
| `PIE_DASHBOARD_AUTH` | Optional | `0` forces auth off (recovery) |
| `PIE_AUTH_BOOTSTRAP_KEY` | Optional | One-time bootstrap phrase for `/login` |
| `PIE_GOOGLE_OAUTH_CLIENT_ID` / `PIE_GOOGLE_OAUTH_CLIENT_SECRET` | Optional | Gmail API OAuth |
| `PIE_SECRET_KEY_PATH` / `ARTHA_SECRET_KEY_PATH` | Optional | AES envelope key file |
| `PIE_HEALTHZ_STRICT_AI` / `ARTHA_HEALTHZ_STRICT_AI` | Optional | `1` → `/healthz` fails without enabled AI integration |
| `PIE_EXTERNAL_API_KEY` / `ARTHA_EXTERNAL_API_KEY` | Optional | External read API gate |
| `PIE_EXTERNAL_API_PATHS` / `ARTHA_EXTERNAL_API_PATHS` | Optional | Paths protected by external key |
| `PIE_DEBUG_AI_CONTEXT` / `ARTHA_DEBUG_AI_CONTEXT` | Optional | Verbose AI logging |
| `PIE_SMTP_INSECURE_TLS` | Optional | `1` allows insecure SMTP TLS |
| `PUBLIC_BASE_URL` / `PUBLIC_URL` / `ARTHA_PUBLIC_URL` | Optional | Email/report URL fallbacks |
| `APP_VERSION` / `APP_NAME` | Optional | Display metadata |
| `ARTHА_TEST_DB_LIVE` | Optional | Enables DB-backed tests |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | Optional | Legacy aliases for Google OAuth |

\*At least one AI provider recommended for full intelligence features; not required for core planning.

**Demo DB routing:** `src/lib/prismaProvider.ts` switches `getPrisma()` to `DATABASE_URL_DEMO` when `AppSettings.demoModeEnabled` is true.

### Startup sequence (`npm run dev`)

1. **Load `.env`** via Node `--env-file=.env`.
2. **Express app** (`server.ts`): JSON body, request context, response JSON serializer, dashboard auth routes + HTML/API gates.
3. **Static assets:** `src/dashboard/`, `/charts`, `/vendor/echarts`.
4. **Register route modules:** CFO, app settings, integrations, strategy, capital efficiency, goals, wisdom, insights, Google mail OAuth, external read gate.
5. **Async bootstrap** (skipped when `NODE_ENV=test`):
   - `runBootContract({ realPrisma })` — logs `=== PIE V7 boot contract ===`; **exits in production** on FAIL.
   - `ensureFreshRatesIfStale()` — FX bootstrap.
   - `ensureMacroPulseIfStale()` — macro pulse if older than 26h.
   - `ensureMissingFundIntelligenceCards()` — cards for held ISINs.
   - `bootstrapIntegrationsFromEnvIfNeeded(realPrisma)`.
   - `ensureAppSettings(realPrisma)`.
   - `refreshDashboardAuthEnabledFromDb(realPrisma)`.
   - `bootstrapSystemHealth(realPrisma)`.
   - `seedLibraryWithTopETFs(realPrisma)`.
   - `seedNREFDRates(realPrisma)`; `fetchRBIRate` if no RBI row.
   - `startScheduler()` — all cron jobs.
   - `startTelegramBot()`.
6. **`app.listen(PORT)`** — logs dashboard URL.

### Scheduler jobs (complete)

All jobs wrap work in `runCronJob(name, fn)` → writes **`CronExecution`** ledger. Timezone **Europe/Prague** unless noted.

| Cron | Job name | What it does |
|------|----------|--------------|
| `0 7 2 * *` | `goals-projections-monthly` | `refreshAllGoalProjections()` on active `LifeGoal` |
| `0 3 1 * *` | `learning-loop-monthly` | `evaluatePastRecommendations()` → `LearningInsight` |
| `0 8 * * *` | `situation-awareness-daily` | `evaluateSituation()` → `SituationAlert` |
| `0 7 * * 1-5` | `macro-pulse-daily` | `fetchAndStoreMacroPulse()` → `MacroPulse` |
| `0 6 * * 0` | `fund-intelligence-weekly` | `buildAllFundIntelligenceCards()` |
| `30 16 * * 1-5` | `fx-refresh-weekday` | `fetchAllRates()` → `FXRate` |
| `0 6 * * 1-5` | `morning-job-weekday` | `runMorningJob()` — FX, NAV, triggers, alerts |
| `0 23 * * *` | `daily-snapshot` | `createDailySnapshot()` → `Snapshot` |
| `30 7 * * *` | `evaluate-strategies` | `runDailyStrategyEvaluation()` → `StrategySignal` |
| `0 */6 * * *` | `monitor-profit-caps` | `runCapProximityCheck()` |
| `0 6 1 * *` | `monthly-letter` | `generateAndSendMonthlyLetter()` if enabled |
| `0 2 * * 0` | `weekly-backup` | `runWeeklyBackup()` |
| `0 9 1 * *` | `eom-journal` | `AdvisorJournal` EOM review note |
| `0 6 * * *` | `salary-auto-plan` | On `salaryDayOfMonth+1`, `generateMonthlyPlan(AUTO_CRON)` + email |
| `0 8 * * *` | `daily-digest` | Telegram + email digest |
| `30 14 * * *` (Asia/Kolkata) | `amfi-navall-ingest` | `ingestAmfiNavAll()` → India NAV |
| `0 17 * * 1-5` | `nav-refresh-czech` | `refreshAllCzechNavs()` |
| `0 2 1 * *` | `library-scores-monthly` | `refreshAllLibraryScores()` |
| `0 2 * * *` | `outcome-evaluation-daily` | `evaluatePendingOutcomes()` (legacy outcomes) |
| `0 9-21 * * *` | `email-ingestion` | `runEmailIngestion()` hourly |
| `0 3 1 1,4,7,10 *` | `historical-nav-refresh-quarterly` | `importAllHistoricalNavs()` |
| `20 6 1 * *` | `monthly-report-smart` | `generateSmartReport('MONTHLY')` + deliver |
| `30 6 1 1,4,7,10 *` | `quarterly-report-smart` | Quarterly smart report |
| `0 7 1 4 *` | `tax-year-report-smart` | Tax-year report (April 1) |
| `0 3 * * 0` | `prune-old-rows` | TTL prune cron/health/email previews/dismissed alerts |

Manual trigger: `POST /api/scheduler/run-now` → `runMorningJob()` only.

---

## 2. DATABASE SCHEMA

**Datasource:** PostgreSQL via `DATABASE_URL`. **37 models** + enums `AccountRole`, `PlanRowKind`, `StrategyStatus`, `StrategyConfidence`, `SignalType`, `SignalStrength`.

### Core portfolio

| Model | Key fields | Purpose |
|-------|------------|---------|
| **Holding** | `isin`, `units`, `nav`, `currentValueCzk`, `category`, `taxFreeDate`, `navSourceType`, `holdReason` | Czech/India fund positions |
| **Cashflow** | `holdingId`, `date`, `amountCzk`, `type` | SIP / lump sum history |
| **Account** | `type`, `balanceLocal`, `balanceCzkSnapshot`, `accountRole`, `interestTiers` | Bank accounts (Shape B) |
| **Instrument** | `isin`, `terPct`, `lastPrice` | Reference instruments |
| **InstrumentLibrary** | `isin`, `score`, `return1yr`…`return10yr` | ETF/MF library for planner |
| **PriceHistory** / **NavHistory** / **HistoricalNavSummary** / **HistoricalNavStats** | ISIN + date NAV | Price/NAV time series |
| **Snapshot** | `date`, `netWorthCzk`, allocation %, `healthScore` | Daily portfolio snapshot |

### CFO & planning

| Model | Key fields | Purpose |
|-------|------------|---------|
| **UserProfile** | `monthlyNetIncomeCzk`, `salaryDayOfMonth`, `emergencyFundTarget`, `riskProfile` | Single row `id=default` |
| **IncomeEvent** | `date`, `amountCzk`, `recurring` | Salary/bonus income |
| **ExpenseCommitment** | `amountCzk`, `frequency`, `active` | Fixed expenses |
| **UpcomingEvent** | `eventDate`, `budgetCzk`, `reservedCzk` | One-off event reserves |
| **AllocationPlan** | `monthYear`, `investableCzk`, `allocations` JSON, trust fields, `macroPulseId` | Monthly plan |
| **AllocationPlanRow** | Typed rows `BUY\|SELL\|HOLD\|RESERVE`, `executionStatus` | Normalized plan lines |
| **SipExecution** | `planId`, `isin`, `side`, `status` | Execution tracking |
| **RecommendationOutcome** | Legacy 30/90d outcome per plan row | Older learning path |
| **RecommendationOutcomeV7** | AI rationale, 30d nav comparison | V7 learning loop |
| **LifeGoal** | `targetAmountCzk`, `monthlyContributionCzk`, projections | Goal engine |
| **GoalContribution** | `monthYear`, `plannedCzk`, `actualCzk` | Per-month goal funding |

### Intelligence (V7)

| Model | Purpose |
|-------|---------|
| **MacroPulse** | Daily macro snapshot (`dataQuality`, indices, CPI, FX trends, geo risk) |
| **FundIntelligenceCard** | Per-ISIN stats + `aiSummary` |
| **SituationProfile** | `jobSearchActive`, INR/tax alert toggles |
| **SituationAlert** | Actionable situation messages |
| **LearningInsight** | Monthly aggregate calibration report |

### Strategy & alerts

| Model | Purpose |
|-------|---------|
| **FundStrategy** | Per-holding approved strategy (caps, SIP, drawdown) |
| **StrategySignal** | Fired signals (tax window, drift, profit cap) |
| **AlertLog** | System alerts (email/Telegram) |
| **AdvisorJournal** | Human-readable observations |

### India & reports

| Model | Purpose |
|-------|---------|
| **IndiaMutualFund** / **IndiaFixedDeposit** | India lane holdings |
| **IndiaIntelligence** | RBI rate, FD rate snapshots |
| **GeneratedReport** | HTML reports with token |
| **BacktestRun** / **BacktestLesson** / **HistoricalReturn** | Backtest & lessons |

### System & settings

| Model | Purpose |
|-------|---------|
| **Settings** | Legacy SMTP, targets, IMAP (merged at read) |
| **AppSettings** | Canonical UI prefs + `dismissedInsightIds` / `actedInsightIds` |
| **IntegrationProvider** / **IntegrationStatus** | AI/SMTP/OAuth integrations |
| **FXRate** | CZK per EUR/USD/INR |
| **CronExecution** / **SystemHealth** | Ops ledger |
| **EmailIngestionPreview** | Parsed broker emails |
| **AIMemory** | `/api/intelligence/ask` history |
| **MonthlyLetter** | Generated monthly email content |
| **MacroData** | Optional CPI key-value fallback |

Relations: `AllocationPlan.macroPulse` → `MacroPulse`; `AllocationPlan.rows` → `AllocationPlanRow`; `FundStrategy.holding` → `Holding`; `GoalContribution.goal` → `LifeGoal`.

---

## 3. API ROUTES — COMPLETE INVENTORY

**Auth:** Dashboard routes use session cookie when `AppSettings.dashboardAuthEnabled`. **External read gate** may protect selected GET paths. **Demo flag** returned on many CFO routes.

Legend: **AI** = calls LLM; **DB** = Prisma reads/writes.

### `server.ts`

| Method | Path | Summary | DB | AI |
|--------|------|---------|----|-----|
| GET | `/api/debug/memory` | Heap stats (dev only) | — | — |
| GET | `/`, `/onboarding`, … `/help` | Static HTML pages | — | — |
| GET | `/profile` | Redirect → `/settings` | — | — |
| GET | `/healthz` | `SELECT 1` + optional AI check | ✓ | — |
| GET | `/api/overview` | Portfolio summary, tax calendar, health | ✓ | — |
| GET | `/api/holdings` | All holdings + cashflows | ✓ | — |
| GET | `/api/alerts` | `AlertLog` list | ✓ | — |
| GET | `/api/snapshots` | Historical snapshots | ✓ | — |
| POST | `/api/snapshots/trigger` | `createDailySnapshot` | ✓ | — |
| GET/POST | `/api/settings` | Legacy settings CRUD | ✓ | — |
| GET/POST/PUT/PATCH/DELETE | `/api/accounts`… | Account CRUD + balance patch | ✓ | — |
| POST/PUT/DELETE | `/api/holdings`… | Holding CRUD | ✓ | — |
| POST | `/api/nav/refresh` | Refresh Czech NAVs | ✓ | — |
| GET/POST/PATCH/DELETE | `/api/cashflows`… | Cashflow CRUD | ✓ | — |
| GET | `/api/system/status` | System health summary | ✓ | — |
| POST | `/api/refresh` | Morning-style refresh | ✓ | — |
| GET | `/api/library` | Instrument library | ✓ | — |
| GET | `/api/library/compare/:holdingId` | Compare holding vs library | ✓ | — |
| POST | `/api/intelligence/ask` | Portfolio Q&A | ✓ | **AI** |
| GET | `/api/intelligence/history` | `AIMemory` | ✓ | — |
| POST | `/api/intelligence/feedback` | Feedback on memory | ✓ | — |
| GET | `/api/intelligence/learning/*` | Accuracy, outcomes, insights | ✓ | — |
| POST | `/api/intelligence/learning/evaluate` | Run learning evaluation | ✓ | — |
| GET | `/api/intelligence/fund/:isin` | Fund intelligence card | ✓ | — |
| GET | `/api/intelligence/fund/:isin/compare/:isin2` | Compare two cards | ✓ | — |
| GET/POST | `/api/intelligence/funds` | List / refresh all cards | ✓ | — |
| GET/POST | `/api/intelligence/situation*` | Profile, alerts, evaluate | ✓ | — |
| GET | `/api/intelligence/confidence` | Portfolio confidence report | ✓ | — |
| GET/POST | `/api/macro/pulse*` | Latest / history / refresh | ✓ | — |
| GET | `/api/india/rates` | NRE FD rates | ✓ | — |
| GET | `/api/india/analysis` | FCNR vs NRE, DTAAB | ✓ | — |
| POST | `/api/settings/test-email` | SMTP test | ✓ | — |
| GET/POST | `/api/settings/backup/*` | Export/import JSON backup | ✓ | — |
| POST | `/api/settings/portfolio-fresh-start` | Wipe portfolio tables | ✓ | — |
| POST | `/api/scheduler/run-now` | `runMorningJob` | ✓ | — |
| GET/POST | `/api/currency/rates`, `/refresh` | FX rates | ✓ | — |
| POST | `/api/library/reseed` | Reseed library ETFs | ✓ | — |

### `cfoRoutes.ts` (highlights)

| Method | Path | Summary | DB | AI |
|--------|------|---------|----|-----|
| GET | `/api/setup-status` | Onboarding/setup flags | ✓ | — |
| POST | `/api/onboarding/complete` | Mark onboarding done | ✓ | — |
| GET | `/api/health` | Rich health (not `/healthz`) | ✓ | — |
| GET/PUT/PATCH | `/api/profile` | `UserProfile` | ✓ | — |
| GET/POST/PUT/DELETE | `/api/income`, `/expenses`, `/events` | CFO inputs | ✓ | — |
| GET | `/api/this-month` | Current month plan + rows | ✓ | — |
| GET | `/api/this-month/trust-breakdown` | Trust layer breakdown | ✓ | — |
| GET | `/api/this-month/adherence`, `/history` | Plan adherence | ✓ | — |
| DELETE | `/api/this-month/plan/:id` | Delete PROPOSED plan | ✓ | — |
| PATCH | `/api/this-month/plan/:planId/row/:rowIndex` | Row execution status | ✓ | — |
| POST | `/api/this-month/plan/:planId/mark-all-done` | Mark pending rows done | ✓ | — |
| **POST** | **`/api/this-month/generate-now`** | **`generateMonthlyPlan`** | ✓ | **AI** (trust) |
| GET/POST | `/api/sip-executions` | SIP execution log | ✓ | — |
| GET/POST | `/api/advisor-journal` | Journal entries | ✓ | — |
| GET/POST | `/api/reports/*` | Generate/list/view reports | ✓ | **AI** (smart reports) |
| POST | `/api/holdings/refresh-nav`, `/api/library/refresh-scores` | NAV/scores | ✓ | — |
| CRUD | `/api/india/mf`, `/fd`, AMFI ingest | India lane | ✓ | — |
| POST | `/api/outcomes/evaluate`, `/api/alerts/*` | Outcomes + alerts | ✓ | — |
| GET | `/api/cron/recent`, `/api/ai/recent-errors` | Ops | ✓ | — |
| GET | `/api/outcomes/*`, `/api/lessons/*` | Outcomes & lessons | ✓ | — |
| POST | `/api/historical/import-*` | Historical NAV import | ✓ | — |
| GET/POST | `/api/backtest/*`, `/api/patterns/*` | Backtest & patterns | ✓ | — |
| POST | `/api/import/excel` | Excel import | ✓ | — |
| POST/GET | `/api/ingestion/*` | Email ingestion | ✓ | — |

### Other route modules

| Module | Routes |
|--------|--------|
| **goalsRoutes** | `GET/POST /api/goals`, `PUT/PATCH/DELETE /api/goals/:id`, `GET /wealth-snapshot`, `/scenarios`, `/allocation`, `/insights`, `POST /refresh`, `GET /:id/projection` |
| **wisdomRoutes** | `GET /api/wisdom`, `/summary`, `/goal/:goalId` |
| **insightsRoutes** | `GET /api/insights`, `POST /refresh`, `POST /:id/dismiss`, `POST /:id/acted` |
| **strategyRoutes** | `GET/POST /api/strategies`, propose/approve/reject/evaluate/signals |
| **capitalEfficiencyRoutes** | `GET /api/capital-efficiency`, `PATCH /api/accounts/:id/interest-tiers`, `/role` |
| **appSettingsRoutes** | `GET/POST /api/app-settings`, `GET /theme` |
| **integrationsRoutes** | CRUD/test/status/default on `/api/integrations/:key` |
| **dashboardAuthRoutes** | `/api/auth/me`, `bootstrap`, `login`, `logout`, forgot/reset password |
| **googleMailOAuthRoutes** | `/api/oauth/google/mail/meta`, `start`, `callback` |

---

## 4. INTELLIGENCE MODULES

### M1: Macro Pulse Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/macro/macroPulse.ts` |
| **Exports** | `fetchAndStoreMacroPulse`, `getLatestMacroPulse`, `isMacroPulseStale`, `getMacroSummaryText`, `ensureMacroPulseIfStale` |
| **Sources** | Yahoo Finance charts (S&P, STOXX, Sensex); CNB repo JSON `cnb.cz/api/.../repo-rates/`; FRED API (Fed rate, US CPI) if `FRED_API_KEY`; RSS Reuters/NYT/BBC for geopolitical keywords; FX trends from `FXRate` DB; CPI fallbacks 2.8% CZ / 5.2% IN |
| **dataQuality** | Starts at 100; deducts per failed section (`equity` −20, `rates` −20, `inflation` −15, `currency` −10, `currencyTrends` −25, `geopolitical` −10); extra −10 if FRED missing; −5 if all RSS fail; refuses use if &lt; 40 |
| **Trigger** | Startup `ensureMacroPulseIfStale`; cron weekdays 07:00; `POST /api/macro/pulse/refresh` |
| **Writes** | `MacroPulse` (append new row each fetch) |
| **API** | `GET /api/macro/pulse`, `/history`, `POST /refresh` |
| **Consumers** | Trust layer, confidence engine, smart insights, This Month UI |

### M2: Fund Intelligence Cards

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/funds/fundIntelligence.ts` |
| **Sources** | Yahoo chart API; Investiční centrum scrape `investicnicentrum.cz/fondy/{slug}`; library/holding metadata |
| **Trigger** | Startup `ensureMissingFundIntelligenceCards`; cron Sunday 06:00; `POST /api/intelligence/funds/refresh` |
| **Writes** | `FundIntelligenceCard` upsert by ISIN |
| **API** | `GET /api/intelligence/fund/:isin`, `/funds`, compare routes |
| **Consumers** | Trust layer (per BUY row), portfolio UI, smart insights fund collector |

### M3: Trust Layer Recommendation Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/recommendations/trustLayer.ts` |
| **Entry** | `enrichPlanWithTrustLayer(plan, allocations)` after base plan saved |
| **Reads** | `MacroPulse`, `FundIntelligenceCard`, `UserProfile.monthlyNetIncomeCzk`, `SituationProfile.jobSearchActive`, `evaluateSituation()`, `getMergedSettings`, portfolio summary, `getRelevantLessons()`, `buildWisdomContext` + top-3 wisdom summary |
| **AI** | `aiRouterAsk` — dynamic system prompt with formatted income; JSON response for per-row rationale, confidence, scenarios |
| **Writes** | Updates `AllocationPlan` (`macroPulseId`, `overallRationale`, `trustScore`, `planWarnings`, enriched `allocations`); `replacePlanRows`; may update row-level trust fields in JSON |
| **API** | Indirect via plan generation; `GET /api/this-month/trust-breakdown` |
| **Note** | Never throws from enrich — failures leave base plan with `trustScore: 0` |

### M4: Confidence Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/confidence/confidenceEngine.ts` |
| **Exports** | `calculateMacroAwareConfidence`, `getPortfolioConfidenceReport`, `healthGradeFromScore` |
| **Reads** | Holdings, macro pulse, fund cards, price age |
| **API** | `GET /api/intelligence/confidence`; used inside trust layer row scoring |
| **Writes** | None (computed) |

### M5: Situation Awareness Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/situation/situationEngine.ts` |
| **Exports** | `ensureSituationProfile`, `upsertSituationProfile`, `evaluateSituation`, `getActiveSituationAlerts`, `dismissSituationAlert` |
| **Checks** | Job transition liquidity vs reserve; INR 30d trend vs threshold; tax-free windows; rebalance/job alerts; reconciles `JOB_TRANSITION_LIQUIDITY` when liquid ≥ reserve |
| **Reads** | `SituationProfile`, accounts (liquid CZK), goals, FX, holdings, `UserProfile` |
| **Writes** | `SituationAlert`, updates `SituationProfile.lastEvaluatedAt` |
| **Trigger** | Cron daily 08:00; `POST /api/intelligence/situation/evaluate` |
| **API** | `/api/intelligence/situation`, `/alerts`, `/profile`, dismiss |
| **Consumers** | Trust layer user prompt, smart insights, wisdom context (`jobSearchActive`) |

### M6: Learning Loop

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/learning/learningLoop.ts` |
| **Exports** | `recordPlanRecommendations`, `evaluatePastRecommendations`, `getAccuracyReport`, `getRelevantLessons`, history getters |
| **Reads** | `RecommendationOutcomeV7`, `MacroPulse`, NAV history |
| **Writes** | `RecommendationOutcomeV7`, `LearningInsight` |
| **Trigger** | Cron 1st of month 03:00; `POST /api/intelligence/learning/evaluate` |
| **API** | `/api/intelligence/learning/*` |
| **Consumers** | Trust layer past lessons; This Month learning accuracy widget |

### Goals Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/goals/goalsEngine.ts` |
| **Key logic** | `computeGoalCurrentAmount` from live accounts (not stale DB field); `calculateGoalAllocation` splits investable; `calculateGoalProjection`, scenarios, AI insights |
| **Reads** | `LifeGoal`, `Account`, holdings, library |
| **Writes** | Goal projection fields, `GoalContribution`, insights text |
| **API** | `/api/goals/*` |
| **Consumers** | `allocationPlanner`, wisdom, smart insights, goals UI |

### Financial Wisdom Library

| Item | Detail |
|------|--------|
| **Files** | `strategies.ts`, `wisdomEngine.ts`, `wisdomLibrary.ts` |
| **Flow** | `buildWisdomContext()` → `runApplicableStrategies()` → sorted insights |

**16 strategies** (`WISDOM_STRATEGIES`):

| ID | Category | applicabilityCheck (summary) |
|----|----------|------------------------------|
| `emergency-buffer-first` | PROTECTION | `emergencyFundPct < 100` |
| `sleeping-money-alert` | ALLOCATION | savings &gt; 1.5× emergency target |
| `leverage-arbitrage` | LEVERAGE | `hasPropertyGoal && monthlyIncomeCzk > 60_000` |
| `tax-free-harvest` | TAX | holdings approaching or past tax-free |
| `currency-routing` | CURRENCY | `jobSearchActive && eurExposurePct < 20` |
| `inr-depreciation-hedge` | CURRENCY | `inrTotalCzk > 100k` and EUR/INR weakening |
| `age-based-allocation` | ALLOCATION | always (insight if drift &gt; 8pp) |
| `sip-salary-increase` | COMPOUNDING | always |
| `rule-of-72` | COMPOUNDING | always |
| `liquidity-ladder` | PROTECTION | `liquidCzk < monthlyExpensesCzk * 6` |
| `property-rent-ratio` | LEVERAGE | `hasPropertyGoal` |
| `systematic-withdrawal` | LEVERAGE | property goal + portfolio &gt; 500k |
| `expense-ratio-drag` | ALLOCATION | `maxTerPct > 0.5` |
| `geographic-diversification` | ALLOCATION | `usdExposurePct > 50` or `equityPct > 80` |
| `income-protection` | INCOME | `jobSearchActive` or `ageYears < 40` |
| `compounding-patience` | COMPOUNDING | always |

**API:** `GET /api/wisdom`, `/summary`, `/goal/:goalId`

### Smart Insights Engine

| Item | Detail |
|------|--------|
| **File** | `src/intelligence/insights/smartInsights.ts` |
| **Collectors** | Wisdom, situation, goals, macro, learning, fund (parallel `Promise.allSettled`) |
| **Cache** | In-memory 1h TTL key `smart-insights` |
| **Persisted state** | `AppSettings.dismissedInsightIds`, `actedInsightIds` (loaded on every GET) |
| **AI** | Optional monthly narrative via `aiRouterAsk` |
| **API** | `GET /api/insights`, `POST /refresh`, dismiss/acted |

---

## 5. MONTHLY PLAN GENERATION — FULL FLOW

### Entry

```
POST /api/this-month/generate-now  (cfoRoutes.ts)
  → conflict check: existing PROPOSED|CONFIRMED plan for monthYear
  → generateMonthlyPlan(monthYear, 'MANUAL')  (allocationPlanner.ts)
```

### Phase A — Payload (`buildMonthlyPlanPayload`)

1. **Load** `UserProfile` (required), `IncomeEvent[]`, `ExpenseCommitment[]`, `UpcomingEvent[]`, holdings, library, accounts, India MF, merged settings, approved strategies map, prior plan allocations.
2. **Income** — `monthlyIncomeCzk(events, y, m, profile)`:
   - Sum recurring events’ `amountCzk`; if none, use `profile.monthlyNetIncomeCzk`.
   - Add one-off income events in target month.
3. **Fixed expenses** — `monthlyFixedCzk(commitments, ref)` — MONTHLY/QUARTERLY/YEARLY prorated.
4. **Event reserves** — `reservedForEventsCzk(events, ref)`.
5. **Emergency top-up** — gap between emergency goal (or `profile.emergencyFundTarget`) and liquid savings/NRE; capped `min(gap/12, income×0.15)`.
6. **Investable** = `income − fixed − events − emergencyTopup + sellProceeds`.
7. **SELL rows** — `detectTaxFreeExitOpportunities`, `detectFdMaturityActions`, `detectRebalanceSells` (respects `minSellThresholdCzk`).
8. **BUY rows** — if `investable < 0`: warning row; else if active `LifeGoal`s: `calculateGoalAllocation` + `resolveIsinForVehicle`; else target-split equity/bonds/cash from library scores + continuity with prior month.
9. **HOLD rows** — `generateHoldRows` after `calculateAllocation`; strategy guard may convert AT_TARGET HOLD → strategy BUY.
10. Returns `MonthlyPlanPayload` (not yet persisted).

### Phase B — Persist base plan (`generateMonthlyPlan` transaction)

1. `allocationPlan.create` with totals + `allocations` JSON + `continuity`.
2. For each BUY row: `extractLesson` may append historical narrative to `reason`.
3. `allocationPlan.update` with lessons applied.
4. `replacePlanRows` → `AllocationPlanRow` table.
5. `recommendationOutcome.create` for each BUY/SELL (legacy table).

### Phase C — Trust enrichment

```
enrichPlanWithTrustLayer(plan, allocations)
  → macro + fund cards + situation + wisdom summary + AI JSON
  → allocationPlan.update (trust fields + enriched allocations)
  → replacePlanRows again
```

On AI failure: plan remains usable with `trustScore: 0` and warning message.

### Saved fields (`AllocationPlan`)

`monthYear`, `totalAvailableCzk`, `fixedExpensesCzk`, `reservedEventsCzk`, `investableCzk`, `emergencyTopupCzk`, `allocations`, `continuity`, `status=PROPOSED`, `planSource`, `macroPulseId`, `macroSummary`, `overallRationale`, `overallConfidence`, `confidenceReason`, `planWarnings[]`, `trustScore`, normalized **`AllocationPlanRow`** rows.

---

## 6. DATA FLOW DIAGRAM (text)

```
External APIs                    PostgreSQL                     Intelligence
─────────────                    ──────────                     ────────────
Yahoo/CNB/FRED/RSS  ──► MacroPulse ──────────────┐
Exchange rate API   ──► FXRate                   ├──► Macro Pulse (M1)
Erste/AMFI/Yahoo    ──► Holding/NavHistory       │
Investiční centrum  ──► FundIntelligenceCard ───┼──► Fund Intel (M2)
User input (CFO)    ──► UserProfile/Income/     │
                      Expense/Goals/Accounts    ├──► Wisdom (ctx)
                      LifeGoal                  ├──► Situation (M5)
                                              └──► Goals engine

                              │
                              ▼
                    allocationPlanner.buildMonthlyPlanPayload
                    (income − expenses − reserves − emergency)
                              │
                              ▼
                    AllocationPlan + PlanRows (base)
                              │
                              ▼
                    trustLayer.enrichPlanWithTrustLayer (AI)
                              │
                              ▼
              Dashboard /this-month  +  email (AUTO_CRON)
                              │
                              ▼
         learningLoop (30d) ◄── RecommendationOutcome(V7)
```

---

## 7. WIRING MAP

| Module | Reads | Writes | Exposes | Consumed by |
|--------|-------|--------|---------|-------------|
| M1 Macro | Yahoo, CNB, FRED, RSS, FXRate | MacroPulse | `/api/macro/pulse*` | M3, M4, insights, UI |
| M2 Funds | Yahoo, IC scrape, holdings | FundIntelligenceCard | `/api/intelligence/fund*` | M3, portfolio UI |
| M3 Trust | M1, M2, M5, M6 lessons, wisdom, profile | AllocationPlan fields | via generate + trust-breakdown | This Month UI |
| M4 Confidence | Holdings, M1, M2 | — | `/api/intelligence/confidence` | M3, overview health |
| M5 Situation | Profile, accounts, goals, FX | SituationAlert, profile | `/api/intelligence/situation*` | M3, insights, wisdom ctx |
| M6 Learning | OutcomeV7, NAV | LearningInsight, OutcomeV7 | `/api/intelligence/learning/*` | M3, reports |
| Goals | Accounts, LifeGoal | LifeGoal projections | `/api/goals/*` | Planner, wisdom, insights |
| Wisdom | Portfolio, goals, situation | — | `/api/wisdom*` | M3, insights, goals UI |
| Insights | All above + AppSettings | dismissed/acted IDs | `/api/insights*` | Intelligence page |

**Planner hub:** `allocationPlanner.ts` orchestrates goals, sells, library, strategies, then M3.

**Prisma hub:** `getPrisma()` (demo-aware) vs `realPrisma` (always personal DB for seeds/boot).

---

## 8. KNOWN ISSUES AND GAPS

| Area | Issue |
|------|-------|
| Dual outcomes | `RecommendationOutcome` (planner) vs `RecommendationOutcomeV7` (learning loop) — not fully unified |
| Legacy settings | `Settings` + `AppSettings` merged at read — two sources of truth for SMTP/targets |
| Insight cache | `smartInsights` 1h memory cache; dismiss/acted re-read from DB but cached insight list may be stale until refresh |
| topInsights | `buildInsightsSummary` does not filter dismissed from `topInsights` (cache path does) |
| WIN1252 | `toAscii()` used in trust layer, insights, planner — Czech UI should stay UTF-8; watch duplicate `Kc` (mitigated in `dedupeKcSuffix`) |
| Prisma generate | Windows EPERM on query engine DLL if server running during `prisma generate` |
| Boot comment | `server.ts` still says "V6" in one bootstrap comment while boot contract is V7 |
| Hardcoded wisdom | `MORTGAGE_RATE_PCT = 4.5`, `EQUITY_RETURN_PCT = 12` in strategies; leverage threshold `60_000` CZK |
| FRED optional | Macro `dataQuality` penalized when `FRED_API_KEY` unset |
| Tax window | Default HOLD inside 90d of tax-free unless `taxFreeWindowAllowsBuy` |
| External API | Gate inactive unless `PIE_EXTERNAL_API_KEY` set |

No widespread `TODO`/`FIXME` markers in `src/` (grep found only AI prompt example text).

---

## 9. UI PAGES MAP

| Route | HTML | JS | Main APIs | Notes |
|-------|------|-----|-----------|-------|
| `/` | index.html | overview.js | overview, currency, health, this-month, alerts, strategies, goals | Hero, generate plan CTA |
| `/onboarding` | onboarding.html | onboarding.js | profile/onboarding-complete | First-run wizard |
| `/this-month` | this-month.html | this-month.js | this-month, generate-now, wisdom, situation, macro, learning, goals, strategies | Action panel, trust subtitle |
| `/goals` | goals.html | goals.js | goals, scenarios, allocation, wisdom/goal | Computed current amounts |
| `/finances` | finances.html | finances.js | profile, income, expenses, events | CFO inputs |
| `/portfolio` | portfolio.html | portfolio.js | holdings, overview, strategies, funds, nav | Strategy propose/approve |
| `/accounts` | accounts.html | accounts.js | accounts, currency, macro | Shape B balances |
| `/india` | india.html | india.js | india/mf, fd, rates, analysis, overview | AMFI refresh |
| `/tax-calendar` | tax-calendar.html | tax-calendar.js | overview (taxCalendar) | From overview payload |
| `/alerts` | alerts.html | alerts.js | alerts, evaluate | Dismiss alerts |
| `/reports` | reports.html | reports.js | reports, outcomes | HTML viewer token |
| `/settings` | settings.html | settings.js | app-settings, integrations, oauth, settings | Auth + theme |
| `/intelligence` | intelligence.html | intelligenceUi.js, smartInsightsPage.js | insights, dismiss/acted | Smart insights hub |
| `/library` | library.html | library.js | library | Instrument scores |
| `/backtest` | backtest.html | backtest.js | backtest/*, lessons | Compare runs |
| `/patterns` | patterns.html | patterns.js | patterns | Pattern search |
| `/help` | help.html | (inline/shell) | — | Static help |
| `/login` | login.html | login.js | auth/* | Bootstrap + login |
| `/forgot-password`, `/reset-password` | *.html | *.js | auth | Password reset |

**Shell:** `shell.js` — auth/me, health on non-overview pages, logout.

**Gaps:** `profile.html` removed (redirect to settings); some pages lack dedicated insight refresh UX; India AMFI status only on settings/server cron.

---

## 10. DEPLOYMENT CHECKLIST

### Before VPS

- [ ] Copy `.env` from `.env.example` / `deploy/.env.production.example`
- [ ] Set **`DATABASE_URL`** and **`DATABASE_URL_DEMO`** (different DBs)
- [ ] Set **`SESSION_SECRET`** (32+ random chars)
- [ ] Set **`NODE_ENV=production`**, **`PORT`**, **`PIE_PUBLIC_URL`**
- [ ] Configure AI keys (Anthropic/OpenAI) and/or Integration UI
- [ ] SMTP or Gmail OAuth for plan emails and digests
- [ ] Optional: `FRED_API_KEY`, `EXCHANGE_RATE_API_KEY`, Telegram tokens
- [ ] Run migrations: `npx prisma migrate deploy` (includes `add_insight_state` for `AppSettings` insight arrays)
- [ ] `npx prisma generate` (stop running Node first on Windows if EPERM)
- [ ] `npm run build` && `npm start` (or PM2/systemd)
- [ ] Verify boot log shows **`=== PIE V7 boot contract ===`** all OK
- [ ] Hit `/healthz` → `OK`
- [ ] Complete onboarding / `UserProfile` row
- [ ] Seed: library + NRE FD rates run on first boot; add holdings manually or import
- [ ] Verify cron timezone (`Europe/Prague`) on server
- [ ] Reverse proxy (Caddy/NGINX) with `trust proxy` (already `app.set('trust proxy', 1)`)
- [ ] chmod 600 `.env`

### Smoke tests

1. `GET /api/overview` — net worth &gt; 0 with data
2. `POST /api/this-month/generate-now` — plan with trust fields
3. `GET /api/wisdom/summary` — insights list
4. `POST /api/intelligence/situation/evaluate` — alerts
5. Dismiss insight → restart server → `GET /api/insights` still dismissed

### Migrations of note (V7)

- Life goals: `20260520120000_add_life_goals`
- Situation, macro, fund intelligence, trust columns on `AllocationPlan`
- Insight state: `20260520180000_add_insight_state`

---

## Appendix A — `getPrisma()` vs `realPrisma`

| Client | When |
|--------|------|
| `getPrisma()` | All user data reads/writes; switches to demo DB when demo mode on |
| `realPrisma` | Boot contract, seeds, integration bootstrap, monthly letter settings — always personal DB |

---

## Appendix B — Key source files

| Area | Path |
|------|------|
| Server | `src/api/server.ts` |
| CFO / This month | `src/api/cfoRoutes.ts` |
| Planner | `src/lib/allocationPlanner.ts` |
| Scheduler | `src/lib/scheduler.ts` |
| Boot | `src/lib/bootContract.ts` |
| Morning job | `src/lib/triggers.ts` |
| Portfolio | `src/lib/portfolio.ts` |
| Prisma schema | `prisma/schema.prisma` |

---

*End of PIE V7 architecture map.*

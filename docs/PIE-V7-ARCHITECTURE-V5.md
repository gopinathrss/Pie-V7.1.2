# PIE V7 — Definitive Architecture Reference v5

> **Final pre-VPS architecture document.**  
> Generated: **2026-05-20** from source reads + `scripts/audit-v5-data.ts` / `scripts/audit-v3-data.ts` on DB `artha_v7`.  
> `tsc --noEmit` passes. `registerRebalancerRoutes(app)` verified at **`server.ts` line 172**.

---

## 1. SYSTEM IDENTITY

| Item | Value |
|------|--------|
| Product | PIE — Personal Investment Engine |
| Version | **7.5.0** (`package.json`) |
| Stack | Node.js 22+, TypeScript, Prisma 6, PostgreSQL, Express, vanilla JS dashboard |
| Default port | `3002` (`process.env.PORT`); dev commonly **3003** |
| Entry | `src/api/server.ts` → boot contract → `seedLibraryWithTopETFs` → `startScheduler()` → `app.listen` |
| DB | PostgreSQL via `DATABASE_URL` |
| Timezone | Cron jobs use **Europe/Prague** (India AMFI uses Asia/Kolkata) |

---

## 2. COMPLETE INTELLIGENCE STACK (8 LAYERS)

Evidence from listed source files. Status = production behaviour today, not roadmap.

### Layer 0 — Data Truth (library prices & returns)

| | |
|---|---|
| **Name** | Data Truth |
| **Status** | **COMPLETE** for 31 UCITS ETFs; **PARTIAL** for 11 Czech holdings |
| **Core files** | `libraryMetrics.ts`, `instrumentLibrary.ts`, `fetchers.ts`, `historical/import.ts` |
| **Data in** | `InstrumentLibrary`, `PriceHistory`, Yahoo tickers, Czech `NavHistory` |
| **Data out** | `lastPrice*`, `return1yr/3yr` + `return*Source`, `FundIntelligenceCard` metrics |
| **API** | `GET /api/library`, `POST /api/intelligence/library/import-history`, `POST /api/library/reseed`, cron `library-price-refresh` |
| **UI** | `/library` (`library.js`) — return source, DQ badge |
| **Scheduler** | `library-price-refresh` Mon–Fri 18:00; `library-metrics-weekly` Sun 02:00; `library-scores-monthly` 1st 02:00 |
| **Limitations** | `return3yr` still **SEEDED** until 3y history; Czech funds have **1** `PriceHistory` row each (`SEEDED`, `lastPriceAge: never`); outlier filter (>20% daily return) fixes MSCI World vol spike |

### Layer 1 — Fund Intelligence

| | |
|---|---|
| **Name** | Fund Intelligence |
| **Status** | **COMPLETE** (library ETFs); **ESTIMATED** for Czech until NAV→PriceHistory |
| **Core files** | `fundIntelligence.ts`, `fundIntelligenceV2.ts`, `libraryMetrics.persistMetricsToCard` |
| **Data in** | `PriceHistory`, profiles, holdings for correlation |
| **Data out** | `FundIntelligenceCard` (Sharpe, vol 30/90/365d, drawdown, `correlationMap`, `dataQuality`) |
| **API** | `GET /api/intelligence/fund/:isin`, `GET /api/intelligence/funds`, `POST /api/intelligence/funds/refresh` |
| **UI** | `/portfolio` cards via `intelligenceUi.js` |
| **Scheduler** | `fund-intelligence-weekly` Sun 06:00 |
| **Limitations** | `POST /api/intelligence/funds/refresh` not in UI (cron/settings only); Czech correlations **ESTIMATED** until metrics exist |

### Layer 2 — Portfolio X-Ray

| | |
|---|---|
| **Name** | Portfolio X-Ray |
| **Status** | **COMPLETE** |
| **Core files** | `portfolioXRay.ts`, `portfolio.ts`, `calculations.ts` |
| **Data in** | Holdings, accounts, targets |
| **Data out** | Derived `totalPortfolioXRay` (no DB write) |
| **API** | `GET /api/overview` → `data.totalPortfolioXRay`; `GET /api/deployment/context` |
| **UI** | `/` banner (`overview.js`); `/this-month` banner; `/deployment` insight line |
| **Scheduler** | None (on read) |
| **Limitations** | Toggle Czech-only vs full net worth only on Overview |

### Layer 3 — Conviction Gates

| | |
|---|---|
| **Name** | Conviction Gates |
| **Status** | **COMPLETE** in planner & deployment |
| **Core files** | `fundConviction.ts` (`computeFundConviction`, `resolveFundWithConviction`), `allocationPlanner.enrichBuyAllocationsWithConviction`, `wealthDeployment.ts` |
| **Data in** | Library + card Sharpe, drawdown, price-history day count |
| **Data out** | BUY enrichment or **NOTE** row; deployment skips `canRecommend === false` |
| **API** | Indirect via plan + `GET /api/deployment/auto-recommend` |
| **UI** | This Month: NOTE + on-hold BUY; Deployment: conviction in recommend payload |
| **Scheduler** | None |
| **Limitations** | **LU1681043599** approved at **dataQuality 10** (provisional Europe path); 11 Czech funds **blocked** until Sharpe computed |

### Layer 4 — Monte Carlo

| | |
|---|---|
| **Name** | Monte Carlo |
| **Status** | **COMPLETE** with caution UI |
| **Core files** | `monteCarlo.ts`, `monteCarloGoals.ts`, `goalsEngine.getGoalSimulationParams` |
| **Data in** | Goals, balances, plan BUY ISINs, library returns |
| **Data out** | In-memory cache (1h); no MC table |
| **API** | `GET /api/goals/monte-carlo`, `GET /api/goals/:id/monte-carlo` |
| **UI** | `/goals` — on-time %, P10/P50/P90, conservative bar, return caution |
| **Scheduler** | None |
| **Limitations** | Long-term Wealth may use **24.1%** recent return (`COMPUTED_FROM_IE00B3XXRP09`); caution shown, sim still hot |

### Layer 5 — Stress Test

| | |
|---|---|
| **Name** | Stress Test |
| **Status** | **COMPLETE** (goals context) |
| **Core files** | `goalsEngine.ts` scenario builders |
| **Data in** | Goals, macro, allocations |
| **Data out** | Scenario delays in goal projections |
| **API** | `GET /api/goals/scenarios` |
| **UI** | `/goals` scenario section |
| **Scheduler** | `goals-projections-monthly` |
| **Limitations** | Not on Overview/Deployment |

### Layer 6 — Learning Loop

| | |
|---|---|
| **Name** | Learning Loop |
| **Status** | **PARTIAL** — tracking live; weights idle until eval |
| **Core files** | `learningLoop.ts`, `strategyLearning.ts` |
| **Data in** | `RecommendationOutcomeV7`, prices at T+30d |
| **Data out** | `LearningInsight`, `AppSettings.strategyWeights`, `InstrumentLibrary.outcomeScore` |
| **API** | `GET /api/intelligence/learning/*`, `POST evaluate`, `POST backfill-strategy-ids`, `POST simulate-evaluation` |
| **UI** | `/learning`, Settings System buttons |
| **Scheduler** | `learning-loop-monthly` (1st 03:00); legacy `outcome-evaluation-daily` |
| **Limitations** | 68 outcomes pending eval; **14** still `strategyId: null`; weights `{}` until June eval |

### Layer 7 — Smart Rebalancer

| | |
|---|---|
| **Name** | Smart Rebalancer |
| **Status** | **COMPLETE** (engine + API + UI); execute = record only |
| **Core files** | `driftDetector.ts`, `rebalancerHistory.ts`, `rebalancerRoutes.ts`, planner hook in `allocationPlanner.ts` |
| **Data in** | CZ holdings, library, targets, monthly investable |
| **Data out** | Analysis JSON; `AppSettings.rebalancerHistory`; micro **SELL** plan rows |
| **API** | `GET /api/rebalancer/analysis`, `POST /api/rebalancer/execute`, `GET /api/rebalancer/history` |
| **UI** | `/deployment` Rebalancer tab + history table |
| **Scheduler** | None (on demand + at plan build) |
| **Limitations** | Does not place George orders; `rebalancerHistory` column requires migration on DB (see §5) |

### Support modules (not numbered layers)

| Module | Files | UI |
|--------|-------|-----|
| Wisdom (24 strategies) | `wisdomEngine.ts`, `strategies.ts` | This Month, Goals, `/api/wisdom` |
| Trust layer | `trustLayer.ts` | This Month trust breakdown |
| Deployment engine | `wealthDeployment.ts`, `autoDeployment.ts` | `/deployment` |
| Situation / Macro | `situationEngine.ts`, `macroPulse.ts` | `/intelligence` |

---

## 3. COMPLETE API INVENTORY

**Total registered HTTP API routes: 208** (grep `app.(get|post|put|patch|delete)` under `src/api/`).

### Route registration audit (`server.ts`)

| Call | Line | Status |
|------|------|--------|
| `registerDashboardAuthRoutes(app)` | 46 | **CALLED** |
| `registerCfoRoutes(app)` | 165 | **CALLED** (includes `registerExcelImportRoutes`, `registerEmailIngestionRoutes` at end of `cfoRoutes.ts`) |
| `registerAppSettingsRoutes(app)` | 166 | **CALLED** |
| `registerIntegrationsRoutes(app)` | 167 | **CALLED** |
| `registerStrategyRoutes(app)` | 168 | **CALLED** |
| `registerCapitalEfficiencyRoutes(app)` | 169 | **CALLED** |
| `registerGoalsRoutes(app)` | 170 | **CALLED** |
| `registerDeploymentRoutes(app)` | 171 | **CALLED** |
| **`registerRebalancerRoutes(app)`** | **172** | **CALLED** (Fix 1 verified) |
| `registerWisdomRoutes(app)` | 173 | **CALLED** |
| `registerInsightsRoutes(app)` | 174 | **CALLED** |
| `registerGoogleMailOAuthRoutes(app)` | 175 | **CALLED** |

Plus **~62 routes** declared inline in `server.ts` (overview, library, intelligence, macro, india, settings, cron, etc.).

### Routes by domain (count / primary file)

| Domain | Count | Handler | UI wired (typical) |
|--------|------:|---------|-------------------|
| **AUTH** | 6 | `dashboardAuthRoutes.ts` | login, forgot/reset |
| **CFO / core** | 77 | `cfoRoutes.ts` | finances, this-month, reports, india, outcomes |
| **GOALS** | 13 | `goalsRoutes.ts` | goals.js |
| **WISDOM** | 3 | `wisdomRoutes.ts` | goals, this-month |
| **INSIGHTS** | 4 | `insightsRoutes.ts` | intelligenceUi (all pages) |
| **INTELLIGENCE** | ~20 | `server.ts` + learning in server | library, portfolio, learning, settings |
| **DEPLOYMENT** | 6 | `deploymentRoutes.ts` | deployment.js |
| **REBALANCER** | 3 | `rebalancerRoutes.ts` | deployment.js (all 3) |
| **LIBRARY** | 4 | `server.ts` + cfo | library.js |
| **SETTINGS / SYSTEM** | ~15 | `server.ts`, `appSettingsRoutes.ts` | settings.js |
| **STRATEGY** | 11 | `strategyRoutes.ts` | partial / portfolio |
| **INTEGRATIONS** | 7 | `integrationsRoutes.ts` | settings |
| **INGESTION** | 7 | `emailIngestionRoutes.ts` | settings |
| **CAPITAL** | 3 | `capitalEfficiencyRoutes.ts` | accounts |
| **OAUTH** | 3 | `googleMailOAuthRoutes.ts` | settings |
| **IMPORT** | 1 | `excelImportRoutes.ts` | settings |
| **INLINE** | ~62 | `server.ts` | per-page |

### Rebalancer routes (verified)

| Method | Path | UI | Notes |
|--------|------|-----|-------|
| GET | `/api/rebalancer/analysis` | deployment.js | Full drift + consolidation + plan |
| POST | `/api/rebalancer/execute` | deployment.js | Appends `rebalancerHistory` JSON only |
| GET | `/api/rebalancer/history` | deployment.js | Last 5 in UI table |

### Critical inline routes

| Method | Path | UI |
|--------|------|-----|
| POST | `/api/this-month/generate-now` | this-month.js, overview.js |
| GET | `/api/this-month` | this-month.js |
| GET | `/api/overview` | overview.js |
| POST | `/api/intelligence/learning/backfill-strategy-ids` | settings.js |
| POST | `/api/library/refresh-scores` | cron only |
| GET | `/api/deployment/portfolio-diversification` | portfolio.js only (not deployment tab) |

---

## 4. SCHEDULER — VERIFIED LIST

All jobs from `scheduler.ts` + `REGISTERED_CRON_JOB_NAMES` in `cronPlaceholders.ts`. Functions verified to exist at import paths.

| Job name | Cron (Prague unless noted) | Function | UI visibility |
|----------|---------------------------|----------|---------------|
| `goals-projections-monthly` | `0 7 2 * *` | `refreshAllGoalProjections` | Partial (goals) |
| `learning-loop-monthly` | `0 3 1 * *` | `evaluatePastRecommendations` | learning + settings |
| `situation-awareness-daily` | `0 8 * * *` | `evaluateSituation` | intelligence |
| `macro-pulse-daily` | `0 7 * * 1-5` | `fetchAndStoreMacroPulse` | intelligence |
| `fund-intelligence-weekly` | `0 6 * * 0` | `buildAllFundIntelligenceCards` | portfolio |
| `fx-refresh-weekday` | `30 16 * * 1-5` | `fetchAllRates` | alerts/cron |
| `morning-job-weekday` | `0 6 * * 1-5` | `runMorningJob` | alerts/cron |
| `daily-snapshot` | `0 23 * * *` | `createDailySnapshot` | alerts/cron |
| `evaluate-strategies` | `30 7 * * *` | `runDailyStrategyEvaluation` | partial |
| `monitor-profit-caps` | `0 */6 * * *` | `runCapProximityCheck` | none |
| `monthly-letter` | `0 6 1 * *` | `generateAndSendMonthlyLetter` | settings |
| `weekly-backup` | `0 2 * * 0` | `runWeeklyBackup` | settings |
| `eom-journal` | `0 9 1 * *` | advisor journal entry | none |
| `salary-auto-plan` | `0 6 * * *` | `generateMonthlyPlan` AUTO_CRON | this-month |
| `daily-digest` | `0 * * * *` | Telegram/email digest | settings |
| `amfi-navall-ingest` | `30 14 * * *` (Kolkata) | `ingestAmfiNavAll` | india |
| `nav-refresh-czech` | `0 17 * * 1-5` | `refreshAllCzechNavs` | none |
| `library-price-refresh` | `0 18 * * 1-5` | `fetchAndStorePricesForLibrary` | none |
| `library-metrics-weekly` | `0 2 * * 0` | `runLibraryMetricsWeekly` | none |
| `library-scores-monthly` | `0 2 1 * *` | `refreshAllLibraryScores` | none |
| `outcome-evaluation-daily` | `0 2 * * *` | `evaluatePendingOutcomes` (legacy) | none |
| `email-ingestion` | `0 9-21 * * *` | `runEmailIngestion` | settings |
| `historical-nav-refresh-quarterly` | `0 3 1 1,4,7,10 *` | `importAllHistoricalNavs` | settings |
| `monthly-report-smart` | `20 6 1 * *` | `generateSmartReport` MONTHLY | reports |
| `quarterly-report-smart` | `30 6 1 1,4,7,10 *` | QUARTERLY report | reports |
| `tax-year-report-smart` | `0 7 1 4 *` | TAX_YEAR report | reports |
| `prune-old-rows` | `0 3 * * 0` | `pruneOldRows` | none |

**Flags:** ~25 jobs have no dedicated UI row (cron list in `/alerts` or settings only). No renamed/missing handler detected in source.

---

## 5. DATABASE — COMPLETE MODEL LIST

**49 Prisma models** (`schema.prisma`).

| Model | Purpose | Key fields / notes | Relations |
|-------|---------|-------------------|-----------|
| Holding | Positions | `isin`, `currentValueCzk`, `status` | Cashflows |
| Cashflow | Buy/sell history | amounts, dates | Holding |
| Account | Bank/broker | Shape B balances | — |
| MacroData | Legacy macro | — | — |
| Instrument | Legacy instruments | — | — |
| PriceHistory | Daily prices | `isin`, `date`, `price` | — |
| Snapshot | Daily NW snap | — | — |
| AlertLog | Alerts | — | — |
| MonthlyLetter | Letters | — | — |
| Settings | Legacy settings | email, SMTP | — |
| **AppSettings** | Merged SOT | `targetEquityPct`, **`strategyWeights`**, **`rebalancerHistory` JSON** | — |
| IntegrationProvider | AI/mail keys | — | Status |
| IntegrationStatus | Health | — | — |
| EmailIngestionPreview | CAS previews | — | — |
| **InstrumentLibrary** | 42 funds | returns, scores, platforms | PriceHistory |
| AIMemory | Ask PIE history | — | — |
| IndiaIntelligence | RBI etc. | — | — |
| RecommendationOutcome | Legacy outcomes | — | — |
| UserProfile | User | `emergencyFundTarget` | — |
| IncomeEvent | Income | — | — |
| ExpenseCommitment | Fixed costs | — | — |
| UpcomingEvent | Reserved cash | — | — |
| **AllocationPlan** | Monthly plan | `allocations` JSON, trust fields | Rows |
| **AllocationPlanRow** | Typed rows | `type` incl. **NOTE** | Plan |
| SipExecution | SIP tracking | — | Plan |
| FXRate | FX | — | — |
| NavHistory | Czech NAV | — | — |
| HistoricalNavSummary | Tier-2 NAV | — | — |
| HistoricalNavStats | Stats | — | — |
| BacktestLesson | Lessons | — | — |
| HistoricalReturn | Pattern data | — | — |
| SystemHealth | Boot checks | — | — |
| CronExecution | Job ledger | — | — |
| AdvisorJournal | Journal | — | — |
| IndiaMutualFund | India MF | — | — |
| IndiaFixedDeposit | India FD | — | — |
| BacktestRun | Backtests | — | — |
| GeneratedReport | HTML reports | — | — |
| FundStrategy | Per-holding strategy | — | Signals |
| StrategySignal | Strategy signals | — | Strategy |
| MacroPulse | Macro row | — | — |
| **FundIntelligenceCard** | Metrics card | Sharpe, vol, DQ | — |
| SituationProfile | Situation | — | Alerts |
| SituationAlert | Situation alerts | — | — |
| **RecommendationOutcomeV7** | Learning | **`strategyId`** | — |
| LearningInsight | Monthly insight | — | — |
| **LifeGoal** | Goals | `targetAmountCzk`, category | Contributions |
| **GoalContribution** | Goal ledger | — | LifeGoal |
| **DeploymentPlanRecord** | WCC plans | — | — |

### Migrations since v1 (focus)

| Migration | Change |
|-----------|--------|
| `20260520120000` | Life goals |
| `20260517190000` | Learning loop / V7 outcomes |
| `20260523000000` | `strategyWeights` |
| `20260523100000` | `PlanRowKind.NOTE` |
| `20260523120000` | `AppSettings.rebalancerHistory` JSONB |
| `20260522120000` | Fund intelligence v2 fields |

**Note:** Live DB audit returned `rebalancerHistory: undefined` on read — run `prisma migrate deploy` on VPS if column missing.

---

## 6. CONVICTION GATE — LIVE STATUS (2026-05-20)

**42 instruments** (31 UCITS + 11 Czech). Source: `computeFundConviction(inst, card, holdings)`.

**Summary:** **19 approved**, **23 blocked** (includes all 11 Czech with `SEEDED`/no Sharpe).

### Approved for BUY today (`canRecommend: YES`)

| ISIN | Name | Sharpe | DQ | Conviction |
|------|------|--------|-----|------------|
| IE00B14X4S71 | iShares MSCI AC Far East ex-Japan | 2.46 | 30 | 70 |
| IE00B2Q88X52 | iShares Physical Gold ETC | 1.28 | 75 | 70 |
| IE00B3RBWM25 | Vanguard FTSE Developed World | 2.01 | 30 | 70 |
| IE00B3VVMM84 | Vanguard FTSE All-World | 1.97 | 30 | 70 |
| IE00B3XXRP09 | Vanguard S&P 500 UCITS ETF | 1.57 | 100 | 100 |
| IE00B44Z5B48 | iShares MSCI EM | 1.92 | 30 | 60 |
| IE00B4L5Y983 | iShares Core MSCI World | 2.02 | 100 | 70 |
| IE00B4L5YC18 | iShares Core S&P 500 Acc | 1.89 | 90 | 100 |
| IE00B4X0QJ59 | iShares Core MSCI Europe | 1.02 | 30 | 60 |
| IE00B52MJY50 | iShares Core S&P 500 | 1.89 | 90 | 100 |
| IE00B52VJ196 | iShares MSCI Europe | 1.02 | 40 | 60 |
| IE00B53QG562 | iShares NASDAQ 100 | 1.88 | 30 | 70 |
| IE00B5BMR087 | iShares Physical Gold | 1.28 | 75 | 70 |
| IE00B66F4759 | iShares Core MSCI Japan | 1.82 | 30 | 70 |
| IE00B8X9K012 | iShares Core MSCI World USD | 1.49 | 30 | 70 |
| IE00BK5BQT80 | Vanguard FTSE All-World Acc | 1.71 | 40 | 70 |
| IE00BKM4GZ66 | iShares Core MSCI EM IMI | 1.88 | 100 | 80 |
| LU0908500753 | Amundi S&P 500 ESG | 1.05 | 30 | 60 |
| LU1681043599 | Amundi MSCI World II | 1.02 | **10** | 60 |

### Blocked (negative Sharpe or low conviction) — 13 core bond/weak ETFs + 11 Czech

Negative Sharpe bonds (examples): IE00B14X4T88, IE00B1C1HY88, IE00B3F81H35, IE00BYWQWR46, IE00B6TLBW47, etc.  
All **CZ*** and **AT0000A10QN3** in library: **NO** (awaiting price history / metrics).

**Planner behaviour:** blocked BUY → **NOTE** row (`noteRowForBlockedBuy`); no blocked ISIN in latest plan (**integrity PASS**).

---

## 7. MONTHLY PLAN FLOW — DEFINITIVE

### Trigger

`POST /api/this-month/generate-now` (`cfoRoutes.ts` ~532) → `generateMonthlyPlan(monthYear, 'MANUAL')` unless plan exists (409).

### Pipeline

1. **`generateMonthlyPlan`** (`allocationPlanner.ts` ~754)  
   - Load prior plan for continuity.  
   - **`buildMonthlyPlanPayload`** (~296): income, expenses, events, holdings, library, goals, strategies.

2. **Sells (in order)**  
   - `detectTaxFreeExitOpportunities`  
   - `detectFdMaturityActions`  
   - `detectRebalanceSells`  
   - **`runFullRebalancerAnalysis`** + **`microHoldingSellRows`** → Smart Rebalancer micro SELLs (`REBALANCE_DRIFT`)

3. **Investable** += sell proceeds.

4. **Buys** — goals, emergency top-up, approved strategies, wisdom-weighted allocations; **`driftEquityWeight`** / **`preferredEquityIsin`** skew equity when drift needs rebalancing.

5. **`enrichBuyAllocationsWithConviction`** (~741)  
   - `resolveFundWithConviction` → swap ISIN or **`noteRowForBlockedBuy`** (explicit savings copy).

6. **Persist** — transaction: `AllocationPlan` + **`replacePlanRows`** (`AllocationPlanRow` including **NOTE**).

7. **`enrichPlanWithTrustLayer`** (`trustLayer.ts`) — macro, rationale, trust score; updates plan JSON + rows.

8. **`recordPlanRecommendations`** (async via trust layer) — `RecommendationOutcomeV7` per BUY/SELL with **`strategyId`** from wisdom.

9. **Notify** — optional Telegram `maybeSendPlanReadyTelegram`.

### User sees plan

`GET /api/this-month` → `this-month.js`: NOTE (ℹ, no Done), SELL with tax, blocked BUY on hold, Done on actionable rows.

---

## 8. LEARNING LOOP — READINESS

| Metric | Value (live DB) |
|--------|-----------------|
| Total outcomes | **68** |
| `strategyId` set | **54** (backfill run 2026-05-20) |
| Pending evaluation | **68** (none evaluated yet) |
| First evaluation date | **~2026-06-16** (30 days after earliest outcome `createdAt`) |
| Strategy weights in AppSettings | **present** but `{}` / unchanged until eval |
| Strategies with fired count > 0 | **6** (accuracy report) |

### What happens ~2026-06-16

1. Cron **`learning-loop-monthly`** (or manual `POST /api/intelligence/learning/evaluate`) runs **`evaluatePastRecommendations`**.  
2. For each outcome with `createdAt` ≤ 30 days ago: fetch price at rec vs now → **`actualReturn30d`**, score, label.  
3. Writes **`LearningInsight`**; calls **`updateStrategyWeightsFromOutcomes`** and **`updateFundScoresFromOutcomes`**.  
4. UI **`/learning`** shows accuracy tables; weights column updates.

### Manual actions

- **Before June:** optional `POST /api/intelligence/learning/backfill-strategy-ids` (done once: 54/68).  
- **After eval:** review lessons; no auto trading.

---

## 9. DATA QUALITY REPORT

**volatility1yr** for IE00B4L5Y983: **10.4%** (fixed; was ~43% pre outlier filter).

### Instruments with `dataQuality < 30` and `canRecommend: YES`

| ISIN | DQ | Issue |
|------|-----|--------|
| LU1681043599 | 10 | Approved via provisional path — **monitor** |

### Czech holdings (11)

All: `return1yrSource: SEEDED`, `priceHistoryDays: 1`, `canRecommend: NO`. Sunday **`library-metrics-weekly`** will improve after NAV→PriceHistory pipeline fills.

### Integrity (live checks 2026-05-20)

| Check | Result |
|-------|--------|
| canRecommend + Sharpe < 0 | **PASS** |
| BUY row with blocked ISIN in plan | **PASS** |
| predictedReturn > 50% | **PASS** |
| LifeGoal target = 0 | **PASS** |
| UPGRADE heldScore = 0 | **PASS** |

---

## 10. VPS DEPLOYMENT CHECKLIST — FINAL

Ordered, verifiable.

1. **Clone/build** — `npm ci`, `npm run build`, `tsc --noEmit` clean.  
2. **Env** — `DATABASE_URL`, `PORT`, mail/Telegram secrets; no secrets in git.  
3. **DB** — `npx prisma migrate deploy` (must include `20260523100000`, `20260523120000`).  
4. **Verify column** — `AppSettings.rebalancerHistory` readable (not undefined).  
5. **Start** — `npm run start` or `start:tsx`; confirm log shows port.  
6. **Route smoke** — `curl http://127.0.0.1:PORT/api/rebalancer/analysis` → 200 JSON.  
7. **Registration** — grep dist: `registerRebalancerRoutes(app)` present.  
8. **Library** — `curl /api/library` → 42 instruments including `CZ0008472248`.  
9. **Conviction** — `node tsx scripts/verify-plan-conviction.ts` — Car goal = NOTE, no IE00B14X4T88 BUY.  
10. **Metrics** — `GET /api/intelligence/fund/IE00B4L5Y983` → vol1yr ~10–13%.  
11. **Plan** — generate This Month; confirm NOTE + no blocked bond BUY.  
12. **Scheduler** — process stays up; `CronExecution` rows advance after 24h.  
13. **Reverse proxy** — Caddy/nginx TLS, `trust proxy` enabled.  
14. **Czech NAV** — confirm `nav-refresh-czech` runs weekdays.  
15. **User training** — Rebalancer Execute = record only; trades in George manually.

### Minimum post-deploy smoke (5 min)

```text
GET  /healthz
GET  /api/rebalancer/analysis
GET  /api/intelligence/fund/IE00B4L5Y983  → volatility1yr < 15
POST /api/this-month/generate-now         → 201 or 409 (existing)
GET  /api/this-month                    → NOTE for Car if applicable
GET  /api/library                       → count ≥ 42
```

---

*End of Definitive Architecture Reference v5.*

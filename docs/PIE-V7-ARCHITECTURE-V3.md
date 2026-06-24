# PIE V7 — Architecture Map v3

> Generated: **2026-05-22** (post Monte Carlo, conviction gates, library foundation rebuild, self-learning loop).  
> Source scan: `src/api/*`, `src/intelligence/*`, `src/lib/*`, `prisma/schema.prisma`.  
> Live data: `scripts/audit-v3-data.ts` against `artha_v7` DB.

---

## 1. INTELLIGENCE STACK — ALL 7 LAYERS

### Layer 0 — Data Truth (library prices, computed returns)

| | |
|---|---|
| **Status** | **COMPLETE** |
| **Files** | `src/lib/libraryMetrics.ts`, `src/lib/instrumentLibrary.ts`, `src/lib/fetchers.ts` (Yahoo), `prisma` `PriceHistory`, `InstrumentLibrary` |
| **Reads** | `InstrumentLibrary` tickers/ISINs; `PriceHistory` daily series; holdings for Czech NAV |
| **Writes** | `PriceHistory`, `InstrumentLibrary.lastPrice*`, `return1yr/3yr` + `return*Source`, `score`, `returnsComputedAt` |
| **API** | `GET /api/library`, `POST /api/intelligence/library/import-history` 🆕, `POST /api/library/refresh-scores`, `POST /api/library/reseed` |
| **UI** | `/library` (`library.js`) — return source badges, data-quality badge |
| **Gaps** | `return3yr` still **SEEDED** for all 31 instruments (needs ~3y history). Czech `CZ*` holdings not in library — Erste NAV not in `PriceHistory`. One instrument stale price: `LU1681043599` (192 price days, `SEEDED_STALE` return). |

**Scheduler:** `library-price-refresh` (Mon–Fri 18:00 Prague), `library-metrics-weekly` (Sun 02:00), `library-scores-monthly` (1st 02:00).

---

### Layer 1 — Fund Intelligence (Sharpe, drawdown, conviction inputs)

| | |
|---|---|
| **Status** | **COMPLETE** |
| **Files** | `src/intelligence/funds/fundIntelligence.ts`, `fundIntelligenceV2.ts` (composition, correlation), `src/lib/libraryMetrics.ts` (`computeFundMetrics`, `persistMetricsToCard`) |
| **Reads** | `PriceHistory`, Yahoo/known-fund profiles, holdings for portfolio correlation |
| **Writes** | `FundIntelligenceCard` (Sharpe, CAGR, vol 30/90/365d, drawdown, `dataQuality`, `correlationMap`) |
| **API** | `GET /api/intelligence/fund/:isin`, `GET /api/intelligence/funds`, `POST /api/intelligence/funds/refresh` |
| **UI** | `/portfolio` (fund cards, data-quality badge via `intelligenceUi.js`) |
| **Gaps** | Correlations for library ETFs are largely **COMPUTED** from price history; Czech funds still **ESTIMATED** where no card exists. `POST /api/intelligence/funds/refresh` not exposed in UI (cron only). |

---

### Layer 2 — Portfolio X-Ray (true net-worth view)

| | |
|---|---|
| **Status** | **COMPLETE** |
| **Files** | `src/lib/portfolioXRay.ts`, `src/lib/portfolio.ts`, `src/lib/calculations.ts` |
| **Reads** | Net-worth breakdown (Czech funds vs savings/pension vs India), active holdings, target equity % |
| **Writes** | None (derived at read time) |
| **API** | Embedded in `GET /api/overview` → `data.totalPortfolioXRay` |
| **UI** | `/` Overview (`overview.js`) — X-Ray banner + Czech-only vs full-net-worth allocation toggle |
| **Gaps** | X-Ray **not** shown on `/deployment` or `/this-month` (deployment uses its own context). |

---

### Layer 3 — Conviction Gates (negative Sharpe blocking)

| | |
|---|---|
| **Status** | **PARTIAL** — gate works in deployment; monthly plan can still surface blocked ISINs |
| **Files** | `src/intelligence/funds/fundConviction.ts`, `src/intelligence/deployment/wealthDeployment.ts`, `src/intelligence/deployment/autoDeployment.ts`, `src/lib/allocationPlanner.ts` (`enrichBuyAllocationsWithConviction`) |
| **Reads** | `InstrumentLibrary`, `FundIntelligenceCard`, active holdings, `PriceHistory` day count |
| **Writes** | Enriched BUY row fields (`convictionScore`, `sharpeRatio`, `riskFlags`) on plans only |
| **API** | Indirect via `GET /api/deployment/auto-recommend`, `GET /api/this-month`, plan generation |
| **UI** | `/deployment` (conviction in recommendation cards), `/this-month` (partial via plan rows), `/library` (Sharpe in table) |
| **Gaps** | **HIGH:** `resolveFundWithConviction()` falls back to the **original blocked ISIN** when no same-category alternative passes the gate — monthly plan can still recommend `IE00B14X4T88` (Sharpe −0.48) for Car Down Payment with only a warning string. Deployment path skips `canRecommend === false`. Monte Carlo uses separate `getGoalSimulationParams()` blocked-fund fallback (8%/15%). |

**Live gate (31 library instruments):** **13 blocked** (`canRecommend: false`), **18 approved**.

---

### Layer 4 — Monte Carlo (probability simulation)

| | |
|---|---|
| **Status** | **COMPLETE** |
| **Files** | `src/intelligence/simulation/monteCarlo.ts`, `monteCarloGoals.ts`, `src/intelligence/goals/goalsEngine.ts` (`getGoalSimulationParams`) |
| **Reads** | Goals, balances, allocation plan BUY ISINs, fund cards / library returns, monthly investable from planner |
| **Writes** | In-memory cache (`monteCarloGoals` 1h TTL); no DB persistence of sim results |
| **API** | `GET /api/goals/monte-carlo` 🆕, `GET /api/goals/:id/monte-carlo` 🆕 (`?refresh=1`) |
| **UI** | `/goals` (`goals.js`) — headline `probabilityOnTime`, P10/P50/P90 timeline, conservative 10% bar, return caution |
| **Gaps** | Long-term Wealth uses **24.1%** recent CAGR when card metrics are hot — caution UI shown; sim still optimistic. Goals without `targetDate` use contribution-based horizon (can show ~100% on-time). |

---

### Layer 5 — Stress Testing (historical scenarios)

| | |
|---|---|
| **Status** | **COMPLETE** (bundled with Monte Carlo API) |
| **Files** | `monteCarlo.ts` (`buildStressTest`, `computeStressTestDelay`) |
| **Reads** | Per-goal funded %, current value, monthly contribution, MC P50 months |
| **Writes** | None (computed in `GET /api/goals/monte-carlo` payload) |
| **API** | `stressTest` object inside monte-carlo response |
| **UI** | `/goals` stress section (per-goal delays; Emergency Fund **0 mo**) |
| **Gaps** | Not a standalone route; wealth-level stress only inside MC wealth projection block. |

---

### Layer 6 — Self-Learning (EWMA weights, outcome evaluation)

| | |
|---|---|
| **Status** | **COMPLETE** (evaluations pending 30-day maturity) |
| **Files** | `learningLoop.ts`, `strategyLearning.ts`, `libraryMetrics.ts` (`updateFundScoresFromOutcomes`) |
| **Reads** | `RecommendationOutcomeV7`, `PriceHistory`, `InstrumentLibrary`, `AppSettings.strategyWeights` |
| **Writes** | Outcome rows (`evaluatedAt`, scores), `LearningInsight`, `strategyWeights` JSON, `InstrumentLibrary.outcomeScore*` |
| **API** | `GET /api/intelligence/learning/accuracy` (extended) 🆕, `POST /api/intelligence/learning/simulate-evaluation` 🆕 (dry-run), `POST /api/intelligence/learning/evaluate` |
| **UI** | `/learning` — strategy table, fund track record, timeline; Settings → simulate button |
| **Gaps** | **0** outcomes evaluated yet; **65** tracked, first batch **2026-06-16**. Legacy `RecommendationOutcome` + daily `outcome-evaluation-daily` cron still run in parallel. `strategyId` on old rows mostly null. |

---

## 2. DATABASE SCHEMA — CHANGES SINCE V2

| Model / field | Migration | Notes |
|---------------|-----------|--------|
| `InstrumentLibrary.yearHigh`, `yearLow`, `yearHighDate`, `yearLowDate` | `20260522180000_library_year_high_low` | 52-week range from price history |
| `InstrumentLibrary.return1yrSource`, `return3yrSource`, `return1yrAsof`, `returnsComputedAt` | `20260520120000_library_return_sources` | COMPUTED vs SEEDED vs SEEDED_STALE |
| `InstrumentLibrary.lastPriceSource` | `20260522200000_library_last_price_source` | YAHOO / etc. |
| `InstrumentLibrary.scoreProvisional` | (with metrics pipeline) | True when Sharpe missing |
| `InstrumentLibrary.outcomeScore`, `outcomeCount`, `outcomeUpdatedAt` | `20260523010000_fund_outcome_scores` 🆕 | EWMA from V7 outcomes |
| `FundIntelligenceCard.volatility30d/90d/1yr`, `metricsComputedAt` | `20260522120000_fund_intelligence_v2` | Real vol from prices |
| `AppSettings.strategyWeights` (Json) | `20260523000000_strategy_weights` 🆕 | Wisdom weight map |
| `RecommendationOutcomeV7.strategyId`, `predictedReturn` | `20260523020000_outcome_predicted_strategy` 🆕 | Learning + scoring |
| `RecommendationOutcomeV7` (base) | `20260517190000_add_learning_loop` | V7 learning table |

---

## 3. API ROUTES — NEW SINCE V2 🆕

| Route | Method | Handler | UI consumer |
|-------|--------|---------|---------------|
| `/api/goals/monte-carlo` | GET | `goalsRoutes.ts` | `goals.js` ✅ |
| `/api/goals/:id/monte-carlo` | GET | `goalsRoutes.ts` | PARTIAL (parent match) |
| `/api/intelligence/learning/simulate-evaluation` | POST | `server.ts` | `settings.js` ✅ (dry-run) |
| `/api/intelligence/library/import-history` | POST | `server.ts` | `settings.js` ✅ |
| `/api/intelligence/learning/accuracy` | GET | `server.ts` | `learning.js` ✅ (extended payload) |
| `/api/deployment/auto-recommend` | GET | `deploymentRoutes.ts` | `deployment.js` ✅ (enhanced: conviction, money cards) |

**Total routes (scan):** **202** (audit script 2026-05-22). V2 reported **198** (+4 net).

---

## 4. SCHEDULER — CHANGES SINCE V2

| Job name | Schedule | Registered | Notes |
|----------|----------|------------|--------|
| `library-price-refresh` 🆕 | `0 18 * * 1-5` Prague | ✅ `scheduler.ts` | Yahoo/library prices |
| `library-metrics-weekly` 🆕 | `0 2 * * 0` | ✅ | Sharpe, vol, scores |
| `library-scores-monthly` | `0 2 1 * *` | ✅ | Reseed scores path |
| `learning-loop-monthly` | `0 3 1 * *` | ✅ | V7 `evaluatePastRecommendations` |
| `fund-intelligence-weekly` | `0 6 * * 0` | ✅ | Card rebuild |
| `nav-refresh-czech` | `0 17 * * 1-5` | ✅ | Erste holdings |
| `outcome-evaluation-daily` | `0 2 * * *` | ✅ | **Legacy** `RecommendationOutcome` table |

All names in `REGISTERED_CRON_JOB_NAMES` (`cronPlaceholders.ts`) match registrations in `scheduler.ts` — **no orphan placeholders**.

---

## 5. DATA QUALITY DASHBOARD (31 `InstrumentLibrary` rows)

| ISIN | Name | lastPrice | return1yrSource | Sharpe | dataQuality | priceHistoryDays |
|------|------|----------:|------------------|-------:|------------:|-----------------:|
| IE00B0M91N52 | iShares Diversified Commodity | 757.75 | COMPUTED | 0.93 | 30 | 506 |
| IE00B14X4S71 | iShares MSCI AC Far East ex-JP | 2366.50 | COMPUTED | 2.46 | 30 | 505 |
| IE00B14X4T88 | iShares EUR Govt Bond 7-10yr | 137.32 | COMPUTED | **−0.48** | 75 | 505 |
| IE00B1C1HY88 | Xtrackers EUR Corp Bond Hdg | 162.90 | COMPUTED | −0.44 | 30 | 505 |
| IE00B1C2PL88 | iShares EUR Corp Bond 1-5yr | 92.52 | COMPUTED | −0.33 | 30 | 505 |
| IE00B1FZS350 | iShares USD Treasury 7-10yr | 126.04 | COMPUTED | −0.41 | 30 | 505 |
| IE00B2Q88X52 | iShares Physical Gold ETC | 87.78 | COMPUTED | 1.28 | 75 | 507 |
| IE00B3F81409 | iShares EUR High Yield Corp | 91.35 | COMPUTED | −1.01 | 75 | 507 |
| IE00B3F81H35 | iShares EUR Corp Bond | 119.52 | COMPUTED | −1.26 | 100 | 507 |
| IE00B3RBWM25 | Vanguard FTSE Developed World | 105.17 | COMPUTED | 2.01 | 30 | 505 |
| IE00B3VVMM84 | Vanguard FTSE All-World | 135.36 | COMPUTED | 1.97 | 30 | 505 |
| IE00B3XXRP09 | Vanguard S&P 500 UCITS ETF | 122.23 | COMPUTED | 1.57 | 100 | 505 |
| IE00B44Z5B48 | iShares MSCI EM | 63.15 | COMPUTED | 1.92 | 30 | 507 |
| IE00B4L5Y983 | iShares Core MSCI World | 10566.00 | COMPUTED | 0.71 | 100 | 506 |
| IE00B4L5YC18 | iShares Core S&P 500 Acc | 804.08 | COMPUTED | 1.89 | 90 | 505 |
| IE00B4WXJJ64 | iShares Global Corp Bond Hdg | 105.96 | COMPUTED | −0.92 | 25 | 505 |
| IE00B4X0QJ59 | iShares Core MSCI Europe | 3363.67 | COMPUTED | 1.02 | 30 | 505 |
| IE00B52MJY50 | iShares Core S&P 500 | 804.48 | COMPUTED | 1.89 | 90 | 505 |
| IE00B52VJ196 | iShares MSCI Europe | 3363.67 | COMPUTED | 1.02 | 40 | 505 |
| IE00B53QG562 | iShares NASDAQ 100 | 1693.40 | COMPUTED | 1.88 | 30 | 500 |
| IE00B5BMR087 | iShares Physical Gold | 87.76 | COMPUTED | 1.28 | 75 | 507 |
| IE00B66F4759 | iShares Core MSCI Japan | 115.30 | COMPUTED | 1.82 | 30 | 507 |
| IE00B6TLBW47 | iShares MSCI World SRI | 37.11 | COMPUTED | −0.46 | 30 | 504 |
| IE00B8X9K012 | iShares Core MSCI World USD Hdg | 41.59 | COMPUTED | 1.49 | 30 | 505 |
| IE00BFY0GT14 | SPDR MSCI World Small Cap | 7.56 | COMPUTED | 0.78 | 30 | 506 |
| IE00BK5BQT80 | Vanguard FTSE All-World Acc | 161.20 | COMPUTED | 1.71 | 40 | 505 |
| IE00BKM4GZ66 | iShares Core MSCI EM IMI | 53.97 | COMPUTED | 1.88 | 100 | 507 |
| IE00BYWQWR46 | iShares Core Global Agg Bond | 4.38 | COMPUTED | −0.71 | 30 | 507 |
| IE00BZ163G84 | iShares MSCI World Small Cap | 7.56 | COMPUTED | 0.78 | 40 | 506 |
| LU0908500753 | Amundi S&P 500 ESG | 6807.50 | COMPUTED | 1.05 | 30 | 504 |
| LU1681043599 | Amundi MSCI World II | 16.26 | **SEEDED_STALE** | 1.30 | 10 | **192** |

**Summary:** **29/31** with `return1yrSource = COMPUTED` and ≥500 price days; **1** stale (`LU1681043599`); **return3yr** still seeded for all.

---

## 6. CONVICTION GATE STATUS (31 instruments)

| ISIN | Name | Sharpe | Conviction | canRecommend |
|------|------|-------:|-----------:|:------------:|
| IE00B14X4T88 | EUR Govt Bond 7-10yr | −0.48 | 0 | **NO** |
| IE00B1C1HY88 | EUR Corp Bond Hdg | −0.44 | 0 | **NO** |
| IE00B1C2PL88 | EUR Corp Bond 1-5yr | −0.33 | 0 | **NO** |
| IE00B1FZS350 | USD Treasury 7-10yr | −0.41 | 0 | **NO** |
| IE00B3F81409 | EUR High Yield Corp | −1.01 | 0 | **NO** |
| IE00B3F81H35 | EUR Corp Bond | −1.26 | 0 | **NO** |
| IE00B4WXJJ64 | Global Corp Bond Hdg | −0.92 | 0 | **NO** |
| IE00B6TLBW47 | MSCI World SRI | −0.46 | 0 | **NO** |
| IE00BYWQWR46 | Global Agg Bond | −0.71 | 0 | **NO** |
| IE00B0M91N52 | Diversified Commodity | 0.93 | 40 | NO |
| IE00B4L5Y983 | Core MSCI World | 0.71 | 50 | NO |
| IE00BFY0GT14 | World Small Cap | 0.78 | 30 | NO |
| IE00BZ163G84 | World Small Cap | 0.78 | 30 | NO |
| IE00B3XXRP09 | S&P 500 | 1.57 | 100 | YES |
| IE00B4L5YC18 / IE00B52MJY50 | S&P 500 variants | 1.89 | 100 | YES |
| *(others)* | Equity / EM / gold | >0.6 | 60–80 | YES |

**Blocked:** **13** funds (mostly EUR/USD bonds and weak sleeves). Deployment and auto-recommend respect `canRecommend`; **monthly plan generator does not fully block**.

---

## 7. MONTE CARLO STATUS (5 active goals)

| Goal | probabilityOnTime | p50Date | volatility / return source |
|------|------------------:|---------|------------------------------|
| Emergency Fund | 100% | 2026-06-22 | `DEFAULT_CASH` 4% / 4% |
| Car Down Payment | 80.6% | 2029-05-22 | `DEFAULT_CONSERVATIVE_BLOCKED_FUND` 8% / 15% (was bond 1.2%/5%) |
| Marriage Fund | 94.3% | 2034-01-22 | `DEFAULT_CONSERVATIVE` 8% / 15% |
| Property Down Payment | 90.2% | 2029-02-22 | `DEFAULT_CONSERVATIVE` 8% / 15% |
| Long-term Wealth | 100% | 2027-12-22 | `COMPUTED_FROM_IE00B3XXRP09` **24.1%** / 12% |

Wealth projection (in MC payload): **WEIGHTED_PORTFOLIO** from holdings categories (~6.8% / 8.9%), monthly investable **50,457 CZK**.

---

## 8. LEARNING LOOP STATUS

| Metric | Value |
|--------|------:|
| Outcomes tracked (`RecommendationOutcomeV7`) | **65** |
| Evaluated | **0** |
| Pending | **65** |
| First evaluation date (earliest created + 30d) | **2026-06-16** |
| Strategies with `timesTriggered > 0` | **0** (no `strategyId` on legacy rows) |
| Strategy weight changes | **None** (`strategyWeights: {}`) |
| Funds in accuracy report | **6** unique ISINs |
| Simulate dry-run (priced sample) | ~54–70% projected accuracy, 35 priced |

---

## 9. WIRING MAP — UPDATED V3

| Module | Reads | Writes | Exposes | Consumed by |
|--------|-------|--------|---------|-------------|
| **Library Metrics** | PriceHistory, InstrumentLibrary | InstrumentLibrary metrics/scores, FundIntelligenceCard | `/api/library`, cron | Planner, conviction, MC params, learning |
| **Fund Intelligence** | Holdings, Yahoo, knowledge base | FundIntelligenceCard | `/api/intelligence/fund/*` | Portfolio, deployment, planner enrichment |
| **Fund Conviction** | Library + card + holdings | Plan row metadata | Deployment, planner (partial) | autoDeployment, wealthDeployment, allocationPlanner |
| **Portfolio X-Ray** | Net worth, holdings | — | `/api/overview` | Overview UI, portfolio summary |
| **Monte Carlo Engine** | Goals, params, prices | RAM cache | `/api/goals/monte-carlo` | Goals UI |
| **Stress Test** | MC goal state | — | Inside monte-carlo JSON | Goals UI |
| **Wealth Deployment** | Goals, wisdom, conviction, X-Ray | DeploymentPlan | `/api/deployment/*` | Deployment UI |
| **Goals Engine** | Accounts, goals, library | LifeGoal projections | `/api/goals/*` | Goals, overview, planner |
| **Wisdom Engine** | Profile, macro, goals | — | `/api/wisdom/*` | This-month, goals, deployment context |
| **Strategy Learning** | V7 outcomes | AppSettings.strategyWeights | Learning accuracy API | Wisdom sort order |
| **Learning Loop** | V7 outcomes, prices | Outcomes, insights, outcomeScore | `/api/intelligence/learning/*` | Learning UI, trust layer |
| **Trust Layer** | Plan, macro, lessons | AllocationPlan + V7 outcomes | `/api/this-month` | This-month UI |

---

## Critical cross-cutting risk 🆕

**Monthly plan vs conviction:** The latest allocation plan can still list **IE00B14X4T88** (negative Sharpe) for bond-tagged goals because `resolveFundWithConviction()` returns the primary ISIN even when blocked if no alternative passes. Monte Carlo and deployment use safer fallbacks; **executing the monthly plan BUY row without reading conviction flags can deploy into a losing bond fund.**

---

*Re-run live sections:* `node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/audit-v3-data.ts`

# PIE V7 — Backend vs Frontend Wiring Audit v2

> Generated: **2026-05-20** (post Sprint 6). Base route table from `scripts/audit-wiring.ts --v2`.  
> Re-run: `node node_modules/tsx/dist/cli.mjs scripts/audit-wiring.ts --v2`

## Executive summary

| Metric | V1 (2026-05-21) | V2 (now) | Change |
|--------|----------------:|---------:|--------|
| Total API routes | 191 | **198** | +7 (deployment module + drift) |
| Routes with no UI | 37 | **39** | +2 |
| Routes PARTIAL | 55 | **56** | +1 |
| Intelligence modules (full stack) | 8 | **10** | +2 (Deployment + Learning page) |
| Wisdom strategies | 15 | **24** | +9 |
| AI hard failures (throws) | 2 | **0** | Fixed Sprint 5 (`aiRouterAsk`) |
| Demo references (grep lines) | 10 | **10** | Unchanged (mostly audit scripts) |
| System health checks | 20 named | **20** | Same spec (`HEALTH_CHECK_COUNT`) |
| Known open issues (tracked) | 10 | **7** | 3 fixed, 2 partial, 2 new |
| Sprint completion | 0/6 | **6/6** | Done |

| Metric (V2 detail) | Count |
|--------|------:|
| Routes with **no** UI consumption | 39 |
| Routes **PARTIAL** (parent path only) | 56 |
| Intelligence modules with partial route coverage | 2 |
| Scheduler jobs with no last-run UI | 25 |
| Settings fields with no UI control | 15 |
| AI call sites flagged without router fallback | 2 (legacy direct SDK paths in `askPie` — see §4) |
| Demo mode references (lines) | 10 |

Cron visibility: `GET /api/cron/recent` — YES in `settings.js`.

---

## SECTION 2: INTELLIGENCE MODULES vs UI

| Module | UI coverage (est.) | Primary pages | Gaps |
|--------|-------------------:|---------------|------|
| M1 Macro Pulse | ~70% | `/this-month`, `/accounts` (indirect) | No dedicated macro page; `POST /macro/pulse/refresh` not in UI |
| M2 Fund Intelligence | ~75% | `/portfolio`, planner trust | `POST /funds/refresh`, compare-by-ISIN pair route unused in UI |
| M3 Trust Layer | ~90% | `/this-month` | Breakdown only on This Month; not on `/deployment` |
| M4 Confidence | ~60% | `/learning`, `/intelligence` | No standalone confidence dashboard |
| M5 Situation | ~65% | `/this-month` alerts panel | `GET /situation`, profile POST, evaluate — no Settings UI |
| M6 Learning | ~80% | `/learning`, `/reports`, `/intelligence` | `POST /learning/evaluate` no button; legacy `RecommendationOutcome` UI thin |
| Goals Engine | ~85% | `/goals`, `/overview`, `/this-month` | 🆕 `GET /goals/insights` **not called** from `goals.js` (wisdom per-goal used instead) |
| Wisdom (24) | ~75% | `/this-month`, `/goals` | Full `GET /api/wisdom` list not on a dedicated page |
| Smart Insights | ~90% | All pages via `intelligenceUi.js` | In-memory cache; dismiss/acted persisted in `AppSettings` |
| 🆕 Deployment Engine | ~85% | `/deployment` | `GET /deployment/plans`, `GET /portfolio-diversification` not wired |

**Deployment engine (Sprint 6):** `/deployment` calls `context` + `auto-recommend` in parallel; money cards + 3 recommendation cards + India block + advanced form. Approve → `POST /deployment/execute/:planId`.

---

## SECTION 3: NEW GAPS SINCE V1

| Gap | Severity | Notes |
|-----|----------|-------|
| 🆕 `GET /api/deployment/plans` | Low | Plan history API exists; no list UI on `/deployment` |
| 🆕 `GET /api/deployment/portfolio-diversification` | Low | Used internally by `wealthDeployment.ts`; not exposed in WCC UI |
| 🆕 `GET /api/goals/insights` | Medium | Server aggregates goal insights; UI uses `/api/wisdom/goal/:id` only |
| 🆕 Overview inline sidebar missing Deploy Wealth (v1) | **Fixed** | Added `/deployment` link in `index.html` |
| 🆕 WCC spinner stuck (context blocked auto-recommend) | **Fixed** | `deployment.js` parallel fetch + syntax fix line 210 |
| `/learning` page | Done | Was missing in v1 route→page map |
| `finances.js` recurring income → profile sync | Partial | Banner + PATCH when recurring total differs |
| `cleanup-demo-names` | Done | Accounts banner + `POST /api/accounts/cleanup-demo-names` |

---

## SECTION 4: KNOWN ISSUES — UPDATED

| Issue | V1 | V2 status |
|-------|-----|-----------|
| Dual outcome tables (`RecommendationOutcome` vs V7) | Open | ⚠️ **Partial** — both still written; Learning UI reads V7 deduped endpoint |
| Legacy `Settings` + `AppSettings` merge | Open | ⚠️ **Partial** — `getMergedSettings()` at read; dual write paths remain |
| Insight cache in-memory | Open | ⚠️ **Partial** — TTL cache in `smartInsights.ts`; dismiss/acted in DB |
| `topInsights` doesn't filter dismissed | Open | ✅ **Fixed** — lines 735, 749 filter `!dismissed` before slice |
| Goal `currentAmountCzk` DB stays 0 | Open | ✅ **Fixed** — API returns `computeGoalCurrentAmount()`; DB updated on `refresh` |
| Trust layer hardcoded income | Open | ✅ **Fixed** — uses `UserProfile.monthlyNetIncomeCzk` |
| Boot comment says V6 | Open | ✅ **Fixed** — logs say `PIE (Personal Investment Engine)` |
| Shell health polling too frequent | New | ✅ **Improved** — Overview skips duplicate `/api/health`; other pages one fetch |
| Finances income not synced to profile | New | ⚠️ **Partial** — sync banner + PATCH; user must confirm |
| Account named "NRE (demo)" | Open | ⚠️ **Partial** — migration + cleanup API + banner; manual click to rename |

**AI fallback (Sprint 5):** `aiRouterAsk` never throws; returns `{ isAiFallback: true, text }`. Call sites using router: `smartInsights`, `goalsEngine`, `learningLoop`, `fundIntelligence`, `trustLayer`, `aiBrief`, reports. **`askPie`** still has direct Anthropic/OpenAI paths with template fallback when keys missing — audit flags 2 legacy paths without `isAiFallback` flag.

---

## SECTION 5: DEPLOYMENT READINESS (VPS)

| Check | Status | Notes |
|-------|--------|-------|
| All migrations applied | ⚠️ | Run `npm run db:deploy` on VPS; includes `LifeGoal`, `DeploymentPlanRecord`, `FundIntelligenceCard` extensions |
| Environment variables documented | ✅ | See `PIE-V7-ARCHITECTURE-V2.md` §1 |
| AI fallbacks confirmed | ✅ | Router + trust-layer try/catch; plan saves without enrichment on failure |
| Memory usage acceptable | ⚠️ | Dev script `--max-old-space-size=512`; monitor `/api/debug/memory` (dev only) |
| No console errors | ⚠️ | WCC had SyntaxError — **fixed**; verify in browser after deploy |
| System health checks | ⚠️ | 20 checks; score depends on live NAV/FX/RBI freshness |
| Hardcoded values remaining | ⚠️ | ECB/FRED fallbacks, FX fallback in planner; not user-specific |
| Dashboard auth | ✅ | Optional `AppSettings.dashboardAuthEnabled` |
| HTTPS / reverse proxy | ⚠️ | `trust proxy = 1` set; configure Caddy/NGINX on VPS |

---

## SECTION 1: API ROUTES vs UI CONSUMPTION

| Route | Method | Route File | Called in UI? | Which JS file |
|-------|--------|------------|---------------|---------------|
| /api/accounts | GET | server.ts | YES | accounts.js, india.js |
| /api/accounts | POST | server.ts | YES | accounts.js, india.js |
| /api/accounts/:id | DELETE | server.ts | PARTIAL | accounts.js, india.js |
| /api/accounts/:id | PUT | server.ts | PARTIAL | accounts.js, india.js |
| /api/accounts/:id/balance | PATCH | server.ts | PARTIAL | accounts.js, india.js |
| /api/accounts/:id/interest-tiers | PATCH | capitalEfficiencyRoutes.ts | PARTIAL | accounts.js, india.js |
| /api/accounts/:id/role | PATCH | capitalEfficiencyRoutes.ts | PARTIAL | accounts.js, india.js |
| /api/accounts/cleanup-demo-names | POST | server.ts | YES | accounts.js, india.js |
| /api/advisor-journal | GET | cfoRoutes.ts | NO | — |
| /api/advisor-journal | POST | cfoRoutes.ts | NO | — |
| /api/ai/recent-errors | GET | cfoRoutes.ts | NO | — |
| /api/alerts | GET | server.ts | YES | alerts.js |
| /api/alerts/:id/dismiss | POST | cfoRoutes.ts | PARTIAL | alerts.js |
| /api/alerts/evaluate | POST | cfoRoutes.ts | YES | alerts.js |
| /api/app-settings | GET | appSettingsRoutes.ts | YES | settings.js, theme.js |
| /api/app-settings | POST | appSettingsRoutes.ts | YES | settings.js, theme.js |
| /api/app-settings/theme | GET | appSettingsRoutes.ts | YES | settings.js, theme.js |
| /api/auth/bootstrap | POST | dashboardAuthRoutes.ts | YES | login.js |
| /api/auth/forgot-password | POST | dashboardAuthRoutes.ts | YES | forgot-password.js |
| /api/auth/login | POST | dashboardAuthRoutes.ts | YES | login.js |
| /api/auth/logout | POST | dashboardAuthRoutes.ts | YES | shell.js |
| /api/auth/me | GET | dashboardAuthRoutes.ts | YES | login.js, shell.js |
| /api/auth/reset-password | POST | dashboardAuthRoutes.ts | YES | reset-password.js |
| /api/backtest/compare | GET | cfoRoutes.ts | NO | — |
| /api/backtest/run | POST | cfoRoutes.ts | YES | backtest.js |
| /api/backtest/runs | GET | cfoRoutes.ts | YES | backtest.js |
| /api/capital-efficiency | GET | capitalEfficiencyRoutes.ts | YES | settings.js |
| /api/cashflows | GET | server.ts | YES | portfolio.js |
| /api/cashflows | POST | server.ts | YES | portfolio.js |
| /api/cashflows/:id | DELETE | server.ts | PARTIAL | portfolio.js |
| /api/cashflows/:id | PATCH | server.ts | PARTIAL | portfolio.js |
| /api/cron/recent | GET | cfoRoutes.ts | YES | settings.js |
| /api/currency/rates | GET | server.ts | YES | accounts.js, overview.js |
| /api/currency/refresh | POST | server.ts | NO | — |
| /api/debug/memory | GET | server.ts | NO | — |
| /api/deployment/auto-recommend | GET | deploymentRoutes.ts | YES | deployment.js |
| /api/deployment/context | GET | deploymentRoutes.ts | YES | deployment.js |
| /api/deployment/execute/:planId | POST | deploymentRoutes.ts | PARTIAL | deployment.js |
| /api/deployment/plan | POST | deploymentRoutes.ts | YES | deployment.js |
| /api/deployment/plans | GET | deploymentRoutes.ts | NO | — |
| /api/deployment/portfolio-diversification | GET | deploymentRoutes.ts | NO | — |
| /api/events | GET | cfoRoutes.ts | YES | finances.js |
| /api/events | POST | cfoRoutes.ts | YES | finances.js |
| /api/events/:id | DELETE | cfoRoutes.ts | PARTIAL | finances.js |
| /api/events/:id | PATCH | cfoRoutes.ts | PARTIAL | finances.js |
| /api/events/:id | PUT | cfoRoutes.ts | PARTIAL | finances.js |
| /api/expenses | GET | cfoRoutes.ts | YES | finances.js |
| /api/expenses | POST | cfoRoutes.ts | YES | finances.js |
| /api/expenses/:id | DELETE | cfoRoutes.ts | PARTIAL | finances.js |
| /api/expenses/:id | PATCH | cfoRoutes.ts | PARTIAL | finances.js |
| /api/expenses/:id | PUT | cfoRoutes.ts | PARTIAL | finances.js |
| /api/goals | GET | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/goals | POST | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/:id | DELETE | goalsRoutes.ts | PARTIAL | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/:id | PATCH | goalsRoutes.ts | PARTIAL | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/:id | PUT | goalsRoutes.ts | PARTIAL | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/:id/projection | GET | goalsRoutes.ts | PARTIAL | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/allocation | GET | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/insights | GET | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/refresh | POST | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/scenarios | GET | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/goals/wealth-snapshot | GET | goalsRoutes.ts | YES | finances.js, goals.js, overview.js, this-month.js |
| /api/health | GET | cfoRoutes.ts | YES | overview.js, settings.js, shell.js |
| /api/historical/import-all | POST | cfoRoutes.ts | NO | — |
| /api/historical/import/:isin | POST | cfoRoutes.ts | NO | — |
| /api/historical/stats/:isin | GET | cfoRoutes.ts | NO | — |
| /api/holdings | GET | server.ts | YES | portfolio.js, settings.js |
| /api/holdings | POST | server.ts | YES | portfolio.js, settings.js |
| /api/holdings/:id | DELETE | server.ts | PARTIAL | portfolio.js, settings.js |
| /api/holdings/:id | PUT | server.ts | PARTIAL | portfolio.js, settings.js |
| /api/holdings/refresh-nav | POST | cfoRoutes.ts | YES | portfolio.js, settings.js |
| /api/import/excel | POST | excelImportRoutes.ts | NO | — |
| /api/income | GET | cfoRoutes.ts | YES | finances.js |
| /api/income | POST | cfoRoutes.ts | YES | finances.js |
| /api/income/:id | DELETE | cfoRoutes.ts | PARTIAL | finances.js |
| /api/income/:id | PATCH | cfoRoutes.ts | PARTIAL | finances.js |
| /api/income/:id | PUT | cfoRoutes.ts | PARTIAL | finances.js |
| /api/india/amfi/ingest | POST | cfoRoutes.ts | NO | — |
| /api/india/amfi/status | GET | cfoRoutes.ts | NO | — |
| /api/india/analysis | GET | server.ts | YES | india.js |
| /api/india/fd | GET | cfoRoutes.ts | YES | india.js |
| /api/india/fd | POST | cfoRoutes.ts | YES | india.js |
| /api/india/fd-rate/:id | PATCH | cfoRoutes.ts | NO | — |
| /api/india/fd/:id | DELETE | cfoRoutes.ts | PARTIAL | india.js |
| /api/india/fd/:id | PATCH | cfoRoutes.ts | PARTIAL | india.js |
| /api/india/mf | GET | cfoRoutes.ts | YES | india.js |
| /api/india/mf | POST | cfoRoutes.ts | YES | india.js |
| /api/india/mf/:id | DELETE | cfoRoutes.ts | PARTIAL | india.js |
| /api/india/mf/:id | PATCH | cfoRoutes.ts | PARTIAL | india.js |
| /api/india/nre-fd-rate/:id | PATCH | cfoRoutes.ts | NO | — |
| /api/india/nre-rates/refresh | POST | cfoRoutes.ts | NO | — |
| /api/india/rates | GET | server.ts | YES | india.js |
| /api/india/rates/refresh | POST | cfoRoutes.ts | YES | india.js |
| /api/india/refresh-nav | POST | cfoRoutes.ts | YES | india.js |
| /api/ingestion/cas | POST | emailIngestionRoutes.ts | NO | — |
| /api/ingestion/previews | GET | emailIngestionRoutes.ts | NO | — |
| /api/ingestion/previews/:id/approve | POST | emailIngestionRoutes.ts | NO | — |
| /api/ingestion/previews/:id/reject | POST | emailIngestionRoutes.ts | NO | — |
| /api/ingestion/previews/count | GET | emailIngestionRoutes.ts | NO | — |
| /api/ingestion/run | POST | emailIngestionRoutes.ts | YES | settings.js |
| /api/ingestion/test-connection | POST | emailIngestionRoutes.ts | YES | settings.js |
| /api/insights | GET | insightsRoutes.ts | YES | intelligenceUi.js, smartInsightsPage.js |
| /api/insights/:id/acted | POST | insightsRoutes.ts | PARTIAL | intelligenceUi.js, smartInsightsPage.js |
| /api/insights/:id/dismiss | POST | insightsRoutes.ts | PARTIAL | intelligenceUi.js, smartInsightsPage.js |
| /api/insights/refresh | POST | insightsRoutes.ts | YES | intelligenceUi.js, smartInsightsPage.js |
| /api/integrations | GET | integrationsRoutes.ts | YES | settings.js |
| /api/integrations/:key | DELETE | integrationsRoutes.ts | PARTIAL | settings.js |
| /api/integrations/:key | GET | integrationsRoutes.ts | PARTIAL | settings.js |
| /api/integrations/:key | POST | integrationsRoutes.ts | PARTIAL | settings.js |
| /api/integrations/:key/set-default | POST | integrationsRoutes.ts | PARTIAL | settings.js |
| /api/integrations/:key/status | GET | integrationsRoutes.ts | PARTIAL | settings.js |
| /api/integrations/:key/test | POST | integrationsRoutes.ts | PARTIAL | settings.js |
| /api/intelligence/ask | POST | server.ts | YES | intelligence.js |
| /api/intelligence/confidence | GET | server.ts | YES | learning.js |
| /api/intelligence/feedback | POST | server.ts | NO | — |
| /api/intelligence/fund/:isin | GET | server.ts | PARTIAL | portfolio.js, settings.js |
| /api/intelligence/fund/:isin/compare/:isin2 | GET | server.ts | PARTIAL | portfolio.js, settings.js |
| /api/intelligence/funds | GET | server.ts | YES | portfolio.js, settings.js |
| /api/intelligence/funds/refresh | POST | server.ts | YES | portfolio.js, settings.js |
| /api/intelligence/history | GET | server.ts | YES | intelligence.js |
| /api/intelligence/learning/accuracy | GET | server.ts | YES | learning.js, this-month.js |
| /api/intelligence/learning/evaluate | POST | server.ts | NO | — |
| /api/intelligence/learning/insights | GET | server.ts | YES | learning.js |
| /api/intelligence/learning/outcomes | GET | server.ts | YES | learning.js |
| /api/intelligence/situation | GET | server.ts | YES | settings.js, this-month.js |
| /api/intelligence/situation/alerts | GET | server.ts | YES | this-month.js |
| /api/intelligence/situation/alerts/:id/dismiss | POST | server.ts | PARTIAL | this-month.js |
| /api/intelligence/situation/evaluate | POST | server.ts | YES | settings.js |
| /api/intelligence/situation/profile | POST | server.ts | NO | — |
| /api/lessons/by-isin/:isin | GET | cfoRoutes.ts | PARTIAL | backtest.js |
| /api/lessons/recent | GET | cfoRoutes.ts | NO | — |
| /api/library | GET | server.ts | YES | library.js |
| /api/library/compare/:holdingId | GET | server.ts | PARTIAL | library.js |
| /api/library/refresh-scores | POST | cfoRoutes.ts | YES | library.js |
| /api/library/reseed | POST | server.ts | YES | library.js |
| /api/macro/pulse | GET | server.ts | YES | accounts.js, settings.js, this-month.js |
| /api/macro/pulse/history | GET | server.ts | YES | accounts.js, settings.js, this-month.js |
| /api/macro/pulse/refresh | POST | server.ts | YES | accounts.js, settings.js, this-month.js |
| /api/nav/refresh | POST | server.ts | YES | portfolio.js |
| /api/oauth/google/mail/callback | GET | googleMailOAuthRoutes.ts | NO | — |
| /api/oauth/google/mail/meta | GET | googleMailOAuthRoutes.ts | YES | settings.js |
| /api/oauth/google/mail/start | GET | googleMailOAuthRoutes.ts | NO | — |
| /api/onboarding/complete | POST | cfoRoutes.ts | NO | — |
| /api/outcomes/evaluate | POST | cfoRoutes.ts | NO | — |
| /api/outcomes/prior-month-summary | GET | cfoRoutes.ts | YES | this-month.js |
| /api/outcomes/recent | GET | cfoRoutes.ts | NO | — |
| /api/outcomes/summary | GET | cfoRoutes.ts | YES | intelligence.js, reports.js |
| /api/overview | GET | server.ts | YES | india.js, overview.js, portfolio.js, settings.js, tax-calendar.js, this-month.js |
| /api/patterns | GET | cfoRoutes.ts | YES | patterns.js |
| /api/patterns/:id | GET | cfoRoutes.ts | YES | patterns.js |
| /api/patterns/search | GET | cfoRoutes.ts | YES | patterns.js |
| /api/profile | GET | cfoRoutes.ts | YES | finances.js, onboarding.js, settings.js |
| /api/profile | PATCH | cfoRoutes.ts | YES | finances.js, onboarding.js, settings.js |
| /api/profile | PUT | cfoRoutes.ts | YES | finances.js, onboarding.js, settings.js |
| /api/profile/onboarding-complete | POST | cfoRoutes.ts | YES | finances.js, onboarding.js, settings.js |
| /api/profile/status | GET | cfoRoutes.ts | YES | finances.js, settings.js |
| /api/refresh | POST | server.ts | NO | — |
| /api/reports | GET | cfoRoutes.ts | YES | reports.js |
| /api/reports/:id | GET | cfoRoutes.ts | PARTIAL | reports.js |
| /api/reports/:id/html | GET | cfoRoutes.ts | PARTIAL | reports.js |
| /api/reports/generate | POST | cfoRoutes.ts | YES | reports.js |
| /api/scheduler/run-now | POST | server.ts | NO | — |
| /api/settings | GET | server.ts | YES | settings.js |
| /api/settings | POST | server.ts | YES | settings.js |
| /api/settings/backup/export | GET | server.ts | YES | settings.js |
| /api/settings/backup/import | POST | server.ts | YES | settings.js |
| /api/settings/portfolio-fresh-start | POST | server.ts | YES | settings.js |
| /api/settings/test-email | POST | server.ts | YES | settings.js |
| /api/setup-status | GET | cfoRoutes.ts | NO | — |
| /api/sip-executions | GET | cfoRoutes.ts | NO | — |
| /api/sip-executions | POST | cfoRoutes.ts | NO | — |
| /api/snapshots | GET | server.ts | NO | — |
| /api/snapshots/trigger | POST | server.ts | NO | — |
| /api/strategies | GET | strategyRoutes.ts | YES | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/:holdingId | GET | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/:holdingId/evaluate | GET | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/:holdingId/signals | GET | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/:strategyId | PATCH | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/:strategyId/approve | PATCH | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/:strategyId/reject | PATCH | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/evaluate-all | POST | strategyRoutes.ts | YES | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/propose-all | POST | strategyRoutes.ts | YES | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/propose/:holdingId | POST | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/strategies/signals/:signalId/acknowledge | PATCH | strategyRoutes.ts | PARTIAL | overview.js, portfolio.js, settings.js, this-month.js |
| /api/system/status | GET | server.ts | NO | — |
| /api/this-month | GET | cfoRoutes.ts | YES | learning.js, overview.js, this-month.js |
| /api/this-month/adherence | GET | cfoRoutes.ts | YES | learning.js, overview.js, this-month.js |
| /api/this-month/feedback | POST | cfoRoutes.ts | YES | learning.js, overview.js, this-month.js |
| /api/this-month/generate-now | POST | cfoRoutes.ts | YES | learning.js, overview.js, this-month.js |
| /api/this-month/history | GET | cfoRoutes.ts | YES | learning.js, overview.js, this-month.js |
| /api/this-month/plan/:id | DELETE | cfoRoutes.ts | PARTIAL | learning.js, overview.js, this-month.js |
| /api/this-month/plan/:planId/mark-all-done | POST | cfoRoutes.ts | PARTIAL | learning.js, overview.js, this-month.js |
| /api/this-month/plan/:planId/row/:rowIndex | PATCH | cfoRoutes.ts | PARTIAL | learning.js, overview.js, this-month.js |
| /api/this-month/trust-breakdown | GET | cfoRoutes.ts | YES | learning.js, overview.js, this-month.js |
| /api/wisdom | GET | wisdomRoutes.ts | YES | goals.js, this-month.js |
| /api/wisdom/goal/:goalId | GET | wisdomRoutes.ts | PARTIAL | goals.js |
| /api/wisdom/summary | GET | wisdomRoutes.ts | YES | this-month.js |
| /reports/view/:id | GET | cfoRoutes.ts | PARTIAL | reports.js |

---

## SECTION 2: INTELLIGENCE MODULES vs UI

| Module | API Route | Dashboard Page | What's shown | What's missing |
|--------|-----------|----------------|--------------|----------------|
| M1 Macro Pulse | /api/macro/pulse | this-month.html | Macro summary text on This Month | No dedicated macro page; no /macro/pulse/history chart; no manual refresh button |
| M2 Fund Intelligence | /api/intelligence/fund/:isin | portfolio.html | Fund badges via GET /api/intelligence/funds | No full card drawer; no compare UI; no /funds/refresh button |
| M3 Trust Layer | (via /api/this-month) | this-month.html | Row rationale, trust score, confidenceReason in plan | GET /api/this-month/trust-breakdown not wired in JS |
| M4 Confidence | /api/intelligence/confidence | — | Health grade on overview (from /api/overview) | Dedicated confidence report API not called from dashboard |
| M5 Situation | /api/intelligence/situation/alerts | this-month.html | Situation alerts strip + dismiss | No situation profile editor; no /situation/evaluate button; GET /api/intelligence/situation unused |
| M6 Learning | /api/intelligence/learning/accuracy | this-month.html, intelligence.html | Accuracy snippet on This Month; intelligence.js references outcomes | No /learning/evaluate or /learning/insights UI; outcomes list partial via reports |
| Goals Engine | /api/goals | goals.html, overview.html, this-month.html | CRUD, scenarios, allocation banners | /api/goals/wealth-snapshot, /goals/insights, /goals/refresh not in UI |
| Wisdom Library | /api/wisdom/summary | this-month.html, goals.html | Wisdom strip; per-goal wisdom panel | GET /api/wisdom (full list) not used |
| Smart Insights | /api/insights | intelligence.html | Insights list, dismiss/acted, refresh | Not embedded on overview; narrative only on intelligence page |

**Route coverage detail:**

- **M1 Macro Pulse:** /api/macro/pulse: YES; /api/macro/pulse/history: YES; /api/macro/pulse/refresh: YES
- **M2 Fund Intelligence:** /api/intelligence/fund/:isin: PARTIAL; /api/intelligence/fund/:isin/compare/:isin2: PARTIAL; /api/intelligence/funds: YES; /api/intelligence/funds/refresh: YES
- **M3 Trust Layer:** /api/this-month/trust-breakdown: YES; /api/this-month: YES
- **M4 Confidence:** /api/intelligence/confidence: YES
- **M5 Situation:** /api/intelligence/situation: YES; /api/intelligence/situation/alerts: YES; /api/intelligence/situation/profile: NO; /api/intelligence/situation/evaluate: YES
- **M6 Learning:** /api/intelligence/learning/accuracy: YES; /api/intelligence/learning/outcomes: YES; /api/intelligence/learning/insights: YES; /api/intelligence/learning/evaluate: NO
- **Goals Engine:** /api/goals: YES; /api/goals/wealth-snapshot: YES; /api/goals/scenarios: YES; /api/goals/allocation: YES; /api/goals/insights: YES; /api/goals/refresh: YES
- **Wisdom Library:** /api/wisdom: YES; /api/wisdom/summary: YES; /api/wisdom/goal/:goalId: PARTIAL
- **Smart Insights:** /api/insights: YES; /api/insights/refresh: YES

---

## SECTION 3: SCHEDULER JOBS vs UI VISIBILITY

| Job | Schedule | Last run visible? | Manual trigger? | Settings control? |
|-----|----------|-------------------|-----------------|-------------------|
| goals-projections-monthly | 0 7 2 * * | NO | POST /api/goals/refresh (not in UI) | — |
| learning-loop-monthly | 0 3 1 * * | NO | POST /api/intelligence/learning/evaluate (no UI) | — |
| situation-awareness-daily | 0 8 * * * | NO | POST /api/intelligence/situation/evaluate (no UI); alerts on /alerts evaluate | Situation profile fields — no UI |
| macro-pulse-daily | 0 7 * * 1-5 | NO | POST /api/macro/pulse/refresh (no UI) | — |
| fund-intelligence-weekly | 0 6 * * 0 | NO | POST /api/intelligence/funds/refresh (no UI) | — |
| fx-refresh-weekday | 30 16 * * 1-5 | NO | POST /api/currency/refresh (no UI) | — |
| morning-job-weekday | 0 6 * * 1-5 | NO | POST /api/scheduler/run-now (no UI) | — |
| daily-snapshot | 0 23 * * * | NO | POST /api/snapshots/trigger (no UI) | — |
| evaluate-strategies | 30 7 * * * | NO | POST /api/strategies/evaluate-all (portfolio UI) | — |
| monitor-profit-caps | 0 */6 * * * | NO | — | — |
| monthly-letter | 0 6 1 * * | NO | — | monthlyLetterEnabled (settings) |
| weekly-backup | 0 2 * * 0 | NO | GET /api/settings/backup/export (settings) | — |
| eom-journal | 0 9 1 * * | NO | — | — |
| salary-auto-plan | 0 6 * * * | NO | POST /api/this-month/generate-now | salaryDayOfMonth (finances) |
| daily-digest | 0 8 * * * | NO | — | telegramChatId, alertEmail (settings/integrations) |
| amfi-navall-ingest | 30 14 * * * (Asia/Kolkata) | NO | POST /api/india/amfi/ingest (no UI) | — |
| nav-refresh-czech | 0 17 * * 1-5 | NO | POST /api/nav/refresh (portfolio) | — |
| library-scores-monthly | 0 2 1 * * | NO | POST /api/library/refresh-scores (no UI) | — |
| outcome-evaluation-daily | 0 2 * * * | NO | POST /api/outcomes/evaluate (no UI) | — |
| email-ingestion | 0 9-21 * * * | NO | POST /api/ingestion/run (settings) | autoIngestEmails, IMAP (settings) |
| historical-nav-refresh-quarterly | 0 3 1 1,4,7,10 * | NO | POST /api/historical/import-all (no UI) | — |
| monthly-report-smart | 20 6 1 * * | NO | POST /api/reports/generate | — |
| quarterly-report-smart | 30 6 1 1,4,7,10 * | NO | POST /api/reports/generate | — |
| tax-year-report-smart | 0 7 1 4 * | NO | POST /api/reports/generate | — |
| prune-old-rows | 0 3 * * 0 | NO | — | cronExecutionRetentionDays etc. (no UI) |

---

## SECTION 4: SETTINGS GAPS

| Setting | Model | Has UI control? | Notes |
|---------|-------|-----------------|-------|
| accentColor | AppSettings | YES | optional field |
| actedInsightIds | AppSettings | YES | optional field |
| aiDebugLogging | AppSettings | YES | optional field |
| alertLogDismissedRetentionDays | AppSettings | NO | optional field |
| alertsEnabled | AppSettings | YES | optional field |
| autoIngestEmails | AppSettings | YES | optional field |
| confidenceEnabled | AppSettings | YES | optional field |
| cronExecutionRetentionDays | AppSettings | NO | optional field |
| customCategories | AppSettings | YES | optional field |
| dashboardAuthEnabled | AppSettings | YES | optional field |
| dashboardBootstrapKeyHash | AppSettings | NO | optional field |
| dashboardPasswordHash | AppSettings | NO | optional field |
| dashboardPasswordResetExpires | AppSettings | NO | optional field |
| dashboardPasswordResetTokenSha256 | AppSettings | NO | optional field |
| defaultAiProviderKey | AppSettings | YES | optional field |
| dismissedInsightIds | AppSettings | YES | optional field |
| displayCurrency | AppSettings | YES | optional field |
| emailPreviewRetentionDays | AppSettings | NO | optional field |
| minSellThresholdCzk | AppSettings | YES | optional field |
| monthlyLetterEnabled | AppSettings | YES | optional field |
| onboardingComplete | AppSettings | NO | optional field |
| riskProfile | AppSettings | YES | optional field |
| salaryAutoPlanEnabled | AppSettings | YES | optional field |
| systemHealthRetentionDays | AppSettings | NO | optional field |
| targetBondsPct | AppSettings | YES | optional field |
| targetCashPct | AppSettings | YES | optional field |
| targetDate | AppSettings | YES | optional field |
| targetEquityPct | AppSettings | YES | optional field |
| targetWealthCzk | AppSettings | YES | optional field |
| taxFreeWindowAllowsBuy | AppSettings | YES | optional field |
| telegramDigestHour | AppSettings | YES | optional field |
| telegramDigestMinute | AppSettings | YES | optional field |
| telegramPlanNotify | AppSettings | YES | optional field |
| themeMode | AppSettings | YES | optional field |
| timezone | AppSettings | YES | optional field |
| aiProvider | Settings (legacy) | YES | Stored in legacy Settings; merged at read with AppSettings |
| alertEmail | Settings (legacy) | YES | Stored in legacy Settings; merged at read with AppSettings |
| imapHost | Settings (legacy) | YES | Stored in legacy Settings; merged at read with AppSettings |
| imapPassword | Settings (legacy) | YES | Stored in legacy Settings; merged at read with AppSettings |
| imapUser | Settings (legacy) | YES | Stored in legacy Settings; merged at read with AppSettings |
| openaiApiKey | Settings (legacy) | NO | Stored in legacy Settings; merged at read with AppSettings |
| smtpHost | Settings (legacy) | NO | Stored in legacy Settings; merged at read with AppSettings |
| smtpPass | Settings (legacy) | NO | Stored in legacy Settings; merged at read with AppSettings |
| smtpPort | Settings (legacy) | NO | Stored in legacy Settings; merged at read with AppSettings |
| smtpUser | Settings (legacy) | NO | Stored in legacy Settings; merged at read with AppSettings |
| telegramBotToken | Settings (legacy) | NO | Stored in legacy Settings; merged at read with AppSettings |
| telegramChatId | Settings (legacy) | YES | Stored in legacy Settings; merged at read with AppSettings |
| dateOfBirth | UserProfile | YES |  |
| emergencyFundTarget | UserProfile | YES |  |
| fullName | UserProfile | YES |  |
| homeCurrency | UserProfile | YES | optional field |
| monthlyNetIncomeCzk | UserProfile | YES |  |
| notes | UserProfile | YES | optional field |
| retirementAge | UserProfile | YES | optional field |
| retirementMonthlyExpense | UserProfile | YES |  |
| riskProfile | UserProfile | YES | optional field |
| salaryDayOfMonth | UserProfile | YES | optional field |
| sipDayOfMonth | UserProfile | YES | optional field |
| taxResidency | UserProfile | YES | optional field |

| telegramDigestTime | — | MISSING FIELD | No Prisma field; digest hard-coded 08:00 in scheduler |

---

## SECTION 5: DEMO MODE USAGE

Files and lines referencing demo mode (review before removal if deprecating demo):

| File | Line | Snippet |
|------|------|--------|
| scripts/audit-wiring.ts | 226 | demoModeEnabled: ['d_enabled', 'demoMode'], |
| scripts/audit-wiring.ts | 227 | demoPersona: ['d_persona', 'demoPersona'], |
| scripts/audit-wiring.ts | 486 | /demoModeEnabled/g, |
| scripts/audit-wiring.ts | 487 | /demoPersona/g, |
| scripts/audit-wiring.ts | 488 | /DATABASE_URL_DEMO/g, |
| scripts/audit-wiring.ts | 489 | /wipeAndSeedDemoDb/g, |
| scripts/audit-wiring.ts | 490 | /getDemoPortfolio\|getDemoFinances\|demoSeed\|demoData/g, |
| scripts/audit-wiring.ts | 491 | /isDemoMode\|demoState\(/g, |
| scripts/audit-wiring.ts | 492 | /\/demo\b/g |
| scripts/audit-wiring.ts | 526 | if (/demo\|DATABASE_URL_DEMO/i.test(line)) { |

---

## SECTION 6: AI DEPENDENCY MAP

| Location | AI call purpose | Has fallback? | Breaks without AI? | Notes |
|----------|----------------|---------------|---------------------|-------|
| trustLayer.ts | Enrich BUY rows + plan rationale | YES | NO | Plan saves; trustScore 0 + generic text on failure |
| smartInsights.ts | Monthly narrative | YES | NO | Uses template fallback when AI fails or no insights |
| goalsEngine.ts | generateGoalInsights | YES | NO | Returns 3 static strings on catch |
| fundIntelligence.ts | aiSummary on fund card | YES | NO | Card saves without aiSummary if AI fails |
| learningLoop.ts | Lesson synthesis in monthly eval | YES | NO | Evaluation continues; lessons may be shorter |
| aiIntelligence.ts / server.ts | /api/intelligence/ask | YES | YES | Returns error message in memory when no keys; feature is ask-only |
| reports/aiBrief.ts | Smart report narrative | NO | YES | Report generation may fail or omit AI section |
| ai/router.ts | Central router | NO | YES | Throws if no provider key — callers must catch |

---

## Appendix: Dashboard script → page map

| Script | Page |
|--------|------|
| accounts.js | accounts.html |
| alerts.js | alerts.html |
| backtest.js | backtest.html |
| deployment.js | deployment.html |
| fetchJson.js | (helper) |
| finances.js | finances.html |
| forgot-password.js | forgot-password.html |
| goals.js | goals.html |
| india.js | india.html |
| intelligence.js | intelligence.html |
| intelligenceUi.js | intelligence.html |
| learning.js | learning.html |
| library.js | library.html |
| login.js | login.html |
| onboarding.js | onboarding.html |
| overview.js | index.html |
| patterns.js | patterns.html |
| portfolio.js | portfolio.html |
| reports.js | reports.html |
| reset-password.js | reset-password.html |
| settings.js | settings.html |
| shell.js | (all pages) |
| smartInsightsPage.js | intelligence.html |
| tax-calendar.js | tax-calendar.html |
| theme.js | (all pages) |
| this-month.js | this-month.html |

## Appendix: UI API paths discovered (124 unique)

- `/api/accounts`
- `/api/accounts/`
- `/api/accounts/cleanup-demo-names`
- `/api/alerts`
- `/api/alerts/`
- `/api/alerts/evaluate`
- `/api/app-settings`
- `/api/app-settings/theme`
- `/api/auth/bootstrap`
- `/api/auth/forgot-password`
- `/api/auth/login`
- `/api/auth/logout`
- `/api/auth/me`
- `/api/auth/reset-password`
- `/api/backtest/run`
- `/api/backtest/runs`
- `/api/capital-efficiency`
- `/api/cashflows`
- `/api/cashflows/`
- `/api/cron/recent`
- `/api/currency/rates`
- `/api/deployment/auto-recommend`
- `/api/deployment/context`
- `/api/deployment/execute/:param`
- `/api/deployment/plan`
- `/api/events`
- `/api/events/`
- `/api/expenses`
- `/api/expenses/`
- `/api/goals`
- `/api/goals/`
- `/api/goals/allocation`
- `/api/health`
- `/api/holdings`
- `/api/holdings/`
- `/api/holdings/refresh-nav`
- `/api/income`
- `/api/income/`
- `/api/india/analysis`
- `/api/india/fd`
- `/api/india/fd/`
- `/api/india/mf`
- `/api/india/mf/`
- `/api/india/rates`
- `/api/india/refresh-nav`
- `/api/ingestion/run`
- `/api/ingestion/test-connection`
- `/api/insights`
- `/api/insights/`
- `/api/insights/refresh`
- `/api/integrations`
- `/api/integrations/`
- `/api/integrations/comms.telegram/test`
- `/api/intelligence/ask`
- `/api/intelligence/confidence`
- `/api/intelligence/funds`
- `/api/intelligence/funds/refresh`
- `/api/intelligence/history`
- `/api/intelligence/learning/accuracy`
- `/api/intelligence/learning/insights`
- `/api/intelligence/learning/outcomes`
- `/api/intelligence/situation/alerts`
- `/api/intelligence/situation/alerts/:param/dismiss`
- `/api/intelligence/situation/evaluate`
- `/api/lessons/by-isin/`
- `/api/library`
- `/api/macro/pulse`
- `/api/macro/pulse/refresh`
- `/api/nav/refresh`
- `/api/oauth/google/mail/meta`
- `/api/outcomes/prior-month-summary`
- `/api/outcomes/summary`
- `/api/overview`
- `/api/patterns`
- `/api/profile`
- `/api/profile/onboarding-complete`
- `/api/reports`
- `/api/reports/`
- `/api/reports/generate`
- `/api/settings`
- `/api/settings/backup/export`
- `/api/settings/backup/import`
- `/api/settings/portfolio-fresh-start`
- `/api/settings/test-email`
- `/api/strategies`
- `/api/strategies/`
- `/api/strategies/evaluate-all`
- `/api/strategies/propose/`
- `/api/this-month`
- `/api/this-month/feedback`
- `/api/this-month/generate-now`
- `/api/this-month/plan/:param`
- `/api/this-month/plan/:param/mark-all-done`
- `/api/this-month/plan/:param/row/:param`
- `/api/wisdom/goal/`
- `/api/wisdom/summary`
- `/reports/view/`

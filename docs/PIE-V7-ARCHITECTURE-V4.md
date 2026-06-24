# PIE V7 — Architecture Map v4

> Post: **Smart Rebalancer (Path C)** + conviction NOTE rows + Portfolio X-Ray on Deployment / This Month.  
> Generated: **2026-05-20** from fresh reads of `src/api/*`, `src/intelligence/*`, `src/lib/*`, `prisma/schema.prisma`, dashboard scripts.  
> Live DB: `scripts/audit-v3-data.ts` against `artha_v7`. `tsc --noEmit` passes.

---

## 1. COMPLETE FEATURE INVENTORY

User-facing capabilities (not code modules).

| Feature | Status | Page | Notes |
|---------|--------|------|-------|
| Net worth & allocation overview | Complete | `/` (Overview) | Czech vs full net-worth toggle; X-Ray banner |
| Smart insights strip | Complete | All pages | `intelligenceUi.js` |
| Monthly allocation plan | Complete | `/this-month` | BUY/SELL/RESERVE/NOTE; Done tracking; trust layer |
| Conviction-gated buys | Complete | `/this-month`, `/deployment` | Blocked BUY on hold; NOTE when no qualifying fund |
| Smart Rebalancer | Complete (engine) | `/deployment` → Rebalancer tab | Drift, tax window, consolidation, micro-sells |
| Wealth Command Center | Complete | `/deployment` | Auto-recommend, manual deploy, plan history |
| Goals & projections | Complete | `/goals` | Progress, wisdom per goal, Monte Carlo |
| Monte Carlo on-time % | Complete | `/goals` | P10/P50/P90; conservative bar; return caution |
| Stress test delays | Complete | `/goals` | Scenario delays on goals |
| Fund library (31 ETFs) | Complete | `/library` | Return source, DQ badge, scores |
| Portfolio fund cards | Complete | `/portfolio` | Intelligence cards, DQ |
| Holdings & accounts | Complete | `/portfolio`, `/accounts` | Shape B balances, capital efficiency |
| Finances (income/expense) | Complete | `/finances` | Salary, commitments, events |
| India NRE/NRO/FD/MF | Complete | `/india` | FCNR, DTAA, eligible funds |
| Learning loop outcomes | Partial | `/learning` | 68 tracked; eval ~2026-06-16; strategy weights empty |
| Wisdom strategies (24) | Complete | `/this-month`, `/goals` | Month N/M badges on strategy buys |
| Reports (monthly/quarterly/tax) | Complete | `/reports` | Smart report cron + HTML |
| Alerts & system health | Complete | `/alerts` | Cron visibility partial (25 jobs no UI) |
| Tax calendar | Complete | `/tax-calendar` | Czech 3-year context |
| Backtest | Complete | `/backtest` | Historical layer |
| Patterns | Complete | `/patterns` | |
| Intelligence hub | Complete | `/intelligence` | Macro, situation, fund refresh |
| Settings & onboarding | Complete | `/settings`, `/onboarding` | Targets, integrations, learning simulate |
| Email ingestion | Complete | Backend | Cron + settings |
| Excel import | Complete | Settings flow | |
| Dashboard auth | Complete | `/login` | Optional gate |
| Daily digest / monthly letter | Complete | Email | Cron |
| Salary auto-plan | Complete | Cron | Generates monthly plan |

---

## 2. INTELLIGENCE STACK — DELTA FROM V3

Only what changed since v3.

| Area | v3 | v4 |
|------|----|----|
| **Layer 7 — Smart Rebalancer** | — | **NEW** — `driftDetector.ts`, `rebalancerHistory.ts`, `rebalancerRoutes.ts`, planner hook |
| **allocationPlanner** | Conviction enriches BUY; could still emit blocked ISIN | **NOTE** rows instead of blocked BUY; **micro SELL** via rebalancer; **equity-weighted** contributions (`driftEquityWeight`, `preferredEquityIsin`) |
| **Conviction (Layer 3)** | PARTIAL — plan could recommend blocked bond | **FIXED** for planner — `resolveFundWithConviction` null → NOTE |
| **Portfolio X-Ray (Layer 2)** | Overview only | **Also** `/deployment` (insight under money cards), `/this-month` (banner) |
| **Deployment UI** | Single panel | **Tabs:** Wealth Command Center \| Rebalancer |
| **This Month UI** | Blocked BUY partial | NOTE (ℹ, no Done), blocked BUY amber, X-Ray banner |
| **Library** | `LU1681043599` stale | Refreshed via **MEUD.PA** proxy; `return1yrSource: COMPUTED` |
| **UPGRADE_AVAILABLE** | False positives (`heldScore: 0`) | **Fixed in source** — skip when `heldScore == null \|\| heldScore === 0` |

Stack count: **8 product layers** (0–7) + Wisdom (24 strategies) + Deployment engine + Trust layer.

---

## 3. SMART REBALANCER — FULL SPEC

### 3.1 `driftDetector.ts`

**Inputs:** Active CZ holdings, `InstrumentLibrary`, target equity/bonds/cash %, `monthlyInvestable`, optional `driftThreshold` (default **10pp**).

**Outputs (`runFullRebalancerAnalysis`):**

| Output | Type | Purpose |
|--------|------|---------|
| `drift` | `DriftAnalysis` | Current vs target %, drift pp, urgency, sleeve recommendations |
| `taxSituation` | `TaxSituationSummary` | Portfolio-level Czech window message |
| `consolidation` | `ConsolidationRecommendation[]` | MICRO / OVERLAP / UPGRADE flags |
| `rebalancePlan` | `RebalancePlan` | Mode, SIP redirect, micro sells, projected drift, equity weight |

**Drift rules**

- Czech **ACTIVE** holdings only for allocation math (`calculateAllocation`).
- `needsRebalancing` when max \|equity/bond/cash drift\| > **10pp** (`DEFAULT_DRIFT_THRESHOLD_PP`).
- Urgency: NONE / LOW / MEDIUM / HIGH from max drift magnitude.

**Consolidation rules**

| Flag | Rule |
|------|------|
| `MICRO_HOLDING` | Value ≤ **2000 CZK**, no monthly SIP |
| `HIGH_OVERLAP` | Pairwise equity correlation \|ρ\| > **0.85** (from `FundIntelligenceCard.correlationMap`) |
| `UPGRADE_AVAILABLE` | Same category; library `heldScore` ≥ 1; best fund score ≥ held + **15**; TER gap rule; tax-safe or micro size |

**Tax window (Czech 3-year)**

- Per holding: `checkTaxWindow` → `calculateTaxStatus` + `costBasisCzk`; 15% gain tax estimate when not free.
- Portfolio: `allInWindow` when all positions still inside window (not yet tax-free).
- **Mode selection:** `CONTRIBUTION_REBALANCING` when all in window and >90 days to tax-free; else `SELL_BUY_REBALANCING`.
- Micro sells only when tax-free **or** value < 2000 CZK.

**Contribution vs sell**

- **Contribution:** `REDIRECT_SIP` to `preferredEquityIsin` (conviction-passing equity); `equityContributionWeight` 0.9 / 0.65 / 0.4 by drift severity.
- **Sell (planner):** `microHoldingSellRows` → plan `SELL` rows, `sellSubtype: REBALANCE_DRIFT`, reason cites Smart Rebalancer.

**Planner integration (`allocationPlanner.ts`)**

- Calls `runFullRebalancerAnalysis` during plan build.
- Appends micro sells to sell pipeline (after tax-free / FD / legacy rebalance sells).
- Sets `driftEquityWeight` / `preferredEquityIsin` for BUY split across goals.

### 3.2 API (`rebalancerRoutes.ts`)

| Method | Path | Behavior |
|--------|------|----------|
| GET | `/api/rebalancer/analysis` | Full analysis JSON (drift summary + tax + consolidation + plan + `driftDetail`) |
| POST | `/api/rebalancer/execute` | Appends actions to `AppSettings.rebalancerHistory`; returns suggested micro sell rows — **does not trade in George** |
| GET | `/api/rebalancer/history` | Last 30 entries from JSON store |

**Registration:** `registerRebalancerRoutes` is **imported** in `server.ts` but **not invoked** in current source — see Wiring Audit v4 (VPS blocker unless fixed). A long-running dev process may still serve routes from an older build.

### 3.3 UI (`deployment.html` + `deployment.js`)

**Tabs:** Wealth Command Center | Rebalancer.

**Rebalancer tab sections**

1. Allocation drift — equity/bonds/cash current vs target, drift pp, portfolio CZK, threshold.
2. Czech tax window — message, tax-free date.
3. Consolidation opportunities — type badge, recommendation, est. tax.
4. Rebalancing plan — mode, SIP actions, micro-holding sells, projected %.
5. **Execute micro-sells** — POST execute; link to regenerate `/this-month`.

**Not shown in UI:** `driftDetail.recommendations`, `driftDetail.estimatedTaxImpact`, per-flag `betterFund*` on UPGRADE, `GET /history`, HIGH_OVERLAP detail beyond text.

---

## 4. DATABASE SCHEMA — CHANGES SINCE V3

**Not a separate `RebalancerHistory` model** — JSON on `AppSettings`.

| Change | Migration | Detail |
|--------|-----------|--------|
| `PlanRowKind.NOTE` | `20260523100000_plan_row_note` | `ALTER TYPE "PlanRowKind" ADD VALUE 'NOTE'` |
| `AppSettings.rebalancerHistory` | `20260523120000_rebalancer_history` | `JSONB NOT NULL DEFAULT '[]'` |

`AllocationPlanRow.type` can be `NOTE`. NOTE rows excluded from adherence counting (`isAdherenceRow`).

---

## 5. SCHEDULER — COMPLETE LIST V4

All jobs in `REGISTERED_CRON_JOB_NAMES` (`cronPlaceholders.ts`) and `scheduler.ts` (Europe/Prague).

| Job | Schedule (summary) | UI visibility |
|-----|-------------------|---------------|
| `fx-refresh-weekday` | Weekday morning | Alerts/cron partial |
| `morning-job-weekday` | Weekday | Partial |
| `daily-snapshot` | Daily | Partial |
| `evaluate-strategies` | Daily | Partial |
| `monitor-profit-caps` | Daily | Partial |
| `monthly-letter` | Monthly | Partial |
| `weekly-backup` | Weekly | Partial |
| `eom-journal` | Month end | Partial |
| `salary-auto-plan` | Salary day | Partial |
| `daily-digest` | Hourly tick | Partial |
| `amfi-navall-ingest` | India | Partial |
| `nav-refresh-czech` | Czech NAV | Partial |
| `library-price-refresh` | Mon–Fri 18:00 | Partial |
| `library-metrics-weekly` | Sun 02:00 | Partial |
| `library-scores-monthly` | 1st 02:00 | Partial |
| `outcome-evaluation-daily` | Daily | Partial |
| `email-ingestion` | Periodic | Partial |
| `historical-nav-refresh-quarterly` | Quarterly | Partial |
| `monthly-report-smart` | Monthly | Reports |
| `quarterly-report-smart` | Quarterly | Reports |
| `tax-year-report-smart` | Annual | Reports |
| `prune-old-rows` | Sun 03:00 | Partial |
| `macro-pulse-daily` | Daily | Intelligence page |
| `fund-intelligence-weekly` | Weekly | Partial |
| `situation-awareness-daily` | Daily | Intelligence |
| `goals-projections-monthly` | Monthly | Goals |
| `learning-loop-monthly` | Monthly | Learning |

**Flags**

- **Registered, may never have run:** Placeholders inserted as `SCHEDULED` until first real run (`ensureCronJobPlaceholders`).
- **Missing from UI:** Audit script reports **25** jobs without dedicated UI (cron table in `/alerts` only).
- **Conflicts:** None obvious; `outcome-evaluation-daily` (legacy) + `learning-loop-monthly` (V7) both active — document dual outcome systems.

**Smart Rebalancer:** No cron — on-demand API + planner at plan generation.

---

## 6. DATA FLOW — REBALANCER

```mermaid
flowchart LR
  H[Holdings DB] --> DD[driftDetector.runFullRebalancerAnalysis]
  L[InstrumentLibrary] --> DD
  S[AppSettings targets] --> DD
  DD --> API[GET /api/rebalancer/analysis]
  API --> UI[deployment.js Rebalancer tab]
  DD --> AP[allocationPlanner.generateMonthlyPlan]
  AP --> PR[AllocationPlan + rows]
  PR --> TM[this-month.js]
  UI --> EX[POST /api/rebalancer/execute]
  EX --> RH[AppSettings.rebalancerHistory JSON]
  EX -.->|manual| TM
```

1. **Holdings** (CZ active) + library + merged targets → drift + consolidation + plan.
2. **UI** loads analysis for display; user may **record** micro-sell intent (history only).
3. **Planner** uses same engine for micro **SELL** rows and equity-weighted **BUY** splits.
4. User **regenerates** monthly plan in George workflow; PIE does not submit broker orders.

---

## 7. MONTHLY PLAN — COMPLETE FLOW V4

1. **Income / fixed / events** → investable CZK.
2. **Sells:** tax-free exits, FD maturity, legacy rebalance sells, **smart rebalancer micro sells** (tax-safe).
3. **Investable** increased by sell proceeds.
4. **Goals / strategies / wisdom** → BUY candidates.
5. **Conviction:** `resolveFundWithConviction` — if null, emit **NOTE** (hold in savings), not blocked ISIN.
6. **Equity weighting:** if drift needs rebalancing, `contributionWeightsFromDrift` / `equityContributionWeight` skew new BUYs toward equity (often `IE00B3XXRP09` when approved).
7. **Trust layer** + persistence → `AllocationPlan` / rows.
8. **UI:** NOTE (ℹ, no Done); blocked BUY if `riskFlags` still mark block; SELL shows tax + `REBALANCE_DRIFT` badge; Done on actionable rows.

---

## 8. UI PAGES — COMPLETE MAP V4

| Route | Key features | Primary APIs | New since v3 |
|-------|--------------|--------------|--------------|
| `/` | Overview, X-Ray, goals strip | `/api/overview` | — |
| `/this-month` | Plan rows, NOTE, blocked BUY, X-Ray | `/api/this-month`, overview X-Ray | NOTE, X-Ray banner |
| `/deployment` | WCC + **Rebalancer tab**, X-Ray insight | `/api/deployment/*`, `/api/rebalancer/*` | Tabs, rebalancer |
| `/goals` | MC, stress, wisdom | `/api/goals/*`, monte-carlo | — |
| `/learning` | Accuracy, outcomes | `/api/intelligence/learning/*` | — |
| `/library` | Funds table, import | `/api/library`, import-history | LU price fix |
| `/portfolio` | Holdings, cards | `/api/portfolio`, intelligence | — |
| `/finances` | Income/expense | CFO routes | — |
| `/india` | India tools | India APIs | — |
| `/intelligence` | Macro, situation | Intelligence APIs | — |
| `/alerts` | Alerts, cron | Alerts, health | — |
| `/reports` | Generated reports | Reports API | — |
| `/settings` | Profile, crons, simulate learning | Settings, app settings | — |
| `/accounts` | Accounts | Accounts API | — |
| `/tax-calendar` | Tax dates | Tax APIs | — |
| `/backtest` | Backtest runs | Backtest API | — |
| `/patterns` | Patterns | Patterns API | — |
| `/onboarding` | Setup | Onboarding | — |
| `/login` | Auth | Dashboard auth | — |

---

## 9. DEPLOYMENT CHECKLIST V4

VPS minimum (specific).

| # | Item | Verify |
|---|------|--------|
| 1 | PostgreSQL `artha_v7` + all migrations through `20260523120000` | `prisma migrate deploy` |
| 2 | `PlanRowKind.NOTE` migration `20260523100000` | Enum includes NOTE |
| 3 | `AppSettings.rebalancerHistory` column | Migration applied |
| 4 | **`registerRebalancerRoutes(app)` called in `server.ts`** | **Currently missing — add before deploy** |
| 5 | Restart API after UPGRADE fix + route registration | No false UPGRADE in `/api/rebalancer/analysis` |
| 6 | `tsc --noEmit` clean | CI/local |
| 7 | Library prices refreshed (`library-price-refresh`) | 31 instruments, LU via MEUD.PA |
| 8 | Conviction: Car goal plan = NOTE not `IE00B14X4T88` | `scripts/verify-plan-conviction.ts` |
| 9 | Rebalancer analysis returns drift | `scripts/verify-rebalancer.ts` |
| 10 | Caddy/nginx → port 3003, TLS, `trust proxy` | `server.ts` |
| 11 | Cron enabled in production (`startScheduler`) | 27 jobs |
| 12 | AI integration optional | Healthz not strict unless env set |
| 13 | Remove demo account names if any | Migration `cleanup_demo_account_names` |
| 14 | Secrets: DB, mail, OAuth not in repo | `.env` on VPS only |
| 15 | User understands **Execute micro-sells** = record only | Regenerate plan + George manual |

**Post-VPS safe:** Wire rebalancer history UI, macro regime (Path B), portfolio-diversification endpoint on deployment, MC conservative headline default.

---

*End of Architecture Map v4.*

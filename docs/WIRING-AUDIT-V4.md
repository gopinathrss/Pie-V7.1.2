# PIE V7 — Backend vs Frontend Wiring Audit v4

> Generated: **2026-05-20** (post Smart Rebalancer Path C, NOTE rows, X-Ray banners).  
> Route scan: `scripts/audit-wiring.ts` (202 routes in registered files) + manual count of `rebalancerRoutes.ts` (+3).  
> Live: `scripts/audit-v3-data.ts`, `curl` to `:3003`, grep of dashboard scripts.

---

## EXECUTIVE SUMMARY

| Metric | V1 | V2 | V3 | V4 | Change V3→V4 |
|--------|----|----|-----|-----|--------------|
| Total API routes | 191 | 198 | 202 | **205** | +3 rebalancer |
| Routes with no UI | 37 | 39 | 37 | **38** | +1 (`/history`) |
| Intelligence layers (product) | 8 | 10 modules | 7 + support | **8** (added Layer 7) | +1 |
| Wisdom strategies | 15 | 24 | 24 | **24** | — |
| AI hard failures (throws) | 2 | 0 | 0 | **0** | — |
| AI calls without fallback | — | — | 2 | **2** | — |
| Conviction-blocked funds | — | — | 13 | **13** | — |
| System health checks | 15/20 | 15/20 | 15/20 | **15/20** | — |
| Known open issues | 7 | 7 | 9 | **8** | −3 fixed, +2 new |

| V4 detail | Count |
|-----------|------:|
| Routes **PARTIAL** (parent path only in UI) | 57 |
| Library instruments | 31 |
| Learning outcomes tracked | 68 |
| Rebalancer routes wired in UI | 2 / 3 |
| `registerRebalancerRoutes` in `server.ts` | **0 calls** (import only) |

---

## SECTION 1: REBALANCER ROUTES vs UI

| Route | Wired? | Where | UI shows |
|-------|--------|-------|----------|
| `GET /api/rebalancer/analysis` | **YES** | `deployment.js` → `loadRebalancerAnalysis()` on Rebalancer tab | Drift grid (equity/bonds/cash %, pp drift), tax message, consolidation list, plan mode/actions/micro sells, projected % |
| `POST /api/rebalancer/execute` | **YES** | `deployment.js` → `onExecuteMicroSells()` | Alert with message; re-loads analysis; **no George trade** |
| `GET /api/rebalancer/history` | **NO** | — | Not called anywhere in dashboard |

### POST `/api/rebalancer/execute` — actual behavior

1. Requires `body.actions` (typically `rebalancePlan.microHoldingActions`).
2. Re-runs analysis; matches `SELL_MICRO` ISINs to `microHoldingSellRows`.
3. **`appendRebalancerHistory`** → `AppSettings.rebalancerHistory` JSON (max 50 entries).
4. Returns `sellRowsSuggested` for planner alignment.
5. User must **regenerate monthly plan** and execute sells manually in George.

### API fields **not** displayed

From `driftDetail` / full analysis:

- `recommendations[]` (sleeve-level BUY/SELL suggestions)
- `estimatedTaxImpact`, `estimatedTrades`
- `betterFundIsin` / `betterFundScore` on UPGRADE rows (only free-text recommendation)
- `HIGH_OVERLAP` second fund name in pairwise message only
- Entire **`GET /api/rebalancer/history`** payload

### Critical wiring defect

`registerRebalancerRoutes` is **imported** in `src/api/server.ts` but **never called** (`registerRebalancerRoutes(` absent). Fresh deploy from current source will **404** rebalancer endpoints unless this one line is added. A running dev server on `:3003` may still respond if started from an older build.

---

## SECTION 2: ALLOCATIONPLANNER CHANGES vs UI

| Plan row type | In planner | In `this-month.js` | Notes |
|---------------|------------|-------------------|-------|
| **NOTE** | `noteRowForBlockedBuy()` when conviction null | `rowNote()` — ℹ icon, **no Done**, “Hold in savings…” | ✅ Wired |
| **SELL** (micro) | `microHoldingSellRows` → `sellSubtype: REBALANCE_DRIFT` | Standard SELL row + badge + tax line + Done | Not a separate `SELL_MICRO` enum in plan |
| **Equity-weighted BUY** | `driftEquityWeight`, `preferredEquityIsin` | **Not visibly labeled** — user sees larger equity BUY amounts / ISIN | Partial — behavior only |

There is **no** `SELL_MICRO` `PlanRowKind`; micro sells are normal **SELL** rows with reason text “Smart Rebalancer”.

---

## SECTION 3: DEPLOYMENT PAGE TABS

### Wealth Command Center (default)

Unchanged: auto-recommend, deploy form, custom regenerate, deployment history, money status, **X-Ray** via `renderDeploymentXRay` on `totalPortfolioXRay` from context.

### Rebalancer tab

| Section | Data source |
|---------|-------------|
| Allocation drift | `data.drift` |
| Czech tax window | `data.taxSituation` |
| Consolidation | `data.consolidation` |
| Rebalancing plan | `data.rebalancePlan` |
| Execute button | `microHoldingActions.length` |

**Gaps**

- No history panel.
- UPGRADE rows may still show in API if server runs **pre-fix** binary (live curl showed `heldScore: 0` upgrades — source fix present, restart required).
- **Equity drift card:** UI code renders `currentEquityPct` / `targetEquityPct` / `equityDrift` (`deployment.js` ~608–637). If user sees empty amber “Equity” box, check failed fetch, auth, or CSS — API returns valid numbers (e.g. 49.3% / 65% / −15.7pp).

---

## SECTION 4: THIS-MONTH PAGE CHANGES

| Check | Status |
|-------|--------|
| NOTE rows — ℹ icon | ✅ `ICON_NOTE`, `plan-row-icon-NOTE` |
| NOTE — no Done button | ✅ No actions div in `rowNote` |
| NOTE — messaging | ✅ “Hold in savings this month — no qualifying fund in category” |
| Blocked BUY — on hold, no Done | ✅ `rowBuyOnHold` / `buyRowBlocked` |
| SELL micro / REBALANCE_DRIFT | ✅ Shown as SELL with `REBALANCE_DRIFT` badge |
| SELL — tax impact | ✅ `plan-row-tax` when `taxImpactCzk` set |
| SELL — execute in George | Manual (Done marks PIE status only) |
| X-Ray banner top | ✅ `renderXRayBanner` + `#this-month-xray-banner` |

---

## SECTION 5: GAPS FOUND — PRIORITIZED V4

| # | Gap | Sev | v3 status | v4 status |
|---|-----|-----|-----------|-----------|
| 1 | Monthly plan recommended blocked bond `IE00B14X4T88` | HIGH | ❌ OPEN | ✅ **FIXED** — NOTE row |
| 2 | User executes blocked BUY without warning | HIGH | ❌ OPEN | ✅ **FIXED** — on hold UI, no Done |
| 3 | MC Wealth 24.1% recent return headline | MED | ⚠️ Partial | ⚠️ **Partial** — caution UI; sim still hot |
| 4 | `GET /api/deployment/portfolio-diversification` no UI | MED | OPEN | **BACKLOG** |
| 5 | Dual outcome systems | MED | OPEN | **BACKLOG** |
| 6 | `strategyId` null on legacy outcomes | MED | OPEN | **BACKLOG** (68 pending) |
| 7 | Czech holdings ESTIMATED correlation | MED | OPEN | **BACKLOG** |
| 8 | `LU1681043599` stale price | LOW | OPEN | ✅ **FIXED** (MEUD.PA proxy) |
| 9 | `return3yr` SEEDED | LOW | INTENTIONAL | **INTENTIONAL** |
| 10 | `POST /api/library/refresh-scores` no button | LOW | INTENTIONAL | **INTENTIONAL** |
| 11 | Portfolio X-Ray on deployment / this-month | MED | ❌ | ✅ **FIXED** |
| 12 | **`registerRebalancerRoutes` not called** | **CRITICAL** | — | 🆕 **OPEN** |
| 13 | `GET /api/rebalancer/history` unwired | LOW | — | 🆕 **OPEN** |
| 14 | Rebalancer execute ≠ broker execution | MED | — | 🆕 **DOCUMENTED** — by design |
| 15 | UPGRADE false positives (`heldScore: 0`) | HIGH | 🆕 flagged | ✅ **FIXED in source**; ⚠️ restart server |

---

## SECTION 6: KNOWN ISSUES — STATUS UPDATE V4

| Issue | V3 | V4 |
|-------|-----|-----|
| Monthly plan blocked fund (Car bond) | ❌ OPEN | ✅ **FIXED** — NOTE |
| MC S&P500 / Wealth 24.1% caution | ⚠️ Partial | ⚠️ **Partial** |
| EUR bond in Car goal plan | ❌ OPEN | ✅ **FIXED** (same as #1) |
| UPGRADE_AVAILABLE `heldScore: 0` | Flagged end session | ✅ **Fixed in `driftDetector.ts`** (`continue` when null/0); live API may lag until restart |
| Portfolio X-Ray deployment | ❌ | ✅ |
| Portfolio X-Ray this-month | ❌ | ✅ |
| Dual outcome tables | ⚠️ | ⚠️ |
| Legacy Settings + AppSettings | ⚠️ | ⚠️ |
| Insight cache | ⚠️ | ⚠️ |
| Finances income sync | ⚠️ | ⚠️ |
| Demo account names | ⚠️ | ⚠️ (cleanup migration exists) |
| 🆕 Equity card empty (user report) | — | ⚠️ **Investigate** — markup expects API fields; likely load/CSS or stale tab |
| 🆕 `rebalancerHistory` recording | — | ✅ **Works** on POST execute (JSON in AppSettings); ❌ no UI to view |
| 🆕 Rebalancer routes not registered in source | — | ❌ **OPEN** — VPS blocker |

### UPGRADE_AVAILABLE bug — definitive status

**Source (current):** Lines 268–272 in `driftDetector.ts` skip upgrade when `heldScore == null || heldScore === 0`.

**Live server (2026-05-20 curl):** Still returned multiple `UPGRADE_AVAILABLE` with `"heldScore":0` → process likely running **pre-fix** code. After deploy + restart, expect **zero** UPGRADE rows for unscored Czech funds.

---

## SECTION 7: DEPLOYMENT READINESS V4

| Check | Ready? |
|-------|--------|
| Migrations NOTE + rebalancerHistory | ✅ In repo |
| Planner NOTE + micro SELL | ✅ |
| UPGRADE fix in source | ✅ |
| `registerRebalancerRoutes(app)` in server | ❌ **Must add** |
| Rebalancer UI tab | ✅ |
| this-month NOTE / blocked / X-Ray | ✅ |
| `tsc --noEmit` | ✅ |
| verify-plan-conviction script | ✅ Use before VPS |
| verify-rebalancer script | ✅ |
| User trained: Execute = record only | ⚠️ Document |

---

## SECTION 8: RECOMMENDED NEXT STEPS

### 1. Fixes still needed before VPS

1. Add `registerRebalancerRoutes(app)` after `registerDeploymentRoutes(app)` in `server.ts`.
2. Restart API; confirm `/api/rebalancer/analysis` has **no** `UPGRADE_AVAILABLE` with `heldScore: 0`.
3. Run `verify-plan-conviction.ts` and `verify-rebalancer.ts` on production DB clone.
4. Apply migrations on VPS if not already.

### 2. Is Path B (Macro Regime) worth before VPS?

**No** for minimum viable deploy. Macro pulse cron and intelligence page already exist. Path B is enhancement, not a blocker for rebalancer or monthly plan safety.

### 3. Minimum viable VPS checklist

- DB + migrations (NOTE, rebalancerHistory JSON).
- Route registration fix + process manager restart.
- TLS reverse proxy, env secrets, scheduler on.
- Conviction/plan verification scripts once after first salary plan.

### 4. Safe post-VPS improvements

- Wire `GET /api/rebalancer/history` on Rebalancer tab.
- Show `driftDetail.recommendations` and UPGRADE `betterFund*` in UI.
- MC conservative default for Wealth headline.
- `portfolio-diversification` on deployment.
- Backfill `strategyId` on learning outcomes.

---

*End of Wiring Audit v4.*

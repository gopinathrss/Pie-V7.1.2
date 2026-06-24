# PIE V7 — Wiring Audit

**Generated:** 2026-06-06  
**Scope:** Route registration, UI coverage, money-risk gaps, integrations, edge cases, issue history, VPS verdict.

---

## EXECUTIVE SUMMARY V1–V7

PIE evolved from portfolio tracker (v1–v3) to intelligence layer (v4–v5) to pre-VPS hardened command center (v6–v7).

**V6→V7 delta:**

| Area | V6 | V7 |
|------|----|----|
| Conviction floor | 60 | **70** (+ Europe 60 exception) |
| This Month | Plan + deployment view | + inaction cost, reality check, pension, NRO, DCA tracker, execution persistence |
| Config | Manual fixes | `apply-recommended-config` + auto-apply on generate |
| Health | Implicit | `priceRefreshStatus`, `/api/system/health` |
| DCA | UI slice only | `DcaExecutionLog` + mark-executed API |
| Emergency Fund | Could still BUY | Auto-zero contrib; topup=0 when over-funded |
| USD exposure text | Duplicated in reasons | Dedup in planner + trust layer |

**Live audit:** 19/20 checks passed, 0 CRITICAL, 0 HIGH, 1 MEDIUM (strategyId null count).

---

## SECTION 1: ROUTE AUDIT v7

### New v7 routes

| Route | Registered | Handler | UI wired |
|-------|------------|---------|----------|
| `POST /api/system/apply-recommended-config` | ✓ `server.ts:714` | `applyRecommendedConfig()` | ✓ Settings |
| `GET /api/system/health` | ✓ `server.ts:726` | `computeLivePriceRefreshHealth()` | ✓ This Month banner |
| `POST /api/intelligence/library/refresh-prices` | ✓ `server.ts:1083` | library refresh + snapshot | ✓ Library (manual) |
| `GET /api/deployment/dca/status` | ✓ `deploymentRoutes.ts:123` | `getDcaStatus()` | ✓ This Month DCA section |
| `POST /api/deployment/dca/mark-executed` | ✓ `deploymentRoutes.ts:133` | `markDcaExecuted` / `markDcaSkipped` | ✓ Mark done/skip buttons |

### Extended existing routes

| Route | v7 additions |
|-------|--------------|
| `GET /api/this-month` | `inactionAnalysis`, `pensionContext`, `nroOptimization`, `realityChecks`, `executionSummary`, `dcaStatus`, `systemHealth` |
| `GET /api/goals` | `realityChecks` array |
| `PATCH /api/this-month/plan/:planId/row/:rowIndex` | DB execution fields |
| `PATCH /api/this-month/plan/:planId/deployment-exec` | Deployment row exec map |

### Route registration pattern

- Core routes in `server.ts`.
- Modular: `registerDeploymentRoutes`, `registerGoalsRoutes`, `registerRebalancerRoutes`, `registerCfoRoutes` (imported from respective files).
- Static dashboard: `app.get(route)` serves HTML; JS calls `/api/*`.

**All v7 routes verified present in source.** No orphan handlers found.

---

## SECTION 2: UI COVERAGE v7

| Feature | API | UI shows | E2E |
|---------|-----|----------|-----|
| Inaction cost table | `inactionAnalysis` | `#inaction-cost-card` | ✓ Numbers match live audit |
| Goal reality check | `realityChecks` | Banners STRETCH/IMPOSSIBLE only | ✓ Logic matches engine |
| MSCI Europe card | conviction in plan row | `renderEuropeExplain()` conv≥60 Europe ISIN | ✓ |
| NRO options (3) | `nroOptimization.options` | NRO section | ✓ SIP, FD, NRE transfer |
| Pension card | `pensionContext` | `#pension-context-card` | ✓ Locked date from DOB+age |
| DCA tracker | `dcaStatus` | Timeline + mark buttons | ✓ 1/3 live |
| Price staleness banner | `systemHealth` | Conditional on CRITICAL/DEGRADED | ⚠ Shows CRITICAL (false alarm — see bugs) |
| Execution persistence | PATCH row | Done → refresh keeps state | ✓ DB-backed |
| Apply config | POST apply-recommended | Settings button | ✓ Idempotent |

### UI gaps (non-blocking)

- Conviction badge colors use 60/90 tiers in JS; backend floor is 70 — minor mismatch.
- `S&amp;P` literal in HTML strings (not passed through `decodeHtmlEntities`) — display bug.
- Currency label `Kc` vs Czech `Kč` in several strings.
- DCA per-row Done (`data-action="done-dca"`) still uses local override path for some rows.

---

## SECTION 3: MONEY-RISK GAPS v7

### Latest plan BUY audit (June 2026, live)

| Row | ISIN | Amount | Conviction | Risk |
|-----|------|--------|------------|------|
| BUY Long Term Invest | IE00B3XXRP09 | 25,000 | 100 | **None** — approved |

- Blocked ISINs in BUY rows: **0**
- Emergency Fund BUY: **0**
- Seeded CZ funds as new BUYs: **0**
- Conviction < 70 in BUY: **0**

### Salary pool accounting

Live plan: `investableCzk` drives BUY sizing; SELL rows are independent rebalance/tax-free actions. BUY total (25,000) aligns with Long Term Invest monthly contribution — no unallocated investable CZK detected in JSON.

### Deployment DCA

`plannedCzk=136,533` for month 1 of 3; conviction-gated allocations in auto plan. Remaining ~409k over 2 months if on schedule.

### Money-risk verdict

**No open money-risk blockers** in live plan or conviction gate.

---

## SECTION 4: INTEGRATION STATUS

| Integration | Status | Notes |
|-------------|--------|-------|
| OpenAI | ✓ `isDefault=true`, key=`ai.openai` | Test plan: AI rationale depends on generate path — not re-run in audit |
| Yahoo / library prices | ✓ 31 UCITS fresh (<5d for S&P) | Weekday 18:00 cron |
| Czech NAV (11 CZ funds) | SEEDED_STALE expected | Not in canRecommend set |
| George / accounts | Live balances | Emergency 620k from 4 accounts |
| Telegram | Config-dependent | Not tested live |
| AMFI India | Cron Asia/Kolkata | NRO/NRE balances from accounts |

**Czech UCITS:** All approved funds show price age ≤3 days in audit sample.

**CZ mutual funds:** Blocked by conviction (null/low Sharpe, SEEDED_STALE) — not recommended as BUYs ✓

---

## SECTION 5: EDGE CASES — TEST THESE

| ID | Scenario | Expected | Result |
|----|----------|----------|--------|
| A | Emergency contrib > 0 on generate | Auto-zero, no BUY | **Partial** — auto-zero only if `status=COMPLETED` (`allocationPlanner.ts:963`) |
| B | All EUR funds blocked | Europe exception or NOTE | **Code OK** — not exercised (Europe not in current plan) |
| C | idleCzk = 0 | Hide/graceful widget | **PASS** — card hidden |
| D | targetDate null | No crash | **PASS** — defaults 120 months |
| E | DCA mark-executed bad monthYear | 400 error | **PASS** — `monthYear required` (`deploymentRoutes.ts:143`) |
| F | apply-recommended-config twice | Idempotent skip | **PASS** — `applyRecommendedConfig.ts:48–52` |
| G | Monte Carlo completed goal | P(on time)=100% | **PASS** — `alreadyFunded` branch `monteCarlo.ts:185–187` |
| H | Rebalancer no holdings | Empty analysis | **PASS** — try/catch in planner |
| I | Yahoo error on refresh | FAILED status, no crash | **PASS** — `recordInstrumentRefreshAttempt` |
| J | strategyId null on outcome | Skip weight update | **PASS** — learning loop skips |

---

## SECTION 6: KNOWN ISSUES — COMPLETE HISTORY v1–v7

| Issue | Type | First seen | v7 status |
|-------|------|------------|-----------|
| Blocked fund in BUY row | Money | v4 | **RESOLVED** — conviction gate |
| Emergency Fund BUY when funded | Money | v5 | **RESOLVED** — topup=0; contrib auto-zero (COMPLETED only) |
| USD exposure duplicated in reason | Display | v6 | **RESOLVED** — dedup |
| This Month stuck Loading | Bug | v7 | **RESOLVED** — JS syntax fix |
| Execution state localStorage only | State | v5 | **RESOLVED** — DB persistence |
| MSCI World 43% volatility | Data | v6 | **RESOLVED** — 10.44% live |
| OpenAI not default | Config | v6 | **RESOLVED** — isDefault=true |
| strategyId null on outcomes | Data | v6 | **MONITORED** — 34 null; run backfill |
| S&P HTML entity in UI | Cosmetic | v5 | **BACKLOG** — `S&amp;P` in templates |
| DCA monthIndex execution-based | Design | v7 | **MONITORED** — document behavior |
| CRITICAL health from blocked stale ISINs | Reliability | v7 | **BACKLOG** — filter to canRecommend only |
| Dual DCA tracking paths | State | v7 | **MONITORED** |
| Marriage/Property goals missing in DB | Data | v7 | **MONITORED** — apply-config skips |
| Conviction UI 60 vs backend 70 | Consistency | v7 | **BACKLOG** |
| NRO platform recommendations for CZ NRI | Content | v7 | **INVESTIGATE** |

All **money-risk** issues: **RESOLVED** or **MONITORED** (no deploy blockers).

---

## SECTION 7: VPS READINESS — FINAL VERDICT

### **READY FOR VPS**

Criteria: 0 CRITICAL + 0 HIGH audit failures — **met** (1 MEDIUM only).

### Minimum smoke test after deploy

```powershell
curl http://localhost:3000/healthz
node ./node_modules/tsx/dist/cli.mjs scripts/audit-v7-data.ts
# Browser: /this-month, /goals, /deployment, /settings
```

### First actions after server starts

1. Confirm `[Scheduler] All jobs scheduled` in logs.
2. `POST /api/system/apply-recommended-config`.
3. Open `/this-month` — verify bundle JSON (not Loading).
4. Check `/api/system/health` — note CRITICAL may be false alarm until price health fix.

### First browser verification

- Plan rows render with conviction badges.
- Inaction card shows ~1.67M idle, 572 Kc/day.
- DCA section shows Month 1 of 3.
- Done on a SELL/BUY row persists after F5.

### If plan generation fails

1. Logs: Prisma schema drift → `prisma migrate deploy`.
2. OpenAI missing → apply-recommended-config.
3. Empty library → `POST /api/library/reseed`.
4. Conviction blocks all BUYs → expected NOTE rows; check job transition flag for Europe.

### Post-deploy fix list (non-blocking)

| Priority | Fix | File | Est. |
|----------|-----|------|------|
| MEDIUM | Backfill strategyId (34 null) | run backfill endpoint | 5 min |
| MEDIUM | Emergency auto-zero for ACTIVE over-funded | `allocationPlanner.ts:963` | 15 min |
| LOW | CRITICAL health only for canRecommend stale | `priceRefreshHealth.ts:47` | 30 min |
| LOW | Fix S&amp;P HTML entities in templates | `this-month.js:420,500` | 10 min |

---

**Wiring verdict:** All v7 features registered and UI-wired. **READY FOR VPS** with monitored follow-ups above.

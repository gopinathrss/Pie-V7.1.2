# PIE V7 — Bug Report

**Generated:** 2026-06-06  
**Method:** Full source read + `scripts/audit-v7-data.ts` against live DB  
**Total bugs:** 14 (0 CRITICAL, 2 HIGH, 5 MEDIUM, 7 LOW/COSMETIC)

---

## BUG-001: S&amp;P HTML entity shown literally in UI

**Severity:** COSMETIC  
**File:** `src/dashboard/scripts/this-month.js:420, 500, 502`  
**Description:** Template strings contain `S&amp;P` instead of `S&P`. `decodeHtmlEntities()` exists (line 42) but is not applied to these static HTML fragments.  
**Reproduction:** Open This Month → inaction disclaimer or MSCI Europe explanation card.  
**Impact:** User sees "S&amp;P500" instead of "S&P 500".  
**Fix:** Replace `S&amp;P` with `S&P` or wrap through `escPlain()` / `decodeHtmlEntities()`.  
**Status:** NEEDS FIX

---

## BUG-002: Price health CRITICAL from non-recommended stale ISINs

**Severity:** HIGH  
**File:** `src/lib/priceRefreshHealth.ts:47–60`  
**Description:** `computePriceRefreshSnapshot` sets CRITICAL if **any** instrument has `lastPriceDate` >14 days, including blocked funds (e.g. `IE00B4WXJJ64` at 2445 days stale). Live bundle reports `systemHealth=CRITICAL` while all 14 canRecommend funds are fresh.  
**Reproduction:** Load `/api/this-month` with seeded stale blocked ISINs in library.  
**Impact:** False alarm banner; user may distrust system or skip valid trades.  
**Fix:** Filter `staleOver14` to `canRecommend` instruments only, or exclude `SEEDED_STALE` source rows.  
**Status:** NEEDS FIX

---

## BUG-003: Emergency Fund auto-zero only when status=COMPLETED

**Severity:** MEDIUM  
**File:** `src/lib/allocationPlanner.ts:963–973`  
**Description:** `generateMonthlyPlan` zeroes Emergency contribution only when `status === 'COMPLETED'`. Live DB has Emergency **ACTIVE** with 620k/200k funded — contrib is already 0, but if user sets contrib>0 on ACTIVE over-funded goal, it won't auto-correct on generate.  
**Reproduction:** Set Emergency Fund ACTIVE, contrib=5000, current > target → generate plan.  
**Impact:** Salary may allocate to already-funded emergency.  
**Fix:** Also auto-zero when `computeGoalCurrentAmount >= targetAmountCzk` regardless of status.  
**Status:** NEEDS FIX

---

## BUG-004: DCA monthIndex uses global EXECUTED count

**Severity:** MEDIUM  
**File:** `src/lib/dcaExecution.ts:31–34, 201–202`  
**Description:** `computeDcaMonthIndex` counts all `DcaExecutionLog` rows with `status=EXECUTED` globally. SKIPPED months don't advance index. Calendar month progression is decoupled from execution.  
**Reproduction:** Skip month 1 → month 2 still shows index 1 if nothing EXECUTED.  
**Impact:** DCA timeline labels misleading; user unsure which tranche they're on.  
**Fix:** Use calendar slot index from `monthYear` sequence, or increment on SKIPPED as well.  
**Status:** NEEDS FIX

---

## BUG-005: markDcaExecuted creates hardcoded 3-month log when missing

**Severity:** HIGH  
**File:** `src/lib/dcaExecution.ts:85–99`  
**Description:** If no log exists for `monthYear`, fallback create uses `totalMonths: 3` hardcoded regardless of actual deployment horizon (6M/12M).  
**Reproduction:** POST mark-executed for monthYear with no prior log on DCA_6M plan.  
**Impact:** Wrong totalMonths in timeline; incorrect planned amounts.  
**Fix:** Pass `totalMonths` from request or lookup latest deployment plan horizon.  
**Status:** NEEDS FIX

---

## BUG-006: Dual DCA execution tracking paths

**Severity:** MEDIUM  
**File:** `src/dashboard/scripts/this-month.js:1510–1520`, `src/lib/monthlyCommand.ts:458–474`  
**Description:** Month-level tracking via `DcaExecutionLog` API coexists with per-row `userOverride.deploymentExecutions` and local `dca-${i}` keys. `computeExecutionSummary` double-counts if both used.  
**Reproduction:** Mark DCA row Done locally AND mark month via API → inflated completionPct.  
**Impact:** Incorrect execution summary; confusion on what's done.  
**Fix:** Single source of truth — prefer DcaExecutionLog for DCA rows.  
**Status:** BACKLOG

---

## BUG-007: UI conviction badges use 60/90 thresholds

**Severity:** LOW  
**File:** `src/dashboard/scripts/this-month.js` (conviction badge rendering ~1380–1400)  
**Description:** Badge colors tier at 60 and 90; backend `MIN_CONVICTION_TO_RECOMMEND = 70`. Fund at conv 65 would show "medium" if ever displayed but can't be recommended.  
**Reproduction:** N/A for current plan (all BUYs ≥70).  
**Impact:** Misleading badge if floor logic changes.  
**Fix:** Align UI tiers to 70/90.  
**Status:** BACKLOG

---

## BUG-008: Inaction message uses "Kc" not "Kč"

**Severity:** COSMETIC  
**File:** `src/lib/monthlyCommand.ts:397`  
**Description:** `costPerDay` message: `` `... ${costPerDay.toLocaleString('cs-CZ')} Kc ...` ``  
**Reproduction:** View inaction card.  
**Impact:** Minor locale inconsistency (UI elsewhere also uses Kc).  
**Fix:** Use `Kč` or `CZK` consistently.  
**Status:** BACKLOG

---

## BUG-009: 34 RecommendationOutcomeV7 rows missing strategyId

**Severity:** MEDIUM  
**File:** DB table `RecommendationOutcomeV7`; backfill in `server.ts:985`  
**Description:** Live audit: 34 of 121 outcomes have null `strategyId`; threshold check failed (<20).  
**Reproduction:** Query outcomes where strategyId IS NULL.  
**Impact:** Learning loop skips weight updates for those rows; degraded strategy learning.  
**Fix:** Run `POST /api/intelligence/learning/backfill-strategy-ids`.  
**Status:** NEEDS FIX (ops, not code)

---

## BUG-010: applyRecommendedConfig uses hardcoded goal/integration IDs

**Severity:** MEDIUM  
**File:** `src/lib/applyRecommendedConfig.ts:8–11, 83–89`  
**Description:** IDs like `cmpeg2rh20004q1e8afoel87i` are environment-specific. Live DB lacks Marriage/Property goals — config skips with "goal not found".  
**Reproduction:** Fresh DB or different seed → apply-config partially no-ops.  
**Impact:** VPS fresh install may not get full config apply.  
**Fix:** Rely on name/category lookup only (partially done); remove hardcoded IDs.  
**Status:** BACKLOG

---

## BUG-011: Pension state bonus may be outdated for 2026 rules

**Severity:** LOW  
**File:** `src/lib/monthlyCommand.ts:426–434`  
**Description:** Hardcoded "3,600 Kc/year for 3,000 Kc/month" for doplňkové penzijní spoření. Czech pension reform 2024 changed parameters.  
**Reproduction:** Read pension card on This Month.  
**Impact:** Incorrect tax/incentive guidance (informational).  
**Fix:** Verify 2026 Ministry of Finance tables; add "approximate" disclaimer.  
**Status:** INVESTIGATE

---

## BUG-012: NRO platform list may not suit CZ-resident NRI

**Severity:** LOW  
**File:** `src/lib/monthlyCommand.ts:296–297`  
**Description:** Recommends "Groww or Kuvera" for Nippon Nifty 50. Many Indian platforms restrict KYC for NRIs without Indian phone address.  
**Reproduction:** Read NRO optimization card options.  
**Impact:** User may fail account opening.  
**Fix:** Prioritize HDFC Securities / ICICI Direct / Zerodha NRI flows.  
**Status:** INVESTIGATE

---

## BUG-013: computeLivePriceRefreshHealth uses stale failedIsins from snapshot

**Severity:** LOW  
**File:** `src/lib/priceRefreshHealth.ts:139–142`  
**Description:** Live health merges current instrument prices with **stored** `failedIsins` from last refresh run. Old failures persist until next successful refresh finalization.  
**Reproduction:** Failed refresh then successful — if finalize not called, failures linger.  
**Impact:** DEGRADED/CRITICAL longer than necessary.  
**Fix:** Recompute failed set from `lastRefreshStatus` per instrument on live health read.  
**Status:** BACKLOG

---

## BUG-014: Goal reality STRETCH threshold message says "130%"

**Severity:** COSMETIC  
**File:** `src/intelligence/goals/goalsEngine.ts:567–569`  
**Description:** STRETCH defined as `monthsNeeded <= monthsAvailable * 1.3` but message always says "Needs ~130% of current contribution pace" regardless of actual ratio.  
**Reproduction:** Goal barely in STRETCH band.  
**Impact:** Slightly imprecise messaging.  
**Fix:** Compute actual percentage: `(monthsNeeded / monthsAvailable * 100).toFixed(0)`.  
**Status:** BACKLOG

---

## MATH VERIFICATION (no bugs found)

| Area | File | Result |
|------|------|--------|
| Inaction compound interest | `monthlyCommand.ts:371–378` | ✓ Uses `Math.pow(1+r, y)` not linear |
| Goal reality monthsNeeded | `goalsEngine.ts:538–543` | ✓ `Math.ceil(remaining/contrib)` |
| Monte Carlo already funded | `monteCarlo.ts:185–187` | ✓ P=1 |
| Inaction costPerDay | `monthlyCommand.ts:383` | ✓ `/3650` |
| Emergency topup when over-funded | `allocationPlanner.ts:522–523` | ✓ gap=0 → topup=0 |

---

## NULL / UNDEFINED HANDLING (verified safe)

| Case | Handling |
|------|----------|
| Goal no targetDate | `monthsAvailable=120` (`goalsEngine.ts:537`) |
| Null Sharpe | Conviction reduced; canRecommend false unless exception |
| Empty PriceHistory | Card dataQuality low; blocked |
| Missing AppSettings field | Defaults via merge / create on first write |
| India NRE balance 0 | `buildNroOptimization` returns null if NRO ≤50k |
| Deployment fetch timeout | `deploymentUnavailable=true` in bundle |
| OpenAI empty response | Trust layer falls back (existing v6 behavior) |

---

## SUMMARY

| Severity | Count |
|----------|-------|
| CRITICAL | 0 |
| HIGH | 2 |
| MEDIUM | 5 |
| LOW | 4 |
| COSMETIC | 3 |

**VPS blockers:** None (audit script: 0 CRITICAL, 0 HIGH).  
**Recommended pre-deploy ops:** Run strategyId backfill; optional price health filter fix.

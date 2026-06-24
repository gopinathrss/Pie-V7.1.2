# PIE V7 — Wiring Audit V8

**Generated:** 2026-06-06  
**Scope:** Post bug-fix verification — source read + live DB + grep + tsc  
**Not copied from V7.**

---

## EXECUTIVE SUMMARY V1–V8

| Version | One-line |
|---------|----------|
| V1–V3 | Portfolio tracker + Czech holdings |
| V4 | Intelligence layer, library, conviction |
| V5 | This Month planner, trust layer, learning loop |
| V6 | Pre-VPS hardening, wiring audit, MSCI World fix |
| V7 | Tier 1–3 features, 14-bug sprint, money leakage fix |
| **V8** | **Verification pass — all 14 bugs confirmed fixed, audit 20/20, READY FOR VPS — CLEAN** |

### V7→V8 delta

- All 14 bugs from `PIE-V7-BUG-REPORT.md` verified in source
- Money leakage closed (BUY sum = investableCzk)
- strategyId backfill: 34 updated → 2 null remaining
- Audit: 0 CRITICAL / 0 HIGH / 0 MEDIUM
- `systemHealth=HEALTHY` (was false CRITICAL from blocked stale ISINs)
- No new routes during bug fixes (`server.ts` still 65 route handlers)

---

## SECTION 1: BUG FIX STATUS TABLE

| Bug | Description | v7 Status | v8 Status | Verification |
|-----|-------------|-----------|-----------|--------------|
| 001 | S&P HTML entity in UI templates | NEEDS FIX | **FIXED** | `this-month.js:428,514-516` use plain `S&P 500`. No literal `S&amp;P` in display templates. `&amp;` remains only in `escapeHtml()` implementations (required). |
| 002 | Price health false CRITICAL | NEEDS FIX | **FIXED** | `priceRefreshHealth.ts:65-67` filters `staleOver14` to `isRecommendable`. Live: HEALTHY. |
| 003 | Emergency auto-zero incomplete | NEEDS FIX | **FIXED** | `allocationPlanner.ts:972-980` — `isOverFunded = currentAmount >= targetAmount`, any status. |
| 004 | DCA monthIndex execution-based | NEEDS FIX | **FIXED** | `dcaExecution.ts:48-58` calendar distance from first log month. |
| 005 | DCA hardcoded totalMonths: 3 | NEEDS FIX | **FIXED** | `dcaExecution.ts:17-27` `resolveDcaTotalMonths()` from deployment plan; body override supported. |
| 006 | Dual DCA tracking | BACKLOG | **FIXED** | `this-month.js:1534` POST `/api/deployment/dca/mark-executed`; `monthlyCommand.ts` counts DCA from `dcaStatus` only. |
| 007 | Badge 60 vs 70 | BACKLOG | **FIXED** | `this-month.js:126-138` — 90 green, 70 amber, 60 EUR minimum, <60 red. |
| 008 | Kc vs Kč | BACKLOG | **FIXED** | `grep " Kc" src/lib/` → 0. Dashboard JS → 0. One strategy idiom name retains "Kc". |
| 009 | strategyId null (34) | OPS FIX | **FIXED** | Live: **2 null** of 124 (< 5 threshold). Backfill heuristics enhanced. |
| 010 | Hardcoded config IDs | BACKLOG | **FIXED** | `applyRecommendedConfig.ts` — `findGoal()` by category/name; OpenAI by `key`. No CUIDs. |
| 011 | Pension 2026 rules | INVESTIGATE | **FIXED** | `maxBonusCzk: 3400`, rule 20%, `disclaimer` mfcr.cz. |
| 012 | NRO NRI platforms | INVESTIGATE | **FIXED** | HDFC/ICICI/Zerodha listed; Groww `nriFriendly: false`; FEMA/15CA text updated. |
| 013 | Stale failedIsins cache | BACKLOG | **FIXED** | `computeLivePriceRefreshHealth()` recomputes failed from `lastRefreshStatus`, not stored snapshot. |
| 014 | STRETCH 130% hardcoded | BACKLOG | **FIXED** | `goalsEngine.ts:567-571` — `actualPct = round(monthsNeeded/monthsAvailable*100)`. |

**Score: 14/14 FIXED**

---

## SECTION 2: AUDIT SCRIPT RESULTS

Full console output (`node ./node_modules/tsx/dist/cli.mjs scripts/audit-v7-data.ts`):

```
=== PIE V7 LIVE AUDIT ===
timestamp 2026-06-06T21:09:42.755Z
monthYear 2026-06
libraryCount 42

--- GOALS ---
[GoalBalance] Computing for: EMERGENCY accounts: 4
[GoalBalance] Result: 620000 for Emergency Fund
  Emergency Fund | status=ACTIVE | contrib=0 | target=2026-07-31 | current=620000 | reality=OK monthsNeeded=0 avail=2
[GoalBalance] Computing for: WEALTH accounts: 4
[GoalBalance] Result: 831089 for Long Term Invest
  Long Term Invest | status=ACTIVE | contrib=25000 | target=2040-05-06 | current=831089 | reality=OK monthsNeeded=167 avail=167
[PASS] Emergency Fund contribution is 0: contribution=0 status=ACTIVE
[PASS] Marriage Fund date is realistic (>= 2029): not found
[PASS] Property Down Payment date is realistic (>= 2029): not found

--- INTEGRATIONS ---
[PASS] OpenAI is set as default provider: key=ai.openai isDefault=true enabled=true

--- LIBRARY CONVICTION (computed) ---
  approved=14 blocked=28 floor=70
   IE00B4L5Y983 | iShares Core MSCI World | sharpe=2.02 dq=100 conv=70 rec=true priceAge=1d
   IE00B2Q88X52 | iShares Physical Gold ETC (L | sharpe=1.28 dq=75 conv=70 rec=true priceAge=1d
   IE00B3XXRP09 | Vanguard S&P 500 UCITS ETF | sharpe=1.57 dq=100 conv=100 rec=true priceAge=1d
   IE00B14X4S71 | iShares MSCI AC Far East ex- | sharpe=2.46 dq=30 conv=70 rec=true priceAge=1d
   LU0908500753 | Amundi S&P 500 ESG | sharpe=1.05 dq=30 conv=60 rec=false priceAge=3d
   IE00B14X4T88 | iShares EUR Govt Bond 7-10yr | sharpe=-0.48 dq=75 conv=0 rec=false priceAge=1d
   IE00B4WXJJ64 | iShares Global Corp Bond Hdg | sharpe=-0.92 dq=25 conv=0 rec=false priceAge=2445d
   IE00B5BMR087 | iShares Physical Gold | sharpe=1.28 dq=75 conv=70 rec=true priceAge=1d
  ... (42 total)
[PASS] S&P500 price is fresh (< 5 days): lastPriceDate=2026-06-05 (1d)
[PASS] MSCI World volatility1yr < 20% (outlier fix): volatility1yr=10.44% sharpe=2.022992904598029

--- LATEST PLAN ---
  SELL | Akciovy Mix | 1819 | isin=CZ0008472305 | status=PENDING
  SELL | REICO Long Lease | 1771 | isin=CZ0008476280 | status=PENDING
  BUY | Long Term Invest | 54047 | isin=IE00B3XXRP09 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472347 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472321 | status=PENDING
  HOLD | — | 0 | isin=AT0000A10QN3 | status=PENDING
  HOLD | — | 0 | isin=CZ0008475043 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472248 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472230 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472404 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472263 | status=PENDING
  HOLD | — | 0 | isin=CZ0008472271 | status=PENDING
[PASS] No blocked fund in latest plan BUY rows: blocked BUY count=0
[PASS] Emergency Fund has no BUY allocation: emergency BUY rows=0
[PASS] No duplicate USD exposure text in plan: clean
[PASS] No BUY below conviction floor (except EUR exception): violations=0

--- LEARNING ---
[PASS] Most outcomes have strategyId (< 20 null): null strategyId=2 of 124
  outcomes=124 evaluated=0 nullStrategy=2

--- APP SETTINGS ---
[PASS] strategyWeights initialized: type=object
[PASS] rebalancerHistory initialized: type=object
[PASS] priceRefreshStatus field present: priceRefreshStatus=set

--- DCA ---
[PASS] DcaExecutionLog table accessible: latest=2026-06 index=1 status=PENDING planned=136533

--- STALE PRICES ---
[PASS] No stale-priced canRecommend instruments (>7d): none

--- INACTION MATH ---
[PASS] Inaction 10yr do-nothing math: computed=2245217 expected=2245217 idle=1670652
[PASS] Inaction 10yr PIE math: computed=4333241 expected=4333241
[PASS] Inaction costPerDay formula: costPerDay=572 gap10=2088024

--- MONTHLY BUNDLE ---
  idlePct=97.7 wealth=1868752
  systemHealth=HEALTHY
  dcaStatus=1/3
  inaction10yr=2088024 perDay=572
[PASS] Monthly bundle builds: OK

========================================
AUDIT SUMMARY
========================================
Total checks: 20
Passed: 20
CRITICAL failures: 0
HIGH failures: 0
MEDIUM failures: 0

VERDICT: READY FOR VPS
```

---

## SECTION 3: GREP VERIFICATION

### `&amp;` in dashboard + lib (js/ts/html)

**Count:** 47 matches in `src/dashboard/`, 5 in `src/lib/`

**Breakdown:**
- **Legitimate:** `escapeHtml()` `.replace(/&/g, '&amp;')` in 15+ JS files; static HTML titles (`Channels &amp; delivery`) — correct HTML encoding
- **Bug scope (S&P display):** **0** literal `S&amp;P` in `this-month.js` templates (was BUG-001)
- **this-month.js:** 5 hits — all inside `escapeHtml` / `decodeHtmlEntities` (not display bugs)

### ` Kc[^z]` in API strings (ts)

```
src/lib/          → 0 matches
src/intelligence/ → 1 match: strategies.ts:669 strategy NAME idiom "Every Kc should be..."
src/dashboard/*.js → 0 matches
```

### Sensitive console.log

```
src/intelligence/recommendations/trustLayer.ts:440  → Boolean configured (no key material)
src/intelligence/recommendations/trustLayer.ts:442  → Boolean configured
src/lib/telegram/bot.ts:159                           → "No token" message only (no secret value)
```

No `console.log` printing apiKey/secret/password values.

---

## SECTION 4: ROUTE AUDIT v8

**New routes during bug-fix sprint:** None (all added in V7 Tier 1–3).

**V7 routes confirmed still registered in `server.ts`:**

| Route | Line |
|-------|------|
| `POST /api/system/apply-recommended-config` | 714 |
| `GET /api/system/health` | 726 |
| `POST /api/intelligence/library/refresh-prices` | 1083 |
| `GET /api/deployment/dca/status` | deploymentRoutes.ts:123 |
| `POST /api/deployment/dca/mark-executed` | deploymentRoutes.ts:133 |

**Route handler count:** 65 `app.(get|post|patch|put|delete)` in `server.ts` (unchanged from V7).

**Modular routers:** `cfoRoutes`, `goalsRoutes`, `deploymentRoutes`, `rebalancerRoutes` — all imported.

---

## SECTION 5: MONEY RISK FINAL CHECK

| Check | Result |
|-------|--------|
| BUY with blocked ISIN | **0** |
| BUY below conviction 70 (excl. Europe exception) | **0** |
| Emergency Fund BUY > 0 | **0** |
| BUY sum vs investableCzk | **54,047 = 54,047 (0% gap)** |
| SELL rows | 2 (rebalance/tax-free — independent of investable) |

**Money risk: CLEAR**

---

## SECTION 6: FINAL VPS VERDICT

### Checklist

| Criterion | Result |
|-----------|--------|
| 0 CRITICAL in audit | ✅ |
| 0 HIGH in audit | ✅ |
| 0 MEDIUM in audit | ✅ |
| No literal S&amp;P in display templates | ✅ |
| ` Kc` in API message strings (lib/intelligence) | ✅ 0 (1 strategy name idiom exempt) |
| systemHealth | ✅ HEALTHY |
| No blocked ISIN in plan BUY | ✅ |
| BUY sum ≈ investableCzk | ✅ exact match |
| tsc --noEmit | ✅ PASS |

### Verdict

## ✅ READY FOR VPS — CLEAN

No blockers. Optional post-deploy: backfill remaining 2 null strategyIds; add Marriage/Property goals if desired for multi-goal testing.

---

## NEW BUGS (found during V8 audit)

### NEW-001: 2 outcomes still missing strategyId

**Severity:** LOW  
**Detail:** After backfill, 2 of 124 outcomes have null `strategyId` (audit passes < 20 threshold).  
**Action:** Re-run backfill after next plan generation; or manual DB update.  
**Blocks VPS:** No

### NEW-002: Marriage/Property goals absent from live DB

**Severity:** LOW (data)  
**Detail:** `apply-recommended-config` skips with "goal not found". Multi-goal planner paths untested live.  
**Action:** Create goals on VPS or import seed.  
**Blocks VPS:** No

### NEW-003: Strict `&amp;` grep ≠ zero

**Severity:** COSMETIC / N/A  
**Detail:** 47 dashboard + 5 lib occurrences are valid HTML escaping infrastructure, not display bugs.  
**Action:** None — do not remove from `escapeHtml()`.  
**Blocks VPS:** No

---

**Wiring V8 line count note:** See file metadata. Audit timestamp: 2026-06-06T21:09:42Z.

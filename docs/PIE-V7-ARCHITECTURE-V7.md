# PIE V7 — Final Pre-VPS Architecture Audit

**Generated:** 2026-06-06 (audit run `scripts/audit-v7-data.ts`)  
**Codebase:** `c:\Projects\artha-v7`  
**Scope:** Full-system read of listed source files + live DB checks. Not copied from v6.

---

## 1. COMPLETE FEATURE INVENTORY v7

### Core user-facing surfaces

| Surface | Route / page | v7 status |
|---------|--------------|-----------|
| This Month command center | `/this-month`, `GET /api/this-month` | **Works** — bundle loads after JS syntax fix (line 1244 parentheses) |
| Monthly plan generate | `POST /api/this-month/generate-now` | **Works** — conviction gate, Emergency auto-fix, goal date warnings |
| Plan row execution (Done/Skip) | `PATCH /api/this-month/plan/:planId/row/:rowIndex` | **Works** — persists to JSON allocations + `AllocationPlanRow` + `SipExecution` |
| Deployment DCA | `/deployment`, auto-recommend | **Works** — 3-month slice, conviction gate |
| Goals | `/goals`, `GET /api/goals` | **Works** — reality checks attached |
| Library | `/library` | **Works** — 42 instruments, computed conviction |
| Learning | `/learning` | **Works** — 121 outcomes; 34 still missing `strategyId` |
| Settings / integrations | `/settings` | **Works** — apply-recommended-config wired |
| Overview / X-Ray | `/overview` | **Works** |
| Rebalancer | `/rebalancer` | **Works** — empty holdings returns empty analysis |
| CFO / wealth | API via `cfoRoutes.ts` | **Works** |

### New in v7 (Tier 1–3)

| Feature | Backend | UI | E2E |
|---------|---------|-----|-----|
| Cost of inaction | `computeInactionCost()` in `monthlyCommand.ts:359–399` | `#inaction-cost-card` in `this-month.js:399–420` | **Works** — math verified live |
| Goal reality check | `checkGoalReality()` / `buildGoalRealityChecks()` in `goalsEngine.ts:528–577` | `renderGoalRealitySection()` `this-month.js:450–472`, `goals.js` | **Works** — only renders for STRETCH/IMPOSSIBLE |
| Apply recommended config | `applyRecommendedConfig.ts`, `POST /api/system/apply-recommended-config` | Settings button | **Works** — idempotent |
| MSCI Europe explanation | `provisionalEuropeCurrencyConviction()` `fundConviction.ts:54–87` | `renderEuropeExplain()` `this-month.js:~495` | **Works** — shows when Europe ISIN at conv 60 |
| NRO optimization | `buildNroOptimization()` `monthlyCommand.ts:259–324` | NRO card on This Month | **Works** — 3 options rendered |
| Plan execution tracker | `planRowUpdate.ts`, migration `executedAmountCzk` | Done/Skip buttons, `executionSummary` | **Works** — survives refresh |
| Pension context | `buildPensionContext()` `monthlyCommand.ts:402–436` | `#pension-context-card` | **Works** |
| Library price failure alert | `priceRefreshHealth.ts`, `GET /api/system/health` | Staleness banner on This Month | **Partial** — live status CRITICAL due to blocked stale ISINs (see §12) |
| DCA execution tracking | `dcaExecution.ts`, deployment routes | `renderDcaProgress()` | **Works** — log exists for 2026-06 |
| Nifty 50 SIP recommendation | Inside `buildNroOptimization` options | Shown in NRO card | **Works** |
| USD exposure dedup | `dedupeRiskFlags` / `dedupeReasonFlags` `allocationPlanner.ts:84–106` | Plan reason strings | **Works** — audit clean |
| Emergency Fund auto-zero | `generateMonthlyPlan()` `allocationPlanner.ts:963–973` | No Emergency BUY when funded | **Partial** — only when goal `status=COMPLETED` |

### What changed since v6

- Conviction floor raised to **70** (`MIN_CONVICTION_TO_RECOMMEND`, `fundConviction.ts:7`); MSCI Europe exception at **60** when `jobTransitionActive`.
- Execution persistence (Build 6): DB-backed Done state, not localStorage-only.
- DCA month-level log (`DcaExecutionLog` model + API).
- Price refresh health snapshot in `AppSettings.priceRefreshStatus`.
- Pre-VPS config auto-apply on plan generation when misconfiguration detected.

---

## 2. MONEY FLOW — COMPLETE TRACE

### Salary path (monthly plan)

```
UserProfile.monthlyNetIncomeCzk (~75,000)
  → fixedExpenses (ExpenseCommitment sum)
  → reservedEvents (UpcomingEvent in month)
  → emergencyTopupCzk = min(gap/12, income×0.15) where gap = max(0, targetEmerg − cashCzk)
  → investableCzk = totalIncome − fixed − reserved − emergencyTopup
  → goal-weighted BUY rows (calculateAllocation + goal engine)
  → conviction gate (computeFundConviction, floor 70)
  → NOTE row if no qualifying fund for sleeve
  → trust layer enrichment
  → sanitizeAllocationsForDb (USD dedup)
  → persisted AllocationPlan.allocations + AllocationPlanRow dual-write
```

**Live DB (June 2026 plan):**

| Step | Value | Notes |
|------|-------|-------|
| Emergency liquidity cash | 620,000 CZK | 4 savings accounts (`buildGoalBalanceContext`) |
| Emergency target | 200,000 CZK | Goal row |
| `gap` | 0 | Over-funded |
| `emergencyTopupCzk` | **0** | Correct — no emergency BUY |
| Plan rows | 2 SELLs (3,590 CZK), 1 BUY Long Term 25,000 (S&P500), 9 HOLDs | No leakage to blocked ISINs |

**Leakage check:** SELL proceeds + salary investable should fund BUYs. Current plan BUY total (25,000) matches Long Term Invest monthly contribution; SELLs are rebalance/tax-free exits independent of investable slice. No orphan CZK in plan JSON.

### Savings deployment path (620k class)

```
Sleeping CZK in savings accounts
  → getDeploymentContext() / portfolioXRay
  → autoDeployment: suggestedDeployableCzk, bufferFloor (100k min)
  → DCA_3M horizon → deployingCzk / 3 per month
  → conviction gate per allocation
  → ensureDcaExecutionLog() on plan gen
  → deploymentPlan returned to This Month slice
```

**Live:** `DcaExecutionLog` for `2026-06`, `monthIndex=1`, `plannedCzk=136,533`, status `PENDING`.

### Idle / inaction pool

`computeInactionCost` sums pools with status `SLEEPING` or `NEEDS_DECISION` from `buildMonthlyContext`. Live idle: **1,670,652 CZK** (97.7% idle wealth).

---

## 3. CONVICTION GATE — COMPLETE STATUS

**Floor:** 70 (`fundConviction.ts:7`). **Europe exception:** 60 when `jobTransitionActive` (`fundConviction.ts:89–112`).

**Live summary (42 instruments):** 14 `canRecommend=true`, 28 blocked.

Conviction is **computed at runtime** from `InstrumentLibrary` + `FundIntelligenceCard` — not stored on library rows.

### Flag conditions (audit script checked all 42)

| Condition | Live result |
|-----------|-------------|
| `canRecommend=true` AND Sharpe < 0 | **0 violations** |
| `canRecommend=true` AND dataQuality < 30 | **0 violations** |
| `canRecommend=true` AND price > 14 days | **0 violations** |
| Sharpe null but conviction > 0 | Several blocked funds have conv 35–50 with null Sharpe — correctly not recommended |
| Score vs conviction inconsistent | No approved fund below floor except MSCI Europe exception path |

### Sample approved instruments (live)

| ISIN | Name | Sharpe | DQ | Conv | canRec | Price age |
|------|------|--------|-----|------|--------|-----------|
| IE00B2Q88X52 | iShares Physical Gold ETC | 1.28 | 75 | 70 | true | 1d |
| IE00B14X4S71 | iShares MSCI AC Far East ex-Japan | 2.46 | 30 | 70 | true | 1d |
| IE00B5BMR087 | iShares Physical Gold | 1.28 | 75 | 70 | true | 1d |
| IE00B3XXRP09 | Vanguard S&P 500 UCITS | (card) | high | 100 | true | 1d |
| IE00B4L5Y983 | iShares MSCI World | 2.02 | high | 100 | true | fresh |

**Blocked examples:** CZ funds with `SEEDED_STALE`, negative-Sharpe bond ETFs, Amundi S&P ESG at conv 60 (below floor 70).

---

## 4. MONTHLY PLAN — COMPLETE FLOW v7

### Step-by-step

1. User clicks **Generate** → `POST /api/this-month/generate-now` (`cfoRoutes.ts:617`).
2. `maybeAutoApplyRecommendedConfig()` may fix Emergency contrib, goal dates, OpenAI default.
3. `generateMonthlyPlan()` (`allocationPlanner.ts:957`):
   - Auto-zero Emergency contribution if `status=COMPLETED` and contrib > 0.
   - Scan active goals for impossible target dates → `goalDateWarnings`.
4. `buildMonthlyPlanPayload()` computes investable, runs sell engines, builds BUYs.
5. `applySmartContributionRedirects` + `enrichBuyAllocationsWithConviction`.
6. Plan saved; `replacePlanRows` dual-writes rows.
7. Auto-deployment path calls `ensureDcaExecutionLog()` if DCA plan generated.
8. `GET /api/this-month` → `buildMonthlyCommandBundle()` adds inaction, pension, NRO, DCA status, reality checks, execution summary.

### Scenario verification (live + code)

| Scenario | Expected | Live / code |
|----------|----------|-------------|
| Emergency Fund COMPLETED, no BUY | No Emergency BUY | **PASS** — 0 emergency BUY rows; topup=0 |
| Car Down Payment → MSCI Europe | Europe at conv 60 if job transition | **N/A** — Car/Marriage/Property goals not in live DB (only Emergency + Long Term Invest) |
| Marriage → Vanguard not ERSTE | Conviction gate | **N/A** — goal not in DB |
| Long-term Wealth → Vanguard equity | S&P500 BUY | **PASS** — BUY IE00B3XXRP09 25,000 CZK |
| S&P dedup in reasons | No doubled "USD exposure" | **PASS** |
| DCA log on deployment | Row in DcaExecutionLog | **PASS** — 2026-06 index 1 |

**Note:** Live DB is a reduced goal set vs. production spec. Code paths for multi-goal allocation remain in `allocationPlanner.ts` and `goalsEngine.ts`.

---

## 5. DATA INTEGRITY — LIVE DB CHECK

Full console output in audit deliverable. Summary:

| Check | Result |
|-------|--------|
| Emergency Fund contribution = 0 | **PASS** |
| Marriage Fund date Jan 2030 | **N/A** — goal not found |
| Property date Dec 2030 | **N/A** — goal not found |
| OpenAI isDefault | **PASS** (`ai.openai`, isDefault=true) |
| Negative Sharpe + canRecommend | **PASS** — 0 |
| S&P500 price < 5 days | **PASS** (2026-06-05) |
| MSCI World volatility ~10% | **PASS** (10.44%) |
| Blocked ISIN in plan BUYs | **PASS** — 0 |
| Emergency BUY | **PASS** — 0 |
| USD exposure dedup | **PASS** |
| strategyId null count | **WARN** — 34 of 121 (threshold < 20) |
| strategyWeights in AppSettings | **PASS** |
| rebalancerHistory | **PASS** |
| DcaExecutionLog | **PASS** — 2026-06, index 1, PENDING |
| Stale canRecommend prices > 7d | **PASS** |

**Goals in live DB:**

- Emergency Fund: ACTIVE, contrib=0, current=620k, target=200k, reality=OK (fully funded).
- Long Term Invest: ACTIVE, contrib=25k, target 2040, current=831k, reality=OK.

---

## 6. INACTION COST — VERIFY MATH

Source: `computeInactionCost()` `monthlyCommand.ts:359–399`.

**Live inputs:** `idleCzk = 1,670,652`, `savingsRate = 0.03`, `marketRate = 0.10`.

| Horizon | Do nothing | With PIE | Formula |
|---------|------------|----------|---------|
| 10 yr | 2,245,217 | 4,333,241 | `idle × (1+r)^10` |

- `costAt10Years` = 2,088,024 ✓
- `costPerDay` = round(2,088,024 / 3650) = **572** ✓
- `costPerMonth` = round(2,088,024 / 120) = 17,400 ✓
- Division by zero: safe — `idleCzk=0` yields all zeros; UI hides card when no idle (`this-month.js:399`).
- Message uses `Kc` not `Kč` (cosmetic, `monthlyCommand.ts:397`).

---

## 7. GOAL REALITY CHECK — VERIFY LOGIC

Source: `checkGoalReality()` `goalsEngine.ts:529–577`.

**Formula:**

- `monthsNeeded = ceil(remaining / monthlyContribution)` or 9999 if contrib=0.
- `monthsAvailable = monthsBetween(now, targetDate)` or 120 if no date.
- Severity: OK if achievable; STRETCH if `monthsNeeded ≤ monthsAvailable × 1.3`; else IMPOSSIBLE.

**Spec examples (code-verified, not all in live DB):**

| Goal | Calc | Expected severity |
|------|------|-------------------|
| Marriage 400k, 0 current, 5k/mo, Jan 2030 | 80 mo needed, ~43 avail | **IMPOSSIBLE** ✓ |
| Property 1M, 439k, 10k/mo, Dec 2030 | 57 vs 54 mo | **STRETCH** ✓ |
| Emergency funded | remaining ≤ 0 | **OK** ✓ |
| contrib = 0, remaining > 0 | monthsNeeded = 9999 | **IMPOSSIBLE** ✓ |
| targetDate null | monthsAvailable = 120 | No crash ✓ |

---

## 8. DCA TRACKING — VERIFY STATE MACHINE

**States:** PENDING → PARTIAL → EXECUTED | SKIPPED (`dcaExecution.ts:6`, `104–106`).

**monthIndex semantics:** **Execution-based**, not calendar-based.

```31:34:src/lib/dcaExecution.ts
export async function computeDcaMonthIndex(totalMonths: number): Promise<number> {
  const executed = await prisma.dcaExecutionLog.count({ where: { status: 'EXECUTED' } })
  return Math.min(totalMonths, Math.max(1, executed + 1))
}
```

| Question | Answer |
|----------|--------|
| May skipped, June plan? | June still shows index from global EXECUTED count — if May SKIPPED (not EXECUTED), index stays 1 |
| SKIPPED → next month index | SKIPPED does not increment executed count → **same index can repeat** |
| Month 4 after 3-month DCA | New auto-recommend creates new log if none for that monthYear; no automatic new 3-month cycle documented |
| Log creation | **Automatic** on deployment plan gen via `ensureDcaExecutionLog()` (`autoDeployment.ts`) |

**Dual tracking:** Per-allocation Done uses `userOverride.deploymentExecutions`; month-level uses `DcaExecutionLog`. Can diverge.

---

## 9. SCHEDULER — VERIFY ALL JOBS v7

Source: `scheduler.ts`. All jobs use `runCronJob` ledger.

| Job | Schedule (Europe/Prague unless noted) | Function | v7 conflict? |
|-----|--------------------------------------|----------|--------------|
| goals-projections-monthly | 1st 04:00 | goal projections | None |
| learning-loop-monthly | 1st 03:00 | outcome evaluation | None |
| situation-awareness-daily | daily 08:00 | situation profile | None |
| macro-pulse-daily | weekdays 07:00 | macro fetch | None |
| fund-intelligence-weekly | Sun 06:00 | card refresh | None |
| fx-refresh-weekday | weekdays | FX rates | None |
| morning-job-weekday | weekdays AM | FX + prices + triggers | None |
| daily-snapshot | 23:00 | snapshot | None |
| evaluate-strategies | 07:30 | strategy evaluator | None |
| monitor-profit-caps | daily | cap check | None |
| monthly-letter | 1st | email | None |
| weekly-backup | Sun | backup | None |
| eom-journal | EOM | journal | None |
| **salary-auto-plan** | **daily** | **`generateMonthlyPlan(AUTO_CRON)`** | **Uses v7 planner** ✓ |
| daily-digest | hourly window | telegram digest | None |
| amfi-navall-ingest | Asia/Kolkata | India NAV | None |
| nav-refresh-czech | weekdays 17:00 | CZ fund NAV | None |
| **library-price-refresh** | **weekdays 18:00** | **`finalizePriceRefreshRun`** | **Updates priceRefreshStatus** ✓ |
| library-metrics-weekly | Sun 02:00 | metrics | None |
| library-scores-monthly | 1st 02:00 | scores | None |
| outcome-evaluation-daily | 02:00 | learning | None |
| email-ingestion | hourly 09–21 | email | None |
| historical-nav-quarterly | quarterly | bulk NAV | None |
| smart reports | monthly/quarterly/tax | reports | None |
| prune-old-rows | Sun 03:00 | TTL | None |

**No dedicated DCA cron** — DCA state updated via API + plan generation only.

---

## 10. NRO OPTIMIZATION — VERIFY CONTENT

Source: `buildNroOptimization()` `monthlyCommand.ts:259–324`.

| Claim | Verification |
|-------|--------------|
| UTI Nifty 50 expense ~0.20% | **Plausible** — direct plan ~0.20%; verify at AMFI before acting |
| Nippon India Nifty 50 | Valid fund; expense ~0.20% for direct plan |
| $1M/year NRO→NRE | **Approximate** — RBI liberalized remittance; NRO repatriation needs CA cert — **INVESTIGATE** exact USD cap wording |
| Form 15CA/15CB | **Correct** for NRO→NRE transfers requiring tax clearance |
| 30% TDS on NRO interest | **Default** for NRIs; DTAA India–Czech may reduce — disclaimer should mention DTAA |
| Groww/Kuvera for NRI in CZ | **Risk** — many platforms require Indian mobile/KYC; HDFC Securities/Zerodha more reliable for NRIs — flag in bug report |

---

## 11. PENSION CONTEXT — VERIFY

Source: `buildPensionContext()` `monthlyCommand.ts:402–436`.

**Defaults:** DOB 1994-05-31, retirement age 50 → locked until ~**May 2044**, `yearsLocked ≈ 18`.

**Projection:** `155,000 × 1.06^18 ≈ 443,000 CZK` (live uses `snap.czechPensionCzk` from accounts).

**Czech state bonus 3,600 Kč/year for 3,000 Kč/month:** Reflects **doplňkové penzijní spoření** rules post-2024 reform — **INVESTIGATE** exact 2026 amounts; message is directional not legal advice.

Balance source: `getWealthSnapshot().czechPensionCzk` — refresh via account sync, not stale if accounts updated.

---

## 12. PRICE STALENESS SYSTEM — VERIFY

Source: `priceRefreshHealth.ts`.

- `AppSettings.priceRefreshStatus` — **present and set** (live).
- CRITICAL triggers: >3 failed ISINs, **any** instrument >14d stale, or S&P500 failed/stale (`priceRefreshHealth.ts:54–60`).
- **Live issue:** `systemHealth=CRITICAL` despite all **recommended** funds fresh — blocked ISIN `IE00B4WXJJ64` has 2445d stale price, triggering CRITICAL for entire system.
- `POST /api/intelligence/library/refresh-prices` → `finalizePriceRefreshRun()` updates snapshot.
- Yahoo failure: `recordInstrumentRefreshAttempt(..., 'FAILED')` — does not crash server; failures accumulate in snapshot.

---

## 13. EXECUTION PERSISTENCE — VERIFY

- Done click → `PATCH .../row/:rowIndex` → `markPlanRowDone()` (`planRowUpdate.ts:8–80`).
- Persists `executionStatus`, `executedAt`, `executedAmountCzk` in plan JSON; `replacePlanRows` syncs `AllocationPlanRow`.
- Creates `SipExecution` row for audit trail.
- Server restart: state in DB — **persists**.
- `executionSummary` in bundle: `computeExecutionSummary()` counts DONE/SKIPPED in plan rows + deployment exec map (`monthlyCommand.ts:444–487`).

---

## 14. VPS DEPLOYMENT CHECKLIST v7

### Pre-deploy

```powershell
cd c:\Projects\artha-v7
node ./node_modules/typescript/bin/tsc --noEmit
npx prisma migrate deploy
node ./node_modules/tsx/dist/cli.mjs scripts/audit-v7-data.ts
```

### Deploy steps

1. Copy `.env` with `DATABASE_URL`, OpenAI key, Telegram tokens.
2. `npm ci` (or `npm install`).
3. `npx prisma migrate deploy`.
4. `npx prisma generate`.
5. Build/start: `npm run build && npm start` (or PM2/systemd equivalent).
6. `POST /api/system/apply-recommended-config` once.
7. Optional: `POST /api/intelligence/learning/backfill-strategy-ids`.

### Post-deploy smoke (5 min)

```powershell
curl http://localhost:PORT/healthz
curl http://localhost:PORT/api/this-month
curl http://localhost:PORT/api/system/health
curl http://localhost:PORT/api/deployment/dca/status
```

Browser: open `/this-month` — confirm plan rows, inaction card, no perpetual Loading.

### If plan generation fails

1. Check logs for Prisma migration errors.
2. Verify OpenAI `isDefault=true`.
3. Run `POST /api/intelligence/library/refresh-prices`.
4. Regenerate via Settings or `POST /api/this-month/generate-now`.

---

**Architecture verdict:** System is functionally complete for VPS. One MEDIUM data issue (strategyId backfill) and one health-banner false CRITICAL (stale blocked ISINs) should be monitored post-deploy.

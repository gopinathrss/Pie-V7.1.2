# PIE V7 — Architecture v6

**Generated:** 2026-06-06 (live DB: `artha_v7`)  
**Scope:** Fund selection truth, unified monthly command, v6 delta from v5  
**Audit script:** `scripts/audit-v6-data.ts`

---

## 1. FUND SELECTION — HOW PIE ACTUALLY PICKS FUNDS

This section explains the exact pipeline from library seed to a BUY row on `/this-month`.

### Step 1: Which funds are in the library?

**42 instruments** in the curated library (`instrumentLibrary.ts`):

| Bucket | Count | Source |
|--------|-------|--------|
| UCITS ETFs | 31 | `TOP_ETF_SEED` — global equity, bonds, commodities |
| Czech mutual funds | 11 | `CZECH_HOLDING_SEED` — Erste/Czech holdings (CZ* ISINs) |

Runtime count may exceed 42 if instruments are added via API. Live DB (2026-06-06): **42 total**.

George availability is enforced at multiple gates: `availableInGeorge`, `resolveIsinForVehicle()` filters, and deployment `selectFundWithConviction()`.

### Step 2: How is each fund scored?

PIE uses **two scoring systems**:

#### A. Seed scorer — `scoreInstrument()` (`instrumentLibrary.ts`)

Used at library seed time and as fallback when live score is null.

| Component | Max pts | Rule |
|-----------|---------|------|
| Return | 30 | `min(30, return3yr/15 × 30)` |
| TER | 25 | lower TER → higher score |
| AUM | 5–20 | tiered by fund size (M EUR) |
| Tracking error | 3–15 | lower is better |
| Consistency | 3–10 | 10yr return tiers |

#### B. Live metrics scorer — `computeLibraryScore()` (`libraryMetrics.ts`)

Weekly refresh via `applyLibraryMetricsForInstrument`:

| Component | Weight | Rule |
|-----------|--------|------|
| Sharpe (or CAGR proxy) | **40%** | `sharpe/1.5 × 100`, capped 0–100 |
| TER | **20%** | `max(30, 100 - ter×70)` |
| Max drawdown | **20%** | `100 - maxDD/60 × 100` |
| Data quality | **10%** | card `dataQuality` 0–100 |
| Fund size | **10%** | AUM tier |

**Sharpe computation** (`libraryMetrics.ts`):
- Requires ≥90 price history rows
- Daily returns filtered: skip |daily| > 20% (outlier fix from v5)
- `sharpe = (mean(daily) - riskFreeDaily) / std(daily) × √252`
- Risk-free: latest CNB repo rate / 252

**Live verification:** `IE00B4L5Y983` (MSCI World) Sharpe **2.02**, vol **10.4%** — consistent post-outlier fix.

### Step 3: What is the conviction gate?

`computeFundConviction()` in `fundConviction.ts`:

| Condition | Result |
|-----------|--------|
| Sharpe < 0 | conviction **0**, `canRecommend: false` |
| Sharpe < 0.3 | conviction ≤45, **BLOCKED** |
| conviction ≥ 60 | **`canRecommend: true`** |
| Provisional EUR equity | conviction **55**, `canRecommend: true` (MSCI Europe when bonds blocked) |

Base conviction adds points for: data quality (≥80/+25), low drawdown, low correlation vs existing holdings, Sharpe bonus (≥1.2/+30).

**Live library (2026-06-06):** 19 approved, 23 blocked.

### Step 4: How does a goal get matched to a fund?

```
monthly investable CZK
  → calculateGoalAllocation()          [goalsEngine.ts]
      strategy → recommendedVehicleForStrategy()
      priority-weighted allocation
  → resolveIsinForVehicle(vehicle, lib)  [hint match on George-available library]
  → addBuy() with goalId + isin
  → job-search redirects (v6):
      VEHICLE/Car → IE00B4X0QJ59 (MSCI Europe)
      MARRIAGE/PROPERTY + CZ* vehicle → IE00B3XXRP09 (Vanguard S&P500)
  → enrichBuyAllocationsWithConviction()
      blocked BUY → NOTE (park in savings) OR MSCI Europe fallback
```

Completed goals (`status === COMPLETED` or "target already met") emit **no BUY row** (v6 fix).

### Step 5: Fallback chain when primary fund is blocked

1. `resolveFundWithConviction(isin)` — try requested ISIN, then same-category alternatives by library score
2. If bond blocked + job transition + EUR goal → `IE00B4X0QJ59` (MSCI Europe)
3. If still blocked → `NOTE` row: park amount in CZ savings (~3%), `riskFlags: NO_QUALIFYING_FUND`
4. Deployment path (`wealthDeployment.ts`): gap-type score boosts → `selectFundWithConviction()` → EUR diversification chain (Europe → short corp → other EUR bonds → cash note)

### Step 6: Data quality — COMPUTED vs SEEDED vs ESTIMATED

| Label | Meaning | When set |
|-------|---------|----------|
| **COMPUTED** | Returns/metrics from ≥200 price rows | `computeReturnsFromPriceHistory()` |
| **SEEDED** | Initial seed values, no live history | Fresh library insert |
| **SEEDED_STALE** | <200 rows, not yet computed | Transition state |
| **ESTIMATED** | Provisional score when Sharpe unavailable | `computeLibraryScore` provisional flag |

**Live DB breakdown (2026-06-06):**
- COMPUTED return1yr: **31** (all UCITS ETFs with price history)
- SEEDED_STALE: **11** (Czech CZ* holdings — no Yahoo price feed)

Data quality score (`computeDataQualityForCard`): additive 0–100 from computed returns, Sharpe, vol, sector data, fresh price, history depth. Penalty −20 if `lastPriceSource === UNAVAILABLE'`.

---

### Current deployment plan funds (June 2026, live)

| Fund | ISIN | Amount | Score | Sharpe | DQ | Conviction | Data | Why chosen | Alternative | Trust |
|------|------|--------|-------|--------|-----|------------|------|------------|-------------|-------|
| Vanguard S&P 500 | IE00B3XXRP09 | 109,226 Kč/mo DCA | 96 | 1.57 | 100 | 100 | COMPUTED | Top equity score, George, WEALTH goal + DCA | none better | **HIGH** |
| iShares MSCI Europe | IE00B4X0QJ59 | 27,306 Kč | 78 | 1.02 | 100 | 60 | COMPUTED | EUR diversification gap | — | **MEDIUM** (at gate) |

**Salary plan BUY (June 2026):** Single row — Long Term Invest → `IE00B3XXRP09`, conviction 100, COMPUTED. Integrity check: **PASS** (no blocked ISIN in plan BUY).

**Warning — low DQ + high conviction (library only, not in active plan):**
- IE00B14X4S71, IE00B3VVMM84, IE00B3RBWM25, IE00B8X9K012, IE00B53QG562, IE00B66F4759 — DQ 30, conviction 70. These are **not recommended in the current plan** but could surface if goal matching changes.

---

## 2. CURRENT PLAN FUND VALIDATION (June 2026)

| Row | ISIN | Conviction approved? | Data real? | Better alternative? | User should trust? |
|-----|------|---------------------|------------|----------------------|-------------------|
| Long Term Invest BUY | IE00B3XXRP09 | Yes (100) | COMPUTED, 507 price rows | No (score 96, no alt) | **Yes** |
| DCA Vanguard S&P500 | IE00B3XXRP09 | Yes (100) | COMPUTED | No | **Yes** |
| DCA MSCI Europe | IE00B4X0QJ59 | Yes (60, at threshold) | COMPUTED | IWDA/SWDA lower score for EUR sleeve | **Yes with caveat** — minimum conviction |

Czech fund sells (Akciovy Mix, REICO) are housekeeping micro-holdings — not library conviction picks.

---

## 3. COMPLETE SYSTEM STATUS v6

### Delta from v5

| Area | v5 | v6 |
|------|----|----|
| Monthly command | Separate pages (plan, deploy, India) | **`monthlyCommand.ts`** — single `GET /api/this-month` bundle |
| Czech library | 11 CZ* seeded (v5 fix) | Same, still SEEDED_STALE — expected |
| Fund scoring | Outlier filter added | MSCI World Sharpe now **2.02** (was ~0.63 pre-fix) |
| Planner redirects | — | Marriage/Property → Vanguard; Car → MSCI Europe |
| Tax micro-holdings | 30% assumed gain | Actual gain × 15% (`driftDetector.ts`) |
| Stale AUTO_CRON | Manual delete | Auto-delete PROPOSED plans >24h old |
| This Month UI | Action panel + row list | **Checklist UI** with George instructions |
| Nav | Deploy Wealth primary | Merged into This Month |

### Unified monthly command architecture

```
GET /api/this-month
  ├── salaryPlan (AllocationPlan)
  ├── monthlyContext (4 pools, idle %)
  ├── deploymentContext + deploymentPlan (DCA slice)
  ├── indiaContext
  ├── portfolioXRay
  └── combinedImpact
```

Built by `buildMonthlyCommandBundle()` — parallel fetch with graceful degradation if deployment fails.

### Money pools (live 2026-06-06)

| Pool | Amount | Status |
|------|--------|--------|
| Czech savings | ~620,000 Kč | SLEEPING |
| India NRE/NRO | ~875,000 Kč | NEEDS_DECISION |
| Monthly salary | ~54,000 Kč | ACTIVE |
| Czech funds | ~43,000 Kč | WORKING |
| **Idle %** | **97.7%** | of 1,868,752 Kč total wealth |

---

## 4. KNOWN GAPS IN FUND INTELLIGENCE

Honest limitations:

1. **Czech CZ* funds (11)** — SEEDED_STALE, no live price feed. Used for vehicle matching and sell housekeeping, not conviction BUYs.
2. **Low-DQ high-conviction edge case** — 6 global ETFs have DQ=30 but conviction=70 due to strong Sharpe from limited history. Gate passes at 60 but data completeness is weak.
3. **George execution** — PIE shows ticker/units/limit from library `lastPriceEur`; user must confirm live NAV in George (prices can be stale up to 7 days).
4. **India** — NRE balance and job-transition heuristic only; no live RBI rate automation on VPS.
5. **Learning loop** — 107+ pending 30-day evaluations; conviction not yet calibrated from outcomes.
6. **rebalancerHistory** — Prisma field may need migration deploy on VPS (`20260523120000`).

---

## 5. VPS READINESS v6

| Check | Status |
|-------|--------|
| Blocked ISIN in plan BUY | **PASS** |
| MSCI World Sharpe/vol consistent | **PASS** (2.02 / 10.4%) |
| Unified `/this-month` API | **PASS** |
| Rebalancer routes registered | **PASS** (v5) |
| Czech library seeded | **PASS** |
| `tsc --noEmit` | **PASS** |
| rebalancerHistory DB column | **VERIFY on deploy** |
| AUTO_CRON stale plan cleanup | **PASS** (code) |

### Verdict: **READY**

Deploy with caveat: run `prisma migrate deploy` on VPS and regenerate June plan after deploy to pick up v6 planner redirects.

---

*End of PIE V7 Architecture v6*

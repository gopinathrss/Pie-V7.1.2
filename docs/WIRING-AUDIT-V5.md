# PIE V7 — Backend vs Frontend Wiring Audit v5 (Final)

> **Final pre-VPS wiring audit.**  
> Generated: **2026-05-20**. Source reads + `scripts/audit-v5-data.ts` on live DB.  
> `registerRebalancerRoutes(app)` at **`src/api/server.ts` line 172** (verified).  
> `tsc --noEmit` passes.

---

## EXECUTIVE SUMMARY — V1 THROUGH V5

| Metric | V1 | V2 | V3 | V4 | V5 |
|--------|----|----|-----|-----|-----|
| Total API routes | 191 | 198 | 202 | 205 | **208** |
| Routes with no UI | 37 | 39 | 37 | 38 | **~36** |
| Intelligence layers (product) | 8 | 10 modules | 7+support | 8 | **8** |
| Wisdom strategies | 15 | 24 | 24 | 24 | **24** |
| AI hard failures (throws) | 2 | 0 | 0 | 0 | **0** |
| AI calls without fallback | — | — | 2 | 2 | **2** |
| Conviction blocked (31 UCITS) | — | — | 13 | 13 | **13** |
| Library instruments | 31 | 31 | 31 | 31 | **42** |
| System health (boot checks) | 11/20 | 15/20 | 15/20 | 15/20 | **15/20** |
| Known issues (tracked) | 10 | 7 | 9 | 8 | **6** |
| **VPS ready** | NO | NO | NO | NO | **⚠️ WITH CAVEATS** |

| V5 live integrity | Result |
|-------------------|--------|
| Blocked ISIN in monthly BUY | **PASS** |
| canRecommend + negative Sharpe | **PASS** |
| UPGRADE heldScore = 0 | **PASS** |
| Rebalancer routes registered | **PASS** (line 172) |
| `rebalancerHistory` DB column | **WARNING** (undefined on read — migrate) |

---

## SECTION 1: ROUTE REGISTRATION AUDIT

Every `registerXxxRoutes` must appear in `server.ts` **and** the module must export handlers.

| Registration | `server.ts` line | Status |
|--------------|-----------------|--------|
| `registerDashboardAuthRoutes` | 46 | **CALLED** |
| `registerCfoRoutes` | 165 | **CALLED** |
| `registerAppSettingsRoutes` | 166 | **CALLED** |
| `registerIntegrationsRoutes` | 167 | **CALLED** |
| `registerStrategyRoutes` | 168 | **CALLED** |
| `registerCapitalEfficiencyRoutes` | 169 | **CALLED** |
| `registerGoalsRoutes` | 170 | **CALLED** |
| `registerDeploymentRoutes` | 171 | **CALLED** |
| **`registerRebalancerRoutes`** | **172** | **CALLED** ✅ (v4 Gap #12 fixed) |
| `registerWisdomRoutes` | 173 | **CALLED** |
| `registerInsightsRoutes` | 174 | **CALLED** |
| `registerGoogleMailOAuthRoutes` | 175 | **CALLED** |

**Nested (via `registerCfoRoutes`):**

| Registration | Status |
|--------------|--------|
| `registerExcelImportRoutes` | **CALLED** (`cfoRoutes.ts` ~1426) |
| `registerEmailIngestionRoutes` | **CALLED** (`cfoRoutes.ts` ~1427) |

**Inline routes:** ~62 additional routes in `server.ts` (overview, library, intelligence, macro, india, cron, etc.) — all compile; handlers are inline async functions.

**Total HTTP routes:** **208** (static grep count).

---

## SECTION 2: UI COVERAGE BY PAGE

| Page | Data shown | APIs called | Not shown (available) | Verdict |
|------|------------|-------------|------------------------|---------|
| `/` Overview | NW, allocation, X-Ray, goals strip | `/api/overview`, `/api/goals`, insights | Full `driftDetail` | **Good** |
| `/this-month` | Plan rows, trust, NOTE, X-Ray | `/api/this-month`, generate-now, goals | Per-row `strategyId` | **Good** |
| `/deployment` | WCC + Rebalancer + history | deployment/*, rebalancer/* | `portfolio-diversification` on tab | **Good** |
| `/goals` | Goals, MC, stress | `/api/goals/*`, monte-carlo | `GET /api/goals/insights` (duplicate of wisdom) | **Good** |
| `/learning` | Outcomes, accuracy | learning/* | `POST /evaluate` (cron) | **Good** |
| `/library` | 42 funds, DQ, returns | `/api/library` | `yearHigh/Low`, outcomeScore | **Good** |
| `/portfolio` | Holdings, cards | holdings, intelligence/fund | diversification API buried | **Partial** |
| `/finances` | Income/expense | cfo income/expenses | — | **Good** |
| `/india` | MF/FD | india/* | — | **Good** |
| `/intelligence` | Macro, situation | situation, macro | fund refresh | **Partial** |
| `/alerts` | Alerts, cron | alerts, cron/recent | 25 cron jobs detail | **Partial** |
| `/settings` | Profile, crons, backfill | settings, learning backfill | many AppSettings fields | **Partial** |
| `/reports` | Generated reports | reports/* | — | **Good** |

**Rebalancer (v5):** all 3 routes wired in `deployment.js` including **history table**.

---

## SECTION 3: INTELLIGENCE MODULE COVERAGE

| Layer | Est. UI coverage | Computed but not shown | Decision risk |
|-------|------------------|------------------------|---------------|
| 0 Library | ~80% | `return3yrSource`, raw vol series | Low if user uses library DQ badge |
| 1 Fund intel | ~70% | Full `correlationMap`, refresh button | Medium for overlap decisions |
| 2 X-Ray | ~60% | Sleeve-level numbers on deployment only as insight | Low |
| 3 Conviction | ~85% | LU168 low-DQ approval rationale | **Medium** — one weak-DQ approved fund |
| 4 Monte Carlo | ~85% | `probabilityByHorizon` detail | **Medium** — Wealth 24% return headline |
| 5 Stress | ~50% | Full scenario matrix | Low |
| 6 Learning | ~80% | Unevaluated pending state | Low until June |
| 7 Rebalancer | ~75% | `driftDetail.recommendations`, tax aggregate | Low — execute is explicit record-only |

**Verdict:** User can act on monthly plan and deployment without hidden blocked bonds. Remaining gaps are **disclosure** not silent wrong ISINs.

---

## SECTION 4: MONEY-RISK GAPS

| # | Description | Harm | Mitigation | Fix | Priority |
|---|-------------|------|------------|-----|----------|
| 1 | User treats Rebalancer **Execute** as real trade | Thinks PIE sold funds | Alert text; record-only API | Already documented in UI | **MONITOR** |
| 2 | Wealth MC uses **24.1%** recent return | Overconfidence in timeline | Caution banner on goals | Default conservative headline | **FIX SOON** |
| 3 | **LU1681043599** `canRecommend` at DQ **10** | May approve weaker Amundi World | Conviction score 60; not negative Sharpe | Tighten DQ floor for BUY | **MONITOR** |
| 4 | Czech funds in library but **no metrics** | UPGRADE/suggestions incomplete until Sunday cron | heldScore skip when 0/null fixed | NAV→PriceHistory sync | **MONITOR** |
| 5 | George execution always manual | User skips plan rows | Done tracking, trust layer | By design | **MONITOR** |
| 6 | Dual outcome crons (legacy + V7) | Confusion in ops metrics | Document only | Unify later | **MONITOR** |

**No BLOCK VPS items** after Fix 1 + NOTE rows + integrity PASS.

---

## SECTION 5: DATA INTEGRITY CHECKS (LIVE DB)

Run: `node ./node_modules/tsx/dist/cli.mjs scripts/audit-v5-data.ts`

| # | Check | Result | Detail |
|---|-------|--------|--------|
| 1 | `canRecommend: true` AND Sharpe < 0 | **PASS** | 0 dangerous rows |
| 2 | Latest plan BUY with blocked ISIN | **PASS** | No IE00B14X4T88 BUY |
| 3 | `predictedReturn > 50%` | **PASS** | 0 rows |
| 4 | LifeGoal `targetAmountCzk = 0` | **PASS** | 0 broken goals |
| 5 | AppSettings | **WARNING** | `strategyWeights`: present; `rebalancerHistory`: **undefined** on Prisma read — apply migration `20260523120000`; `emergencyFundTarget`: **200000** ✅ |

**Car goal balance:** `computeGoalCurrentAmount` returns **3000** (parked NOTE) — verified via goals engine audit output.

---

## SECTION 6: KNOWN ISSUES — FINAL STATUS (V1→V5)

| Issue | Type | V1 | V5 |
|-------|------|----|-----|
| Monthly plan recommends blocked bond | **Money** | ❌ | ✅ NOTE row |
| Blocked BUY without UI warning | **Money** | ❌ | ✅ On hold |
| `registerRebalancerRoutes` not called | **Blocker** | — | ✅ Line 172 |
| UPGRADE heldScore 0 false positives | **Money** | — | ✅ Fixed |
| EUR bond in Car plan | **Money** | ❌ v3 | ✅ NOTE |
| Portfolio X-Ray missing deployment/this-month | Cosmetic | ❌ v3 | ✅ |
| Equity drift empty card | Cosmetic | — | ✅ CSS/layout fix |
| MSCI World vol1yr ~43% | **Data** | — | ✅ ~10.4% |
| `rebalancerHistory` migration | **Ops** | — | ⚠️ Apply on VPS |
| MC Wealth 24.1% headline | **Money** | ⚠️ | ⚠️ Caution only |
| 14 outcomes strategyId null | **Learning** | — | ⚠️ 54/68 backfilled |
| Czech library without metrics | **Data** | — | ⚠️ Week 1 cron |
| LU168 low DQ but approved | **Money** | — | ⚠️ Monitor |
| Dual outcome tables | **Ops** | ⚠️ | ⚠️ Backlog |
| Legacy Settings + AppSettings | **Ops** | ⚠️ | ⚠️ Backlog |
| `GET /api/deployment/portfolio-diversification` unused on deployment tab | Cosmetic | — | 📋 Backlog |
| Demo account names | Cosmetic | ⚠️ | ⚠️ Cleanup migration exists |
| Insight cache partial | Cosmetic | ⚠️ | ⚠️ |
| Finances income sync | Cosmetic | ⚠️ | ⚠️ |

---

## SECTION 7: VPS READINESS VERDICT

### BLOCKING (must fix before VPS)

**None** in source + live integrity, provided:

1. Deploy build that includes **`registerRebalancerRoutes(app)`** (line 172).  
2. Run **`prisma migrate deploy`** so `rebalancerHistory` and `NOTE` enum exist.

### NON-BLOCKING (post-VPS)

- Wire deployment tab to `portfolio-diversification` API.  
- MC conservative default for Wealth display.  
- Backfill remaining 14 `strategyId` null outcomes manually or improve heuristics.  
- Unify legacy vs V7 outcome evaluation.  
- Path B Macro Regime enhancements.

### VERDICT

## ⚠️ READY WITH CAVEATS

PIE V7 is **safe to deploy** for a single-user VPS with manual George execution, given:

**Caveats**

1. Run migrations on VPS (`NOTE`, `rebalancerHistory`).  
2. Confirm `rebalancerHistory` reads as JSON array after migrate.  
3. User understands Rebalancer **Execute** = audit log only.  
4. Monitor **LU1681043599** (DQ 10, approved) and **Wealth MC** hot return.  
5. Czech fund metrics populate after NAV/price pipeline (days, not minutes).

**Not** ❌ NOT READY — no open money-risk blocker in plan generation.

### Minimum smoke test after VPS deploy

```bash
curl -sf http://127.0.0.1:3003/healthz
curl -sf http://127.0.0.1:3003/api/rebalancer/analysis | head -c 200
curl -sf http://127.0.0.1:3003/api/intelligence/fund/IE00B4L5Y983 | grep volatility1yr
curl -sf http://127.0.0.1:3003/api/library | grep CZ0008472248
# UI: /this-month — NOTE for Car; /deployment — Rebalancer equity 49% / 65% / -15.7pp
```

---

## SECTION 8: POST-VPS ROADMAP

1. **Czech NAV → PriceHistory → metrics** — unlock real Sharpe/scores for 11 holdings (highest impact on rebalancer quality).  
2. **Monte Carlo conservative headline** for Wealth goal (reduce overconfidence).  
3. **Path B — Macro Regime** — richer regime-aware allocation (not required for safe VPS).  
4. **Learning loop first full eval (June 2026)** — verify weights update; tune strategy backfill for remaining 14 rows.  
5. **Portfolio diversification on deployment tab** — surface overlap without opening portfolio page.  
6. **Unify outcome evaluation** — retire duplicate legacy daily vs V7 monthly semantics.  
7. **External API / mobile** — only after core loop stable on VPS.

---

*End of Wiring Audit v5 (Final).*

# PIE V7 — Backend vs Frontend Wiring Audit v3

> Generated: **2026-05-22** (post Monte Carlo, conviction gates, library rebuild, self-learning).  
> Route scan: `node ./node_modules/tsx/dist/cli.mjs scripts/audit-wiring.ts`  
> Live checks: `scripts/audit-v3-data.ts`, manual grep of `src/dashboard/scripts/*.js`

---

## EXECUTIVE SUMMARY

| Metric | V1 | V2 | V3 | Change V2→V3 |
|--------|----|----|-----|--------------|
| Total API routes | 191 | 198 | **202** | +4 |
| Routes with no UI | 37 | 39 | **37** | −2 |
| Intelligence layers (product) | 8 | 10 modules | **7 layers** (+support modules) | Reframed |
| Wisdom strategies | 15 | 24 | **24** | — |
| AI hard failures (throws) | 2 | 0 | **0** | — |
| System health checks | 15/20 | 15/20 | **15/20** | — |
| Known open issues | 7 | 7 | **9** | +2 new money-risk items |

| V3 detail | Count |
|-----------|------:|
| Routes **PARTIAL** (parent path only) | 57 |
| Library instruments | 31 |
| Conviction-blocked funds | 13 |
| Learning outcomes tracked | 65 |
| New routes wired to UI | 4 of 4 critical 🆕 |

---

## SECTION 1: NEW ROUTES vs UI (since v2)

| Route | In UI? | Consumer | Verdict |
|-------|--------|----------|---------|
| `GET /api/goals/monte-carlo` 🆕 | **YES** | `goals.js` | Wired |
| `GET /api/goals/:id/monte-carlo` 🆕 | PARTIAL | Parent `/api/goals/monte-carlo` used | OK |
| `GET /api/intelligence/learning/accuracy` (extended) 🆕 | **YES** | `learning.js`, `this-month.js` (snippet) | Wired |
| `POST /api/intelligence/learning/simulate-evaluation` 🆕 | **YES** | `settings.js` (System) | Wired (dry-run) |
| `POST /api/intelligence/library/import-history` 🆕 | **YES** | `settings.js` | Wired |
| `POST /api/library/refresh-scores` | NO | Cron `library-scores-monthly` only | **Intentional** backend/cron |
| `GET /api/deployment/auto-recommend` (enhanced) | **YES** | `deployment.js` | Wired |

### Other 🆕 intelligence routes still backend-only

| Route | UI | Notes |
|-------|-----|--------|
| `POST /api/intelligence/learning/evaluate` | NO | Cron `learning-loop-monthly` — **intentional** |
| `GET /api/deployment/portfolio-diversification` | NO | Used inside `wealthDeployment.ts` only — **gap** (medium) |

---

## SECTION 2: INTELLIGENCE MODULES vs UI (updated)

| Module | UI coverage (est.) | Visible today | Not shown in UI |
|--------|-------------------:|---------------|-----------------|
| Layer 0 Library metrics | ~75% | `/library` return source, DQ badge | `return3yrSource`, `yearHigh`/`yearLow`, `outcomeScore` on instruments |
| Layer 1 Fund intelligence | ~70% | `/portfolio` cards, Sharpe in library | `correlationMap` detail, `POST /funds/refresh` |
| Layer 2 Portfolio X-Ray | ~40% | Overview banner + toggle | Deployment, this-month, goals |
| Layer 3 Conviction | ~65% | Deployment, plan row flags | **Blocked ISIN still in plan table**; no conviction column on this-month grid |
| Layer 4 Monte Carlo | ~85% | Goals: on-time %, P10/P50/P90, caution | `probabilityByHorizon` (secondary); wealth MC block on goals page only |
| Layer 5 Stress test | ~50% | Goals stress delays | Not on overview/deployment |
| Layer 6 Learning | ~80% | Learning page tables + simulate | `POST /evaluate`; per-strategy fired counts (0 until strategyId backfill) |
| Wisdom (24) | ~75% | This-month, goals per-goal | Full list page; **strategy weight** only on learning table |
| Trust layer | ~90% | This-month | Deployment |
| Smart insights | ~90% | All pages via `intelligenceUi.js` | — |
| Deployment engine | ~85% | `/deployment` | Plan history API |

### Critical UI checks (v3)

| Check | Result |
|-------|--------|
| Monte Carlo conservative path in `goals.js` | ✅ `conservativeP50Date` bar + return caution |
| Conviction on deployment page | ✅ Via auto-recommend payload |
| Conviction on this-month page | ⚠️ Partial (`riskFlags` / scores if present on rows) |
| Fund `dataQuality` in library | ✅ DQ badge |
| Portfolio X-Ray on overview | ✅ `renderXRayBanner` |
| Portfolio X-Ray on deployment | ❌ Not rendered |
| Strategy weights on learning page | ✅ Table column `weight` |
| `outcomeScore` on library instruments | ❌ Only via learning fund table |
| `return1yrSource` badge | ✅ `library.js` |
| `yearHigh` / `yearLow` | ❌ |

---

## SECTION 3: GAPS FOUND — PRIORITIZED

| # | Gap | Severity | Effort | Action |
|---|-----|----------|--------|--------|
| 1 | **Monthly plan can recommend blocked bond `IE00B14X4T88`** when no alternative in category (`resolveFundWithConviction` fallback) | **HIGH** | MEDIUM | **FIX BEFORE VPS** — hard-block BUY or swap ISIN in planner |
| 2 | User may execute stale plan row without reading conviction / `riskFlags` | **HIGH** | SMALL | **FIX BEFORE VPS** — hide or reject blocked BUY in UI |
| 3 | Long-term Wealth MC uses 24.1% recent return; caution shown but sim still bullish | MEDIUM | SMALL | **FIX BEFORE VPS** — default conservative sim for display headline |
| 4 | `GET /api/deployment/portfolio-diversification` not in UI | MEDIUM | SMALL | BACKLOG or add to deployment page |
| 5 | Dual outcome systems (legacy daily + V7 monthly) | MEDIUM | LARGE | BACKLOG — document; avoid double-counting |
| 6 | `strategyId` null on existing 65 outcomes — learning weights inert until new plans | MEDIUM | MEDIUM | BACKLOG — backfill on next plan |
| 7 | Czech holdings not in library / PriceHistory — correlations ESTIMATED | MEDIUM | LARGE | BACKLOG — Erste → PriceHistory pipeline |
| 8 | `LU1681043599` stale price (192d) | LOW | SMALL | BACKLOG — refresh or delist |
| 9 | `return3yr` still SEEDED for all 31 | LOW | — | **INTENTIONAL** until 3y history |
| 10 | `POST /api/library/refresh-scores` no UI button | LOW | SMALL | INTENTIONAL (cron) |
| 11 | `GET /api/goals/insights` unused (goals uses `/api/wisdom/goal/:id`) | LOW | — | INTENTIONAL duplicate |

---

## SECTION 4: KNOWN ISSUES — STATUS UPDATE

| Issue | V2 | V3 |
|-------|-----|-----|
| Dual outcome tables | ⚠️ Partial | ⚠️ **Partial** — V7 + legacy daily cron both active |
| Legacy Settings + AppSettings | ⚠️ Partial | ⚠️ **Partial** — dual write on save |
| Insight cache in-memory | ⚠️ Partial | ⚠️ **Partial** — dismiss/acted in DB |
| Goal `currentAmountCzk` | ✅ Fixed | ✅ **Fixed** |
| Trust layer hardcoded income | ✅ Fixed | ✅ **Fixed** |
| Shell health polling | ⚠️ Improved | ⚠️ **Improved** |
| Finances income sync | ⚠️ Partial | ⚠️ **Partial** |
| Account "NRE (demo)" | ⚠️ Partial | ⚠️ **Partial** — cleanup API exists |
| 🆕 Monthly plan vs conviction gate | — | ❌ **OPEN** — see Gap #1 |
| 🆕 MC S&P500 24.1% recent return | — | ⚠️ **Partial** — caution UI only |
| 🆕 EUR bond in Car goal plan row | — | ❌ **OPEN** — IE00B14X4T88 |
| 🆕 return3yr SEEDED | — | ⚠️ **Partial** — self-resolves with time |
| 🆕 MSCI World vol spike (sparse data) | — | ⚠️ **Watch** — verify vol series |
| 🆕 CZ* funds ESTIMATED correlation | — | ⚠️ **Partial** |
| 🆕 Amundi World II stale price | — | ⚠️ **Partial** |

---

## SECTION 5: DEPLOYMENT READINESS — V3

| Item | Status | Notes |
|------|--------|--------|
| Monte Carlo API &lt; 2s (5 goals) | ✅ Ready | ~1–15s cold; cache 1h |
| Library price refresh | ✅ Ready | 29/31 COMPUTED; cron registered |
| Conviction gate in deployment | ✅ Ready | 13 blocked; auto-recommend respects |
| Conviction gate in **monthly plan** | ❌ **Blocking** | Blocked ISIN can appear |
| `AppSettings.strategyWeights` | ✅ Ready | `{}` initialized |
| Learning loop scheduled | ✅ Ready | 2026-06-16 first batch; monthly cron |
| Hardcoded library returns | ⚠️ Needs attention | `return3yr` seeded; 1 stale ticker |
| `tsc --noEmit` | ✅ Ready | Passes on 2026-05-22 |
| Migrations applied | ✅ Ready | Through `20260523020000_*` |
| AI router fallbacks | ✅ Ready | 0 hard-fail call sites in v2 audit |

---

## SECTION 6: RECOMMENDED SPRINT ORDER

### 1. Fix immediately (blocks VPS / can lose money)

1. **Planner conviction hard-block** — if `!canRecommend`, do not emit BUY with that ISIN; force `resolveFundWithConviction` to return null or next category pick; surface HOLD in plan.
2. **This-month UI** — strikethrough or hide BUY rows where `convictionScore < 60` or `riskFlags` contains BLOCKED.
3. Re-verify Car Down Payment plan row ISIN after fix (should not be `IE00B14X4T88`).

### 2. Fix before VPS (trust / quality)

4. Monte Carlo headline: consider showing conservative P50 as secondary default for goals with return &gt; 15%.
5. Backfill `strategyId` on `recordPlanRecommendations` for new plans (already coded; affects future learning).
6. Refresh or exclude `LU1681043599` from recommendations.

### 3. Build next (Path B or C)

- **Path B — Macro Regime:** wire regime into planner confidence and deployment sizing.
- **Path C — Smart Rebalancer:** close loop between overview X-Ray gap and monthly plan.

### 4. Backlog

- Unify outcome tables; expose diversification endpoint on deployment UI; Erste NAV → PriceHistory; `yearHigh`/`yearLow` on library cards.

---

## APPENDIX: Simulate-evaluation sample (top 3)

Dry-run `POST /api/intelligence/learning/simulate-evaluation` (does not write DB):

| Fund | Action | Actual % | Score |
|------|--------|----------|------:|
| iShares EUR High Yield Corp Bond | BUY | 0.1 | 75 |
| Vanguard S&P 500 UCITS ETF | BUY | 0.8 | 77 |
| Corporate Bonds (CZ holding) | BUY | 0.2 | 75 |

`wouldEvaluate: 65` · `projectedAccuracy: estimated 54–70%` (35 priced outcomes)

---

## APPENDIX: Re-run commands

```bash
node ./node_modules/tsx/dist/cli.mjs scripts/audit-wiring.ts
node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/audit-v3-data.ts
node node_modules/typescript/bin/tsc --noEmit
```

---

*End of Wiring Audit v3*

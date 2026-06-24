# PIE V7 — Wiring Audit v6

**Generated:** 2026-06-06  
**Live DB:** `artha_v7`  
**Audit script:** `scripts/audit-v6-data.ts`

---

## EXECUTIVE SUMMARY V1–V6

| Version | Theme | Key deliverable | Verdict |
|---------|-------|-----------------|---------|
| V1 | Initial PIE | Core planner + dashboard | Alpha |
| V2 | Goals engine | Life goals, allocation | Beta |
| V3 | Intelligence layer | Fund cards, conviction | Beta |
| V4 | Smart Rebalancer | Drift + consolidation | Pre-VPS |
| V5 | Pre-VPS sprint | 7 fixes, library seed, rebalancer routes | READY WITH CAVEATS |
| **V6** | **Unified command** | `monthlyCommand.ts`, checklist UI, fund doc | **READY** |

### V6 changes (wiring)

| Wire | From | To | Status |
|------|------|-----|--------|
| Unified payload | `cfoRoutes.ts` GET `/api/this-month` | `buildMonthlyCommandBundle()` | ✅ Live |
| Deployment slice | `autoDeployment.ts` | `monthlyCommand.ts` | ✅ Parallel |
| India context | `buildIndiaOptions()` + situation | `monthlyCommand.ts` | ✅ |
| Portfolio X-Ray | `getDeploymentContext()` | API + UI banner | ✅ |
| Library prices | `GET /api/library` | George instructions UI | ✅ v6 |
| Goals skip | `allocationPlanner.ts` | COMPLETED goals no BUY | ✅ v6 |
| Rebalancer | `server.ts:172` | `registerRebalancerRoutes` | ✅ v5 |

---

## SECTION 1: MONEY-RISK GAPS v6

Only issues that could cause **wrong investment decisions**.

### Is fund selection trustworthy?

| Question | Answer | Evidence |
|----------|--------|----------|
| Blocked fund in active plan BUY? | **No** | Integrity check PASS (2026-06-06) |
| Negative Sharpe fund recommended? | **No** | Sharpe < 0 → conviction 0 |
| Seeded-data fund with HIGH conviction in plan? | **No** | Plan uses IE00B3XXRP09, IE00B4X0QJ59 (COMPUTED) |
| Czech CZ* fund as new BUY? | **No** | Redirects to UCITS when job transition active |
| Emergency fund over-contribution? | **Fixed v6** | COMPLETED goals skipped in planner + INFO card in UI |

### Remaining money-risk items (non-blocking)

1. **MSCI Europe at conviction 60** — exactly at gate; acceptable for EUR sleeve but lowest trust tier in active deploy.
2. **6 library funds with DQ=30, conv=70** — not in current plan; monitor if planner goal matching changes.
3. **George limit price** — UI uses library `lastPriceEur × 1.02`; user must verify live NAV before order.

### Risk verdict: **LOW** — no blocked ISINs in plan, COMPUTED data on all active BUYs.

---

## SECTION 2: UI GAPS (what user can / cannot see)

Based on v6 checklist UI rebuild:

| Capability | v5 | v6 |
|------------|----|----|
| Identify fund to buy in George | Partial (ISIN buried) | ✅ Fund name headline + ISIN copy |
| ISIN explained | Tiny grey text | ✅ Monospace button, click-to-copy |
| George search term | Missing | ✅ Ticker map (VUSA, IMEU, etc.) |
| George order guidance | Missing | ✅ Expandable: units, limit €, approx Kč |
| Unit counts | Missing | ✅ `floor(amountCzk / (priceEur × FX))` |
| Price guidance | Missing | ✅ Limit = price × 1.02 |
| Conviction clarity | "AI analysis pending" | ✅ 🟢/🟡/🔴 badge + Sharpe/TER line |
| Emergency Fund confusion | BUY with Done/Skip | ✅ INFO card, no actions |
| Idle money impact | Stats line | ✅ Banner with opp cost Kč/year |
| Action grouping | Mixed list | ✅ 4 groups: Housekeeping → Savings → SIP → India |
| S&P encoding bug | S&amp;P visible | ✅ `plainText()` decode |
| DCA name wrapping | Broken flex | ✅ Grid headline row |

### Remaining UI gaps

1. **DCA Done/Skip** — local only (not persisted); acceptable for savings deploy tracking.
2. **Multi-fund salary plan** — current June plan has 1 BUY row; UI supports many when plan regenerates.
3. **Mobile** — responsive grid; George instructions may need scroll on small screens.

---

## SECTION 3: VPS READINESS VERDICT

| Gate | Result |
|------|--------|
| API unified command | PASS |
| Fund integrity | PASS |
| TypeScript | PASS |
| UI execution guidance | PASS (v6) |
| DB migration rebalancerHistory | VERIFY on deploy |
| Regenerate plan post-deploy | RECOMMENDED |

## Final binary verdict: **READY**

Deploy to VPS. After `prisma migrate deploy`, restart server, delete PROPOSED June plan, regenerate to apply v6 planner redirects and fresh conviction metadata.

---

*End of Wiring Audit v6*

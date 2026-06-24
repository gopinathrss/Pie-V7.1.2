# PIE V7 — Architecture V8 (Post Bug-Fix Verification)

**Generated:** 2026-06-06  
**Version:** V7.7.0 (`package.json` 7.0.0 + v8 verification tag)  
**Purpose:** Final VPS-focused architecture snapshot after bug-fix sprint. Fresh read — not copied from V7.

---

## 1. SYSTEM OVERVIEW v8

### Intelligence layers (8)

| Layer | Module | v8 status |
|-------|--------|-----------|
| 1. Data | `instrumentLibrary`, `libraryMetrics`, Prisma holdings/accounts | **Live** — 42 instruments, prices fresh |
| 2. Portfolio math | `portfolioXRay`, `calculations` | **Live** |
| 3. Goals | `goalsEngine` | **Live** — reality check, surplus routing fixed |
| 4. Conviction | `fundConviction.ts` (floor 70, Europe 60) | **Live** — 14 approved / 28 blocked |
| 5. Planner | `allocationPlanner.ts` | **Live** — Emergency auto-zero, USD dedup |
| 6. Deployment | `wealthDeployment`, `autoDeployment`, `dcaExecution` | **Live** — calendar DCA, unified tracking |
| 7. Learning | `learningLoop`, `strategyLearning` | **Live** — 2 null strategyId (122/124 linked) |
| 8. Wisdom / trust | `wisdomEngine`, `trustLayer` | **Live** — AI fallback safe, logs redacted |

### Tier 1+2+3 features

| Feature | Status |
|---------|--------|
| Cost of inaction | **Complete** — math verified |
| Goal reality check | **Complete** — dynamic STRETCH % |
| Apply recommended config | **Complete** — name/category lookup |
| MSCI Europe explanation card | **Complete** — plain S&P text |
| NRO optimization | **Complete** — NRI-friendly platforms |
| Plan execution persistence | **Complete** — DB-backed Done |
| Pension context | **Complete** — 2026 DPS rules + disclaimer |
| Price refresh health | **Complete** — canRecommend-only CRITICAL |
| DCA execution log | **Complete** — calendar monthIndex |
| Nifty 50 SIP in NRO card | **Complete** |

### Bug fixes (14/14 confirmed)

All items from `PIE-V7-BUG-REPORT.md` verified FIXED in source + live audit (see `WIRING-AUDIT-V8.md` Section 1).

Additional fix (v7 sprint, not numbered): **money leakage** — surplus investable now routes to non–fully-funded goals only (`goalsEngine.ts` surplus filter).

---

## 2. LIVE DB STATE

Source: `scripts/audit-v7-data.ts` run 2026-06-06T21:09:42Z.

| Domain | Value |
|--------|-------|
| **Goals** | Emergency Fund: ACTIVE, contrib=0, current=620k, target=Jul 2026, OK. Long Term Invest: ACTIVE, contrib=25k, current=831k, target=2040, OK. Marriage/Property/Car **not in DB**. |
| **OpenAI** | `ai.openai`, `isDefault=true`, enabled |
| **Library** | 42 total — **14 approved**, **28 blocked**, floor=70 |
| **S&P500** (IE00B3XXRP09) | lastPriceDate 2026-06-05 (**1 day**) |
| **MSCI World** volatility | **10.44%** (fixed from 43% outlier) |
| **Latest plan** (2026-06) | 2 SELLs, 1 BUY (Long Term 54,047 CZK, S&P500), 9 HOLDs |
| **Learning** | 124 outcomes, **2 null strategyId**, 0 evaluated |
| **DCA** | Log 2026-06, monthIndex=1, PENDING, planned=136,533 |
| **AppSettings** | strategyWeights ✓, rebalancerHistory ✓, priceRefreshStatus ✓ |
| **System health** | **HEALTHY** (bundle + price refresh) |

**Audit verdict:** 20/20 checks passed — `VERDICT: READY FOR VPS`

---

## 3. MONEY FLOW VERIFICATION

### Current salary plan (June 2026)

| Metric | CZK |
|--------|-----|
| `investableCzk` (plan field) | **54,047** |
| Sum of BUY `amountCzk` | **54,047** (1 row: Long Term Invest → IE00B3XXRP09) |
| Gap | **0 (0%)** |

**Conclusion:** No leakage. Surplus after Emergency (fully funded) flows entirely to Long Term Invest via `calculateGoalAllocation` surplus routing fix.

### Path summary

```
Salary → fixed/reserved → emergencyTopup (0, over-funded) → investable 54,047
  → goal allocation → 1 BUY row 54,047 → conviction gate (100) → persisted plan
```

Deployment DCA (620k class) is separate: 136,533/month × 3 via `DcaExecutionLog`.

---

## 4. FUND CONVICTION TABLE v8

Computed at runtime (`computeFundConviction` + `FundIntelligenceCard`). Summary from live audit:

**Approved (14):** All fresh ≤7d, none with Sharpe < 0, none with DQ < 30 while approved.

| ISIN | Name (trunc) | Sharpe | DQ | Conv | canRec |
|------|--------------|--------|-----|------|--------|
| IE00B3XXRP09 | Vanguard S&P 500 | 1.57 | 100 | 100 | ✓ |
| IE00B4L5Y983 | iShares Core MSCI World | 2.02 | 100 | 70 | ✓ |
| IE00B2Q88X52 | iShares Physical Gold ETC | 1.28 | 75 | 70 | ✓ |
| IE00B5BMR087 | iShares Physical Gold | 1.28 | 75 | 70 | ✓ |
| IE00B14X4S71 | MSCI AC Far East ex-Japan | 2.46 | 30 | 70 | ✓ |
| … | (+ 9 more approved) | | | | ✓ |

**Blocked examples (not anomalies):**

| ISIN | Sharpe | DQ | Note |
|------|--------|-----|------|
| IE00B4WXJJ64 | -0.92 | 25 | Blocked, 2445d stale — **ignored** by health (not canRecommend) |
| LU0908500753 | 1.05 | 30 | conv=60, below floor 70 |
| IE00B14X4T88 | -0.48 | 75 | Negative Sharpe, blocked |

**Anomaly scan:** 0 CRITICAL, 0 WARN on approved set.

---

## 5. COMPLETE VPS DEPLOYMENT STEPS

### Server requirements

| Resource | Minimum |
|----------|---------|
| OS | Ubuntu 22.04+ or Debian 12 |
| RAM | 2 GB (512 MB Node heap configured) |
| Disk | 20 GB SSD (DB + logs + backups) |
| CPU | 2 vCPU |
| Node | 20.x LTS |
| PostgreSQL | 15+ |

### 1. System packages

```bash
sudo apt update && sudo apt install -y postgresql postgresql-contrib nginx curl git
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2
```

### 2. PostgreSQL

```bash
sudo -u postgres psql <<'SQL'
CREATE USER pie_app WITH PASSWORD 'STRONG_PASSWORD';
CREATE DATABASE pie_personal OWNER pie_app;
GRANT ALL PRIVILEGES ON DATABASE pie_personal TO pie_app;
SQL
```

### 3. Application deploy

```bash
sudo mkdir -p /opt/pie && sudo chown $USER:$USER /opt/pie
cd /opt/pie
git clone <REPO_URL> .
npm ci
cp .env.production.example .env
# Edit .env — see variables below
openssl rand -hex 32   # → SESSION_SECRET
npx prisma migrate deploy
npx prisma generate
npm run build
```

### 4. Environment variables (required)

```env
NODE_ENV=production
PORT=3002
DATABASE_URL=postgresql://pie_app:PASSWORD@127.0.0.1:5432/pie_personal
SESSION_SECRET=<32+ random hex>
PIE_PUBLIC_URL=https://your-domain.com
PIE_SECRET_KEY_PATH=/var/lib/pie/secret.key
```

Optional: `OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `EXCHANGERATE_API_KEY`

### 5. PM2

```bash
pm2 start npm --name pie -- start
pm2 save
pm2 startup
```

### 6. Reverse proxy (nginx example)

```nginx
server {
  listen 443 ssl http2;
  server_name your-domain.com;
  location / {
    proxy_pass http://127.0.0.1:3002;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
  }
}
```

### 7. First-run smoke tests

```bash
curl -s http://127.0.0.1:3002/healthz
curl -s http://127.0.0.1:3002/api/system/health
node ./node_modules/tsx/dist/cli.mjs scripts/audit-v7-data.ts
curl -X POST http://127.0.0.1:3002/api/system/apply-recommended-config
curl -X POST http://127.0.0.1:3002/api/intelligence/learning/backfill-strategy-ids
curl -X POST http://127.0.0.1:3002/api/intelligence/library/refresh-prices
```

Browser: `https://your-domain.com/this-month` — plan loads, no Loading hang, HEALTHY banner.

---

## 6. POST-VPS FIRST ACTIONS (30 minutes)

| # | Action | Command / check |
|---|--------|-----------------|
| 1 | Health | `curl /healthz` → 200; logs show `[Scheduler] All jobs scheduled` |
| 2 | Config | `POST /api/system/apply-recommended-config` |
| 3 | Plan | Settings → generate plan OR `POST /api/this-month/generate-now` |
| 4 | Learning | `POST /api/intelligence/learning/backfill-strategy-ids` |
| 5 | Prices | `POST /api/intelligence/library/refresh-prices` |
| 6 | UI | Open `/this-month` — inaction card, DCA 1/3, conviction badges, Kč labels |
| 7 | Scheduler | Confirm cron ledger entries in logs; weekday 18:00 price refresh registered |

**Success criteria:** audit script 20/20 PASS, `systemHealth=HEALTHY`, BUY sum = investableCzk.

---

**Architecture V8 verdict:** System is production-ready. No open money-risk or CRITICAL data issues.

/**
 * PIE V7 — Backend vs Frontend wiring audit.
 * Run: npx tsx scripts/audit-wiring.ts
 */
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(__dirname, '..')
const API_DIR = path.join(ROOT, 'src', 'api')
const DASH_SCRIPTS = path.join(ROOT, 'src', 'dashboard', 'scripts')
const DASH_HTML = path.join(ROOT, 'src', 'dashboard')
const SCHEMA = path.join(ROOT, 'prisma', 'schema.prisma')
const SCHEDULER = path.join(ROOT, 'src', 'lib', 'scheduler.ts')
const OUT = path.join(ROOT, 'docs', process.argv[2] === '--v2' ? 'WIRING-AUDIT-V2.md' : 'WIRING-AUDIT.md')

type RouteRow = {
  method: string
  path: string
  file: string
}

type UiRef = { file: string; paths: string[] }

const ROUTE_FILES = [
  'server.ts',
  'cfoRoutes.ts',
  'goalsRoutes.ts',
  'wisdomRoutes.ts',
  'insightsRoutes.ts',
  'strategyRoutes.ts',
  'capitalEfficiencyRoutes.ts',
  'appSettingsRoutes.ts',
  'dashboardAuthRoutes.ts',
  'googleMailOAuthRoutes.ts',
  'integrationsRoutes.ts',
  'emailIngestionRoutes.ts',
  'excelImportRoutes.ts',
  'deploymentRoutes.ts'
]

const ROUTE_RE =
  /app\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g

const UI_API_RE =
  /['"`](\/api\/[^'"`?]+)['"`]|['"`](\/reports\/[^'"`?]+)['"`]/g

const HTML_PAGE_BY_SCRIPT: Record<string, string> = {
  'overview.js': 'index.html',
  'this-month.js': 'this-month.html',
  'deployment.js': 'deployment.html',
  'learning.js': 'learning.html',
  'goals.js': 'goals.html',
  'finances.js': 'finances.html',
  'portfolio.js': 'portfolio.html',
  'accounts.js': 'accounts.html',
  'india.js': 'india.html',
  'alerts.js': 'alerts.html',
  'reports.js': 'reports.html',
  'settings.js': 'settings.html',
  'intelligence.js': 'intelligence.html',
  'intelligenceUi.js': 'intelligence.html',
  'smartInsightsPage.js': 'intelligence.html',
  'library.js': 'library.html',
  'backtest.js': 'backtest.html',
  'patterns.js': 'patterns.html',
  'tax-calendar.js': 'tax-calendar.html',
  'onboarding.js': 'onboarding.html',
  'login.js': 'login.html',
  'forgot-password.js': 'forgot-password.html',
  'reset-password.js': 'reset-password.html',
  'shell.js': '(all pages)',
  'theme.js': '(all pages)',
  'fetchJson.js': '(helper)'
}

function readText(p: string): string {
  return fs.readFileSync(p, 'utf8')
}

function listFiles(dir: string, ext: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(ext))
    .map((f) => path.join(dir, f))
}

function extractRoutes(): RouteRow[] {
  const rows: RouteRow[] = []
  for (const name of ROUTE_FILES) {
    const fp = path.join(API_DIR, name)
    if (!fs.existsSync(fp)) continue
    const text = readText(fp)
    let m: RegExpExecArray | null
    ROUTE_RE.lastIndex = 0
    while ((m = ROUTE_RE.exec(text)) !== null) {
      const p = m[2]
      if (!p.startsWith('/api') && !p.startsWith('/reports')) continue
      if (p === '/profile') continue
      rows.push({ method: m[1].toUpperCase(), path: p, file: name })
    }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
}

function extractUiRefs(): UiRef[] {
  const refs: UiRef[] = []
  for (const fp of listFiles(DASH_SCRIPTS, '.js')) {
    const text = readText(fp)
    const paths = new Set<string>()
    let m: RegExpExecArray | null
    UI_API_RE.lastIndex = 0
    while ((m = UI_API_RE.exec(text)) !== null) {
      let p = m[1] ?? m[2]
      if (!p) continue
      p = p.replace(/\$\{[^}]+\}/g, ':param')
      p = p.replace(/' \+ encodeURIComponent\([^)]+\)/g, '/:param')
      paths.add(p.split('?')[0])
    }
    refs.push({ file: path.basename(fp), paths: [...paths].sort() })
  }
  return refs
}

function staticPrefix(route: string): string {
  const idx = route.indexOf('/:')
  return idx === -1 ? route : route.slice(0, idx)
}

function routeMatchesUiPath(route: string, uiPath: string): boolean {
  const r = route.split('?')[0]
  const u = uiPath.split('?')[0]
  if (r === u) return true
  if (u.startsWith(r + '/') || r.startsWith(u + '/')) return true
  const rs = staticPrefix(r)
  if (u === rs) return true
  if (u.startsWith(rs + '/')) return true
  if (rs.length >= 10 && u.startsWith(rs)) return true
  return false
}

function findUiConsumers(
  route: string,
  uiRefs: UiRef[]
): { status: 'YES' | 'NO' | 'PARTIAL'; files: string[] } {
  const files = new Set<string>()
  let exactOrFull = false
  let prefixOnly = false

  for (const ref of uiRefs) {
    for (const p of ref.paths) {
      if (p === route) {
        exactOrFull = true
        files.add(ref.file)
      } else if (routeMatchesUiPath(route, p)) {
        files.add(ref.file)
        if (p !== route && staticPrefix(route) !== p) prefixOnly = true
      }
    }
  }

  if (files.size === 0) return { status: 'NO', files: [] }
  if (exactOrFull) return { status: 'YES', files: [...files].sort() }
  if (prefixOnly && staticPrefix(route).length < route.length) {
    return { status: 'PARTIAL', files: [...files].sort() }
  }
  return { status: 'YES', files: [...files].sort() }
}

function parseModelFields(modelName: string): { field: string; optional: boolean }[] {
  const schema = readText(SCHEMA)
  const re = new RegExp(`model ${modelName} \\{([\\s\\S]*?)\\n\\}`, 'm')
  const block = schema.match(re)?.[1] ?? ''
  const fields: { field: string; optional: boolean }[] = []
  for (const line of block.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('//') || t.startsWith('@@') || t.startsWith('///')) continue
    if (/^(id|String|Int|Boolean|Decimal|DateTime|Json|Float|AccountRole|PlanRowKind)/.test(t)) continue
    const m = t.match(/^(\w+)\s+/)
    if (!m) continue
    const name = m[1]
    if (['createdAt', 'updatedAt'].includes(name)) continue
    fields.push({ field: name, optional: t.includes('?') || t.includes('@default') })
  }
  return fields
}

function scanForFieldInUi(field: string, model: string): boolean {
  const needles = [field, field.replace(/Czk$/, ''), field.replace(/Pct$/, '')]
  const files = [
    ...listFiles(DASH_SCRIPTS, '.js'),
    path.join(DASH_HTML, 'settings.html'),
    path.join(DASH_HTML, 'finances.html'),
    path.join(DASH_HTML, 'onboarding.html')
  ]
  for (const fp of files) {
    if (!fs.existsSync(fp)) continue
    const text = readText(fp)
    for (const n of needles) {
      if (n.length < 3) continue
      if (text.includes(n) || text.includes(`'${n}'`) || text.includes(`"${n}"`)) return true
      const camel = n.replace(/([A-Z])/g, '_$1').toLowerCase()
      if (text.includes(camel)) return true
    }
    if (model === 'UserProfile') {
      const map: Record<string, string[]> = {
        monthlyNetIncomeCzk: ['p_income', 'monthlyNetIncome'],
        salaryDayOfMonth: ['p_salary_day', 'salaryDay'],
        sipDayOfMonth: ['p_sip_day', 'sipDay'],
        emergencyFundTarget: ['p_emergency', 'p_emg', 'emergencyFund'],
        retirementAge: ['p_ret_age', 'retirementAge'],
        retirementMonthlyExpense: ['p_ret_exp', 'retirementMonthly'],
        fullName: ['p_name', 'fullName'],
        dateOfBirth: ['p_dob', 'dateOfBirth'],
        homeCurrency: ['p_currency', 'homeCurrency'],
        taxResidency: ['p_tax', 'taxResidency'],
        riskProfile: ['p_risk', 'riskProfile', 'as_risk']
      }
      if (map[field]?.some((k) => text.includes(k))) return true
    }
    if (model === 'AppSettings') {
      const map: Record<string, string[]> = {
        themeMode: ['theme', 'as_theme'],
        displayCurrency: ['as_display_ccy', 'displayCurrency'],
        defaultAiProviderKey: ['ai_active', 'defaultAiProvider'],
        demoModeEnabled: ['d_enabled', 'demoMode'],
        demoPersona: ['d_persona', 'demoPersona'],
        alertsEnabled: ['n_alerts', 'alertsEnabled'],
        monthlyLetterEnabled: ['n_monthly', 'monthlyLetter'],
        confidenceEnabled: ['confidenceEnabled'],
        taxFreeWindowAllowsBuy: ['tax_window_buy'],
        minSellThresholdCzk: ['min-sell', 'minSellThreshold'],
        targetEquityPct: ['t_eq', 'targetEquity'],
        targetBondsPct: ['t_bd', 'targetBonds'],
        targetCashPct: ['t_cs', 'targetCash'],
        targetWealthCzk: ['as_target_wealth', 'targetWealth'],
        targetDate: ['as_target_date', 'targetDate'],
        timezone: ['as_timezone', 'timezone'],
        accentColor: ['as_accent', 'accentColor'],
        customCategories: ['as_categories', 'customCategories'],
        autoIngestEmails: ['autoIngest', 'auto_ingest'],
        dashboardAuthEnabled: ['as_dashboard_auth', 'dashboardAuth'],
        dismissedInsightIds: ['dismiss', '/api/insights'],
        actedInsightIds: ['acted', '/api/insights']
      }
      if (map[field]?.some((k) => text.includes(k))) return true
    }
  }
  return false
}

function scanSettingsLegacy(): { setting: string; model: string; hasUi: boolean; notes: string }[] {
  const legacyFields = [
    'alertEmail',
    'telegramChatId',
    'smtpHost',
    'smtpPort',
    'smtpUser',
    'smtpPass',
    'telegramBotToken',
    'openaiApiKey',
    'aiProvider',
    'imapHost',
    'imapUser',
    'imapPassword'
  ]
  return legacyFields.map((field) => ({
    setting: field,
    model: 'Settings (legacy)',
    hasUi: scanForFieldInUi(field, 'Settings'),
    notes: 'Stored in legacy Settings; merged at read with AppSettings'
  }))
}

type IntelModule = {
  module: string
  apiRoute: string
  page: string
  shown: string
  missing: string
  routeKeys: string[]
}

const INTEL_MODULES: IntelModule[] = [
  {
    module: 'M1 Macro Pulse',
    apiRoute: '/api/macro/pulse',
    page: 'this-month.html',
    shown: 'Macro summary text on This Month',
    missing: 'No dedicated macro page; no /macro/pulse/history chart; no manual refresh button',
    routeKeys: ['/api/macro/pulse', '/api/macro/pulse/history', '/api/macro/pulse/refresh']
  },
  {
    module: 'M2 Fund Intelligence',
    apiRoute: '/api/intelligence/fund/:isin',
    page: 'portfolio.html',
    shown: 'Fund badges via GET /api/intelligence/funds',
    missing: 'No full card drawer; no compare UI; no /funds/refresh button',
    routeKeys: [
      '/api/intelligence/fund/:isin',
      '/api/intelligence/fund/:isin/compare/:isin2',
      '/api/intelligence/funds',
      '/api/intelligence/funds/refresh'
    ]
  },
  {
    module: 'M3 Trust Layer',
    apiRoute: '(via /api/this-month)',
    page: 'this-month.html',
    shown: 'Row rationale, trust score, confidenceReason in plan',
    missing: 'GET /api/this-month/trust-breakdown not wired in JS',
    routeKeys: ['/api/this-month/trust-breakdown', '/api/this-month']
  },
  {
    module: 'M4 Confidence',
    apiRoute: '/api/intelligence/confidence',
    page: '—',
    shown: 'Health grade on overview (from /api/overview)',
    missing: 'Dedicated confidence report API not called from dashboard',
    routeKeys: ['/api/intelligence/confidence']
  },
  {
    module: 'M5 Situation',
    apiRoute: '/api/intelligence/situation/alerts',
    page: 'this-month.html',
    shown: 'Situation alerts strip + dismiss',
    missing: 'No situation profile editor; no /situation/evaluate button; GET /api/intelligence/situation unused',
    routeKeys: [
      '/api/intelligence/situation',
      '/api/intelligence/situation/alerts',
      '/api/intelligence/situation/profile',
      '/api/intelligence/situation/evaluate'
    ]
  },
  {
    module: 'M6 Learning',
    apiRoute: '/api/intelligence/learning/accuracy',
    page: 'this-month.html, intelligence.html',
    shown: 'Accuracy snippet on This Month; intelligence.js references outcomes',
    missing: 'No /learning/evaluate or /learning/insights UI; outcomes list partial via reports',
    routeKeys: [
      '/api/intelligence/learning/accuracy',
      '/api/intelligence/learning/outcomes',
      '/api/intelligence/learning/insights',
      '/api/intelligence/learning/evaluate'
    ]
  },
  {
    module: 'Goals Engine',
    apiRoute: '/api/goals',
    page: 'goals.html, overview.html, this-month.html',
    shown: 'CRUD, scenarios, allocation banners',
    missing: '/api/goals/wealth-snapshot, /goals/insights, /goals/refresh not in UI',
    routeKeys: [
      '/api/goals',
      '/api/goals/wealth-snapshot',
      '/api/goals/scenarios',
      '/api/goals/allocation',
      '/api/goals/insights',
      '/api/goals/refresh'
    ]
  },
  {
    module: 'Wisdom Library',
    apiRoute: '/api/wisdom/summary',
    page: 'this-month.html, goals.html',
    shown: 'Wisdom strip; per-goal wisdom panel',
    missing: 'GET /api/wisdom (full list) not used',
    routeKeys: ['/api/wisdom', '/api/wisdom/summary', '/api/wisdom/goal/:goalId']
  },
  {
    module: 'Smart Insights',
    apiRoute: '/api/insights',
    page: 'intelligence.html',
    shown: 'Insights list, dismiss/acted, refresh',
    missing: 'Not embedded on overview; narrative only on intelligence page',
    routeKeys: ['/api/insights', '/api/insights/refresh']
  }
]

type SchedulerJob = {
  name: string
  schedule: string
  lastRunVisible: boolean
  manualTrigger: string
  settingsControl: string
}

const SCHEDULER_JOBS: SchedulerJob[] = [
  { name: 'goals-projections-monthly', schedule: '0 7 2 * *', lastRunVisible: false, manualTrigger: 'POST /api/goals/refresh (not in UI)', settingsControl: '—' },
  { name: 'learning-loop-monthly', schedule: '0 3 1 * *', lastRunVisible: false, manualTrigger: 'POST /api/intelligence/learning/evaluate (no UI)', settingsControl: '—' },
  { name: 'situation-awareness-daily', schedule: '0 8 * * *', lastRunVisible: false, manualTrigger: 'POST /api/intelligence/situation/evaluate (no UI); alerts on /alerts evaluate', settingsControl: 'Situation profile fields — no UI' },
  { name: 'macro-pulse-daily', schedule: '0 7 * * 1-5', lastRunVisible: false, manualTrigger: 'POST /api/macro/pulse/refresh (no UI)', settingsControl: '—' },
  { name: 'fund-intelligence-weekly', schedule: '0 6 * * 0', lastRunVisible: false, manualTrigger: 'POST /api/intelligence/funds/refresh (no UI)', settingsControl: '—' },
  { name: 'fx-refresh-weekday', schedule: '30 16 * * 1-5', lastRunVisible: false, manualTrigger: 'POST /api/currency/refresh (no UI)', settingsControl: '—' },
  { name: 'morning-job-weekday', schedule: '0 6 * * 1-5', lastRunVisible: false, manualTrigger: 'POST /api/scheduler/run-now (no UI)', settingsControl: '—' },
  { name: 'daily-snapshot', schedule: '0 23 * * *', lastRunVisible: false, manualTrigger: 'POST /api/snapshots/trigger (no UI)', settingsControl: '—' },
  { name: 'evaluate-strategies', schedule: '30 7 * * *', lastRunVisible: false, manualTrigger: 'POST /api/strategies/evaluate-all (portfolio UI)', settingsControl: '—' },
  { name: 'monitor-profit-caps', schedule: '0 */6 * * *', lastRunVisible: false, manualTrigger: '—', settingsControl: '—' },
  { name: 'monthly-letter', schedule: '0 6 1 * *', lastRunVisible: false, manualTrigger: '—', settingsControl: 'monthlyLetterEnabled (settings)' },
  { name: 'weekly-backup', schedule: '0 2 * * 0', lastRunVisible: false, manualTrigger: 'GET /api/settings/backup/export (settings)', settingsControl: '—' },
  { name: 'eom-journal', schedule: '0 9 1 * *', lastRunVisible: false, manualTrigger: '—', settingsControl: '—' },
  { name: 'salary-auto-plan', schedule: '0 6 * * *', lastRunVisible: false, manualTrigger: 'POST /api/this-month/generate-now', settingsControl: 'salaryDayOfMonth (finances)' },
  { name: 'daily-digest', schedule: '0 8 * * *', lastRunVisible: false, manualTrigger: '—', settingsControl: 'telegramChatId, alertEmail (settings/integrations)' },
  { name: 'amfi-navall-ingest', schedule: '30 14 * * * (Asia/Kolkata)', lastRunVisible: false, manualTrigger: 'POST /api/india/amfi/ingest (no UI)', settingsControl: '—' },
  { name: 'nav-refresh-czech', schedule: '0 17 * * 1-5', lastRunVisible: false, manualTrigger: 'POST /api/nav/refresh (portfolio)', settingsControl: '—' },
  { name: 'library-scores-monthly', schedule: '0 2 1 * *', lastRunVisible: false, manualTrigger: 'POST /api/library/refresh-scores (no UI)', settingsControl: '—' },
  { name: 'outcome-evaluation-daily', schedule: '0 2 * * *', lastRunVisible: false, manualTrigger: 'POST /api/outcomes/evaluate (no UI)', settingsControl: '—' },
  { name: 'email-ingestion', schedule: '0 9-21 * * *', lastRunVisible: false, manualTrigger: 'POST /api/ingestion/run (settings)', settingsControl: 'autoIngestEmails, IMAP (settings)' },
  { name: 'historical-nav-refresh-quarterly', schedule: '0 3 1 1,4,7,10 *', lastRunVisible: false, manualTrigger: 'POST /api/historical/import-all (no UI)', settingsControl: '—' },
  { name: 'monthly-report-smart', schedule: '20 6 1 * *', lastRunVisible: false, manualTrigger: 'POST /api/reports/generate', settingsControl: '—' },
  { name: 'quarterly-report-smart', schedule: '30 6 1 1,4,7,10 *', lastRunVisible: false, manualTrigger: 'POST /api/reports/generate', settingsControl: '—' },
  { name: 'tax-year-report-smart', schedule: '0 7 1 4 *', lastRunVisible: false, manualTrigger: 'POST /api/reports/generate', settingsControl: '—' },
  { name: 'prune-old-rows', schedule: '0 3 * * 0', lastRunVisible: false, manualTrigger: '—', settingsControl: 'cronExecutionRetentionDays etc. (no UI)' }
]

type AiSite = {
  location: string
  purpose: string
  hasFallback: boolean
  breaksWithoutAi: boolean
  notes: string
}

const AI_SITES: AiSite[] = [
  {
    location: 'trustLayer.ts',
    purpose: 'Enrich BUY rows + plan rationale',
    hasFallback: true,
    breaksWithoutAi: false,
    notes: 'Plan saves; trustScore 0 + generic text on failure'
  },
  {
    location: 'smartInsights.ts',
    purpose: 'Monthly narrative',
    hasFallback: true,
    breaksWithoutAi: false,
    notes: 'Uses template fallback when AI fails or no insights'
  },
  {
    location: 'goalsEngine.ts',
    purpose: 'generateGoalInsights',
    hasFallback: true,
    breaksWithoutAi: false,
    notes: 'Returns 3 static strings on catch'
  },
  {
    location: 'fundIntelligence.ts',
    purpose: 'aiSummary on fund card',
    hasFallback: true,
    breaksWithoutAi: false,
    notes: 'Card saves without aiSummary if AI fails'
  },
  {
    location: 'learningLoop.ts',
    purpose: 'Lesson synthesis in monthly eval',
    hasFallback: true,
    breaksWithoutAi: false,
    notes: 'Evaluation continues; lessons may be shorter'
  },
  {
    location: 'aiIntelligence.ts / server.ts',
    purpose: '/api/intelligence/ask',
    hasFallback: true,
    breaksWithoutAi: true,
    notes: 'Returns error message in memory when no keys; feature is ask-only'
  },
  {
    location: 'reports/aiBrief.ts',
    purpose: 'Smart report narrative',
    hasFallback: false,
    breaksWithoutAi: true,
    notes: 'Report generation may fail or omit AI section'
  },
  {
    location: 'ai/router.ts',
    purpose: 'Central router',
    hasFallback: false,
    breaksWithoutAi: true,
    notes: 'Throws if no provider key — callers must catch'
  }
]

function findDemoReferences(): { file: string; line: number; text: string }[] {
  const patterns = [
    /demoModeEnabled/g,
    /demoPersona/g,
    /DATABASE_URL_DEMO/g,
    /wipeAndSeedDemoDb/g,
    /getDemoPortfolio|getDemoFinances|demoSeed|demoData/g,
    /isDemoMode|demoState\(/g,
    /\/demo\b/g
  ]
  const hits: { file: string; line: number; text: string }[] = []
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const fp = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git') continue
        walk(fp)
        continue
      }
      if (!/\.(ts|js|html|md|example)$/.test(ent.name)) continue
      const rel = path.relative(ROOT, fp).replace(/\\/g, '/')
      if (rel.startsWith('docs/WIRING-AUDIT')) continue
      const lines = readText(fp).split('\n')
      lines.forEach((line, i) => {
        for (const pat of patterns) {
          if (pat.test(line)) {
            hits.push({ file: rel, line: i + 1, text: line.trim().slice(0, 120) })
            break
          }
        }
      })
    }
  }
  walk(path.join(ROOT, 'src'))
  walk(path.join(ROOT, 'prisma'))
  walk(path.join(ROOT, 'scripts'))
  for (const f of ['.env.example', 'package.json']) {
    const fp = path.join(ROOT, f)
    if (fs.existsSync(fp)) {
      readText(fp)
        .split('\n')
        .forEach((line, i) => {
          if (/demo|DATABASE_URL_DEMO/i.test(line)) {
            hits.push({ file: f, line: i + 1, text: line.trim().slice(0, 120) })
          }
        })
    }
  }
  return hits
}

function intelPartialCount(uiRefs: UiRef[]): number {
  let n = 0
  for (const mod of INTEL_MODULES) {
    const covered = mod.routeKeys.filter((rk) => findUiConsumers(rk, uiRefs).status !== 'NO').length
    if (covered > 0 && covered < mod.routeKeys.length) n++
  }
  return n
}

function main(): void {
  const routes = extractRoutes()
  const uiRefs = extractUiRefs()
  const allUiPaths = uiRefs.flatMap((r) => r.paths)

  const routeRows = routes.map((r) => {
    const { status, files } = findUiConsumers(r.path, uiRefs)
    return {
      ...r,
      status,
      files: files.length ? files.join(', ') : '—'
    }
  })

  const noUi = routeRows.filter((r) => r.status === 'NO').length
  const partialUi = routeRows.filter((r) => r.status === 'PARTIAL').length

  const appFields = parseModelFields('AppSettings')
  const profileFields = parseModelFields('UserProfile')
  const settingsRows = [
    ...appFields.map((f) => ({
      setting: f.field,
      model: 'AppSettings',
      hasUi: scanForFieldInUi(f.field, 'AppSettings'),
      notes: f.optional ? 'optional field' : ''
    })),
    ...profileFields.map((f) => ({
      setting: f.field,
      model: 'UserProfile',
      hasUi: scanForFieldInUi(f.field, 'UserProfile'),
      notes: f.optional ? 'optional field' : ''
    })),
    ...scanSettingsLegacy()
  ]
  const settingsNoUi = settingsRows.filter((s) => !s.hasUi).length

  const cronNoVis = SCHEDULER_JOBS.filter((j) => !j.lastRunVisible).length
  const demoRefs = findDemoReferences()
  const aiNoFallback = AI_SITES.filter((a) => !a.hasFallback).length
  const intelPartial = intelPartialCount(uiRefs)

  const cronUiNote = allUiPaths.some((p) => p.includes('/api/cron/recent'))
    ? 'GET /api/cron/recent referenced in UI'
    : 'GET /api/cron/recent NOT found in dashboard scripts'

  let md = `# PIE V7 — Backend vs Frontend Wiring Audit

> Auto-generated by \`scripts/audit-wiring.ts\` on ${new Date().toISOString().slice(0, 10)}.  
> Re-run: \`npx tsx scripts/audit-wiring.ts\`

## Executive summary

| Metric | Count |
|--------|------:|
| Total API routes scanned | ${routes.length} |
| Routes with **no** UI consumption | ${noUi} |
| Routes **PARTIAL** (parent path only) | ${partialUi} |
| Intelligence modules with partial route coverage | ${intelPartial} |
| Scheduler jobs with no last-run UI | ${cronNoVis} |
| Settings fields with no UI control | ${settingsNoUi} |
| AI call sites without graceful fallback | ${aiNoFallback} |
| Demo mode references (lines) | ${demoRefs.length} |

Cron visibility note: ${cronUiNote}

---

## SECTION 1: API ROUTES vs UI CONSUMPTION

| Route | Method | Route File | Called in UI? | Which JS file |
|-------|--------|------------|---------------|---------------|
`

  for (const r of routeRows) {
    md += `| ${r.path} | ${r.method} | ${r.file} | ${r.status} | ${r.files} |\n`
  }

  md += `\n---\n\n## SECTION 2: INTELLIGENCE MODULES vs UI\n\n`
  md += `| Module | API Route | Dashboard Page | What's shown | What's missing |\n`
  md += `|--------|-----------|----------------|--------------|----------------|\n`
  for (const m of INTEL_MODULES) {
    const cov = m.routeKeys
      .map((k) => {
        const u = findUiConsumers(k, uiRefs)
        return `${k}: ${u.status}`
      })
      .join('; ')
    md += `| ${m.module} | ${m.apiRoute} | ${m.page} | ${m.shown} | ${m.missing} |\n`
  }
  md += `\n**Route coverage detail:**\n\n`
  for (const m of INTEL_MODULES) {
    const covDetail = m.routeKeys
      .map((k) => {
        const u = findUiConsumers(k, uiRefs)
        return `${k}: ${u.status}`
      })
      .join('; ')
    md += `- **${m.module}:** ${covDetail}\n`
  }

  md += `\n---\n\n## SECTION 3: SCHEDULER JOBS vs UI VISIBILITY\n\n`
  md += `| Job | Schedule | Last run visible? | Manual trigger? | Settings control? |\n`
  md += `|-----|----------|-------------------|-----------------|-------------------|\n`
  for (const j of SCHEDULER_JOBS) {
    md += `| ${j.name} | ${j.schedule} | ${j.lastRunVisible ? 'YES' : 'NO'} | ${j.manualTrigger} | ${j.settingsControl} |\n`
  }

  md += `\n---\n\n## SECTION 4: SETTINGS GAPS\n\n`
  md += `| Setting | Model | Has UI control? | Notes |\n`
  md += `|---------|-------|-----------------|-------|\n`
  for (const s of settingsRows.sort((a, b) => a.model.localeCompare(b.model) || a.setting.localeCompare(b.setting))) {
    md += `| ${s.setting} | ${s.model} | ${s.hasUi ? 'YES' : 'NO'} | ${s.notes || (s.hasUi ? '' : 'no dashboard control found')} |\n`
  }
  md += `\n| telegramDigestTime | — | MISSING FIELD | No Prisma field; digest hard-coded 08:00 in scheduler |\n`

  md += `\n---\n\n## SECTION 5: DEMO MODE USAGE\n\n`
  md += `Files and lines referencing demo mode (review before removal if deprecating demo):\n\n`
  md += `| File | Line | Snippet |\n|------|------|--------|\n`
  for (const h of demoRefs) {
    md += `| ${h.file} | ${h.line} | ${h.text.replace(/\|/g, '\\|')} |\n`
  }

  md += `\n---\n\n## SECTION 6: AI DEPENDENCY MAP\n\n`
  md += `| Location | AI call purpose | Has fallback? | Breaks without AI? | Notes |\n`
  md += `|----------|----------------|---------------|---------------------|-------|\n`
  for (const a of AI_SITES) {
    md += `| ${a.location} | ${a.purpose} | ${a.hasFallback ? 'YES' : 'NO'} | ${a.breaksWithoutAi ? 'YES' : 'NO'} | ${a.notes} |\n`
  }

  md += `\n---\n\n## Appendix: Dashboard script → page map\n\n`
  md += `| Script | Page |\n|--------|------|\n`
  for (const [js, page] of Object.entries(HTML_PAGE_BY_SCRIPT).sort()) {
    md += `| ${js} | ${page} |\n`
  }

  md += `\n## Appendix: UI API paths discovered (${allUiPaths.length} unique)\n\n`
  for (const p of [...new Set(allUiPaths)].sort()) {
    md += `- \`${p}\`\n`
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, md, 'utf8')

  console.log('')
  console.log('=== PIE V7 Wiring Audit Summary ===')
  console.log(`  Total API routes: ${routes.length}`)
  console.log(`  Routes with no UI: ${noUi}`)
  console.log(`  Routes PARTIAL: ${partialUi}`)
  console.log(`  Intelligence modules with partial UI: ${intelPartial}`)
  console.log(`  Scheduler jobs with no visibility: ${cronNoVis}`)
  console.log(`  Settings fields with no UI: ${settingsNoUi}`)
  console.log(`  AI calls without fallback: ${aiNoFallback}`)
  console.log(`  Demo mode references to remove: ${demoRefs.length}`)
  console.log(`  Report written: ${OUT}`)
  console.log('')
}

main()

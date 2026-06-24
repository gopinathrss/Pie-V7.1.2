/**
 * Import DATA ONLY from a pg_dump plain-format SQL file into artha_v7.
 *
 * Parses COPY ... FROM stdin blocks line-by-line (psql meta-commands are skipped),
 * converts rows to parameterized INSERTs, and runs per-table with isolated errors.
 *
 * Usage:
 *   node --env-file=.env scripts/import-dump.mjs
 *   node --env-file=.env scripts/import-dump.mjs "C:/Users/142052/Downloads/artha_plain.sql"
 *   node --env-file=.env scripts/import-dump.mjs --no-migrate
 *
 * Requires: npm install pg
 */
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')

const DEFAULT_SQL = 'C:\\Users\\142052\\Downloads\\artha_plain.sql'

/** @type {Map<string, { dumpTable: string, targetTable: string, label: string, merge?: boolean }>} */
const IMPORT_SPECS = new Map([
  ['UserProfile', { dumpTable: 'UserProfile', targetTable: 'UserProfile', label: 'UserProfile' }],
  ['Account', { dumpTable: 'Account', targetTable: 'Account', label: 'Account' }],
  ['Holding', { dumpTable: 'Holding', targetTable: 'Holding', label: 'Holding' }],
  ['Cashflow', { dumpTable: 'Cashflow', targetTable: 'Cashflow', label: 'CashFlow' }],
  [
    'IndiaMutualFund',
    { dumpTable: 'IndiaMutualFund', targetTable: 'IndiaMutualFund', label: 'IndiaFund' }
  ],
  [
    'IndiaFixedDeposit',
    { dumpTable: 'IndiaFixedDeposit', targetTable: 'IndiaFixedDeposit', label: 'IndiaFD' }
  ],
  [
    'InstrumentLibrary',
    { dumpTable: 'InstrumentLibrary', targetTable: 'InstrumentLibrary', label: 'InstrumentLibrary' }
  ],
  ['Settings', { dumpTable: 'Settings', targetTable: 'Settings', label: 'Settings', merge: true }]
])

const IMPORT_ORDER = [
  'UserProfile',
  'Account',
  'Holding',
  'Cashflow',
  'IndiaMutualFund',
  'IndiaFixedDeposit',
  'InstrumentLibrary',
  'Settings'
]

const SKIP_DUMP_TABLES = new Set([
  'MacroPulse',
  'FundIntelligenceCard',
  'SituationProfile',
  'SituationAlert',
  'RecommendationOutcomeV7',
  'LearningInsight',
  'AllocationPlan',
  'AllocationPlanRow',
  '_prisma_migrations'
])

/** Settings: fill from dump only when target column is NULL (preserve V7 values). */
const SETTINGS_MERGE_COLUMNS = [
  'targetEquityPct',
  'targetBondsPct',
  'targetCashPct',
  'targetWealthCzk',
  'targetDate',
  'riskProfile',
  'alertEmail',
  'telegramChatId',
  'smtpHost',
  'smtpPort',
  'smtpUser',
  'smtpPass',
  'telegramBotToken',
  'openaiApiKey',
  'aiProvider',
  'monthlyLetterEnabled',
  'confidenceEnabled',
  'alertsEnabled',
  'timezone',
  'onboardingComplete',
  'autoIngestEmails',
  'imapHost',
  'imapPassword',
  'imapPort',
  'imapUser',
  'taxFreeWindowAllowsBuy',
  'cronExecutionRetentionDays',
  'systemHealthRetentionDays',
  'emailPreviewRetentionDays',
  'alertLogDismissedRetentionDays'
]

const COPY_RE = /^COPY public\."([^"]+)" \((.+)\) FROM stdin;\s*$/
const TRUNCATE_TABLES = IMPORT_ORDER.filter((t) => t !== 'Settings').map(
  (t) => `"${IMPORT_SPECS.get(t).targetTable}"`
)

function loadPg() {
  try {
    return require('pg')
  } catch {
    console.error('[import-dump] Missing dependency "pg". Run: npm install pg')
    process.exit(1)
  }
}

function shouldSkipLine(line) {
  const t = line.trimStart()
  if (!t) return false
  if (t.startsWith('--')) return true
  if (t.startsWith('SET ')) return true
  if (t.startsWith('SELECT pg_catalog')) return true
  if (/^ALTER TABLE\b/i.test(t) && /\bOWNER\b/i.test(t)) return true
  if (t.startsWith('REVOKE ')) return true
  if (t.startsWith('GRANT ')) return true
  if (t.startsWith('CREATE ')) return true
  if (t.startsWith('DROP ')) return true
  if (t.startsWith('\\connect')) return true
  if (t.startsWith('\\')) return true
  return false
}

function parseCopyColumnList(raw) {
  const cols = []
  let i = 0
  while (i < raw.length) {
    while (i < raw.length && /[\s,]/.test(raw[i])) i++
    if (i >= raw.length) break
    if (raw[i] === '"') {
      const end = raw.indexOf('"', i + 1)
      if (end < 0) throw new Error(`Bad COPY column list: ${raw}`)
      cols.push(raw.slice(i + 1, end))
      i = end + 1
    } else {
      const end = raw.indexOf(',', i)
      const slice = end < 0 ? raw.slice(i) : raw.slice(i, end)
      cols.push(slice.trim())
      i = end < 0 ? raw.length : end + 1
    }
  }
  return cols
}

/** Split one COPY text-format row (tab-separated, backslash escapes). */
function splitCopyRow(line) {
  const fields = []
  let cur = ''

  const pushField = () => {
    fields.push(cur === '\\N' ? null : cur)
    cur = ''
  }

  for (let i = 0; i < line.length; ) {
    const ch = line[i]
    if (ch === '\\' && i + 1 < line.length) {
      const next = line[i + 1]
      // PostgreSQL COPY NULL is exactly "\N" as the whole field (not an escape inside a value).
      if (next === 'N' && cur === '' && (line[i + 2] === '\t' || i + 2 === line.length)) {
        i += 2
        fields.push(null)
        cur = ''
        if (line[i] === '\t') i += 1
        continue
      }
      i += 1
      const esc = line[i]
      switch (esc) {
        case 'b':
          cur += '\b'
          break
        case 'f':
          cur += '\f'
          break
        case 'n':
          cur += '\n'
          break
        case 'r':
          cur += '\r'
          break
        case 't':
          cur += '\t'
          break
        case 'v':
          cur += '\v'
          break
        case '\\':
          cur += '\\'
          break
        default:
          cur += '\\'
          cur += esc
      }
      i += 1
      continue
    }
    if (ch === '\t') {
      pushField()
      i += 1
      continue
    }
    cur += ch
    i += 1
  }
  if (cur !== '') pushField()
  return fields
}

async function extractCopyBlocks(sqlPath) {
  const blocks = new Map()
  const rl = readline.createInterface({
    input: fs.createReadStream(sqlPath, { encoding: 'utf8' }),
    crlfDelay: Infinity
  })

  let mode = 'idle'
  let table = null
  let columns = null
  /** @type {string[]} */
  let rows = []

  for await (const line of rl) {
    if (line === '\\.') {
      if (mode === 'copy' && table) {
        blocks.set(table, { columns, rows })
      }
      mode = 'idle'
      table = null
      columns = null
      rows = []
      continue
    }

    if (shouldSkipLine(line)) continue

    const copyMatch = line.match(COPY_RE)
    if (copyMatch) {
      const dumpTable = copyMatch[1]
      if (SKIP_DUMP_TABLES.has(dumpTable)) {
        mode = 'skip_copy'
        table = null
        continue
      }
      const spec = IMPORT_SPECS.get(dumpTable)
      if (spec) {
        mode = 'copy'
        table = dumpTable
        columns = parseCopyColumnList(copyMatch[2])
        rows = []
      } else {
        mode = 'skip_copy'
        table = null
      }
      continue
    }

    if (mode === 'copy') {
      rows.push(line)
      continue
    }
  }

  return blocks
}

async function getTableColumns(client, tableName) {
  const res = await client.query(
    `SELECT column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position`,
    [tableName]
  )
  const map = new Map()
  for (const row of res.rows) {
    map.set(row.column_name, { dataType: row.data_type, udtName: row.udt_name })
  }
  return map
}

/** Fold text to ASCII (helps WIN1252 / LATIN DB encodings). */
function asciiFold(s) {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2190-\u21FF]/g, (ch) => ({ '\u2192': '->', '\u2190': '<-' })[ch] || '')
    .replace(/[^\x00-\x7F]/g, '')
}

function isTimestampType(meta) {
  if (!meta) return false
  const { dataType, udtName } = meta
  return (
    dataType === 'timestamp without time zone' ||
    dataType === 'timestamp with time zone' ||
    dataType === 'date' ||
    udtName === 'timestamp' ||
    udtName === 'timestamptz' ||
    udtName === 'date'
  )
}

function isTextType(meta) {
  if (!meta) return false
  const { dataType, udtName } = meta
  return (
    dataType === 'text' ||
    dataType === 'character varying' ||
    dataType === 'character' ||
    udtName === 'text' ||
    udtName === 'varchar'
  )
}

function coerceValue(raw, meta) {
  if (raw === null) return null
  if (raw === '' && isTimestampType(meta)) return null
  if (!meta) return raw === '' ? null : raw
  const { dataType, udtName } = meta
  if (isTextType(meta) && typeof raw === 'string') {
    raw = asciiFold(raw)
  }
  if (dataType === 'boolean' || udtName === 'bool') {
    if (raw === 't') return true
    if (raw === 'f') return false
    return raw
  }
  if (dataType === 'json' || dataType === 'jsonb' || udtName === 'jsonb') {
    return raw === '' ? null : raw
  }
  if (dataType === 'integer' || udtName === 'int4') {
    return raw === '' ? null : parseInt(raw, 10)
  }
  if (dataType === 'bigint' || udtName === 'int8') {
    return raw === '' ? null : raw
  }
  if (dataType === 'numeric' || dataType === 'double precision' || udtName === 'numeric') {
    return raw === '' ? null : raw
  }
  if (isTimestampType(meta) && raw === '') return null
  return raw === '' ? null : raw
}

/** Map COPY row values to dump column names from the COPY header. */
function rowToObject(dumpColumns, fields) {
  if (fields.length !== dumpColumns.length) {
    throw new Error(
      `COPY row has ${fields.length} field(s) but header lists ${dumpColumns.length} column(s)`
    )
  }
  /** @type {Record<string, string | null>} */
  const o = {}
  for (let i = 0; i < dumpColumns.length; i++) {
    o[dumpColumns[i]] = fields[i] ?? null
  }
  return o
}

/** Parse one COPY data line into { columnName: value } using dump header columns. */
function parseCopyRow(dumpColumns, line) {
  return rowToObject(dumpColumns, splitCopyRow(line))
}

/** Columns present in both dump COPY header and target V7 table (dump order). */
function intersectColumns(dumpColumns, targetColMeta) {
  return dumpColumns.filter((c) => targetColMeta.has(c))
}

async function insertRows(client, targetTable, dumpColumns, insertColumns, rows, colMeta) {
  if (rows.length === 0 || insertColumns.length === 0) return 0

  const quotedCols = insertColumns.map((c) => `"${c}"`)
  const placeholders = insertColumns.map((_, i) => `$${i + 1}`).join(', ')
  const sql = `INSERT INTO "${targetTable}" (${quotedCols.join(', ')}) VALUES (${placeholders})`

  let count = 0
  const batchSize = 50
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize)
    await client.query('BEGIN')
    try {
      for (const line of batch) {
        const obj = parseCopyRow(dumpColumns, line)
        const values = insertColumns.map((col) => coerceValue(obj[col], colMeta.get(col)))
        await client.query(sql, values)
        count++
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK')
      throw e
    }
  }
  return count
}

async function mergeSettingsRows(client, dumpColumns, rows) {
  const targetColMeta = await getTableColumns(client, 'Settings')
  const insertColumns = intersectColumns(dumpColumns, targetColMeta)
  if (insertColumns.length === 0) return 0

  let count = 0
  for (const line of rows) {
    const obj = parseCopyRow(dumpColumns, line)
    const id = obj.id
    if (!id) continue

    const existing = await client.query(`SELECT * FROM "Settings" WHERE id = $1`, [id])
    if (existing.rowCount === 0) {
      const vals = insertColumns.map((c) => coerceValue(obj[c], targetColMeta.get(c)))
      const ph = insertColumns.map((_, i) => `$${i + 1}`).join(', ')
      await client.query(
        `INSERT INTO "Settings" (${insertColumns.map((c) => `"${c}"`).join(', ')}) VALUES (${ph})`,
        vals
      )
      count++
      continue
    }

    const sets = []
    const params = [id]
    let pi = 2
    for (const col of SETTINGS_MERGE_COLUMNS) {
      if (!insertColumns.includes(col)) continue
      const dumpVal = obj[col]
      if (dumpVal === null || dumpVal === undefined) continue
      sets.push(`"${col}" = COALESCE("Settings"."${col}", $${pi})`)
      params.push(coerceValue(dumpVal, targetColMeta.get(col)))
      pi++
    }
    if (sets.length > 0) {
      await client.query(
        `UPDATE "Settings" SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE id = $1`,
        params
      )
      count++
    }
  }
  return count
}

async function importTable(client, dumpTable, block) {
  const spec = IMPORT_SPECS.get(dumpTable)
  const { targetTable, label, merge } = spec
  const dumpColumns = block.columns
  const targetColMeta = await getTableColumns(client, targetTable)
  const insertColumns = intersectColumns(dumpColumns, targetColMeta)
  const skippedCols = dumpColumns.filter((c) => !targetColMeta.has(c))

  if (insertColumns.length === 0) {
    console.log(`Importing ${label}... skipped (no matching columns in target schema)`)
    return { ok: true, count: 0 }
  }

  if (skippedCols.length > 0) {
    console.log(
      `[import-dump] ${label}: skipping ${skippedCols.length} dump-only column(s): ${skippedCols.join(', ')}`
    )
  }

  const colMeta = new Map(insertColumns.map((c) => [c, targetColMeta.get(c)]))

  if (merge) {
    const count = await mergeSettingsRows(client, dumpColumns, block.rows)
    return { ok: true, count }
  }

  const count = await insertRows(
    client,
    targetTable,
    dumpColumns,
    insertColumns,
    block.rows,
    colMeta
  )
  return { ok: true, count }
}

async function truncateImportTables(client) {
  const sql = `TRUNCATE TABLE ${TRUNCATE_TABLES.join(', ')} RESTART IDENTITY CASCADE`
  await client.query(sql)
}

function runPrismaMigrateDeploy() {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32'
    const child = spawn(isWin ? 'npx.cmd' : 'npx', ['prisma', 'migrate', 'deploy'], {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
      shell: isWin
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`prisma migrate deploy exited with code ${code}`))
    })
  })
}

async function main() {
  const args = process.argv.slice(2)
  const noMigrate = args.includes('--no-migrate')
  const sqlPath = path.resolve(args.find((a) => !a.startsWith('--')) || DEFAULT_SQL)

  if (!fs.existsSync(sqlPath)) {
    console.error(`[import-dump] SQL file not found: ${sqlPath}`)
    process.exit(1)
  }

  const dbUrl = process.env.DATABASE_URL
  if (!dbUrl) {
    console.error('[import-dump] DATABASE_URL is not set. Use: node --env-file=.env …')
    process.exit(1)
  }

  const pg = loadPg()
  const connUrl = dbUrl.includes('client_encoding=')
    ? dbUrl
    : `${dbUrl}${dbUrl.includes('?') ? '&' : '?'}client_encoding=UTF8`
  const client = new pg.Client({ connectionString: connUrl })
  await client.connect()
  await client.query("SET client_encoding TO 'UTF8'")

  console.log(`[import-dump] Source: ${sqlPath}`)
  console.log(`[import-dump] Target: ${dbUrl.replace(/:[^:@]+@/, ':****@')}`)
  console.log('[import-dump] Parsing COPY blocks (streaming)…')

  const blocks = await extractCopyBlocks(sqlPath)
  console.log(`[import-dump] Found ${blocks.size} importable COPY sections`)

  console.log('[import-dump] Truncating import tables (Settings preserved)…')
  await truncateImportTables(client)

  const results = []
  for (const dumpTable of IMPORT_ORDER) {
    const spec = IMPORT_SPECS.get(dumpTable)
    const block = blocks.get(dumpTable)
    const label = spec.label
    process.stdout.write(`Importing ${label}... `)
    if (!block || block.rows.length === 0) {
      console.log('done (0 rows)')
      results.push({ table: label, ok: true, count: 0 })
      continue
    }
    try {
      const { ok, count } = await importTable(client, dumpTable, block)
      console.log(`done (${count} row${count === 1 ? '' : 's'})`)
      results.push({ table: label, ok, count })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      console.log(`FAILED — ${msg}`)
      results.push({ table: label, ok: false, error: msg })
    }
  }

  await client.end()

  console.log('\n[import-dump] Summary:')
  for (const r of results) {
    if (r.ok) console.log(`  ✓ ${r.table}: ${r.count} row(s)`)
    else console.log(`  ✗ ${r.table}: ${r.error}`)
  }

  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) {
    console.warn(`\n[import-dump] ${failed.length} table(s) failed; others were imported.`)
  }

  if (!noMigrate) {
    console.log('\n[import-dump] Running npx prisma migrate deploy …')
    try {
      await runPrismaMigrateDeploy()
      console.log('[import-dump] Migrations applied.')
    } catch (e) {
      console.warn(
        `[import-dump] prisma migrate deploy failed: ${e instanceof Error ? e.message : e}`
      )
      console.warn('[import-dump] Run manually: npx prisma migrate deploy')
    }
  }

  console.log('[import-dump] Finished.')
  if (failed.length > 0) process.exit(1)
}

main().catch((e) => {
  console.error('[import-dump] Fatal:', e instanceof Error ? e.message : e)
  process.exit(1)
})

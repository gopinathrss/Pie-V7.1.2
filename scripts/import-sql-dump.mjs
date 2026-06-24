/**
 * Import a PostgreSQL plain-text dump (pg_dump output) into the DB from .env DATABASE_URL.
 *
 * Usage:
 *   node --env-file=.env scripts/import-sql-dump.mjs "C:/Users/142052/Downloads/artha_plain.sql"
 *   node --env-file=.env scripts/import-sql-dump.mjs --recreate "C:/path/to/dump.sql"
 *
 * Why not `pg` + client.query(sql)?
 *   pg_dump files use COPY ... FROM stdin, `\.`, and `\restrict` — only psql understands those.
 *
 * Requires: C:\Projects\pgsql\bin\psql.exe (or psql on PATH)
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')

const DEFAULT_PSQL = 'C:\\Projects\\pgsql\\bin\\psql.exe'

function parseDatabaseUrl(raw) {
  const url = raw.replace(/\?.*$/, '')
  const m = url.match(/^postgresql:\/\/([^:]+):([^@]*)@([^:/]+)(?::(\d+))?\/(.+)$/i)
  if (!m) throw new Error(`Cannot parse DATABASE_URL: ${raw}`)
  return {
    user: decodeURIComponent(m[1]),
    password: decodeURIComponent(m[2]),
    host: m[3],
    port: m[4] || '5432',
    database: decodeURIComponent(m[5])
  }
}

function resolvePsql() {
  if (process.env.PSQL_PATH && fs.existsSync(process.env.PSQL_PATH)) return process.env.PSQL_PATH
  if (fs.existsSync(DEFAULT_PSQL)) return DEFAULT_PSQL
  return 'psql'
}

function run(cmd, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      stdio: 'inherit',
      shell: false
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${cmd} exited with code ${code}`))
    })
  })
}

async function recreateDatabase(cfg) {
  const psql = resolvePsql()
  const env = { PGPASSWORD: cfg.password }
  const base = ['-U', cfg.user, '-h', cfg.host, '-p', cfg.port]

  console.log(`[import] Terminating connections to ${cfg.database}…`)
  await run(
    psql,
    [
      ...base,
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${cfg.database}' AND pid <> pg_backend_pid();`
    ],
    env
  ).catch(() => {})

  console.log(`[import] DROP DATABASE IF EXISTS ${cfg.database}`)
  await run(psql, [...base, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS "${cfg.database}";`], env)

  console.log(`[import] CREATE DATABASE ${cfg.database}`)
  await run(psql, [...base, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${cfg.database}";`], env)
}

async function main() {
  const args = process.argv.slice(2)
  const recreate = args.includes('--recreate')
  const sqlPath = args.find((a) => !a.startsWith('--'))

  if (!sqlPath) {
    console.error('Usage: node --env-file=.env scripts/import-sql-dump.mjs [--recreate] <path-to.sql>')
    process.exit(1)
  }

  const absSql = path.resolve(sqlPath)
  if (!fs.existsSync(absSql)) {
    console.error('SQL file not found:', absSql)
    process.exit(1)
  }

  const dbUrl = process.env.DATABASE_URL
  if (!dbUrl) {
    console.error('DATABASE_URL is not set. Run with: node --env-file=.env …')
    process.exit(1)
  }

  const cfg = parseDatabaseUrl(dbUrl)
  const psql = resolvePsql()

  console.log(`[import] Target: ${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}`)
  console.log(`[import] File:   ${absSql} (${(fs.statSync(absSql).size / 1024 / 1024).toFixed(2)} MB)`)
  console.log(`[import] Using:  ${psql}`)

  if (recreate) {
    await recreateDatabase(cfg)
  } else {
    console.log('[import] Tip: if import fails with "already exists", re-run with --recreate')
  }

  console.log('[import] Running psql -f …')
  await run(
    psql,
    [
      '-U',
      cfg.user,
      '-h',
      cfg.host,
      '-p',
      cfg.port,
      '-d',
      cfg.database,
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      absSql
    ],
    { PGPASSWORD: cfg.password }
  )

  console.log('[import] Done.')
  console.log('[import] Next: npx prisma migrate deploy  (applies any V7 migrations missing from dump)')
}

main().catch((e) => {
  console.error('[import] Failed:', e.message)
  process.exit(1)
})

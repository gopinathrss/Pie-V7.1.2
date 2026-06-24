/**
 * migrate-all — apply Prisma migrations to the personal database.
 *
 * Usage:
 *   node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/migrate-all.ts
 */
import { spawnSync } from 'child_process'
import path from 'path'

function runMigrateDeploy(label: string, dbUrl: string): { ok: boolean; combined: string; status: number | null } {
  // eslint-disable-next-line no-console
  console.log(`\n=== Prisma migrate deploy → ${label} ===`)
  const env = { ...process.env, DATABASE_URL: dbUrl }
  const cli = path.resolve(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js')
  const r = spawnSync(process.execPath, [cli, 'migrate', 'deploy'], {
    encoding: 'utf-8',
    env,
    stdio: ['inherit', 'pipe', 'pipe']
  })
  const stdout = r.stdout || ''
  const stderr = r.stderr || ''
  if (stdout) process.stdout.write(stdout)
  if (stderr) process.stderr.write(stderr)
  const combined = stdout + stderr
  return { ok: r.status === 0, combined, status: r.status }
}

const real = process.env.DATABASE_URL

if (!real) {
  // eslint-disable-next-line no-console
  console.error('[migrate-all] DATABASE_URL is required.')
  process.exit(1)
}

const personal = runMigrateDeploy('personal (DATABASE_URL)', real)
if (!personal.ok) {
  // eslint-disable-next-line no-console
  console.error(`[migrate-all] personal failed with exit code ${personal.status}`)
  process.exit(personal.status ?? 1)
}

// eslint-disable-next-line no-console
console.log('\n[migrate-all] Done.')

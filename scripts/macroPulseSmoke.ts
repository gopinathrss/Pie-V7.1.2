/**
 * Smoke-test macro data sources (no DB). Run:
 *   node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/macroPulseSmoke.ts
 */
const TIMEOUT = 12_000

async function probe(name: string, url: string, init?: RequestInit): Promise<void> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), TIMEOUT)
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: { 'User-Agent': 'PIE-V7-smoke', ...(init?.headers as Record<string, string>) }
    })
    console.log(`${name}: ${res.ok ? 'OK' : 'FAIL'} HTTP ${res.status}`)
  } catch (e) {
    console.log(`${name}: FAIL`, e instanceof Error ? e.message : e)
  } finally {
    clearTimeout(t)
  }
}

async function main() {
  await probe('Yahoo ^GSPC', 'https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=1d&interval=1d')
  await probe('CNB homepage (repo + CPI)', 'https://www.cnb.cz/en/')
  await probe('ECB MRR', 'https://data-api.ecb.europa.eu/service/data/FM/B.U2.EUR.4F.KR.MRR_FR.LEV?format=jsondata&lastNObservations=1')
  const fred = process.env.FRED_API_KEY?.trim()
  if (fred) {
    await probe(
      'FRED FEDFUNDS',
      `https://api.stlouisfed.org/fred/series/observations?series_id=FEDFUNDS&api_key=${fred}&limit=1&sort_order=desc&file_type=json`
    )
  } else {
    console.log('FRED: skipped (FRED_API_KEY empty)')
  }
  for (const [label, url] of [
    ['Reuters RSS', 'https://feeds.reuters.com/reuters/worldNews'],
    ['NYT World RSS', 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml'],
    ['BBC World RSS', 'https://feeds.bbci.co.uk/news/world/rss.xml']
  ] as const) {
    await probe(label, url)
  }
}

main()

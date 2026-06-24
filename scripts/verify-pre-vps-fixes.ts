import { upsertCzechHoldingsLibrary } from '../src/lib/instrumentLibrary'
import { computeFundMetrics } from '../src/lib/libraryMetrics'
import { backfillStrategyIds } from '../src/intelligence/learning/learningLoop'

async function main() {
  const czech = await upsertCzechHoldingsLibrary()
  console.log('FIX6 czech added:', czech)

  const m = await computeFundMetrics('IE00B4L5Y983')
  console.log('FIX2 volatility1yr:', m?.volatility1yr, 'vol90:', m?.volatility90d)

  const updated = await backfillStrategyIds()
  console.log('FIX4 backfill updated:', updated)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

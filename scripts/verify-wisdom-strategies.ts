/**
 * Report applicable wisdom strategies for current DB context.
 * Run: node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/verify-wisdom-strategies.ts
 */
import { buildWisdomContext, runApplicableStrategies } from '../src/intelligence/wisdom/wisdomEngine'
import { WISDOM_STRATEGIES } from '../src/intelligence/wisdom/strategies'

async function main() {
  const ctx = await buildWisdomContext()
  const insights = runApplicableStrategies(ctx)
  console.log(`Strategies in library: ${WISDOM_STRATEGIES.length}`)
  console.log(`Firing for current context: ${insights.length}`)
  console.log('')
  for (const i of insights) {
    console.log(`  [${i.urgency}] ${i.strategyId}: ${i.headline}`)
  }
  const newIds = [
    'enough-is-enough',
    'volatility-is-the-price',
    'long-tails',
    'margin-of-safety',
    'mr-market-bipolar',
    'assets-vs-liabilities',
    'coffee-can-hold',
    'insurance-first'
  ]
  const newFiring = insights.filter((i) => newIds.includes(i.strategyId))
  console.log('')
  console.log(`New book strategies firing: ${newFiring.length}/8`)
  for (const i of newFiring) {
    console.log(`  - ${i.strategyId}`)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

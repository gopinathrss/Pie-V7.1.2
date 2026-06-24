import { backfillStrategyIds } from '../src/intelligence/learning/learningLoop'
import { getPrisma } from '../src/lib/prisma'

async function main() {
  const updated = await backfillStrategyIds()
  const prisma = await getPrisma()
  const nullRemaining = await prisma.recommendationOutcomeV7.count({
    where: { strategyId: null }
  })
  console.log(JSON.stringify({ updated, nullRemaining }))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

import { applyRecommendedConfig } from '../src/lib/applyRecommendedConfig'
import { getPrisma } from '../src/lib/prisma'

async function main() {
  const prisma = await getPrisma()
  const result = await applyRecommendedConfig(prisma)
  console.log(JSON.stringify(result))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

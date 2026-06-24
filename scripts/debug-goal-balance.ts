import { getPrisma } from '../src/lib/prisma'
import { buildGoalBalanceContext, computeGoalCurrentAmount } from '../src/intelligence/goals/goalsEngine'

async function main() {
  const prisma = await getPrisma()
  const accounts = await prisma.account.findMany({ where: { isActive: true } })
  console.log('accounts', accounts.length)
  for (const a of accounts) {
    console.log(
      a.name,
      a.type,
      a.currency,
      a.country,
      'local',
      String(a.balanceLocal),
      'snap',
      a.balanceCzkSnapshot != null ? String(a.balanceCzkSnapshot) : 'null'
    )
  }
  const ctx = await buildGoalBalanceContext(prisma)
  console.log('czechSavingsCzk', ctx.czechSavingsCzk, 'totalSavings', ctx.totalSavingsCzk)
  const goals = await prisma.lifeGoal.findMany({ where: { status: { not: 'CANCELLED' } } })
  for (const g of goals) {
    console.log(
      g.name,
      g.category,
      'linked',
      (g.linkedAccountIds ?? []).length,
      'computed',
      computeGoalCurrentAmount(g, ctx)
    )
  }
}

main().catch(console.error)

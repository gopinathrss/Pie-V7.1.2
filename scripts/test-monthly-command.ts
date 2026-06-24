import { buildMonthlyCommandBundle } from '../src/lib/monthlyCommand'
import { buildMonthlyPlanPayload, getPlanForMonth } from '../src/lib/allocationPlanner'
import { parsePlanAllocations } from '../src/lib/allocationPlanSchema'

async function testFreshPlan() {
  const p = await buildMonthlyPlanPayload('2026-05')
  for (const r of p.allocations) {
    const dest = String((r as { destination?: string }).destination || '')
    if (!/car|marriage|property/i.test(dest) || r.type !== 'BUY') continue
    console.log(
      'fresh',
      dest,
      r.type,
      (r as { isin?: string }).isin,
      String((r as { reason?: string }).reason || '').slice(0, 120)
    )
  }
}

async function main() {
  const t0 = Date.now()
  const plan = await getPlanForMonth('2026-05')
  const bundle = await buildMonthlyCommandBundle('2026-05', plan)
  const ms = Date.now() - t0
  console.log('loadMs', ms)
  console.log('idlePct', bundle.monthlyContext.idlePct)
  console.log('deploy', bundle.deploymentPlan?.thisMonthDeployCzk)
  console.log('india', bundle.indiaContext.pieRecommendation)
  if (plan?.allocations) {
    const rows = parsePlanAllocations(plan.allocations)
    for (const r of rows) {
      const dest = String(r.destination || '')
      if (dest.toLowerCase().includes('car') || dest.toLowerCase().includes('marriage')) {
        console.log(
          'stored',
          dest,
          r.type,
          (r as { isin?: string }).isin,
          String((r as { reason?: string }).reason || '').slice(0, 100)
        )
      }
    }
  }
  await testFreshPlan()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

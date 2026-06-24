/**
 * Verify monthly plan: Car Down Payment = NOTE, no IE00B14X4T88 in BUY rows.
 */
import { getPrisma } from '../src/lib/prisma'
import { generateMonthlyPlan } from '../src/lib/allocationPlanner'

function monthYear(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

async function main() {
  const prisma = await getPrisma()
  const my = monthYear()
  const existing = await prisma.allocationPlan.findFirst({
    where: { monthYear: my, status: 'PROPOSED' },
    orderBy: { generatedAt: 'desc' }
  })
  if (existing) {
    await prisma.allocationPlan.delete({ where: { id: existing.id } })
    console.log('Deleted PROPOSED plan', existing.id)
  }
  const plan = await generateMonthlyPlan(my, 'MANUAL')
  const rows = plan.allocations as { type: string; destination?: string; isin?: string; amountCzk?: number }[]
  const buys = rows.filter((r) => r.type === 'BUY')
  const notes = rows.filter((r) => r.type === 'NOTE')
  const blockedIsin = buys.some((r) => r.isin === 'IE00B14X4T88')
  const carNote = notes.find((r) => String(r.destination || '').includes('Car'))
  const carBuy = buys.find((r) => String(r.destination || '').includes('Car'))
  const wealthBuy = buys.find((r) => String(r.destination || '').includes('Long-term') || String(r.destination || '').includes('Wealth'))
  const sells = rows.filter((r) => r.type === 'SELL')
  const microSells = sells.filter((r) => String(r.reason || '').includes('Smart Rebalancer'))

  console.log('monthYear:', my)
  console.log('SELL count:', sells.length, 'micro rebalancer:', microSells.length)
  if (microSells.length) console.log('  micro:', microSells.map((s) => `${s.isin} ${s.amountCzk}`).join(', '))
  console.log('BUY count:', buys.length)
  console.log('NOTE count:', notes.length)
  console.log('IE00B14X4T88 in BUY:', blockedIsin ? 'FAIL' : 'OK')
  console.log('Car Down Payment NOTE:', carNote ? `OK (${carNote.amountCzk} CZK)` : carBuy ? `FAIL still BUY ${carBuy.isin}` : 'WARN not found')
  console.log('Long-term Wealth BUY:', wealthBuy ? `OK ${wealthBuy.isin} ${wealthBuy.destination}` : 'WARN not found')
  if (blockedIsin || (carBuy && !carNote)) process.exit(1)
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => process.exit(0))

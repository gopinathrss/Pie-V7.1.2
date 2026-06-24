import { getPrisma } from '../src/lib/prisma'
import { importLibraryPriceHistory } from '../src/lib/libraryMetrics'

const ISIN = 'LU1681043599'

async function main() {
  const prisma = await getPrisma()
  const before = await prisma.instrumentLibrary.findUnique({ where: { isin: ISIN } })
  console.log('BEFORE:', {
    ticker: before?.ticker,
    lastPrice: before?.lastPrice != null ? Number(before.lastPrice) : null,
    lastPriceDate: before?.lastPriceDate,
    lastPriceSource: before?.lastPriceSource,
    score: before?.score != null ? Number(before.score) : null
  })

  const result = await importLibraryPriceHistory({ isin: ISIN, runMetrics: true })
  console.log('IMPORT:', JSON.stringify(result, null, 2))

  const after = await prisma.instrumentLibrary.findUnique({ where: { isin: ISIN } })
  const hist = await prisma.priceHistory.count({ where: { isin: ISIN } })
  console.log('AFTER:', {
    ticker: after?.ticker,
    lastPrice: after?.lastPrice != null ? Number(after.lastPrice) : null,
    lastPriceDate: after?.lastPriceDate,
    lastPriceSource: after?.lastPriceSource,
    score: after?.score != null ? Number(after.score) : null,
    return1yrSource: after?.return1yrSource,
    priceHistoryDays: hist
  })
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

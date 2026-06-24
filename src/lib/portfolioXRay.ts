import type { NetWorthResult } from './calculations'
import { num } from './money'

export type TotalPortfolioXRay = {
  totalCzk: number
  breakdown: {
    czechFundsCzk: number
    czechSavingsCzk: number
    czechPensionCzk: number
    indiaNRECzk: number
    indiaNROCzk: number
    indiaFDCzk: number
    indiaMfCzk: number
  }
  trueEquityPct: number
  trueBondsPct: number
  trueCashPct: number
  equityGap: number
  message: string
}

type HoldingSlice = { category?: string | null; currentValueCzk?: unknown; status?: string }

/** Net-worth-wide allocation: Czech fund sleeve only counts as equity/bonds; rest is cash-like. */
export function buildTotalPortfolioXRay(
  netWorth: NetWorthResult,
  holdings: HoldingSlice[],
  targetEquityPct: number
): TotalPortfolioXRay {
  const totalCzk = netWorth.totalCzk
  let fundEquityCzk = 0
  let fundBondsCzk = 0
  for (const h of holdings) {
    if (h?.status === 'EXITED') continue
    const v = num(h.currentValueCzk as import('./money').MoneyInput)
    const cat = String(h.category || 'MIXED').toUpperCase()
    if (cat === 'EQUITY' || cat === 'COMMODITY') fundEquityCzk += v
    else if (cat === 'BONDS') fundBondsCzk += v
  }

  const pct = (part: number) => (totalCzk > 0 ? Math.round((part / totalCzk) * 1000) / 10 : 0)
  const trueEquityPct = pct(fundEquityCzk)
  const trueBondsPct = pct(fundBondsCzk)
  const trueCashPct = Math.max(0, Math.round((100 - trueEquityPct - trueBondsPct) * 10) / 10)
  const equityGap = Math.round((targetEquityPct - trueEquityPct) * 10) / 10

  const message =
    `Your actual equity exposure is ${trueEquityPct}% of net worth, not the Czech-fund-only allocation chart. ` +
    `Savings, pension, and India NRE/NRO/FD are effectively cash for deployment purposes. ` +
    `Your portfolio is ~${trueCashPct}% cash-like.`

  return {
    totalCzk,
    breakdown: {
      czechFundsCzk: netWorth.czechFundsCzk,
      czechSavingsCzk: netWorth.czechSavingsCzk,
      czechPensionCzk: netWorth.czechPensionCzk,
      indiaNRECzk: netWorth.indiaNRECzk,
      indiaNROCzk: netWorth.indiaNROCzk,
      indiaFDCzk: netWorth.indiaFDCzk,
      indiaMfCzk: netWorth.indiaMfCzk
    },
    trueEquityPct,
    trueBondsPct,
    trueCashPct,
    equityGap,
    message
  }
}

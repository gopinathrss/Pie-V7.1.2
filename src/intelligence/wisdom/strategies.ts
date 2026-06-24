import type { WisdomContext, WisdomInsight, WisdomStrategy } from './wisdomLibrary'
import { fmtCzk } from './wisdomLibrary'

const MORTGAGE_RATE_PCT = 4.5
const EQUITY_RETURN_PCT = 12

function insight(
  strategy: WisdomStrategy,
  fields: Omit<WisdomInsight, 'strategyId' | 'strategyName'>
): WisdomInsight {
  return {
    strategyId: strategy.id,
    strategyName: strategy.name,
    ...fields
  }
}

const emergencyBufferFirst: WisdomStrategy = {
  id: 'emergency-buffer-first',
  name: 'Emergency buffer before anything else',
  category: 'PROTECTION',
  shortDescription: 'Fund liquidity before aggressive investing.',
  fullExplanation:
    'A cash buffer covering 3-6 months of expenses prevents forced selling during job gaps or emergencies.',
  urgency: 'HIGH',
  applicabilityCheck: (ctx) => ctx.emergencyFundPct < 100,
  generateInsight(ctx) {
    const pct = Math.round(ctx.emergencyFundPct)
    if (pct >= 100) return null

    const target = ctx.emergencyFundTargetCzk
    const current = ctx.emergencyFundCurrentCzk
    const gap = Math.max(0, target - current)
    const transitionCost = ctx.monthlyExpensesCzk * ctx.monthsToTransition
    const monthlyNeeded = gap > 0 ? Math.ceil(gap / Math.max(1, ctx.monthsToTransition)) : 0
    const monthsRemaining =
      monthlyNeeded > 0 ? Math.ceil(gap / monthlyNeeded) : gap <= 0 ? 0 : 99

    if (pct >= 50 && pct < 100) {
      return insight(emergencyBufferFirst, {
        urgency: 'MEDIUM',
        headline: `Emergency fund ${pct}% complete — almost there`,
        detail: `You hold ${fmtCzk(current)} toward ${fmtCzk(target)} (${pct}% funded). A small top-up completes the buffer.`,
        action: `Add ${fmtCzk(Math.max(0, gap))} when convenient, or redirect up to ${fmtCzk(Math.min(ctx.monthlyInvestableCzk, gap))}/month until 100%.`,
        impact: 'Full buffer removes forced-selling risk during job transition.',
        numbers: { pct, gap, currentCzk: current, targetCzk: target }
      })
    }

    if (pct < 50 && ctx.jobSearchActive) {
      return insight(emergencyBufferFirst, {
        urgency: 'CRITICAL',
        headline: 'You have no safety net during job transition',
        detail: `Your emergency fund is ${pct}% funded (${fmtCzk(current)} of ${fmtCzk(target)}). With active job search, you need ${fmtCzk(target)} liquid before investing aggressively. A job gap of ${ctx.monthsToTransition} months costs about ${fmtCzk(transitionCost)}.`,
        action: `Redirect ${fmtCzk(monthlyNeeded)}/month to savings until the emergency fund reaches ${fmtCzk(target)}.`,
        impact: `Full buffer in about ${monthsRemaining} month(s) at that pace.`,
        numbers: { pct, currentCzk: current, targetCzk: target, transitionCost, monthlyNeeded, monthsRemaining }
      })
    }

    return insight(emergencyBufferFirst, {
      urgency: pct < 75 ? 'HIGH' : 'MEDIUM',
      headline: `Emergency fund ${pct}% complete - ${fmtCzk(gap)} still needed`,
      detail: `You hold ${fmtCzk(current)} toward a ${fmtCzk(target)} target (${pct}% funded). Until this is full, market volatility can force you to sell at the wrong time.`,
      action: `Allocate ${fmtCzk(Math.min(ctx.monthlyInvestableCzk, monthlyNeeded || gap / 6))}/month to cash until the buffer is complete.`,
      impact: `Reaching 100% in roughly ${monthsRemaining} month(s) at current surplus.`,
      numbers: { pct, gap, currentCzk: current, targetCzk: target }
    })
  }
}

const leverageArbitrage: WisdomStrategy = {
  id: 'leverage-arbitrage',
  name: 'Borrow cheap, invest at higher return',
  category: 'LEVERAGE',
  shortDescription: 'Mortgage spread vs equity CAGR for property goals.',
  fullExplanation:
    'When expected equity returns exceed mortgage cost by a comfortable margin, financing plus investing the difference can beat an all-cash purchase.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.hasPropertyGoal && ctx.monthlyIncomeCzk > 60_000,
  generateInsight(ctx) {
    const spread = EQUITY_RETURN_PCT - MORTGAGE_RATE_PCT
    if (spread < 2) return null
    const propertyGoal = ctx.goals.find(
      (g) => g.status === 'ACTIVE' && (g.category === 'PROPERTY' || g.loanEnabled)
    )
    const target = propertyGoal ? Number(propertyGoal.targetAmountCzk) : 4_000_000
    const downPct = propertyGoal ? Number(propertyGoal.downPaymentPct) || 20 : 20
    const downPayment = target
    const loanAmount = Math.max(0, target / (downPct / 100) - downPayment)
    const investedCorpus = loanAmount
    const fvInvested = investedCorpus * Math.pow(1 + EQUITY_RETURN_PCT / 100, 25)
    const propertyOnly = target * Math.pow(1.03, 25)
    const benefit = Math.round(fvInvested - propertyOnly)

    return insight(leverageArbitrage, {
      urgency: 'MEDIUM',
      headline: 'Loan + invest can beat cash purchase for property',
      detail: `Czech mortgage ~${MORTGAGE_RATE_PCT}% vs equity ~${EQUITY_RETURN_PCT}% CAGR ~${spread.toFixed(1)}% annual spread. On a ${fmtCzk(loanAmount)} loan over 25 years, investing instead of prepaying could grow to ~${fmtCzk(fvInvested)} vs property appreciation alone ~${fmtCzk(propertyOnly)}.`,
      action: `Plan for ${downPct}% down (${fmtCzk(downPayment)}), keep the remainder invested in diversified equity.`,
      impact: `Roughly ${fmtCzk(benefit)} higher net worth after 25 years vs buying outright (model assumption).`,
      numbers: { spread, downPayment, loanAmount, benefit, mortgageRate: MORTGAGE_RATE_PCT, equityReturn: EQUITY_RETURN_PCT }
    })
  }
}

const taxFreeHarvest: WisdomStrategy = {
  id: 'tax-free-harvest',
  name: 'Czech 3-year capital gains exemption',
  category: 'TAX',
  shortDescription: 'Harvest gains tax-free after three years.',
  fullExplanation: 'Czech tax residents pay no CGT on qualifying fund shares held 3+ years.',
  urgency: 'HIGH',
  applicabilityCheck: (ctx) =>
    ctx.holdingsApproachingTaxFree > 0 || ctx.holdingsAlreadyTaxFree > 0,
  generateInsight(ctx) {
    if (ctx.holdingsAlreadyTaxFree > 0) {
      const n = ctx.holdingsAlreadyTaxFree
      const total = ctx.taxFreeHoldingsValueCzk
      return insight(taxFreeHarvest, {
        urgency: 'HIGH',
        headline: `${n} holding(s) are tax-free - sell strategically`,
        detail: `Holdings held 3+ years in Czech Republic are exempt from capital gains tax. You have ${n} tax-free position(s) worth ${fmtCzk(total)}. Any profit on these is yours to keep.`,
        action: 'Review these positions. If overweight, sell and rebalance tax-free.',
        impact: `Avoids estimated 15-21% CGT on ${fmtCzk(total)} of gains.`,
        numbers: { taxFreeCount: n, totalValue: total }
      })
    }
    const n = ctx.holdingsApproachingTaxFree
    const names = ctx.approachingTaxFreeNames.slice(0, 3).join(', ') || 'funds'
    const estTax = Math.round(ctx.taxFreeHoldingsValueCzk * 0.15)
    return insight(taxFreeHarvest, {
      urgency: 'MEDIUM',
      headline: `${n} holding(s) reach tax-free status within 90 days`,
      detail: `Do not sell ${names} before their 3-year anniversary. Waiting avoids an estimated ${fmtCzk(estTax)} in capital gains tax on recent gains.`,
      action: 'Mark tax-free dates in your calendar and defer discretionary sells until after.',
      impact: `Keeps future profit tax-exempt on those lines.`,
      numbers: { approachingCount: n, estTaxSaving: estTax }
    })
  }
}

const currencyRouting: WisdomStrategy = {
  id: 'currency-routing',
  name: 'Match savings currency to goal currency',
  category: 'CURRENCY',
  shortDescription: 'Build EUR exposure before an EUR salary.',
  fullExplanation: 'Income currency and investment currency should align before relocation.',
  urgency: 'HIGH',
  applicabilityCheck: (ctx) => ctx.jobSearchActive && ctx.eurExposurePct < 20,
  generateInsight(ctx) {
    const targetEurPct = 35
    const gapPct = Math.max(0, targetEurPct - ctx.eurExposurePct)
    const gapCzk = Math.round((gapPct / 100) * ctx.totalPortfolioCzk)
    return insight(currencyRouting, {
      urgency: 'HIGH',
      headline: 'Your savings are CZK but your next salary may be EUR',
      detail: `EUR exposure is ${ctx.eurExposurePct.toFixed(1)}% of portfolio. If you move to Netherlands/Germany, income becomes EUR while many Czech funds stay CZK-denominated. Target 30-40% EUR exposure before the move. Current gap: ${gapPct.toFixed(1)}%.`,
      action: `Shift about ${fmtCzk(gapCzk)} from CZK-denominated to EUR-denominated funds over the next 6 months.`,
      impact: 'Reduces currency mismatch when salary shifts.',
      numbers: { eurPct: ctx.eurExposurePct, gapPct, gapCzk, targetEurPct }
    })
  }
}

const inrDepreciationHedge: WisdomStrategy = {
  id: 'inr-depreciation-hedge',
  name: 'INR is weakening - act on India holdings',
  category: 'CURRENCY',
  shortDescription: 'INR drag vs EUR weakens India cash and FDs.',
  fullExplanation: 'Low INR deposit rates rarely beat EUR/INR depreciation.',
  urgency: 'HIGH',
  applicabilityCheck: (ctx) => {
    const trend = (ctx.eurInrTrend || '').toLowerCase()
    return ctx.inrTotalCzk > 100_000 && (trend === 'weakening' || trend === 'down')
  },
  generateInsight(ctx) {
    const extraReturn = 0.09
    const yearly = Math.round(ctx.inrTotalCzk * extraReturn)
    return insight(inrDepreciationHedge, {
      urgency: 'HIGH',
      headline: `Your India block (${fmtCzk(ctx.inrTotalCzk)}) is losing EUR purchasing power`,
      detail: `INR has weakened vs EUR. India holdings (${fmtCzk(ctx.inrTotalCzk)} equivalent) earn ~3-4% while INR depreciates - real return after FX is often 0-1%.`,
      action: 'Move maturing FDs to a Nifty 50 index fund (~13% historical CAGR) or repatriate to CZK/EUR.',
      impact: `Estimated additional return ~${fmtCzk(yearly)}/year vs idle INR cash.`,
      numbers: { inrCzk: ctx.inrTotalCzk, yearlyBenefit: yearly }
    })
  }
}

const ageBasedAllocation: WisdomStrategy = {
  id: 'age-based-allocation',
  name: 'Age-appropriate equity/bond split',
  category: 'ALLOCATION',
  shortDescription: 'Equity sleeve vs age and risk profile.',
  fullExplanation: 'Classic rule: 100 minus age for moderate investors.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.ageKnown,
  generateInsight(ctx) {
    const aggressive = (ctx.riskProfile || '').toUpperCase().includes('AGGRESS')
    const recommended = aggressive ? Math.max(50, 110 - ctx.ageYears) : Math.max(40, 100 - ctx.ageYears)
    const actual = ctx.equityPct
    const diff = Math.round(actual - recommended)
    if (Math.abs(diff) < 8) return null
    const over = diff > 0
    return insight(ageBasedAllocation, {
      urgency: Math.abs(diff) > 20 ? 'HIGH' : 'MEDIUM',
      headline: 'Your equity allocation may not match your age and risk',
      detail: `At age ${ctx.ageYears} with ${ctx.riskProfile} risk, recommended equity is ~${recommended}%. Current: ${actual.toFixed(1)}%. You are ${over ? 'over' : 'under'}weight by ${Math.abs(diff)} pp.`,
      action: over
        ? `Trim ${fmtCzk((Math.abs(diff) / 100) * ctx.totalPortfolioCzk)} from equity into bonds/cash over 2-3 months.`
        : `Add ${fmtCzk((Math.abs(diff) / 100) * ctx.totalPortfolioCzk)} to equity via monthly SIPs.`,
      impact: 'Aligns drawdown risk with time horizon.',
      numbers: { age: ctx.ageYears, recommended, actual, diff }
    })
  }
}

const sipSalaryIncrease: WisdomStrategy = {
  id: 'sip-salary-increase',
  name: 'Invest 50% of every salary increase',
  category: 'COMPOUNDING',
  shortDescription: 'Capture raises without lifestyle creep.',
  fullExplanation: 'Half of each raise to wealth, half to life quality.',
  urgency: 'MEDIUM',
  applicabilityCheck: () => true,
  generateInsight(ctx) {
    const raise = Math.round(ctx.monthlyIncomeCzk * 0.1)
    const investHalf = Math.round(raise / 2)
    const tenYear = Math.round(
      investHalf * 12 * ((Math.pow(1 + EQUITY_RETURN_PCT / 100, 10) - 1) / (EQUITY_RETURN_PCT / 100))
    )
    return insight(sipSalaryIncrease, {
      urgency: 'MEDIUM',
      headline: 'Every salary hike is a wealth-building opportunity',
      detail: `If salary rises by ${fmtCzk(raise)}/month, investing ${fmtCzk(investHalf)} (50%) into equity at ~${EQUITY_RETURN_PCT}% adds roughly ${fmtCzk(tenYear)} over 10 years. The other ${fmtCzk(raise - investHalf)} improves lifestyle.`,
      action: 'Set a rule: any raise -> auto-increase SIP by 50% of the increment.',
      impact: 'Compounds raises without full lifestyle inflation.',
      numbers: { raise, investHalf, tenYearFv: tenYear }
    })
  }
}

const ruleOf72: WisdomStrategy = {
  id: 'rule-of-72',
  name: 'Money doubling timeline',
  category: 'COMPOUNDING',
  shortDescription: 'Rule of 72 for doubling time.',
  fullExplanation: 'Years to double ~ 72 / annual return %.',
  urgency: 'LOW',
  applicabilityCheck: () => true,
  generateInsight(ctx) {
    const eqYears = Math.round(72 / EQUITY_RETURN_PCT)
    const mortYears = Math.round(72 / MORTGAGE_RATE_PCT)
    const saveYears = Math.round(72 / 3)
    const p = ctx.totalPortfolioCzk
    const eqSlice = Math.round((ctx.equityPct / 100) * p)
    return insight(ruleOf72, {
      urgency: 'LOW',
      headline: 'Your money doubling timeline',
      detail: `At ${EQUITY_RETURN_PCT}% CAGR (equity): doubles every ~${eqYears} years. At ${MORTGAGE_RATE_PCT}% (mortgage): ~${mortYears} years. At 3% (savings): ~${saveYears} years. Your ~${fmtCzk(eqSlice)} equity sleeve becomes ~${fmtCzk(eqSlice * 2)} in ${eqYears}y, ~${fmtCzk(eqSlice * 4)} in ${eqYears * 2}y.`,
      action: 'Prefer higher long-term return vehicles for goals 5+ years away.',
      impact: 'Clarifies why equity dominates long horizons.',
      numbers: { eqYears, mortYears, saveYears, equitySlice: eqSlice }
    })
  }
}

const liquidityLadder: WisdomStrategy = {
  id: 'liquidity-ladder',
  name: 'Three-tier liquidity structure',
  category: 'PROTECTION',
  shortDescription: 'Tiered cash, liquid fund, short bonds.',
  fullExplanation: 'Match liquidity tier to expense horizon.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.liquidCzk < ctx.monthlyExpensesCzk * 6,
  generateInsight(ctx) {
    const tier1 = ctx.monthlyExpensesCzk * 3
    const tier2 = ctx.monthlyExpensesCzk * 3
    const tier3 = ctx.monthlyExpensesCzk * 6
    const target = tier1 + tier2 + tier3
    const gap = Math.max(0, target - ctx.liquidCzk)
    return insight(liquidityLadder, {
      urgency: ctx.jobSearchActive ? 'HIGH' : 'MEDIUM',
      headline: 'Build a three-tier liquidity ladder',
      detail: `Tier 1: ${fmtCzk(tier1)} in savings (instant). Tier 2: ${fmtCzk(tier2)} in liquid fund (~6-7%). Tier 3: ${fmtCzk(tier3)} in short bonds (~7-8%). You have ${fmtCzk(ctx.liquidCzk)} liquid. Gap: ${fmtCzk(gap)}.`,
      action: `Build Tier 1 first (3 months = ${fmtCzk(tier1)}), then Tier 2 with surplus.`,
      impact: 'Covers emergencies without selling long-term holdings.',
      numbers: { tier1, tier2, tier3, gap, liquid: ctx.liquidCzk }
    })
  }
}

const propertyRentRatio: WisdomStrategy = {
  id: 'property-rent-ratio',
  name: 'Rent-to-price ratio for property timing',
  category: 'TIMING',
  shortDescription: 'Buy when gross yield >= 4%.',
  fullExplanation: 'Annual rent / price gauges buy vs rent.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.hasPropertyGoal,
  generateInsight(ctx) {
    const goal = ctx.goals.find((g) => g.category === 'PROPERTY' && g.status === 'ACTIVE')
    const price = goal ? Number(goal.targetAmountCzk) * 5 : 4_000_000
    const rent = Math.round(price * 0.045 / 12)
    const yieldPct = ((rent * 12) / price) * 100
    return insight(propertyRentRatio, {
      urgency: 'MEDIUM',
      headline: 'Check rent-to-price before buying property',
      detail: `Rule: buy when annual rent / price > 4%. Example: ${fmtCzk(price)} with ~${fmtCzk(rent)}/month rent ~${yieldPct.toFixed(2)}% gross yield. Below 4% (e.g. many Prague listings ~3.7%), renting and investing the down payment often wins.`,
      action: 'Before any purchase: compute annual rent / asking price. If < 4%, compare investing the down payment instead.',
      impact: 'Avoids locking capital in low-yield property.',
      numbers: { examplePrice: price, exampleRent: rent, yieldPct }
    })
  }
}

const systematicWithdrawal: WisdomStrategy = {
  id: 'systematic-withdrawal',
  name: 'SWP to pay loan EMI',
  category: 'LEVERAGE',
  shortDescription: 'Withdraw returns to cover mortgage if spread positive.',
  fullExplanation: 'Systematic withdrawal plan vs EMI when equity return > mortgage + buffer.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.hasPropertyGoal && ctx.totalPortfolioCzk > 500_000,
  generateInsight(ctx) {
    const propertyPrice = 4_000_000
    const loanAmount = propertyPrice * 0.8
    const loanYears = 25
    const monthlyRate = MORTGAGE_RATE_PCT / 100 / 12
    const n = loanYears * 12
    const emi =
      (loanAmount * monthlyRate * Math.pow(1 + monthlyRate, n)) /
      (Math.pow(1 + monthlyRate, n) - 1)
    const spread = EQUITY_RETURN_PCT - MORTGAGE_RATE_PCT
    const works = spread > 2
    const monthlyR = EQUITY_RETURN_PCT / 100 / 12
    const projectedCorpus = loanAmount * Math.pow(1 + monthlyR, n) - emi * ((Math.pow(1 + monthlyR, n) - 1) / monthlyR)
    return insight(systematicWithdrawal, {
      urgency: 'MEDIUM',
      headline: works ? 'SWP can cover mortgage if returns hold' : 'SWP mortgage hack is risky at current spread',
      detail: `Invest ${fmtCzk(loanAmount)} instead of all-cash. EMI ~${fmtCzk(emi)}/month over ${loanYears}y. Spread equity ${EQUITY_RETURN_PCT}% vs mortgage ${MORTGAGE_RATE_PCT}% = ${spread.toFixed(1)}% - ${works ? 'works with buffer' : 'too thin'}. Model corpus after EMIs ~${fmtCzk(Math.max(0, projectedCorpus))}.`,
      action: works
        ? 'Model SWP from balanced fund; ensure 2% spread buffer before relying on withdrawals.'
        : 'Prefer larger down payment or lower loan until spread widens.',
      impact: works ? 'Property paid + invested corpus may remain.' : 'Rate risk dominates - avoid leverage.',
      numbers: { emi: Math.round(emi), spread, projectedCorpus: Math.round(projectedCorpus), works: works ? 1 : 0 }
    })
  }
}

const expenseRatioDrag: WisdomStrategy = {
  id: 'expense-ratio-drag',
  name: 'Fund fees erode compounding',
  category: 'ALLOCATION',
  shortDescription: 'TER drag vs index funds.',
  fullExplanation: 'Each 1% TER costs compounding over decades.',
  urgency: 'LOW',
  applicabilityCheck: (ctx) => ctx.holdingsCount > 0 && ctx.maxTerPct > 0.5,
  generateInsight(ctx) {
    const drag = 0.0093
    const tenYearCost = Math.round(ctx.totalPortfolioCzk * drag * 10)
    return insight(expenseRatioDrag, {
      urgency: ctx.maxTerPct > 1 ? 'MEDIUM' : 'LOW',
      headline: 'High TER funds silently eat your returns',
      detail: `1% TER vs 0.07% (e.g. Vanguard S&P500) costs ~${fmtCzk(tenYearCost)} over 10 years on a ${fmtCzk(ctx.totalPortfolioCzk)} portfolio. Your average TER ~${ctx.avgTerPct.toFixed(2)}%, max ~${ctx.maxTerPct.toFixed(2)}%.`,
      action: 'Audit fund TERs. Replace any fund with TER > 1% with a lower-cost index if exposure matches.',
      impact: `Keeps ~${fmtCzk(tenYearCost)} more compounding in your pocket.`,
      numbers: { tenYearCost, avgTer: ctx.avgTerPct, maxTer: ctx.maxTerPct }
    })
  }
}

const geographicDiversification: WisdomStrategy = {
  id: 'geographic-diversification',
  name: "Don't put everything in one country/currency",
  category: 'ALLOCATION',
  shortDescription: 'Cap single-region concentration.',
  fullExplanation: 'Regional shocks hit concentrated portfolios harder.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.usdExposurePct > 50 || ctx.equityPct > 80,
  generateInsight(ctx) {
    if (ctx.usdExposurePct > 50) {
      return insight(geographicDiversification, {
        urgency: 'MEDIUM',
        headline: 'Over 50% USD exposure - concentration risk',
        detail: `US market is ${ctx.usdExposurePct.toFixed(1)}% of your equity. 2022 saw S&P500 drop ~19%. European and emerging funds provide buffer. Target: max ~50% in any single currency/region.`,
        action: `Rebalance ${fmtCzk((ctx.usdExposurePct - 50) / 100 * ctx.totalPortfolioCzk)} from USD-heavy funds into EUR/global mix.`,
        impact: 'Smoother path through regional downturns.',
        numbers: { usdPct: ctx.usdExposurePct }
      })
    }
    return insight(geographicDiversification, {
      urgency: 'MEDIUM',
      headline: `${ctx.equityPct.toFixed(0)}% equity - high volatility sleeve`,
      detail: `Equity is ${ctx.equityPct.toFixed(1)}% of portfolio (>80% threshold). A 20% equity drawdown hits ${fmtCzk((ctx.equityPct / 100) * ctx.totalPortfolioCzk * 0.2)} on paper.`,
      action: `Move ${fmtCzk(ctx.totalPortfolioCzk * 0.1)} into bonds/cash over 3 months unless horizon is 15+ years.`,
      impact: 'Reduces sequence-of-returns risk.',
      numbers: { equityPct: ctx.equityPct }
    })
  }
}

const incomeProtection: WisdomStrategy = {
  id: 'income-protection',
  name: 'Your income is your most valuable asset',
  category: 'PROTECTION',
  shortDescription: 'Human capital vs portfolio size.',
  fullExplanation: 'Future earnings often dwarf invested capital for younger workers.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.ageKnown && (ctx.jobSearchActive || ctx.ageYears < 40),
  generateInsight(ctx) {
    const yearsLeft = Math.max(1, 65 - ctx.ageYears)
    const humanCapital = ctx.monthlyIncomeCzk * 12 * yearsLeft
    const multiple = ctx.totalPortfolioCzk > 0 ? (humanCapital / ctx.totalPortfolioCzk).toFixed(1) : '-'
    return insight(incomeProtection, {
      urgency: ctx.jobSearchActive ? 'HIGH' : 'MEDIUM',
      headline: 'Your future earnings dwarf your current portfolio',
      detail: `At ${fmtCzk(ctx.monthlyIncomeCzk)}/month for ~${yearsLeft} working years, human capital ~ ${fmtCzk(humanCapital)} - ${multiple}x portfolio ${fmtCzk(ctx.totalPortfolioCzk)}. Protecting and growing income is the highest-ROI decision.`,
      action: ctx.jobSearchActive
        ? 'EUR job transition is the single biggest financial lever available now.'
        : 'Prioritize skills and income stability alongside investing.',
      impact: 'One salary step can exceed a decade of portfolio returns.',
      numbers: { humanCapital, multiple, yearsLeft }
    })
  }
}

/** fmtCzk() already suffixes amounts with " Kč" — never append Kč again in templates. */
function dedupeKcSuffix(text: string): string {
  return text.replace(/(\d[\d,]*)\s*Kč\s+Kč/gi, '$1 Kč').replace(/Kč\s*Kč/gi, 'Kč')
}

const sleepingMoneyAlert: WisdomStrategy = {
  id: 'sleeping-money-alert',
  name: 'Idle savings earning below inflation',
  category: 'ALLOCATION',
  shortDescription: 'Surplus cash above emergency target earns too little.',
  fullExplanation:
    'Cash above your emergency fund target in low-yield savings sacrifices long-term growth versus diversified equity.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) =>
    ctx.emergencyFundTargetCzk > 0 && ctx.totalSavingsCzk > ctx.emergencyFundTargetCzk * 1.5,
  generateInsight(ctx) {
    const emergencyTarget = ctx.emergencyFundTargetCzk
    const totalSavingsCzk = ctx.totalSavingsCzk
    const surplusCzk = Math.max(0, totalSavingsCzk - emergencyTarget)
    if (surplusCzk <= 0) return null

    const savingsRate = 0.03
    const equityReturn = 0.12
    const oppRate = equityReturn - savingsRate
    const lostReturnAnnual = Math.round(surplusCzk * oppRate)
    const tenYearDiff = Math.round(
      surplusCzk * (Math.pow(1 + equityReturn, 10) - Math.pow(1 + savingsRate, 10))
    )
    const deploy60 = Math.round(surplusCzk * 0.6)
    const buffer40 = Math.round(surplusCzk * 0.4)
    const impact10y = Math.round(lostReturnAnnual * 10 * 1.5)
    const urgency = surplusCzk > 200_000 ? 'HIGH' : 'MEDIUM'

    const headline = dedupeKcSuffix(
      `You have ${fmtCzk(surplusCzk)} sleeping in savings earning only 3%`
    )
    const detail = dedupeKcSuffix(
      `Your savings accounts hold ${fmtCzk(totalSavingsCzk)}. After covering your emergency fund target (${fmtCzk(emergencyTarget)}), ` +
        `you have ${fmtCzk(surplusCzk)} surplus earning about 3% savings rate. At equity returns of 12%, this costs you ${fmtCzk(lostReturnAnnual)}/year in missed growth. ` +
        `Over 10 years: ${fmtCzk(tenYearDiff)} difference.`
    )
    const action = dedupeKcSuffix(
      `Deploy ${fmtCzk(deploy60)} to equity funds (keep ${fmtCzk(buffer40)} as buffer above emergency fund). Suggested: Vanguard S&P500 or Top Stocks.`
    )
    const impact = dedupeKcSuffix(
      `Estimated additional wealth in 10 years: ${fmtCzk(impact10y)}`
    )

    return insight(sleepingMoneyAlert, {
      urgency,
      headline,
      detail,
      action,
      impact,
      numbers: {
        totalSavingsCzk,
        emergencyTarget,
        surplusCzk,
        lostReturnAnnual,
        tenYearDiff,
        deploy60,
        buffer40
      }
    })
  }
}

const compoundingPatience: WisdomStrategy = {
  id: 'compounding-patience',
  name: 'Time in market beats timing the market',
  category: 'COMPOUNDING',
  shortDescription: 'Stay invested through volatility.',
  fullExplanation: 'Missing best days devastates long-term CAGR.',
  urgency: 'LOW',
  applicabilityCheck: () => true,
  generateInsight(ctx) {
    const p = ctx.totalPortfolioCzk
    const ten = Math.round(p * Math.pow(1.12, 10))
    const twenty = Math.round(p * Math.pow(1.12, 20))
    return insight(compoundingPatience, {
      urgency: 'LOW',
      headline: 'Your biggest risk is stopping SIPs during downturns',
      detail: `Missing the best 10 days in 20 years can halve returns. ${fmtCzk(p)} at 12% becomes ~${fmtCzk(ten)} in 10 years, ~${fmtCzk(twenty)} in 20. A 20% crash followed by recovery still beats never investing.`,
      action: 'Keep SIPs running regardless of headlines. Downturns are discount sales for long horizons.',
      impact: 'Preserves compounding curve.',
      numbers: { portfolio: p, tenYear: ten, twentyYear: twenty }
    })
  }
}

const SAVINGS_ACCOUNT_RATE_PCT = 3

function equityCzkFromCtx(ctx: WisdomContext): number {
  return Math.round((ctx.totalPortfolioCzk * ctx.equityPct) / 100)
}

function sp500IsDown(ctx: WisdomContext): boolean {
  const t = (ctx.sp500Trend30d || '').toLowerCase()
  return t === 'down' || t === 'falling' || t === 'weak'
}

const enoughIsEnough: WisdomStrategy = {
  id: 'enough-is-enough',
  name: 'Wealth is what you do not spend',
  category: 'COMPOUNDING',
  shortDescription: 'Savings rate matters more than investment returns.',
  fullExplanation:
    'Psychology of Money: building wealth requires spending less than you earn; the savings rate dominates long-term outcomes.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) =>
    ctx.monthlyIncomeCzk > 0 &&
    ctx.monthlyInvestableCzk / ctx.monthlyIncomeCzk < 0.2,
  generateInsight(ctx) {
    const savingsRate = Math.round((ctx.monthlyInvestableCzk / ctx.monthlyIncomeCzk) * 1000) / 10
    const target30 = Math.round(ctx.monthlyIncomeCzk * 0.3)
    const yearlyExtra = Math.round((target30 - ctx.monthlyInvestableCzk) * 12)
    const onePctYearly = Math.round(ctx.monthlyIncomeCzk * 0.01 * 12)
    const thirtyYearAt10 = Math.round(2000 * 12 * ((Math.pow(1.1, 30) - 1) / 0.1))
    return insight(enoughIsEnough, {
      urgency: 'MEDIUM',
      headline: `Your savings rate of ${savingsRate}% is below the wealth-building threshold`,
      detail: `Savings rate matters more than investment returns. At ${savingsRate}%, you are saving ${fmtCzk(ctx.monthlyInvestableCzk)}/mo. Raising it to 30% (${fmtCzk(target30)}/mo) would add ${fmtCzk(yearlyExtra)}/yr to your investment base.`,
      action: `Find one fixed expense to cut. Even ${fmtCzk(2000)}/mo less in lifestyle = ${fmtCzk(thirtyYearAt10)} more over 30 years at 10%.`,
      impact: `Every 1% increase in savings rate = ${fmtCzk(onePctYearly)}/year more invested.`,
      numbers: { savingsRate, target30, yearlyExtra, onePctYearly, thirtyYearAt10 }
    })
  }
}

const volatilityIsThePrice: WisdomStrategy = {
  id: 'volatility-is-the-price',
  name: 'Market drops are the entry fee for long-term returns',
  category: 'COMPOUNDING',
  shortDescription: 'Volatility is the price of admission, not a fine.',
  fullExplanation:
    'Psychology of Money: short-term drawdowns are normal; selling turns temporary declines into permanent losses.',
  urgency: 'LOW',
  applicabilityCheck: (ctx) => ctx.equityPct > 20,
  generateInsight(ctx) {
    const eq = equityCzkFromCtx(ctx)
    if (sp500IsDown(ctx)) {
      return insight(volatilityIsThePrice, {
        urgency: 'HIGH',
        headline: 'Markets are down - this is normal, not a crisis',
        detail: `S&P500 has dropped 20%+ eleven times since 1980 and still returned ~10%/yr on average. Your ${fmtCzk(eq)} in equity is not at risk unless you sell. Downturns are temporary. Selling locks in the loss permanently.`,
        action: 'Do not sell. Continue your SIPs. If you have spare cash, this is a buying opportunity.',
        impact: 'Staying invested preserves long-term compounding.',
        numbers: { equityCzk: eq, sp500Trend: ctx.sp500Trend30d }
      })
    }
    const doubled6y = Math.round(eq * 2)
    return insight(volatilityIsThePrice, {
      urgency: 'LOW',
      headline: 'Your equity holdings are compounding - stay the course',
      detail: `Time in market beats timing the market. Your ${fmtCzk(eq)} in equity at 12% CAGR doubles every 6 years (~${fmtCzk(doubled6y)}).`,
      action: 'No action needed. Keep SIPs running.',
      impact: 'Discipline through calm markets avoids behavioral mistakes later.',
      numbers: { equityCzk: eq, doubled6y }
    })
  }
}

const longTails: WisdomStrategy = {
  id: 'long-tails',
  name: 'Too many funds dilutes your best ideas',
  category: 'ALLOCATION',
  shortDescription: 'Concentrate on a handful of quality funds.',
  fullExplanation:
    'Coffee Can / Psychology of Money: beyond 6-8 funds, overlap and TER drag pull returns toward the average.',
  urgency: 'MEDIUM',
  applicabilityCheck: (ctx) => ctx.holdingsCount > 8,
  generateInsight(ctx) {
    return insight(longTails, {
      urgency: 'MEDIUM',
      headline: `You hold ${ctx.holdingsCount} funds - more funds does not mean more diversification`,
      detail: `The best investors hold 6-8 funds maximum. Beyond that, each new fund dilutes returns toward the average. Your ${ctx.holdingsCount} holdings likely have significant overlap. Consolidating to 5-6 quality funds improves both returns and manageability.`,
      action: 'Review holdings for overlap. Consider consolidating 3-4 similar Czech equity funds into one index fund.',
      impact: 'Fewer, better funds = cleaner portfolio and lower total TER drag.',
      numbers: { holdingsCount: ctx.holdingsCount }
    })
  }
}

const marginOfSafety: WisdomStrategy = {
  id: 'margin-of-safety',
  name: 'Buy at a discount - never pay full price',
  category: 'TIMING',
  shortDescription: 'Graham: invest when you have a margin of safety.',
  fullExplanation:
    'The Intelligent Investor: buy below intrinsic value; market weakness improves the margin for patient investors.',
  urgency: 'LOW',
  applicabilityCheck: (ctx) => ctx.equityPct > 10 || ctx.hasPropertyGoal,
  generateInsight(ctx) {
    if (sp500IsDown(ctx)) {
      return insight(marginOfSafety, {
        urgency: 'HIGH',
        headline: 'Markets are down - margin of safety is improving',
        detail: `Benjamin Graham's core principle: only buy when you get a meaningful discount to intrinsic value. Current market weakness creates buying opportunity. S&P500 down = same future earnings at lower price.`,
        action: 'Consider deploying some savings surplus to Vanguard S&P500 now. Dollar-cost average over 3 months.',
        impact: 'Buying in weakness raises long-term expected returns vs buying at peaks.',
        numbers: { sp500Trend: ctx.sp500Trend30d }
      })
    }
    return insight(marginOfSafety, {
      urgency: 'LOW',
      headline: 'Markets near fair value - invest regularly, not in lumps',
      detail: `At current valuations, DCA (monthly SIP) is safer than lump sum. Avoid investing large amounts when markets are at all-time highs.`,
      action: 'Stick to your monthly SIP amounts. Hold surplus cash for the next correction.',
      impact: 'DCA reduces timing risk when margin of safety is thin.',
      numbers: { sp500Trend: ctx.sp500Trend30d }
    })
  }
}

const mrMarketBipolar: WisdomStrategy = {
  id: 'mr-market-bipolar',
  name: 'Do not let market panic become your panic',
  category: 'TIMING',
  shortDescription: 'Graham: Mr. Market offers prices, you decide.',
  fullExplanation:
    'The Intelligent Investor: treat market quotes as offers from a manic partner, not commands.',
  urgency: 'HIGH',
  applicabilityCheck: (ctx) => {
    const geo = (ctx.geopoliticalRisk || '').toUpperCase()
    return geo === 'HIGH' || sp500IsDown(ctx)
  },
  generateInsight(ctx) {
    return insight(mrMarketBipolar, {
      urgency: 'HIGH',
      headline: 'Mr. Market is currently panicking - you do not have to',
      detail: `Graham's 'Mr. Market' metaphor: the market is a manic-depressive business partner who offers to buy or sell every day at wildly different prices. Current geopolitical risk is ${ctx.geopoliticalRisk}. This is Mr. Market being fearful - Buffett says be greedy when others are fearful.`,
      action: 'Your plan: hold existing positions, continue SIPs, deploy surplus on further dips. Do not read daily news and make trades.',
      impact: 'Investors who stayed invested through every crisis since 1970 outperformed those who tried to time the market by 4-6%/yr.',
      numbers: { geopoliticalRisk: ctx.geopoliticalRisk, sp500Trend: ctx.sp500Trend30d }
    })
  }
}

const assetsVsLiabilities: WisdomStrategy = {
  id: 'assets-vs-liabilities',
  name: 'Every Kc should be in an asset, not a liability',
  category: 'ALLOCATION',
  shortDescription: 'Kiyosaki: cash at inflation is a liability in disguise.',
  fullExplanation:
    'Rich Dad Poor Dad: assets put money in your pocket; idle savings at low rates are liabilities in real terms.',
  urgency: 'HIGH',
  applicabilityCheck: (ctx) =>
    ctx.emergencyFundTargetCzk > 0 &&
    ctx.totalSavingsCzk > ctx.emergencyFundTargetCzk * 1.5,
  generateInsight(ctx) {
    const surplusCzk = Math.max(0, ctx.totalSavingsCzk - ctx.emergencyFundTargetCzk)
    const cpi = ctx.czechCpi ?? 2.5
    const realReturn = SAVINGS_ACCOUNT_RATE_PCT - cpi
    const deploy60 = Math.round(surplusCzk * 0.6)
    const buffer40 = Math.round(surplusCzk * 0.4)
    const extraReturns = Math.round(surplusCzk * 0.09)
    return insight(assetsVsLiabilities, {
      urgency: 'HIGH',
      headline: `You have ${fmtCzk(surplusCzk)} sitting in a borderline liability`,
      detail: `Kiyosaki's rule: assets put money in your pocket, liabilities take money out. Savings at ${SAVINGS_ACCOUNT_RATE_PCT}% with inflation at ${cpi}% = real return of ${realReturn.toFixed(1)}% (barely positive or negative). Meanwhile equity returns ~12%. Your surplus ${fmtCzk(surplusCzk)} is working at minimal capacity.`,
      action: `Deploy ${fmtCzk(deploy60)} to equity/balanced funds. Keep ${fmtCzk(buffer40)} as above-emergency buffer.`,
      impact: `Converting savings to equity: ${fmtCzk(extraReturns)}/year in additional returns.`,
      numbers: { surplusCzk, cpi, realReturn, deploy60, buffer40, extraReturns }
    })
  }
}

const coffeeCanHold: WisdomStrategy = {
  id: 'coffee-can-hold',
  name: 'Buy quality and do nothing for 10 years',
  category: 'COMPOUNDING',
  shortDescription: 'Coffee Can: minimize transactions and noise.',
  fullExplanation:
    'Coffee Can Investing: buy quality, hold for years; taxes and tinkering destroy 2-4%/yr.',
  urgency: 'LOW',
  applicabilityCheck: (ctx) => ctx.holdingsCount > 3,
  generateInsight(ctx) {
    const behavioralDrag = Math.round(ctx.totalPortfolioCzk * 0.02)
    return insight(coffeeCanHold, {
      urgency: 'LOW',
      headline: 'Your best action this month may be: do nothing',
      detail: `Saurabh Mukherjea's Coffee Can method: buy quality, put it in a metaphorical coffee can, and do not touch it for 10 years. Transaction costs, taxes on short-term gains, and behavioral errors destroy 2-4%/yr of returns. Review allocation quarterly. Do not tinker monthly.`,
      action: 'Unless your allocation has drifted >10pp from target, make no changes this month. Your job: keep SIPs running, ignore short-term noise.',
      impact: `Reducing annual transactions from 12 to 4 saves estimated ${fmtCzk(behavioralDrag)}/yr in behavioral drag.`,
      numbers: { behavioralDrag, holdingsCount: ctx.holdingsCount }
    })
  }
}

const insuranceFirst: WisdomStrategy = {
  id: 'insurance-first',
  name: 'Protect before you invest',
  category: 'PROTECTION',
  shortDescription: 'Term cover before aggressive investing (Monika Halan).',
  fullExplanation:
    "Let's Talk Money: 10-12x annual income in term insurance before scaling investments; India assets need India-side cover.",
  urgency: 'HIGH',
  applicabilityCheck: (ctx) => ctx.ageKnown && ctx.ageYears < 45 && ctx.inrTotalCzk > 200_000,
  generateInsight(ctx) {
    const recommendedCover = Math.round(ctx.monthlyIncomeCzk * 12 * 10)
    const coverInrApprox = Math.round(recommendedCover / 83)
    return insight(insuranceFirst, {
      urgency: 'HIGH',
      headline: 'Do you have term insurance covering your India assets?',
      detail: `Monika Halan's rule: term insurance = 10-12x annual income before any investment. Your India NRE/NRO holds ${fmtCzk(ctx.inrTotalCzk)} equivalent. Recommended minimum cover: ${fmtCzk(recommendedCover)} (~${coverInrApprox.toLocaleString('en-US')} INR approx). EU Blue Card gives Czech health cover - but does not cover India-side life risk or NRE/NRO inheritance complications.`,
      action: 'Check: do you have an active term insurance policy in India? If not, LIC/HDFC Life online = 1 Cr INR cover for ~8,000-12,000 INR/yr premium.',
      impact: 'Without term cover, your India assets face inheritance risk and family financial exposure.',
      numbers: { recommendedCover, coverInrApprox, inrTotalCzk: ctx.inrTotalCzk }
    })
  }
}

export const WISDOM_STRATEGIES: WisdomStrategy[] = [
  emergencyBufferFirst,
  sleepingMoneyAlert,
  leverageArbitrage,
  taxFreeHarvest,
  currencyRouting,
  inrDepreciationHedge,
  ageBasedAllocation,
  sipSalaryIncrease,
  ruleOf72,
  liquidityLadder,
  propertyRentRatio,
  systematicWithdrawal,
  expenseRatioDrag,
  geographicDiversification,
  incomeProtection,
  compoundingPatience,
  enoughIsEnough,
  volatilityIsThePrice,
  longTails,
  marginOfSafety,
  mrMarketBipolar,
  assetsVsLiabilities,
  coffeeCanHold,
  insuranceFirst
]

const GOAL_STRATEGY_MAP: Record<string, string[]> = {
  EMERGENCY: ['emergency-buffer-first', 'liquidity-ladder', 'income-protection'],
  PROPERTY: ['leverage-arbitrage', 'property-rent-ratio', 'systematic-withdrawal'],
  VEHICLE: ['sip-salary-increase', 'compounding-patience', 'rule-of-72'],
  MARRIAGE: ['sip-salary-increase', 'compounding-patience', 'currency-routing'],
  WEALTH: ['compounding-patience', 'rule-of-72', 'geographic-diversification'],
  EDUCATION: ['age-based-allocation', 'compounding-patience'],
  TRAVEL: ['liquidity-ladder', 'currency-routing'],
  OTHER: ['compounding-patience', 'sip-salary-increase']
}

export function strategyIdsForGoalCategory(category: string): string[] {
  return GOAL_STRATEGY_MAP[category.toUpperCase()] ?? GOAL_STRATEGY_MAP.OTHER
}

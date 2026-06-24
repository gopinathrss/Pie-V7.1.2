import type { Holding, InstrumentLibrary, LifeGoal } from '@prisma/client'
import { getPrisma } from '../../lib/prisma'
import { num, d } from '../../lib/money'
import {
  loadAllLibrary,
  isGeorgeUserConfirmed,
  platformsFromInstrument,
  platformNoteFromPlatforms,
  deploymentExpectedReturnPct,
  isCommodityOrGoldFund
} from '../../lib/instrumentLibrary'
import { fmtCzk } from '../wisdom/wisdomLibrary'
import { calculateNetWorth, calculateTaxStatus } from '../../lib/calculations'
import { netCashInvestedCzkFromCashflows } from '../../lib/portfolio'
import { buildTotalPortfolioXRay } from '../../lib/portfolioXRay'
import { getMergedSettings } from '../../lib/appSettingsMerge'
import { realPrisma } from '../../lib/prisma'
import { getFXRates } from '../../lib/fetchers'
import { FX_FALLBACK_RATES, WEALTH_DEPLOYMENT_EXAMPLE_FLOOR_BUFFER_CZK } from '../../lib/appConstants'
import { accountToCzk } from '../../lib/accountToCzk'
import {
  buildGoalBalanceContext,
  calculateGoalProjection,
  computeGoalCurrentAmount,
  getWealthSnapshot
} from '../goals/goalsEngine'
import { buildWisdomContext } from '../wisdom/wisdomEngine'
import { getLatestMacroPulse } from '../macro/macroPulse'
import {
  computePortfolioDiversification,
  type PortfolioDiversification
} from '../funds/fundIntelligenceV2'
import { getFundIntelligenceCard } from '../funds/fundIntelligence'
import {
  computeFundConviction,
  provisionalEuropeCurrencyConviction,
  type FundConviction
} from '../funds/fundConviction'
import { getRbiRepoRate } from '../../lib/indiaIntelligence'

export type DeploymentTimeHorizon = 'IMMEDIATE' | 'DCA_3M' | 'DCA_6M' | 'DCA_12M'
export type DeploymentPriorityMode = 'GOALS' | 'DIVERSIFICATION' | 'BALANCED'
export type DeploymentRiskTolerance = 'CONSERVATIVE' | 'MODERATE' | 'AGGRESSIVE'

export interface DeploymentInput {
  availableCzk: number
  sourceAccountId?: string
  timeHorizon: DeploymentTimeHorizon
  priorityMode: DeploymentPriorityMode
  riskTolerance: DeploymentRiskTolerance
  keepBufferCzk?: number
}

export interface DeploymentAllocation {
  isin: string
  fundName: string
  amountCzk: number
  percentage: number
  rationale: string
  goalId?: string
  goalName?: string
  diversificationContribution: string
  expectedReturn: number
  riskLevel: string
  platforms: {
    george: boolean
    degiro: boolean
    ibkr: boolean
    hdfc: boolean
    zerodha: boolean
  }
  platformNote: string
  servedGoalIds?: string[]
  conviction?: number
  convictionReason?: string
  convictionWarning?: string
}

const MSCI_WORLD_ISIN = 'IE00B4L5Y983'
const MSCI_EUROPE_ISIN = 'IE00B4X0QJ59'
const EUR_SHORT_HY_ISIN = 'IE00B1C2PL88'
const EUR_CORP_BOND_ISIN = 'IE00B3F81H35'

type CurrencyDiversificationResult =
  | { kind: 'fund'; inst: InstrumentLibrary; conviction: FundConviction }
  | { kind: 'eur_cash_note'; note: string; suggestedCashCzk: number }

export interface GoalImpact {
  goalName: string
  currentProgressPct: number
  afterDeploymentPct: number
  currentMonthsToTarget: number
  afterDeploymentMonthsToTarget: number
  monthsSaved: number
}

export interface DeploymentScenario {
  label: string
  totalDeployed: number
  monthlyAmount: number
  expectedReturn10yr: number
  riskScore: number
  diversificationScore: number
  pros: string[]
  cons: string[]
}

export interface IndiaDeploymentOption {
  id: 'NRE_FD' | 'NIFTY50' | 'REPATRIATE'
  label: string
  amountInr: number
  amountCzk: number
  expectedReturnPct: number
  pros: string[]
  cons: string[]
  detail: string
}

export interface DeploymentPlan {
  id: string
  createdAt: Date
  availableCzk: number
  deployingCzk: number
  keepingCzk: number
  timeHorizon: string
  allocations: DeploymentAllocation[]
  goalImpact: GoalImpact[]
  diversificationBefore: PortfolioDiversification
  diversificationAfter: PortfolioDiversification
  scenarios: DeploymentScenario[]
  recommendation: string
  wisdomInsights: string[]
  taxNotes: string[]
  indiaOptions: IndiaDeploymentOption[]
  indiaRecommendation: string
  currencyDiversificationNote?: string
}

function toAscii(s: string): string {
  return String(s).replace(/[^\x00-\x7F]/g, '')
}

function riskLevelForInstrument(
  inst: InstrumentLibrary | undefined,
  tolerance: DeploymentRiskTolerance
): string {
  if (inst && isCommodityOrGoldFund(inst)) return 'MEDIUM'
  const cat = (inst?.category ?? 'MIXED').toUpperCase()
  if (cat === 'CASH') return 'LOW'
  if (cat === 'BONDS') return tolerance === 'AGGRESSIVE' ? 'LOW' : 'LOW'
  if (cat === 'EQUITY') return tolerance === 'CONSERVATIVE' ? 'MEDIUM' : 'MEDIUM-HIGH'
  return 'MEDIUM'
}

function allocationFromPick(
  pick: { inst: InstrumentLibrary; conviction: FundConviction },
  fields: Omit<
    DeploymentAllocation,
    'isin' | 'fundName' | 'conviction' | 'convictionReason' | 'convictionWarning'
  >
): DeploymentAllocation {
  const { inst, conviction } = pick
  return {
    isin: inst.isin,
    fundName: inst.name,
    ...fields,
    conviction: conviction.conviction,
    convictionReason: conviction.convictionReason,
    convictionWarning: conviction.warning
  }
}

function platformFieldsFor(inst: InstrumentLibrary): {
  platforms: DeploymentAllocation['platforms']
  platformNote: string
} {
  const platforms = platformsFromInstrument(inst)
  let platformNote = toAscii(platformNoteFromPlatforms(platforms))
  if (isCommodityOrGoldFund(inst)) {
    platformNote = toAscii(
      `${platformNote} | Gold: hedge, not growth asset (~1-3%/yr long-term)`
    )
  }
  return { platforms, platformNote }
}

function expectedReturnForDeployment(
  inst: InstrumentLibrary,
  cardCagr3yr?: number | null
): number {
  if (isCommodityOrGoldFund(inst)) {
    const r1 = inst.return1yr != null ? num(inst.return1yr) : 3
    return Math.min(r1, 3)
  }
  return num(cardCagr3yr ?? deploymentExpectedReturnPct(inst))
}

type UnderlyingAssetGroup = 'SP500' | 'GOLD' | 'WORLD' | 'EM' | 'NONE'

/** Classify allocation by fund name / rationale (same underlying index). */
function underlyingAssetGroup(
  a: DeploymentAllocation,
  inst?: InstrumentLibrary
): UnderlyingAssetGroup {
  const name = (a.fundName || '').toLowerCase()
  const rationale = (a.rationale || '').toLowerCase()
  const bench = (inst?.benchmark ?? '').toLowerCase()
  const desc = `${name} ${rationale} ${bench}`

  if (name.includes('gold')) return 'GOLD'
  if (
    name.includes('s&p 500') ||
    name.includes('s&p500') ||
    desc.includes('s&p 500') ||
    desc.includes('s&p500')
  ) {
    return 'SP500'
  }
  if (name.includes('msci world') || name.includes('world etf')) return 'WORLD'
  if (name.includes('emerging')) return 'EM'
  return 'NONE'
}

/** Merge duplicate sleeves (same underlying asset) into one highest-scored fund. */
function deduplicateAllocationsByAssetGroup(
  allocations: DeploymentAllocation[],
  library: InstrumentLibrary[],
  deployingCzk: number
): DeploymentAllocation[] {
  const libByIsin = new Map(library.map((i) => [i.isin, i]))
  const scoreOf = (isin: string) => num(libByIsin.get(isin)?.score ?? 0)

  const passthrough: DeploymentAllocation[] = []
  const groups = new Map<UnderlyingAssetGroup, DeploymentAllocation[]>()

  for (const a of allocations) {
    const inst = libByIsin.get(a.isin)
    const group = underlyingAssetGroup(a, inst)
    if (group === 'NONE') {
      passthrough.push(a)
      continue
    }
    const list = groups.get(group) ?? []
    list.push(a)
    groups.set(group, list)
  }

  const merged: DeploymentAllocation[] = []

  for (const [group, items] of groups) {
    if (items.length === 1) {
      merged.push(items[0]!)
      continue
    }

    const winner = items.reduce((best, a) => (scoreOf(a.isin) >= scoreOf(best.isin) ? a : best))
    const totalAmount = items.reduce((s, a) => s + a.amountCzk, 0)
    const goalNames = [
      ...new Set(
        items.flatMap((a) => {
          if (a.goalName?.startsWith('Serves:')) {
            return a.goalName.replace(/^Serves:\s*/, '').split(' + ')
          }
          return a.goalName ? [a.goalName] : []
        })
      )
    ]
    const servedGoalIds = [
      ...new Set(
        items.flatMap((a) => [...(a.servedGoalIds ?? []), ...(a.goalId ? [a.goalId] : [])])
      )
    ]

    merged.push({
      ...winner,
      amountCzk: totalAmount,
      percentage: Math.round((totalAmount / deployingCzk) * 1000) / 10,
      goalId: servedGoalIds[0],
      goalName:
        goalNames.length > 0
          ? toAscii(`Serves: ${goalNames.join(' + ')}`)
          : winner.goalName,
      servedGoalIds: servedGoalIds.length ? servedGoalIds : undefined,
      rationale: toAscii(
        `Merged ${items.length} ${group} allocations into ${winner.fundName} (highest library score).`
      )
    })
  }

  const result = [...merged, ...passthrough]
  for (const a of result) {
    a.percentage = Math.round((a.amountCzk / deployingCzk) * 1000) / 10
  }
  return result
}

function allocationServesGoal(a: DeploymentAllocation, goalId: string): boolean {
  if (a.goalId === goalId) return true
  return a.servedGoalIds?.includes(goalId) ?? false
}

async function selectFundWithConviction(
  library: InstrumentLibrary[],
  holdings: Holding[],
  exclude: Set<string>,
  opts?: {
    category?: string
    scoreFn?: (i: InstrumentLibrary) => number
    jobTransitionActive?: boolean
  }
): Promise<{ inst: InstrumentLibrary; conviction: FundConviction } | null> {
  const cat = opts?.category?.toUpperCase()
  let pool = library.filter((i) => !exclude.has(i.isin))
  if (cat) pool = pool.filter((i) => (i.category ?? '').toUpperCase() === cat)
  pool = [...pool].sort(
    (a, b) => (opts?.scoreFn?.(b) ?? num(b.score ?? 0)) - (opts?.scoreFn?.(a) ?? num(a.score ?? 0))
  )

  for (const inst of pool) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conviction = computeFundConviction(inst, card, holdings, {
      jobTransitionActive: opts?.jobTransitionActive
    })
    if (conviction.canRecommend) return { inst, conviction }
  }
  if (pool.length === 0) return null
  const fallback = pool[0]!
  const card = await getFundIntelligenceCard(fallback.isin).catch(() => null)
  return {
    inst: fallback,
    conviction: computeFundConviction(fallback, card, holdings, {
      jobTransitionActive: opts?.jobTransitionActive
    })
  }
}

function eurCashDiversificationNote(suggestedCashCzk: number): string {
  const cash = Math.round(suggestedCashCzk / 1000) * 1000
  const hold = cash > 0 ? Math.min(50_000, Math.max(25_000, cash)) : 50_000
  return toAscii(
    `EUR currency diversification: No EUR fund currently meets quality threshold ` +
      `(EUR bond funds show negative Sharpe in the current rate cycle). ` +
      `Recommendation: Hold ${fmtCzk(hold)} as EUR cash savings ` +
      `(open EUR savings account at Erste George). ` +
      `EUR bonds may recover as ECB continues rate cuts. ` +
      `Blocked EUR bond allocation was added to equity sleeves instead.`
  )
}

async function pickCurrencyDiversification(
  library: InstrumentLibrary[],
  holdings: Holding[],
  exclude: Set<string>,
  sliceCzk: number,
  jobTransitionActive = false
): Promise<CurrencyDiversificationResult> {
  const europe = library.find((i) => i.isin === MSCI_EUROPE_ISIN && !exclude.has(i.isin))
  if (europe) {
    const card = await getFundIntelligenceCard(europe.isin).catch(() => null)
    const conv = computeFundConviction(europe, card, holdings, { jobTransitionActive })
    if (conv.canRecommend) {
      return { kind: 'fund', inst: europe, conviction: conv }
    }
    const prov = provisionalEuropeCurrencyConviction(europe, card, holdings, jobTransitionActive)
    if (prov.canRecommend) {
      return { kind: 'fund', inst: europe, conviction: prov }
    }
  }

  const shortHy = library.find((i) => i.isin === EUR_SHORT_HY_ISIN && !exclude.has(i.isin))
  if (shortHy) {
    const card = await getFundIntelligenceCard(shortHy.isin).catch(() => null)
    const conv = computeFundConviction(shortHy, card, holdings)
    if (conv.canRecommend && (card?.sharpeRatio == null || num(card.sharpeRatio) > 0)) {
      return { kind: 'fund', inst: shortHy, conviction: conv }
    }
  }

  const bondCandidates = library.filter(
    (i) =>
      !exclude.has(i.isin) &&
      i.isin !== MSCI_WORLD_ISIN &&
      i.currency === 'EUR' &&
      (i.category ?? '').toUpperCase() === 'BONDS' &&
      i.isin !== EUR_CORP_BOND_ISIN
  )
  for (const inst of bondCandidates.sort((a, b) => num(b.score ?? 0) - num(a.score ?? 0))) {
    const card = await getFundIntelligenceCard(inst.isin).catch(() => null)
    const conv = computeFundConviction(inst, card, holdings)
    if (conv.canRecommend && (card?.sharpeRatio == null || num(card.sharpeRatio) > 0)) {
      return { kind: 'fund', inst, conviction: conv }
    }
  }

  return {
    kind: 'eur_cash_note',
    note: eurCashDiversificationNote(sliceCzk),
    suggestedCashCzk: Math.min(50_000, Math.max(25_000, Math.round(sliceCzk)))
  }
}

function goalWeight(goal: LifeGoal, currentPct: number): number {
  const priority = goal.priority ?? 3
  const urgency = currentPct < 30 ? 1.4 : currentPct < 60 ? 1.1 : 0.85
  return (6 - Math.min(5, Math.max(1, priority))) * urgency
}

async function pickFundForGap(
  gapType: string,
  library: InstrumentLibrary[],
  holdings: Holding[],
  riskTolerance: DeploymentRiskTolerance,
  exclude: Set<string>,
  sliceCzk: number,
  jobTransitionActive = false
): Promise<CurrencyDiversificationResult | { kind: 'fund'; inst: InstrumentLibrary; conviction: FundConviction } | null> {
  if (gapType === 'CURRENCY') {
    return pickCurrencyDiversification(library, holdings, exclude, sliceCzk, jobTransitionActive)
  }

  const scoreFn = (i: InstrumentLibrary) => {
    let s = num(i.score ?? 0)
    const cat = (i.category ?? '').toUpperCase()
    if (riskTolerance === 'CONSERVATIVE' && cat === 'BONDS') s += 15
    if (riskTolerance === 'AGGRESSIVE' && cat === 'EQUITY') s += 10
    if (gapType === 'GEOGRAPHIC' && i.domicile !== 'US' && cat === 'EQUITY') s += 20
    if (gapType === 'SECTOR' && cat === 'BONDS') s += 18
    return s
  }

  const pick = await selectFundWithConviction(library, holdings, exclude, {
    scoreFn,
    jobTransitionActive
  })
  return pick ? { kind: 'fund', ...pick } : null
}

function diversificationContributionText(
  isin: string,
  inst: InstrumentLibrary | undefined,
  before: PortfolioDiversification
): string {
  const gap = before.gaps[0]
  if (gap?.fixedBy.includes(isin)) {
    return toAscii(`Addresses ${gap.type.toLowerCase()} gap: ${gap.description.slice(0, 80)}`)
  }
  const dom = inst?.domicile ?? ''
  if (before.geographicScore < 50 && dom && dom !== 'US') {
    return toAscii(`Adds ${dom === 'IE' ? 'global' : dom} exposure to reduce US concentration`)
  }
  if (before.currencyScore < 50 && inst?.currency === 'EUR') {
    return toAscii('Adds EUR-denominated assets for currency diversification')
  }
  if ((inst?.category ?? '').toUpperCase() === 'BONDS') {
    return toAscii('Adds bond sleeve to balance equity concentration')
  }
  return toAscii('Improves portfolio balance per library scoring')
}

async function simulateDiversificationAfter(
  holdings: Holding[],
  allocations: DeploymentAllocation[]
): Promise<PortfolioDiversification> {
  const synthetic: Holding[] = holdings.map((h) => ({
    ...h,
    currentValueCzk: d(num(h.currentValueCzk))
  }))
  for (const a of allocations) {
    if (a.isin === 'BUFFER') continue
    const existing = synthetic.find((h) => h.isin === a.isin && h.status === 'ACTIVE')
    if (existing) {
      existing.currentValueCzk = d(num(existing.currentValueCzk) + a.amountCzk)
    } else {
      const ref = holdings[0]
      synthetic.push({
        ...(ref ?? ({} as Holding)),
        id: `sim-${a.isin}`,
        isin: a.isin,
        name: a.fundName,
        status: 'ACTIVE',
        category: 'EQUITY',
        currency: 'CZK',
        currentValueCzk: d(a.amountCzk),
        units: d(0),
        nav: d(100),
        purchaseStartDate: new Date(),
        taxFreeDate: new Date(Date.now() + 3 * 365.25 * 86400000),
        country: 'CZ',
        type: 'MUTUAL_FUND',
        createdAt: new Date(),
        updatedAt: new Date()
      })
    }
  }
  return computePortfolioDiversification(synthetic)
}

function buildScenarios(
  deployingCzk: number,
  allocations: DeploymentAllocation[],
  divAfter: PortfolioDiversification,
  avgMonthlyReturn: number
): DeploymentScenario[] {
  const fv = (months: number, stagger: number) => {
    let total = 0
    for (const a of allocations) {
      if (a.isin === 'BUFFER') continue
      const mr = Math.pow(1 + (a.expectedReturn / 100), 1 / 12) - 1
      if (stagger <= 1) {
        total += a.amountCzk * Math.pow(1 + mr, 120)
      } else {
        const monthlyDeploy = a.amountCzk / stagger
        for (let m = 0; m < stagger; m++) {
          const monthsInvested = 120 - m
          total += monthlyDeploy * Math.pow(1 + mr, monthsInvested)
        }
      }
    }
    return Math.round(total)
  }

  const riskFromAlloc = (label: string) => {
    const eq = allocations.filter((a) => a.riskLevel.includes('HIGH')).length
    if (label.includes('12')) return Math.max(20, 50 - eq * 5)
    if (label.includes('6')) return Math.max(30, 55 - eq * 4)
    return Math.max(40, 60 - eq * 3)
  }

  return [
    {
      label: 'Deploy all now',
      totalDeployed: deployingCzk,
      monthlyAmount: deployingCzk,
      expectedReturn10yr: fv(120, 1),
      riskScore: riskFromAlloc('now'),
      diversificationScore: divAfter.overallScore,
      pros: ['Full market exposure immediately', 'Maximum time in growth assets'],
      cons: ['Single entry point timing risk', 'Higher short-term volatility']
    },
    {
      label: 'DCA over 6 months',
      totalDeployed: deployingCzk,
      monthlyAmount: Math.round(deployingCzk / 6),
      expectedReturn10yr: Math.round(fv(120, 6) * 0.98),
      riskScore: riskFromAlloc('6'),
      diversificationScore: Math.max(0, divAfter.overallScore - 3),
      pros: ['Smooths entry over half a year', 'Lower timing risk'],
      cons: ['Some cash uninvested short term', 'Slightly lower 10yr FV vs lump sum']
    },
    {
      label: 'DCA over 12 months',
      totalDeployed: deployingCzk,
      monthlyAmount: Math.round(deployingCzk / 12),
      expectedReturn10yr: Math.round(fv(120, 12) * 0.95),
      riskScore: riskFromAlloc('12'),
      diversificationScore: Math.max(0, divAfter.overallScore - 6),
      pros: ['Lowest timing risk', 'Disciplined monthly buys'],
      cons: ['Longest cash drag', 'Lowest projected 10yr wealth']
    }
  ]
}

export async function buildIndiaOptions(): Promise<{
  options: IndiaDeploymentOption[]
  recommendation: string
}> {
  const prisma = await getPrisma()
  const merged = await getMergedSettings(realPrisma)
  const niftyReturn = merged.indiaNiftyExpectedReturnPct
  const repatReturn = merged.indiaRepatriateExpectedReturnPct
  const situation = await prisma.situationProfile.findFirst({ orderBy: { createdAt: 'asc' } }).catch(() => null)
  const jobSearchActive = situation?.jobSearchActive ?? false
  const jobTransitionMonths = situation?.expectedJobTransitionMonths ?? 12
  const fx = await getFXRates().catch(() => ({ ...FX_FALLBACK_RATES }))
  const eurInr = num(fx.EURINR) || FX_FALLBACK_RATES.EURINR
  const eurCzk = num(fx.EURCZK) || FX_FALLBACK_RATES.EURCZK
  const inrPerCzk = eurInr / eurCzk

  const nreAccounts = await prisma.account.findMany({
    where: { isActive: true, type: 'NRE' }
  })
  let nreInr = 0
  for (const a of nreAccounts) {
    const czk = num(accountToCzk(a, { EURCZK: eurCzk, EURINR: eurInr }))
    nreInr += czk * inrPerCzk
  }
  nreInr = Math.round(nreInr)
  const nreCzk = Math.round(nreInr / inrPerCzk)

  const rbi = getRbiRepoRate().value
  const macro = await getLatestMacroPulse().catch(() => null)
  const eurInrTrend = macro?.eurInrTrend ?? 'flat'

  const options: IndiaDeploymentOption[] = [
    {
      id: 'NRE_FD',
      label: 'Keep as NRE FD',
      amountInr: nreInr,
      amountCzk: nreCzk,
      expectedReturnPct: rbi + 0.5,
      pros: ['Stable RBI-linked yield', 'Fully accessible in India', 'No equity volatility'],
      cons: ['INR depreciation vs CZK', 'Opportunity cost vs global equity'],
      detail: toAscii(`Current NRE balance ~${nreInr.toLocaleString('en-IN')} INR at ~${(rbi + 0.5).toFixed(1)}% FD rate.`)
    },
    {
      id: 'NIFTY50',
      label: 'Invest in Nifty 50 index fund',
      amountInr: nreInr,
      amountCzk: nreCzk,
      expectedReturnPct: niftyReturn,
      pros: [`Illustrative ~${niftyReturn.toFixed(1)}% INR equity return (from Settings)`, 'Domestic growth exposure'],
      cons: ['Equity drawdown risk', 'INR still depreciates vs EUR'],
      detail: toAscii(`Illustrative expected return ~${niftyReturn.toFixed(1)}% p.a. (from Settings). Suitable if India job/income timeline is 3+ years.`)
    },
    {
      id: 'REPATRIATE',
      label: 'Repatriate to CZK/EUR',
      amountInr: nreInr,
      amountCzk: nreCzk,
      expectedReturnPct: repatReturn,
      pros: ['Reduces INR currency risk', 'Tax-free repatriation from NRE (India)', 'Feeds Czech deployment plan'],
      cons: ['Forex spread on conversion', 'May miss India equity rally'],
      detail: toAscii(
        `Illustrative post-repatriation return assumption ~${repatReturn.toFixed(1)}% p.a. (from Settings). Repatriation from NRE is tax-free in India; deploy into EUR-diversified funds in CZ.`
      )
    }
  ]

  let recommendation = jobSearchActive
    ? toAscii(
        `Job search active. Keep NRE liquid for ${jobTransitionMonths} months transition.`
      )
    : toAscii(
        'No active job search. NRE FD can be locked for longer tenure for better rates.'
      )
  if (eurInrTrend === 'weakening_inr' || eurInrTrend === 'inr_weak') {
    recommendation = toAscii(
      'EUR/INR trend favours repatriation: convert NRE surplus to EUR/CZK and diversify in European funds.'
    )
  } else if (eurInrTrend === 'strengthening_inr') {
    recommendation = toAscii(
      'INR relatively strong — NRE FD or Nifty allocation reasonable; avoid large forced conversion.'
    )
  }

  return { options, recommendation }
}

export async function getDeploymentContext(): Promise<{
  totalSleepingCzk: number
  sleepingOpportunityCostCzk: number
  suggestedBufferCzk: number
  bufferFloorCzk: number
  monthlyExpensesCzk: number
  suggestedDeployableCzk: number
  diversification: PortfolioDiversification
  totalPortfolioXRay: import('../../lib/portfolioXRay').TotalPortfolioXRay
}> {
  const prisma = await getPrisma()
  const snapshot = await getWealthSnapshot()
  const wisdom = await buildWisdomContext()
  const expenses3 = Math.round(wisdom.monthlyExpensesCzk * 3)
  const emergencyHalf = Math.round(wisdom.emergencyFundTargetCzk * 0.5)
  const floorBuffer = Math.max(expenses3, emergencyHalf, WEALTH_DEPLOYMENT_EXAMPLE_FLOOR_BUFFER_CZK)
  const surplusBuffer = Math.round(wisdom.surplusSavingsCzk * 0.4)
  const suggestedBufferCzk = Math.max(floorBuffer, surplusBuffer)
  const available = snapshot.totalSleepingCzk
  const deployable = Math.max(0, available - suggestedBufferCzk)
  const diversification = await computePortfolioDiversification()

  const [holdings, accounts, indiaMutualFunds, fxResult, merged] = await Promise.all([
    prisma.holding.findMany({
      where: { status: { not: 'EXITED' } },
      include: { cashflows: true }
    }),
    prisma.account.findMany({ where: { isActive: true } }),
    prisma.indiaMutualFund.findMany(),
    getFXRates(),
    getMergedSettings(realPrisma)
  ])
  const totalInvested = netCashInvestedCzkFromCashflows(holdings.flatMap((h) => h.cashflows))
  const netWorth = calculateNetWorth(
    holdings,
    accounts,
    totalInvested,
    { EURCZK: fxResult.EURCZK, EURINR: fxResult.EURINR },
    indiaMutualFunds
  )
  const totalPortfolioXRay = buildTotalPortfolioXRay(
    netWorth,
    holdings,
    num(merged.targetEquityPct)
  )

  return {
    totalSleepingCzk: available,
    sleepingOpportunityCostCzk: snapshot.sleepingOpportunityCost,
    suggestedBufferCzk,
    bufferFloorCzk: floorBuffer,
    monthlyExpensesCzk: wisdom.monthlyExpensesCzk,
    suggestedDeployableCzk: deployable,
    diversification,
    totalPortfolioXRay
  }
}

export async function generateDeploymentPlan(input: DeploymentInput): Promise<DeploymentPlan> {
  const prisma = await getPrisma()
  const wisdom = await buildWisdomContext()
  const jobTransitionActive = wisdom.jobSearchActive
  const goals = await prisma.lifeGoal.findMany({
    where: { status: 'ACTIVE' },
    orderBy: { priority: 'asc' }
  })
  const holdings = await prisma.holding.findMany({ where: { status: 'ACTIVE' } })
  const library = (await loadAllLibrary()).filter(isGeorgeUserConfirmed)
  const goalCtx = await buildGoalBalanceContext(prisma)

  const bufferDefault = Math.round(wisdom.monthlyExpensesCzk * 3)
  const keepBuffer = input.keepBufferCzk ?? bufferDefault
  const deployingCzk = Math.round(input.availableCzk - keepBuffer)

  if (deployingCzk <= 0) {
    throw new Error('Insufficient after buffer — reduce keep buffer or increase available amount')
  }

  const diversificationBefore = await computePortfolioDiversification(holdings)
  const allocations: DeploymentAllocation[] = []
  const usedIsins = new Set<string>()
  let remaining = deployingCzk
  let currencyDiversificationNote: string | undefined

  const taxNotes: string[] = []
  const now = new Date()
  for (const h of holdings) {
    const tax = calculateTaxStatus(h, now)
    if (tax.daysUntilTaxFree > 0 && tax.daysUntilTaxFree <= 90) {
      taxNotes.push(
        toAscii(
          `${h.name}: within 90 days of 3-year tax-free — do not sell or redeem before window completes.`
        )
      )
    }
  }

  const fundGoals =
    input.priorityMode === 'DIVERSIFICATION'
      ? []
      : goals.filter((g) => g.category !== 'EMERGENCY')

  if (input.priorityMode !== 'DIVERSIFICATION' && fundGoals.length > 0) {
    const totalWeight = fundGoals.reduce((s, g) => {
      const target = num(g.targetAmountCzk)
      const current = computeGoalCurrentAmount(g, goalCtx)
      const pct = target > 0 ? (current / target) * 100 : 100
      return s + goalWeight(g, pct)
    }, 0)

    for (const goal of fundGoals) {
      if (remaining <= 0) break
      const target = num(goal.targetAmountCzk)
      const current = computeGoalCurrentAmount(goal, goalCtx)
      const needed = Math.max(0, target - current)
      if (needed <= 0) continue

      const pct = target > 0 ? (current / target) * 100 : 100
      const w = goalWeight(goal, pct) / (totalWeight || 1)
      const allocate = Math.min(
        Math.round(needed * 0.5),
        Math.round(deployingCzk * w * (input.priorityMode === 'BALANCED' ? 0.55 : 0.7))
      )
      if (allocate < 1000) continue

      const strat = String(goal.strategy ?? '').toUpperCase()
      const category =
        strat.includes('BOND') || strat === 'LIQUID_FUND' ? 'BONDS' : 'EQUITY'
      const pick = await selectFundWithConviction(library, holdings, usedIsins, {
        category,
        jobTransitionActive
      })
      if (!pick || !pick.conviction.canRecommend) continue

      const card = await getFundIntelligenceCard(pick.inst.isin).catch(() => null)

      allocations.push(
        allocationFromPick(pick, {
          amountCzk: allocate,
          percentage: Math.round((allocate / deployingCzk) * 1000) / 10,
          rationale: toAscii(
            `Goal "${goal.name}" (${Math.round(pct)}% funded): partial top-up (50% cap of gap).`
          ),
          goalId: goal.id,
          goalName: goal.name,
          servedGoalIds: [goal.id],
          diversificationContribution: diversificationContributionText(
            pick.inst.isin,
            pick.inst,
            diversificationBefore
          ),
          expectedReturn: expectedReturnForDeployment(pick.inst, card?.cagr3yr),
          riskLevel: riskLevelForInstrument(pick.inst, input.riskTolerance),
          ...platformFieldsFor(pick.inst)
        })
      )
      usedIsins.add(pick.inst.isin)
      remaining -= allocate
    }
  }

  if (remaining > 0) {
    const techPct =
      diversificationBefore.concentrations.find((c) => c.type === 'Sector')?.current ?? 0
    const gaps = [...diversificationBefore.gaps].sort((a, b) => {
      const sev = { HIGH: 3, MEDIUM: 2, LOW: 1 }
      return sev[b.severity] - sev[a.severity]
    })

    for (const gap of gaps) {
      if (remaining < 1000) break
      const gapType =
        gap.type === 'GEOGRAPHIC' && diversificationBefore.geographicScore < 50
          ? 'GEOGRAPHIC'
          : gap.type === 'SECTOR' && techPct > 25
            ? 'SECTOR'
            : gap.type === 'CURRENCY' && diversificationBefore.currencyScore < 50
              ? 'CURRENCY'
              : gap.type

      const slice = Math.min(remaining, Math.round(deployingCzk * 0.25))
      const pick = await pickFundForGap(
        gapType,
        library,
        holdings,
        input.riskTolerance,
        usedIsins,
        slice,
        jobTransitionActive
      )
      if (!pick) continue

      if (pick.kind === 'eur_cash_note') {
        currencyDiversificationNote = pick.note
        // When only one George-verified fund exists, keep deploying into that fund instead of EUR cash.
        if (library.filter(isGeorgeUserConfirmed).length > 1) {
          remaining -= slice
        }
        continue
      }

      if (!pick.conviction.canRecommend) continue

      const card = await getFundIntelligenceCard(pick.inst.isin).catch(() => null)
      allocations.push(
        allocationFromPick(
          { inst: pick.inst, conviction: pick.conviction },
          {
            amountCzk: slice,
            percentage: Math.round((slice / deployingCzk) * 1000) / 10,
            rationale: toAscii(`Diversification: ${gap.description}`),
            diversificationContribution: diversificationContributionText(
              pick.inst.isin,
              pick.inst,
              diversificationBefore
            ),
            expectedReturn: expectedReturnForDeployment(pick.inst, card?.cagr3yr),
            riskLevel: riskLevelForInstrument(pick.inst, input.riskTolerance),
            ...platformFieldsFor(pick.inst)
          }
        )
      )
      usedIsins.add(pick.inst.isin)
      remaining -= slice
    }
  }

  if (remaining > 0) {
    const existingVerified = allocations.find((a) =>
      library.some((i) => i.isin === a.isin && isGeorgeUserConfirmed(i))
    )
    if (existingVerified) {
      existingVerified.amountCzk += remaining
      existingVerified.percentage =
        Math.round((existingVerified.amountCzk / deployingCzk) * 1000) / 10
      existingVerified.rationale = toAscii(
        `${existingVerified.rationale} Residual ${remaining.toLocaleString('cs-CZ')} CZK swept into verified fund.`
      )
      remaining = 0
    } else {
      const pick = await selectFundWithConviction(library, holdings, new Set(), {
        jobTransitionActive
      })
      if (pick && pick.conviction.canRecommend) {
        const card = await getFundIntelligenceCard(pick.inst.isin).catch(() => null)
        allocations.push(
          allocationFromPick(pick, {
            amountCzk: remaining,
            percentage: Math.round((remaining / deployingCzk) * 1000) / 10,
            rationale: toAscii('Residual deployable allocated to top verified library instrument.'),
            diversificationContribution: diversificationContributionText(
              pick.inst.isin,
              pick.inst,
              diversificationBefore
            ),
            expectedReturn: expectedReturnForDeployment(pick.inst, card?.cagr3yr),
            riskLevel: riskLevelForInstrument(pick.inst, input.riskTolerance),
            ...platformFieldsFor(pick.inst)
          })
        )
        remaining = 0
      }
    }
  }

  const dedupedAllocations = deduplicateAllocationsByAssetGroup(
    allocations,
    library,
    deployingCzk
  )

  const diversificationAfter = await simulateDiversificationAfter(holdings, dedupedAllocations)

  const goalImpact: GoalImpact[] = []
  for (const goal of goals) {
    const target = num(goal.targetAmountCzk)
    const current = computeGoalCurrentAmount(goal, goalCtx)
    const boost = dedupedAllocations
      .filter((a) => allocationServesGoal(a, goal.id))
      .reduce((s, a) => s + a.amountCzk, 0)
    const after = current + boost
    const beforePct = target > 0 ? Math.min(100, (current / target) * 100) : 100
    const afterPct = target > 0 ? Math.min(100, (after / target) * 100) : 100
    const monthly = num(goal.monthlyContributionCzk)
    const beforeProj = calculateGoalProjection(goal, current, monthly)
    const afterProj = calculateGoalProjection(goal, after, monthly)
    goalImpact.push({
      goalName: goal.name,
      currentProgressPct: Math.round(beforePct * 10) / 10,
      afterDeploymentPct: Math.round(afterPct * 10) / 10,
      currentMonthsToTarget: beforeProj.monthsToTarget,
      afterDeploymentMonthsToTarget: afterProj.monthsToTarget,
      monthsSaved: Math.max(0, beforeProj.monthsToTarget - afterProj.monthsToTarget)
    })
  }

  const avgReturn =
    dedupedAllocations.length > 0
      ? dedupedAllocations.reduce((s, a) => s + a.expectedReturn, 0) / dedupedAllocations.length
      : 8
  const scenarios = buildScenarios(
    deployingCzk,
    dedupedAllocations,
    diversificationAfter,
    avgReturn / 100 / 12
  )

  const techBefore =
    diversificationBefore.concentrations.find((c) => c.type === 'Sector')?.current ?? 0

  const opportunityCost = Math.round(deployingCzk * 0.09)
  const topGoal = [...goalImpact]
    .filter((g) => g.monthsSaved > 0)
    .sort((a, b) => b.monthsSaved - a.monthsSaved)[0]
  const needsDegiro = dedupedAllocations.some(
    (a) => !a.platforms.george && a.platforms.degiro
  )
  const degiroFundCount = dedupedAllocations.filter(
    (a) => !a.platforms.george && a.platforms.degiro
  ).length

  const monthlyExpenses = Math.max(1, Math.round(wisdom.monthlyExpensesCzk))
  const bufferMonths = Math.round(keepBuffer / monthlyExpenses)

  let rec =
    `Deploying ${fmtCzk(deployingCzk)} ` +
    `(opportunity cost: ~${fmtCzk(opportunityCost)}/yr at 3% savings). `

  if (diversificationAfter.overallScore > diversificationBefore.overallScore) {
    rec +=
      `Diversification improves from ` +
      `${diversificationBefore.overallScore} to ${diversificationAfter.overallScore}/100. `
  }

  if (topGoal) {
    rec += `${topGoal.goalName} advances by ${topGoal.monthsSaved} months. `
  }

  if (needsDegiro) {
    rec += 'One fund requires a free Degiro account. '
  }

  rec +=
    `Keeping ${fmtCzk(keepBuffer)} as buffer ` +
    `(${bufferMonths} months expenses).`

  const recommendation = toAscii(rec)

  const wisdomInsights: string[] = [
    toAscii(
      `At 12% equity return vs 3% savings: opportunity cost is ${fmtCzk(opportunityCost)}/year on this deployable amount.`
    )
  ]
  if (techBefore > 25) {
    const multiple = Math.round(techBefore / 20)
    wisdomInsights.push(
      toAscii(
        `Tech sector concentration at ${Math.round(techBefore)}% is ${multiple}x the recommended 20% max.`
      )
    )
  }
  if (needsDegiro) {
    wisdomInsights.push(
      toAscii(
        `Opening Degiro (free) unlocks ${degiroFundCount > 1 ? `${degiroFundCount}x more` : 'more'} fund choices including iShares MSCI World.`
      )
    )
  }
  if (currencyDiversificationNote) {
    wisdomInsights.push(currencyDiversificationNote)
  }
  if (wisdom.holdingsApproachingTaxFree > 0) {
    wisdomInsights.push(
      toAscii(`${wisdom.holdingsApproachingTaxFree} holding(s) near tax-free window - avoid sells.`)
    )
  }

  const { options: indiaOptions, recommendation: indiaRecommendation } = await buildIndiaOptions()

  const plan: DeploymentPlan = {
    id: `plan-${Date.now()}`,
    createdAt: new Date(),
    availableCzk: input.availableCzk,
    deployingCzk,
    keepingCzk: keepBuffer,
    timeHorizon: input.timeHorizon,
    allocations: dedupedAllocations,
    goalImpact,
    diversificationBefore,
    diversificationAfter,
    scenarios,
    recommendation,
    wisdomInsights,
    taxNotes,
    indiaOptions,
    indiaRecommendation,
    currencyDiversificationNote
  }

  try {
    await prisma.deploymentPlanRecord.create({
      data: {
        id: plan.id,
        status: 'DRAFT',
        inputJson: input as object,
        planJson: plan as object
      }
    })
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(
      '[Deployment] Plan not persisted:',
      e instanceof Error ? e.message : String(e)
    )
  }

  return plan
}

export type DeploymentPlanListItem = {
  id: string
  status: string
  createdAt: string
  executedAt: string | null
  plan: DeploymentPlan
}

export async function listRecentDeploymentPlans(limit = 5): Promise<DeploymentPlanListItem[]> {
  const prisma = await getPrisma()
  const rows = await prisma.deploymentPlanRecord.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit
  })
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    executedAt: r.executedAt?.toISOString() ?? null,
    plan: r.planJson as unknown as DeploymentPlan
  }))
}

export async function executeDeploymentPlan(planId: string): Promise<{ ok: boolean; message: string }> {
  const prisma = await getPrisma()
  const row = await prisma.deploymentPlanRecord.findUnique({ where: { id: planId } })
  if (!row) return { ok: false, message: 'Plan not found' }
  if (row.status === 'EXECUTED') return { ok: false, message: 'Plan already executed' }

  const plan = row.planJson as unknown as DeploymentPlan
  const monthYear = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`

  for (const a of plan.allocations) {
    if (!a.goalId || a.isin === 'BUFFER') continue
    const existing = await prisma.goalContribution.findUnique({
      where: { goalId_monthYear: { goalId: a.goalId, monthYear } }
    })
    if (existing) {
      await prisma.goalContribution.update({
        where: { id: existing.id },
        data: {
          actualCzk: d(num(existing.actualCzk) + a.amountCzk),
          note: toAscii(`Deployment ${planId}: ${a.fundName}`)
        }
      })
    } else {
      await prisma.goalContribution.create({
        data: {
          goalId: a.goalId,
          monthYear,
          plannedCzk: d(a.amountCzk),
          actualCzk: d(a.amountCzk),
          note: toAscii(`Deployment ${planId}: ${a.fundName}`)
        }
      })
    }
  }

  await prisma.deploymentPlanRecord.update({
    where: { id: planId },
    data: { status: 'EXECUTED', executedAt: new Date() }
  })

  return { ok: true, message: 'Plan marked executed; goal contributions recorded' }
}

import type {
  AllocationPlan,
  ExpenseCommitment,
  Holding,
  IncomeEvent,
  LifeGoal,
  UpcomingEvent,
  UserProfile
} from '@prisma/client'
import type { IndiaMutualFund } from '@prisma/client'
import { Prisma } from '@prisma/client'
import { getPrisma, realPrisma } from './prisma'
import { assertValidMonthYear } from './allocationPlanGuards'
import { parseAllocationsJsonStrict, parsePlanAllocations } from './allocationPlanSchema'
import { replacePlanRows } from './allocationPlanRows'
import type { PlanRowClient } from './allocationPlanRows'
import { num } from './money'
import {
  calculateAllocation,
  calculateTaxStatus,
  accountContributesToDeployableAllocationSlice,
  indiaMfAllocationPieces,
  indiaAccountSlicesFromAccounts
} from './calculations'
import { accountsToCzk } from './accountToCzk'
import { fxRatesFallbackResponse } from './appConstants'
import { loadAllLibrary, scoreInstrument } from './instrumentLibrary'
import type { InstrumentLibrary } from '@prisma/client'
import { getFXRates } from './fetchers'
import { detectTaxFreeExitOpportunities } from './sellEngine/taxFreeExit'
import { detectRebalanceSells, driftThresholdPpForRiskProfile } from './sellEngine/rebalanceDrift'
import { detectFdMaturityActions } from './sellEngine/fdMaturity'
import { generateHoldRows } from './sellEngine/holdReasoning'
import type { AllocationRow, BuyRow, HoldRow, NoteRow, SellRow } from './allocationRowTypes'
import { loadApprovedStrategies, type StrategyMapValue } from './intelligence/strategyContext'

export type {
  AllocationRow,
  AllocationRowType,
  AllocationRowBase,
  BuyRow,
  HoldRow,
  PlanAllocation,
  ReserveRow,
  SellRow
} from './allocationRowTypes'
export { ensureRowType, isAdherenceRow } from './allocationRowTypes'

/** Strip diacritics and non-ASCII for PostgreSQL WIN1252 on Windows. */
export function toAscii(str: string): string {
  if (!str) return str
  return str
    .replace(/[áàäâ]/g, 'a')
    .replace(/[ÁÀÄÂ]/g, 'A')
    .replace(/[éèëê]/g, 'e')
    .replace(/[ÉÈËÊ]/g, 'E')
    .replace(/[íìïî]/g, 'i')
    .replace(/[ÍÌÏÎ]/g, 'I')
    .replace(/[óòöô]/g, 'o')
    .replace(/[ÓÒÖÔ]/g, 'O')
    .replace(/[úùüû]/g, 'u')
    .replace(/[ÚÙÜÛ]/g, 'U')
    .replace(/[ýÿ]/g, 'y')
    .replace(/[Ý]/g, 'Y')
    .replace(/[čć]/g, 'c')
    .replace(/[ČĆ]/g, 'C')
    .replace(/[šś]/g, 's')
    .replace(/[ŠŚ]/g, 'S')
    .replace(/[žź]/g, 'z')
    .replace(/[ŽŹ]/g, 'Z')
    .replace(/[řŕ]/g, 'r')
    .replace(/[ŘŔ]/g, 'R')
    .replace(/[ňń]/g, 'n')
    .replace(/[ŇŃ]/g, 'N')
    .replace(/[ďđ]/g, 'd')
    .replace(/[ĎĐ]/g, 'D')
    .replace(/[ťţ]/g, 't')
    .replace(/[ŤŢ]/g, 'T')
    .replace(/[ľĺ]/g, 'l')
    .replace(/[ĽĹ]/g, 'L')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x00-\x7F]/g, '')
}

function dedupeRiskFlags(flags: string[] | undefined): string[] | undefined {
  if (!flags?.length) return flags
  const seen = new Set<string>()
  const out: string[] = []
  for (const f of flags) {
    const key = String(f).trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(String(f).trim())
  }
  return out.length ? out : undefined
}

function dedupeReasonFlags(reason: string, riskFlags?: string[]): string {
  let text = reason
  if (riskFlags?.length) {
    for (const flag of riskFlags) {
      const esc = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      text = text.replace(new RegExp(`(\\b${esc}\\b\\s*){2,}`, 'gi'), `${flag} `)
    }
  }
  return text.replace(/\s{2,}/g, ' ').trim()
}

function sanitizeAllocationsForDb(rows: AllocationRow[]): AllocationRow[] {
  const parsed = JSON.parse(toAscii(JSON.stringify(rows))) as AllocationRow[]
  return parsed.map((row) => {
    if (row.type !== 'BUY') return row
    const flags = dedupeRiskFlags(row.riskFlags)
    return {
      ...row,
      riskFlags: flags,
      reason: toAscii(dedupeReasonFlags(row.reason, flags))
    }
  })
}

function sanitizeContinuityForDb(c: PlanContinuityMeta): PlanContinuityMeta {
  return JSON.parse(toAscii(JSON.stringify(c))) as PlanContinuityMeta
}

export type PlanContinuityMeta = {
  unchangedFundsCount: number
  newFundsCount: number
  droppedFundsCount: number
  droppedFunds: { isin: string; name: string; lastAmount: number }[]
}

function computeContinuityMeta(
  prev: AllocationRow[] | null | undefined,
  next: AllocationRow[]
): PlanContinuityMeta {
  const prevBuys = (prev || []).filter((r): r is BuyRow => r.type === 'BUY' && Boolean(r.isin))
  const nextBuys = next.filter((r): r is BuyRow => r.type === 'BUY' && Boolean(r.isin))
  const prevMap = new Map(
    prevBuys.map((r) => [r.isin as string, { name: r.destination, amount: r.amountCzk }])
  )
  const nextIsins = new Set(nextBuys.map((r) => r.isin as string))
  const prevIsins = new Set(prevMap.keys())
  let unchangedFundsCount = 0
  for (const isin of nextIsins) {
    if (prevIsins.has(isin)) unchangedFundsCount += 1
  }
  const newFundsCount = [...nextIsins].filter((i) => !prevIsins.has(i)).length
  const droppedFunds: { isin: string; name: string; lastAmount: number }[] = []
  for (const isin of prevIsins) {
    if (!nextIsins.has(isin)) {
      const m = prevMap.get(isin)!
      droppedFunds.push({ isin, name: m.name, lastAmount: m.amount })
    }
  }
  return {
    unchangedFundsCount,
    newFundsCount,
    droppedFundsCount: droppedFunds.length,
    droppedFunds
  }
}

function buildStrategyReason(
  strategy: StrategyMapValue,
  holding: { name?: string | null }
): string {
  const name = String(holding.name || 'Fund').trim() || 'Fund'
  const low =
    String(strategy.confidence || '').toUpperCase() === 'LOW'
      ? ' (LOW confidence — limited history)'
      : ''
  return (
    `${name}: Approved strategy — month ${strategy.currentMonth} of ${strategy.monthsToTarget}, ` +
    `target ${Math.round(strategy.absoluteCapCzk).toLocaleString('cs-CZ')} Kč${low}.`
  )
}

function continuityBuyReason(base: string, isin: string | undefined, prev: AllocationRow[] | null): string {
  if (!isin || !prev?.length) return base
  const wasBuy = prev.some((r) => r.type === 'BUY' && r.isin === isin)
  if (wasBuy) return `${base} Continuing from last month.`
  const prevBuys = prev.filter((r): r is BuyRow => r.type === 'BUY')
  const label =
    prevBuys.find((b) => b.isin)?.destination || prevBuys[0]?.destination || 'no equity buy'
  return `${base} New vs prior plan. (Last month: ${label})`
}

function monthYearFrom(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function buildNoteReasonForBlockedBuy(row: BuyRow, category?: string): string {
  const goalName = toAscii(String(row.destination || 'this goal'))
  const amt = Math.round(num(row.amountCzk))
  const cat = (category || '').toUpperCase()
  const catLine =
    cat === 'BONDS'
      ? 'all EUR bond funds have negative Sharpe ratio in the current rate cycle'
      : 'no fund in this category currently meets the quality threshold (negative Sharpe or low conviction)'
  return toAscii(
    `No qualifying fund found for ${goalName} this month (${catLine}). ` +
      `Action: Keep this month's ${amt.toLocaleString('cs-CZ')} Kč contribution in your CZ Savings account (earning ~3%). ` +
      `PIE is still tracking progress toward your ${goalName} target. The goal timeline may extend slightly while waiting for a qualifying fund. ` +
      `PIE will automatically resume directing these funds when a suitable fund passes the quality threshold (expected when ECB rate cuts improve bond Sharpe ratios).`
  )
}

const VANGUARD_SP500_ISIN = 'IE00B3XXRP09'
const MSCI_EUROPE_ISIN = 'IE00B4X0QJ59'

function goalHorizonMonths(goal: LifeGoal): number {
  if (goal.targetDate) {
    const t = new Date(goal.targetDate)
    const now = new Date()
    return Math.max(0, Math.ceil((t.getTime() - now.getTime()) / (30 * 86400000)))
  }
  return 120
}

function goalWantsEquityRedirect(goal: LifeGoal): boolean {
  const cat = String(goal.category || '').toUpperCase()
  const name = String(goal.name || '').toLowerCase()
  return (
    cat === 'MARRIAGE' ||
    cat === 'PROPERTY' ||
    cat === 'PROPERTY_DOWN_PAYMENT' ||
    name.includes('marriage') ||
    name.includes('property down')
  )
}

function goalWantsEurEquity(goal: LifeGoal | undefined, destination: string): boolean {
  if (!goal) {
    const d = destination.toLowerCase()
    return d.includes('car') || d.includes('eur')
  }
  const cat = String(goal.category || '').toUpperCase()
  const name = String(goal.name || destination).toLowerCase()
  return cat === 'VEHICLE' || name.includes('car') || name.includes('eur')
}

async function applySmartContributionRedirects(
  allocations: AllocationRow[],
  lib: InstrumentLibrary[],
  libAll: InstrumentLibrary[],
  holdings: Holding[],
  goals: LifeGoal[],
  jobSearchActive: boolean
): Promise<void> {
  if (!jobSearchActive) return
  const { resolveFundWithConviction } = await import('../intelligence/funds/fundConviction')
  const { getFundIntelligenceCard } = await import('../intelligence/funds/fundIntelligence')

  for (let i = 0; i < allocations.length; i++) {
    const row = allocations[i]
    if (row.type !== 'BUY' || !row.isin || !row.isin.startsWith('CZ')) continue
    const goal =
      goals.find((g) => g.id === row.goalId) ||
      goals.find((g) => g.name === row.destination)
    if (!goal || !goalWantsEquityRedirect(goal)) continue
    if (goalHorizonMonths(goal) <= 36) continue
    try {
      const pick = await resolveFundWithConviction(
        VANGUARD_SP500_ISIN,
        lib,
        holdings,
        getFundIntelligenceCard,
        { category: 'EQUITY', jobTransitionActive: jobSearchActive }
      )
      if (!pick?.conviction.canRecommend) continue
      const oldName = libAll.find((x) => x.isin === row.isin)?.name || row.isin
      allocations[i] = {
        ...row,
        isin: pick.inst.isin,
        destination: row.destination || pick.inst.name,
        reason: toAscii(
          `PIE suggests redirecting ${goal.name} from ${oldName} to ${pick.inst.name} (conviction ${pick.conviction.conviction}) for better long-term growth. Keep existing holdings; redirect new monthly contributions only.`
        )
      }
    } catch {
      /* keep original */
    }
  }
}

function noteRowForBlockedBuy(row: BuyRow, category?: string): NoteRow {
  return {
    type: 'NOTE',
    destination: row.destination,
    amountCzk: row.amountCzk,
    reason: buildNoteReasonForBlockedBuy(row, category),
    goalId: row.goalId,
    convictionScore: 0,
    riskFlags: ['NO_QUALIFYING_FUND', 'PARKED_IN_SAVINGS'],
    currency: row.currency || 'CZK',
    executionStatus: 'PENDING'
  }
}

async function enrichBuyAllocationsWithConviction(
  allocations: AllocationRow[],
  lib: InstrumentLibrary[],
  libAll: InstrumentLibrary[],
  holdings: Holding[],
  goals: LifeGoal[] = [],
  jobSearchActive = false
): Promise<void> {
  const { getFundIntelligenceCard } = await import('../intelligence/funds/fundIntelligence')
  const { formatConvictionForPlan, resolveFundWithConviction } =
    await import('../intelligence/funds/fundConviction')
  const { countPriceHistory } = await import('./libraryMetrics')

  for (let i = 0; i < allocations.length; i++) {
    const row = allocations[i]
    if (row.type !== 'BUY' || !row.isin) continue
    try {
      const inst = libAll.find((x) => x.isin === row.isin)
      if (!inst) continue
      const pick = await resolveFundWithConviction(row.isin, lib, holdings, getFundIntelligenceCard, {
        category: inst.category ?? undefined,
        jobTransitionActive: jobSearchActive
      })
      if (!pick || !pick.conviction.canRecommend) {
        const goal =
          goals.find((g) => g.id === row.goalId) ||
          goals.find((g) => g.name === row.destination)
        const bondBlocked =
          String(inst.category || '').toUpperCase() === 'BONDS' ||
          String(inst.category || '').toUpperCase() === 'BOND'
        if (jobSearchActive && bondBlocked && goalWantsEurEquity(goal, row.destination || '')) {
          try {
            const europePick = await resolveFundWithConviction(
              MSCI_EUROPE_ISIN,
              lib,
              holdings,
              getFundIntelligenceCard,
              { category: 'EQUITY', jobTransitionActive: jobSearchActive }
            )
            if (europePick?.conviction.canRecommend) {
              const days = await countPriceHistory(europePick.inst.isin).catch(() => 0)
              const suffix = formatConvictionForPlan(europePick.conviction, days)
              allocations[i] = {
                ...row,
                isin: europePick.inst.isin,
                destination: row.destination || europePick.inst.name,
                reason: toAscii(
                  `${row.destination || 'Goal'}: EUR bonds blocked this month — BUY iShares Core MSCI Europe for EUR exposure. ${suffix}`
                ),
                confidenceScore: europePick.conviction.conviction,
                convictionScore: europePick.conviction.conviction,
                dataQualityScore: europePick.conviction.dataQuality,
                sharpeRatio: europePick.conviction.sharpeRatio,
                maxDrawdownPct: europePick.conviction.maxDrawdownPct
              }
              continue
            }
          } catch {
            /* fall through to NOTE */
          }
        }
        allocations[i] = noteRowForBlockedBuy(row, inst.category ?? undefined)
        continue
      }
      const days = await countPriceHistory(pick.inst.isin).catch(() => 0)
      const suffix = formatConvictionForPlan(pick.conviction, days)
      const baseReason = row.reason.includes('Confidence ')
        ? row.reason.split(' Confidence ')[0]!.trim()
        : row.reason
      const reason = toAscii(`${baseReason} ${suffix}`)
      allocations[i] = {
        ...row,
        isin: pick.inst.isin,
        destination: row.destination || pick.inst.name,
        reason,
        confidenceScore: pick.conviction.conviction,
        convictionScore: pick.conviction.conviction,
        dataQualityScore: pick.conviction.dataQuality,
        sharpeRatio: pick.conviction.sharpeRatio,
        maxDrawdownPct: pick.conviction.maxDrawdownPct,
        riskFlags: dedupeRiskFlags(
          pick.conviction.warning
            ? [...(row.riskFlags ?? []), pick.conviction.warning]
            : row.riskFlags
        )
      }
    } catch {
      const inst = row.isin ? libAll.find((x) => x.isin === row.isin) : undefined
      allocations[i] = noteRowForBlockedBuy(row, inst?.category ?? undefined)
    }
  }
}

export function monthlyIncomeCzk(events: IncomeEvent[], y: number, m: number, profile: UserProfile): number {
  let oneOff = 0
  for (const e of events) {
    const d = new Date(e.date)
    if (!e.recurring && d.getFullYear() === y && d.getMonth() + 1 === m) oneOff += num(e.amountCzk)
  }
  let recurring = 0
  for (const e of events) {
    if (e.recurring) recurring += num(e.amountCzk)
  }
  if (recurring === 0) recurring = num(profile.monthlyNetIncomeCzk)
  return recurring + oneOff
}

export function monthlyFixedCzk(commitments: ExpenseCommitment[], ref: Date): number {
  const endOfRefMonth = new Date(ref.getFullYear(), ref.getMonth() + 1, 0, 23, 59, 59)
  let s = 0
  for (const c of commitments) {
    const startDate = new Date(c.startDate)
    const endDate = c.endDate != null ? new Date(c.endDate) : null
    if (!c.active) continue
    if (endDate && ref > endDate) continue
    if (startDate > endOfRefMonth) continue
    const f = c.frequency.toUpperCase()
    if (f === 'MONTHLY') s += num(c.amountCzk)
    else if (f === 'QUARTERLY') s += num(c.amountCzk) / 3
    else if (f === 'YEARLY') s += num(c.amountCzk) / 12
    else if (f === 'ONE_TIME') s += 0
  }
  return s
}

export function reservedForEventsCzk(events: UpcomingEvent[], ref: Date): number {
  const end = new Date(ref)
  end.setDate(end.getDate() + 90)
  let reserve = 0
  for (const ev of events) {
    if (ev.status !== 'UPCOMING') continue
    const ed = new Date(ev.eventDate)
    if (ed < ref || ed > end) continue
    const days = Math.max(1, Math.ceil((ed.getTime() - ref.getTime()) / 86400000))
    const months = Math.max(1, days / 30)
    const left = Math.max(0, num(ev.budgetCzk) - num(ev.reservedCzk))
    reserve += left / months
  }
  return Math.round(reserve)
}

export type MonthlyPlanPayload = {
  monthYear: string
  totalAvailableCzk: number
  fixedExpensesCzk: number
  reservedEventsCzk: number
  investableCzk: number
  emergencyTopupCzk: number
  allocations: AllocationRow[]
}

/** Compute next month’s YYYY-MM (for report draft preview, no DB write). */
export function nextMonthYearString(): string {
  const d = new Date()
  const n = new Date(d.getFullYear(), d.getMonth() + 1, 1)
  return monthYearFrom(n)
}

export async function buildMonthlyPlanPayload(
  monthYear: string,
  previousAllocations?: AllocationRow[] | null
): Promise<MonthlyPlanPayload> {
  const prisma = await getPrisma()
  let prevAlloc = previousAllocations
  if (prevAlloc === undefined) {
    const prevPlan = await prisma.allocationPlan.findFirst({ orderBy: { generatedAt: 'desc' } })
    prevAlloc = prevPlan?.allocations != null ? parsePlanAllocations(prevPlan.allocations) : null
  }

  const previouslyRecommendedIsins = new Set<string>()
  if (prevAlloc) {
    for (const row of prevAlloc) {
      if (row.type === 'BUY' && row.isin) previouslyRecommendedIsins.add(row.isin)
    }
  }

  const profile = await prisma.userProfile.findUnique({ where: { id: 'default' } })
  if (!profile) {
    throw new Error('Complete your profile in the onboarding wizard (Settings) first.')
  }
  const my = monthYear
  const [y, mo] = my.split('-').map((x) => parseInt(x, 10))
  const ref = new Date(y, mo - 1, 15)

  const { getMergedSettings } = await import('./appSettingsMerge')
  const [incomeRows, expRows, evRows, holdings, libFull, accounts, indiaFunds, merged] = await Promise.all([
    prisma.incomeEvent.findMany(),
    prisma.expenseCommitment.findMany(),
    prisma.upcomingEvent.findMany(),
    prisma.holding.findMany({ where: { status: { not: 'EXITED' } }, include: { cashflows: true } }),
    loadAllLibrary(),
    prisma.account.findMany({ where: { isActive: true } }),
    prisma.indiaMutualFund.findMany().catch(() => [] as IndiaMutualFund[]),
    getMergedSettings(realPrisma)
  ])

  const { isGeorgeUserConfirmed } = await import('./instrumentLibrary')
  const lib = libFull.filter((i) => isGeorgeUserConfirmed(i))

  // Strategy map is loaded once per plan generation. Fallback: empty map (planner works unchanged).
  const approvedStrategies = await loadApprovedStrategies(prisma).catch(() => new Map())

  const totalIncome = monthlyIncomeCzk(incomeRows, y, mo, profile)
  const fixed = monthlyFixedCzk(expRows, ref)
  const reservedEvents = reservedForEventsCzk(evRows, ref)

  const tgtEq = merged.targetEquityPct
  const tgtBd = merged.targetBondsPct
  const tgtCa = merged.targetCashPct
  const driftThrPp = driftThresholdPpForRiskProfile(merged.riskProfile)
  const taxWindowAllowsBuy = merged.taxFreeWindowAllowsBuy === true

  const fx = await getFXRates().catch(() => fxRatesFallbackResponse(0))
  const fxRates = { EURCZK: fx.EURCZK, EURINR: fx.EURINR }
  const emergencyLiquidityAccounts = accounts.filter(
    (a) =>
      (a.type === 'SAVINGS' || a.type === 'NRE') &&
      accountContributesToDeployableAllocationSlice(a)
  )
  const cashCzk = num(accountsToCzk(emergencyLiquidityAccounts, fxRates))
  const activeGoalsEarly = await prisma.lifeGoal
    .findMany({ where: { status: 'ACTIVE' }, orderBy: { priority: 'asc' } })
    .catch(() => [])
  const emergencyGoalRow = activeGoalsEarly.find((g) => g.category === 'EMERGENCY')
  const targetEmerg = emergencyGoalRow
    ? num(emergencyGoalRow.targetAmountCzk)
    : num(profile.emergencyFundTarget) || fixed * 6
  const gap = Math.max(0, targetEmerg - cashCzk)
  const emergencyTopup = gap > 0 ? Math.min(gap / 12, totalIncome * 0.15) : 0

  let investable = totalIncome - fixed - reservedEvents - emergencyTopup

  const indiaSlices =
    Array.isArray(indiaFunds) && indiaFunds.length > 0 ? indiaMfAllocationPieces(indiaFunds, fxRates) : null
  const indiaAccountSlices = indiaAccountSlicesFromAccounts(accounts, fxRates)

  const investedHoldings = holdings.filter((h) => h.status !== 'EXITED') as Holding[]
  const activeHoldings = holdings.filter((h) => h.status === 'ACTIVE') as Holding[]

  const taxFreeExits = await detectTaxFreeExitOpportunities()
  const sellingIsins = new Set(taxFreeExits.map((r) => r.isin))

  const fdSells = await detectFdMaturityActions()
  for (const r of fdSells) sellingIsins.add(r.isin)

  const rebalanceSells = await detectRebalanceSells(
    activeHoldings,
    tgtEq,
    tgtBd,
    tgtCa,
    indiaSlices,
    sellingIsins,
    indiaAccountSlices,
    driftThrPp,
    num(merged.minSellThresholdCzk)
  )
  for (const r of rebalanceSells) sellingIsins.add(r.isin)

  const smartRebalancerSells: SellRow[] = []
  let preferredEquityIsin: string | undefined
  let driftEquityWeight: number | null = null
  try {
    const { runFullRebalancerAnalysis, microHoldingSellRows, contributionWeightsFromDrift } =
      await import('../intelligence/rebalancer/driftDetector')
    const rebal = await runFullRebalancerAnalysis({
      holdings: activeHoldings,
      library: lib,
      targetEquityPct: tgtEq,
      targetBondsPct: tgtBd,
      targetCashPct: tgtCa,
      monthlyInvestable: Math.max(0, investable)
    })
    preferredEquityIsin = rebal.rebalancePlan.preferredEquityIsin
    driftEquityWeight = rebal.rebalancePlan.equityContributionWeight
    for (const r of microHoldingSellRows(activeHoldings, rebal.consolidation)) {
      if (!sellingIsins.has(r.isin)) {
        smartRebalancerSells.push(r)
        sellingIsins.add(r.isin)
      }
    }
    if (rebal.drift.needsRebalancing) {
      const w = contributionWeightsFromDrift(rebal.drift)
      driftEquityWeight = w.equity
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[allocationPlanner] smart rebalancer:', err instanceof Error ? err.message : err)
  }

  const sellProceeds = [...taxFreeExits, ...fdSells, ...rebalanceSells, ...smartRebalancerSells].reduce(
    (s, r) => s + num(r.amountCzk),
    0
  )
  investable += sellProceeds

  const allocations: AllocationRow[] = []
  let k = 0
  const pushRow = (row: Record<string, unknown> & { type: string; amountCzk: number; reason: string }) => {
    k += 1
    const rowKey =
      typeof row.rowKey === 'string' && row.rowKey.length > 0 ? row.rowKey : `r${k}`
    const sanitized: Record<string, unknown> = { ...row, rowKey }
    for (const key of Object.keys(sanitized)) {
      if (typeof sanitized[key] === 'string') sanitized[key] = toAscii(sanitized[key] as string)
    }
    allocations.push({
      ...sanitized,
      currency: toAscii(String(row.currency || 'CZK')),
      executionStatus: (row.executionStatus as AllocationRow['executionStatus']) || 'PENDING'
    } as AllocationRow)
  }

  for (const r of taxFreeExits) {
    const { rowKey: _rk, ...rest } = r
    pushRow(rest as Record<string, unknown> & { type: string; amountCzk: number; reason: string })
  }
  for (const r of fdSells) {
    const { rowKey: _rk, ...rest } = r
    pushRow(rest as Record<string, unknown> & { type: string; amountCzk: number; reason: string })
  }
  for (const r of rebalanceSells) {
    const { rowKey: _rk, ...rest } = r
    pushRow(rest as Record<string, unknown> & { type: string; amountCzk: number; reason: string })
  }
  for (const r of smartRebalancerSells) {
    const { rowKey: _rk, ...rest } = r
    pushRow(rest as Record<string, unknown> & { type: string; amountCzk: number; reason: string })
  }

  const now = new Date()

  const addHold = (h: {
    name?: string
    isin?: string
    currentValueCzk?: number
    reason: string
    holdReason?: string
    daysToAction?: number | null
  }) => {
    pushRow({
      type: 'HOLD',
      amountCzk: 0,
      reason: h.reason,
      name: h.name,
      isin: h.isin,
      currentValueCzk: h.currentValueCzk ?? 0,
      holdReason: h.holdReason ?? null,
      daysToAction: h.daysToAction ?? null,
      currency: 'CZK',
      executionStatus: 'PENDING'
    })
  }

  const addBuy = (a: Omit<BuyRow, 'rowKey' | 'executionStatus' | 'type' | 'currency'>) => {
    if (a.isin && sellingIsins.has(a.isin)) return

    // Strategy-aware override: if an approved strategy exists for this holding, use its monthly SIP.
    // If cap is reached, emit HOLD instead (STRATEGY_CAP guard).
    if (a.isin) {
      const h = holdings.find((x) => x && x.isin === a.isin)
      if (h) {
        const st = approvedStrategies.get(h.id)
        if (st) {
          const cur = num(h.currentValueCzk)
          if (st.isCapReached) {
            addHold({
              name: h.name,
              isin: h.isin,
              currentValueCzk: cur,
              holdReason: 'STRATEGY_CAP',
              reason:
                `Strategy cap reached — position at ${Math.round(cur).toLocaleString('cs-CZ')} Kč, cap is ${Math.round(
                  st.absoluteCapCzk
                ).toLocaleString('cs-CZ')} Kč. Approve a new strategy to continue.`
            })
            return
          }
          a = {
            ...a,
            amountCzk: st.monthlySipCzk,
            reason: buildStrategyReason(st, h)
          }
        }
      }
    }
    pushRow({
      type: 'BUY',
      amountCzk: a.amountCzk,
      reason: a.reason,
      destination: a.destination,
      isin: a.isin,
      goalId: a.goalId,
      currency: 'CZK',
      executionStatus: 'PENDING'
    })
  }

  const activeGoals = activeGoalsEarly

  const { ensureSituationProfile } = await import('../intelligence/situation/situationEngine')
  const situation = await ensureSituationProfile().catch(() => null)
  const jobSearchActive = situation?.jobSearchActive ?? false

  if (investable < 0) {
    addBuy({
      destination: 'Review fixed costs',
      amountCzk: 0,
      reason: `Deficit: income ${totalIncome.toFixed(0)} vs obligations ${(fixed + reservedEvents + emergencyTopup).toFixed(0)} CZK. Cut subscriptions or delay events.`
    })
  } else if (activeGoals.length > 0) {
    const { calculateGoalAllocation, resolveIsinForVehicle } = await import(
      '../intelligence/goals/goalsEngine'
    )
    const goalAllocations = await calculateGoalAllocation(investable, activeGoals)
    for (const ga of goalAllocations.allocations) {
      if (ga.allocatedCzk <= 0) continue
      const goalRow = activeGoals.find((g) => g.id === ga.goalId)
      if (goalRow?.status === 'COMPLETED') continue
      if (/target already met|no new allocation this month/i.test(ga.reasoning || '')) continue
      let isin = resolveIsinForVehicle(ga.recommendedVehicle, lib)
      let reason = ga.reasoning
      if (
        preferredEquityIsin &&
        goalRow &&
        (goalRow.category === 'WEALTH' ||
          String(ga.goalName || '')
            .toLowerCase()
            .includes('wealth'))
      ) {
        isin = preferredEquityIsin
        reason = toAscii(
          `${reason} Smart Rebalancer: equity underweight — directing contribution to top conviction equity fund.`
        )
      }
      if (jobSearchActive && goalRow) {
        const cat = String(goalRow.category || '').toUpperCase()
        const gname = String(ga.goalName || '').toLowerCase()
        if (cat === 'VEHICLE' || gname.includes('car')) {
          isin = MSCI_EUROPE_ISIN
          reason = toAscii(
            `${reason} PIE: EUR bonds blocked — BUY iShares Core MSCI Europe (George) for EUR exposure toward car down payment.`
          )
        } else if (
          goalWantsEquityRedirect(goalRow) &&
          (!isin || isin.startsWith('CZ'))
        ) {
          const vg = lib.find((i) => i.isin === VANGUARD_SP500_ISIN)
          if (vg) {
            const oldLabel = isin
              ? libFull.find((x: InstrumentLibrary) => x.isin === isin)?.name || isin
              : ga.recommendedVehicle
            isin = VANGUARD_SP500_ISIN
            reason = toAscii(
              `PIE suggests redirecting ${ga.goalName} from ${oldLabel} to ${vg.name} (conviction 100) for better long-term growth. Keep existing holdings; redirect new monthly contributions only.`
            )
          }
        }
      }
      addBuy({
        destination: ga.goalName,
        amountCzk: ga.allocatedCzk,
        reason,
        isin,
        goalId: ga.goalId
      })
    }
    if (goalAllocations.warnings.length > 0) {
      for (const w of goalAllocations.warnings) {
        // eslint-disable-next-line no-console
        console.warn('[allocationPlanner] goals:', w)
      }
    }
  } else {
    const libScore = (i: InstrumentLibrary) => (i.score != null ? num(i.score) : scoreInstrument(i))
    const eqW = driftEquityWeight != null ? driftEquityWeight : tgtEq / 100
    const bdW = driftEquityWeight != null ? (1 - eqW) * (tgtBd / (tgtBd + tgtCa || 1)) : tgtBd / 100
    const caW = driftEquityWeight != null ? (1 - eqW) - bdW : tgtCa / 100
    const eqShare = investable * eqW
    const bdShare = investable * bdW
    const caShare = investable * caW

    const eqH = holdings.find((h) => h.category === 'EQUITY' && h.status === 'ACTIVE')
    const eqCandidates = lib.filter(
      (i) => ((i.category || '').toUpperCase() === 'EQUITY' || String(i.category || '').startsWith('EQUITY_')) && libScore(i) > 0
    )
    const topEq = eqCandidates
      .map((i) => ({
        i,
        adj: libScore(i) + (previouslyRecommendedIsins.has(i.isin) ? 10 : 0)
      }))
      .sort((a, b) => b.adj - a.adj)[0]?.i
    if (eqH && topEq) {
      if (sellingIsins.has(eqH.isin)) {
        // Same-month SELL on this ISIN — do not add a BUY to the same line
      } else {
        const t = calculateTaxStatus(eqH, now)
        const nearTax = t.daysUntilTaxFree > 0 && t.daysUntilTaxFree < 90
        if (t.isTaxFree) {
          // CZ fund already past 3y tax window — do not add new library equity buys as targets
        } else if (!nearTax) {
          addBuy({
            destination: topEq.name,
            isin: topEq.isin,
            amountCzk: Math.round(eqShare * 0.6),
            reason: continuityBuyReason(
              `Equity toward ${tgtEq}% target; top library match in George.`,
              topEq.isin,
              prevAlloc
            )
          })
        } else if (taxWindowAllowsBuy) {
          addBuy({
            destination: eqH.name,
            isin: eqH.isin,
            amountCzk: Math.round(eqShare * 0.5),
            reason: continuityBuyReason(
              'Equity: existing holding; tax window soon — reduced BUY (override enabled in Settings).',
              eqH.isin,
              prevAlloc
            )
          })
        }
        // else: default — no BUY inside 90d tax-free window; HOLD row comes from generateHoldRows.
      }
    } else if (topEq) {
      const eqPick =
        preferredEquityIsin && lib.some((i) => i.isin === preferredEquityIsin)
          ? lib.find((i) => i.isin === preferredEquityIsin)!
          : topEq
      addBuy({
        destination: eqPick.name,
        isin: eqPick.isin,
        amountCzk: Math.round(eqShare * 0.6),
        reason: continuityBuyReason(
          preferredEquityIsin
            ? `Equity allocation — Smart Rebalancer drift correction toward ${eqPick.name}.`
            : `Equity allocation — no active equity holding; candidate from library.`,
          eqPick.isin,
          prevAlloc
        )
      })
    }

    const bdH = holdings.find((h) => h.category === 'BONDS' && h.status === 'ACTIVE')
    const bdCandidates = lib.filter((i) => i.category === 'BONDS')
    const topBd = bdCandidates
      .map((i) => ({
        i,
        adj: libScore(i) + (previouslyRecommendedIsins.has(i.isin) ? 10 : 0)
      }))
      .sort((a, b) => b.adj - a.adj)[0]?.i
    if (bdH && !sellingIsins.has(bdH.isin)) {
      addBuy({
        destination: bdH.name,
        isin: bdH.isin,
        amountCzk: Math.round(bdShare * 0.5),
        reason: continuityBuyReason(`Bond sleeve toward ${tgtBd}% target.`, bdH.isin, prevAlloc)
      })
    } else if (topBd) {
      addBuy({
        destination: topBd.name,
        isin: topBd.isin,
        amountCzk: Math.round(bdShare * 0.5),
        reason: continuityBuyReason('Bond allocation from library.', topBd.isin, prevAlloc)
      })
    }

    if (emergencyTopup > 0) {
      addBuy({
        destination: 'Emergency fund (CZ savings)',
        amountCzk: Math.round(emergencyTopup),
        reason: `Build toward ${(targetEmerg / 1000).toFixed(0)}k CZK cushion.`
      })
    }
    if (caShare > 0) {
      addBuy({
        destination: 'Spending / cash buffer',
        amountCzk: Math.round(caShare),
        reason: `Cash sleeve ${tgtCa}% for near-term use.`
      })
    }
  }

  const buyRows = allocations.filter((r): r is BuyRow => r.type === 'BUY')
  const sellRows = allocations.filter((r): r is SellRow => r.type === 'SELL')
  const allocation = calculateAllocation(
    investedHoldings as any[],
    tgtEq,
    tgtBd,
    tgtCa,
    indiaSlices,
    indiaAccountSlices
  )
  const holdRows = await generateHoldRows(investedHoldings, buyRows, sellRows, allocation, {
    targetEquityPct: tgtEq,
    targetBondsPct: tgtBd,
    targetCashPct: tgtCa,
    driftThresholdPp: driftThrPp
  })
  for (const h of holdRows) {
    // STRATEGY GUARD — same effect as running before AT_TARGET inside generateHoldRows: approved
    // strategy forces BUY (or STRATEGY_CAP HOLD) instead of emitting drift-tolerance HOLD rows.
    if (h.type === 'HOLD' && h.holdReason === 'AT_TARGET' && h.isin) {
      const holding = activeHoldings.find((x) => x.isin === h.isin)
      if (holding && holding.status === 'ACTIVE' && !sellingIsins.has(holding.isin)) {
        const strategyEntry = approvedStrategies.get(holding.id)
        if (strategyEntry) {
          const cur = num(holding.currentValueCzk)
          if (strategyEntry.isCapReached) {
            addHold({
              name: holding.name,
              isin: holding.isin,
              currentValueCzk: cur,
              holdReason: 'STRATEGY_CAP',
              reason:
                `Strategy cap reached — position at ${Math.round(cur).toLocaleString('cs-CZ')} Kč, cap is ${Math.round(
                  strategyEntry.absoluteCapCzk
                ).toLocaleString('cs-CZ')} Kč. Approve a new strategy to continue.`
            })
            continue
          }
          pushRow({
            type: 'BUY',
            amountCzk: strategyEntry.monthlySipCzk,
            reason: buildStrategyReason(strategyEntry, holding),
            destination: holding.name,
            isin: holding.isin,
            currency: 'CZK',
            executionStatus: 'PENDING'
          })
          continue
        }
      }
    }
    const { rowKey: _rk, ...rest } = h
    pushRow(rest as Record<string, unknown> & { type: string; amountCzk: number; reason: string })
  }

  await applySmartContributionRedirects(
    allocations,
    lib,
    libFull,
    investedHoldings,
    activeGoals,
    jobSearchActive
  )
  await enrichBuyAllocationsWithConviction(
    allocations,
    lib,
    libFull,
    investedHoldings,
    activeGoals,
    jobSearchActive
  )

  return {
    monthYear: my,
    totalAvailableCzk: totalIncome,
    fixedExpensesCzk: fixed,
    reservedEventsCzk: reservedEvents,
    investableCzk: investable,
    emergencyTopupCzk: emergencyTopup,
    allocations
  }
}

export async function generateMonthlyPlan(
  monthYear: string,
  planSource: 'MANUAL' | 'AUTO_CRON' = 'MANUAL'
): Promise<AllocationPlan> {
  const prisma = await getPrisma()

  const emergency = await prisma.lifeGoal.findFirst({
    where: { category: 'EMERGENCY', status: { not: 'CANCELLED' } }
  })
  const { buildGoalBalanceContext, checkGoalReality, computeGoalCurrentAmount } =
    await import('../intelligence/goals/goalsEngine')
  const balanceCtx = await buildGoalBalanceContext(prisma)
  if (emergency) {
    const currentAmount = computeGoalCurrentAmount(emergency, balanceCtx)
    const targetAmount = num(emergency.targetAmountCzk)
    const isOverFunded = targetAmount > 0 && currentAmount >= targetAmount
    if (isOverFunded && num(emergency.monthlyContributionCzk) > 0) {
      await prisma.lifeGoal.update({
        where: { id: emergency.id },
        data: { monthlyContributionCzk: 0 }
      })
      // eslint-disable-next-line no-console
      console.log(
        `[allocationPlanner] Auto-zeroed Emergency Fund contribution (${Math.round(currentAmount)} >= ${Math.round(targetAmount)})`
      )
    }
  }

  const goalDateWarnings: string[] = []
  const activeGoals = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' } })
  const now = new Date()
  const sixMonths = new Date(now)
  sixMonths.setMonth(sixMonths.getMonth() + 6)
  for (const g of activeGoals) {
    if (!g.targetDate) continue
    const td = new Date(g.targetDate)
    if (td >= sixMonths) continue
    const current = computeGoalCurrentAmount(g, balanceCtx)
    const reality = checkGoalReality(g, current)
    if (reality.monthsNeeded > reality.monthsAvailable * 1.5) {
      goalDateWarnings.push(
        toAscii(`${g.name} needs date review — not achievable by target date at current pace.`)
      )
    }
  }

  const priorSnapshot = await prisma.allocationPlan.findFirst({
    orderBy: { generatedAt: 'desc' }
  })
  const prevRows =
    priorSnapshot?.allocations != null ? parsePlanAllocations(priorSnapshot.allocations) : null

  const p = await buildMonthlyPlanPayload(monthYear, prevRows)
  assertValidMonthYear(p.monthYear)
  const continuity = computeContinuityMeta(prevRows, p.allocations)

  const validatedBase = sanitizeAllocationsForDb(
    parseAllocationsJsonStrict(JSON.parse(JSON.stringify(p.allocations)))
  )
  const continuitySafe = sanitizeContinuityForDb(continuity)

  const { extractLesson } = await import('./historical/lessonExtractor')

  const base = await prisma.$transaction(async (tx) => {
    const plan = await tx.allocationPlan.create({
      data: {
        monthYear: p.monthYear,
        totalAvailableCzk: p.totalAvailableCzk,
        fixedExpensesCzk: p.fixedExpensesCzk,
        reservedEventsCzk: p.reservedEventsCzk,
        investableCzk: p.investableCzk,
        emergencyTopupCzk: p.emergencyTopupCzk,
        allocations: validatedBase as unknown as Prisma.InputJsonValue,
        continuity: continuitySafe as unknown as Prisma.InputJsonValue,
        status: 'PROPOSED',
        planSource
      }
    })

    const nextAlloc: AllocationRow[] = sanitizeAllocationsForDb(
      JSON.parse(JSON.stringify(validatedBase)) as AllocationRow[]
    )
    for (let i = 0; i < nextAlloc.length; i++) {
      const row = nextAlloc[i]!
      if (row.type === 'BUY' && row.isin) {
        const lesson = await extractLesson(
          row.isin,
          {
            fundName: String(row.destination || ''),
            planId: plan.id,
            rowKey: row.rowKey ?? `${row.type}-${row.isin}`
          },
          tx
        )
        if (lesson) {
          nextAlloc[i] = {
            ...row,
            reason: toAscii(`${row.reason} ${lesson.narrative}`.trim())
          } as AllocationRow
        }
      }
    }

    const nextAllocSafe = sanitizeAllocationsForDb(nextAlloc)

    await tx.allocationPlan.update({
      where: { id: plan.id },
      data: { allocations: nextAllocSafe as unknown as Prisma.InputJsonValue }
    })

    await replacePlanRows(tx as unknown as PlanRowClient, plan.id, nextAllocSafe)

    return { plan, allocations: nextAllocSafe }
  }, { timeout: 30000, maxWait: 35000 })

  let finalPlan = base.plan
  try {
    const { enrichPlanWithTrustLayer } = await import('../intelligence/recommendations/trustLayer')
    const enriched = await enrichPlanWithTrustLayer(base.plan, base.allocations)
    const enrichedAllocSafe = sanitizeAllocationsForDb(enriched.enrichedAllocations)
    finalPlan = await prisma.allocationPlan.update({
      where: { id: base.plan.id },
      data: {
        macroPulseId: enriched.macroPulseId,
        macroSummary: enriched.macroSummary ? toAscii(enriched.macroSummary) : null,
        overallRationale: enriched.overallRationale ? toAscii(enriched.overallRationale) : null,
        overallConfidence: enriched.overallConfidence,
        confidenceReason: enriched.confidenceReason ? toAscii(enriched.confidenceReason) : null,
        planWarnings: [
          ...enriched.planWarnings.map((w) => toAscii(w)),
          ...goalDateWarnings
        ],
        trustScore: enriched.trustScore,
        allocations: enrichedAllocSafe as unknown as Prisma.InputJsonValue
      }
    })
    await replacePlanRows(prisma as unknown as PlanRowClient, base.plan.id, enrichedAllocSafe)
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[TrustLayer] Enrichment failed - base plan saved without trust layer', e)
    const errMsg = toAscii(e instanceof Error ? e.message : String(e))
    finalPlan = await prisma.allocationPlan.update({
      where: { id: base.plan.id },
      data: {
        trustScore: 0,
        overallRationale: toAscii('Enrichment failed - showing base plan'),
        overallConfidence: null,
        confidenceReason: errMsg,
        planWarnings: [toAscii('Trust-layer enrichment failed')]
      }
    })
  }

  try {
    const finalAlloc = sanitizeAllocationsForDb(
      JSON.parse(JSON.stringify(finalPlan.allocations)) as AllocationRow[]
    )
    const { maybeSendPlanReadyTelegram } = await import('./telegram/planReadyNotify')
    await maybeSendPlanReadyTelegram(finalPlan, finalAlloc)
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[Telegram] Plan ready hook failed:', e instanceof Error ? e.message : e)
  }

  return finalPlan
}

export function currentMonthYear(): string {
  return monthYearFrom(new Date())
}

export async function getPlanForMonth(monthYear: string) {
  const prisma = await getPrisma()
  return prisma.allocationPlan.findFirst({ where: { monthYear }, orderBy: { generatedAt: 'desc' } })
}

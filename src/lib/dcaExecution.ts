import type { DeploymentPlan } from '../intelligence/deployment/wealthDeployment'
import { toAscii } from './allocationPlanner'
import { num } from './money'
import { getPrisma } from './prisma'

export type DcaStatusValue = 'PENDING' | 'PARTIAL' | 'EXECUTED' | 'SKIPPED'

type DcaLogRef = { monthYear: string }

function dcaMonthsFromHorizon(th: string | undefined | null): number {
  if (th === 'DCA_3M') return 3
  if (th === 'DCA_6M') return 6
  if (th === 'DCA_12M') return 12
  return 1
}

async function resolveDcaTotalMonths(explicit?: number): Promise<number> {
  if (explicit != null && Number.isFinite(explicit) && explicit >= 1) {
    return Math.round(explicit)
  }
  const prisma = await getPrisma()
  const row = await prisma.deploymentPlanRecord.findFirst({
    orderBy: { createdAt: 'desc' },
    select: { planJson: true }
  })
  const plan = row?.planJson as DeploymentPlan | null
  const fromPlan = dcaMonthsFromHorizon(plan?.timeHorizon)
  return fromPlan > 1 ? fromPlan : 3
}

function monthYearFrom(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

function addMonthsToMonthYear(my: string, delta: number): string {
  const [y, m] = my.split('-').map(Number)
  const d = new Date(y!, (m ?? 1) - 1 + delta, 1)
  return monthYearFrom(d)
}

function monthLabel(my: string): string {
  const [y, m] = my.split('-').map(Number)
  const d = new Date(y!, (m ?? 1) - 1, 1)
  return d.toLocaleDateString('cs-CZ', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

/** Calendar-based DCA slot (May=1, June=2) from first log month. */
export function computeDcaMonthIndex(
  monthYear: string,
  logs: DcaLogRef[],
  totalMonths: number
): number {
  if (logs.length === 0) return 1
  const sorted = [...logs].sort((a, b) => a.monthYear.localeCompare(b.monthYear))
  const firstMonth = sorted[0]!.monthYear
  const [firstYear, firstMo] = firstMonth.split('-').map(Number)
  const [currentYear, currentMo] = monthYear.split('-').map(Number)
  const monthIndex = (currentYear! - firstYear!) * 12 + (currentMo! - firstMo!) + 1
  return Math.min(totalMonths, Math.max(1, monthIndex))
}

export async function ensureDcaExecutionLog(
  plan: DeploymentPlan,
  monthYear?: string
): Promise<void> {
  if (plan.deployingCzk <= 0 || plan.allocations.length === 0) return
  const totalMonths = dcaMonthsFromHorizon(plan.timeHorizon)
  if (totalMonths <= 1) return

  const prisma = await getPrisma()
  const my = monthYear ?? monthYearFrom(new Date())
  const existing = await prisma.dcaExecutionLog.findFirst({
    where: { monthYear: my },
    orderBy: { createdAt: 'desc' }
  })
  if (existing) return

  const allLogs = await prisma.dcaExecutionLog.findMany()
  const monthIndex = computeDcaMonthIndex(my, allLogs, totalMonths)
  const plannedCzk = Math.round(plan.deployingCzk / totalMonths)
  const allocations = plan.allocations.map((a) => ({
    isin: a.isin,
    fundName: a.fundName,
    amountCzk: a.amountCzk
  }))

  await prisma.dcaExecutionLog.create({
    data: {
      monthYear: my,
      monthIndex,
      totalMonths,
      plannedCzk,
      executedCzk: 0,
      status: 'PENDING',
      allocations: allocations as object
    }
  })
}

export async function markDcaExecuted(input: {
  monthYear: string
  executedCzk: number
  allocations?: unknown
  notes?: string
  totalMonths?: number
}): Promise<void> {
  const prisma = await getPrisma()
  const log = await prisma.dcaExecutionLog.findFirst({
    where: { monthYear: input.monthYear },
    orderBy: { createdAt: 'desc' }
  })
  if (!log) {
    const totalMonths = await resolveDcaTotalMonths(input.totalMonths)
    const allLogs = await prisma.dcaExecutionLog.findMany()
    const monthIndex = computeDcaMonthIndex(input.monthYear, allLogs, totalMonths)
    await prisma.dcaExecutionLog.create({
      data: {
        monthYear: input.monthYear,
        monthIndex,
        totalMonths,
        plannedCzk: input.executedCzk,
        executedCzk: input.executedCzk,
        status: 'EXECUTED',
        executedAt: new Date(),
        notes: input.notes ?? null,
        allocations: (input.allocations ?? []) as object
      }
    })
    return
  }
  const planned = num(log.plannedCzk)
  const executed = input.executedCzk
  let status: DcaStatusValue = 'EXECUTED'
  if (executed > 0 && executed < planned * 0.9) status = 'PARTIAL'
  if (executed <= 0) status = 'SKIPPED'

  await prisma.dcaExecutionLog.update({
    where: { id: log.id },
    data: {
      executedCzk: executed,
      status,
      executedAt: new Date(),
      notes: input.notes ?? log.notes,
      allocations:
        input.allocations != null
          ? (input.allocations as object)
          : (log.allocations as object)
    }
  })
}

export async function markDcaSkipped(monthYear: string, notes?: string): Promise<void> {
  const prisma = await getPrisma()
  const log = await prisma.dcaExecutionLog.findFirst({
    where: { monthYear },
    orderBy: { createdAt: 'desc' }
  })
  if (!log) {
    const totalMonths = await resolveDcaTotalMonths()
    const allLogs = await prisma.dcaExecutionLog.findMany()
    const monthIndex = computeDcaMonthIndex(monthYear, allLogs, totalMonths)
    await prisma.dcaExecutionLog.create({
      data: {
        monthYear,
        monthIndex,
        totalMonths,
        plannedCzk: 0,
        executedCzk: 0,
        status: 'SKIPPED',
        executedAt: new Date(),
        notes: notes ?? 'User skipped',
        allocations: [] as object
      }
    })
    return
  }
  await prisma.dcaExecutionLog.update({
    where: { id: log.id },
    data: { status: 'SKIPPED', notes: notes ?? 'User skipped', executedAt: new Date() }
  })
}

export type DcaStatusResponse = {
  currentMonth: {
    monthYear: string
    monthIndex: number
    totalMonths: number
    plannedCzk: number
    executedCzk: number
    status: string
    monthLabel: string
  } | null
  history: Array<{
    monthYear: string
    monthIndex: number
    totalMonths: number
    plannedCzk: number
    executedCzk: number
    status: string
    monthLabel: string
  }>
  timeline: Array<{
    monthYear: string
    monthIndex: number
    plannedCzk: number
    executedCzk: number
    status: string
    monthLabel: string
    icon: string
  }>
  nextMonth: {
    monthYear: string
    monthIndex: number
    plannedCzk: number
  } | null
  totalPlanned: number
  totalExecuted: number
  remainingCzk: number
  onTrack: boolean
  reminder: string | null
}

export async function getDcaStatus(deployingCzkHint = 0): Promise<DcaStatusResponse> {
  const prisma = await getPrisma()
  const logs = await prisma.dcaExecutionLog.findMany({
    orderBy: [{ monthYear: 'asc' }, { createdAt: 'asc' }]
  })
  const totalMonths = logs[0]?.totalMonths ?? 3
  const plannedPerMonth =
    logs.length > 0
      ? Math.round(logs.reduce((s, l) => s + num(l.plannedCzk), 0) / logs.length)
      : deployingCzkHint > 0
        ? Math.round(deployingCzkHint / totalMonths)
        : 0

  const totalPlanned =
    logs.length > 0 ? logs.reduce((s, l) => s + num(l.plannedCzk), 0) : plannedPerMonth * totalMonths
  const totalExecuted = logs.reduce((s, l) => s + num(l.executedCzk), 0)
  const remainingCzk = Math.max(0, totalPlanned - totalExecuted)

  const my = monthYearFrom(new Date())
  const sortedLogs = [...logs].sort((a, b) => a.monthYear.localeCompare(b.monthYear))
  const startMy = sortedLogs[0]?.monthYear ?? my
  const currentLog =
    logs.find((l) => l.monthYear === my) ??
    logs.find((l) => l.status === 'PENDING') ??
    logs[logs.length - 1] ??
    null

  const currentCalendarIndex = computeDcaMonthIndex(my, logs, totalMonths)
  const nextCalendarIndex = Math.min(totalMonths, currentCalendarIndex + 1)
  const nextMonthYear = addMonthsToMonthYear(startMy, nextCalendarIndex - 1)

  const timeline: DcaStatusResponse['timeline'] = []
  for (let i = 1; i <= totalMonths; i++) {
    const slotMy = addMonthsToMonthYear(startMy, i - 1)
    const log = logs.find((l) => l.monthYear === slotMy)
    const status = log?.status ?? 'PENDING'
    const icon =
      status === 'EXECUTED'
        ? 'done'
        : status === 'SKIPPED'
          ? 'skipped'
          : slotMy === my
            ? 'pending'
            : 'upcoming'
    timeline.push({
      monthYear: slotMy,
      monthIndex: i,
      plannedCzk: log ? num(log.plannedCzk) : plannedPerMonth,
      executedCzk: log ? num(log.executedCzk) : 0,
      status,
      monthLabel: monthLabel(slotMy),
      icon
    })
  }

  const prevMonth = addMonthsToMonthYear(my, -1)
  const prevLog = logs.find((l) => l.monthYear === prevMonth)
  let reminder: string | null = null
  if (prevLog && prevLog.status === 'PENDING') {
    reminder = toAscii(
      `Did you execute last month's deployment (${monthLabel(prevMonth)})? Mark as done or skip.`
    )
  }

  const onTrack =
    !currentLog ||
    currentLog.status === 'EXECUTED' ||
    currentLog.status === 'SKIPPED' ||
    (currentLog.status === 'PENDING' && num(currentLog.plannedCzk) > 0)

  const resolvedCurrentIndex = currentLog
    ? computeDcaMonthIndex(currentLog.monthYear, logs, totalMonths)
    : currentCalendarIndex

  return {
    currentMonth: currentLog
      ? {
          monthYear: currentLog.monthYear,
          monthIndex: resolvedCurrentIndex,
          totalMonths: currentLog.totalMonths,
          plannedCzk: num(currentLog.plannedCzk),
          executedCzk: num(currentLog.executedCzk),
          status: currentLog.status,
          monthLabel: monthLabel(currentLog.monthYear)
        }
      : null,
    history: logs.map((l) => ({
      monthYear: l.monthYear,
      monthIndex: computeDcaMonthIndex(l.monthYear, logs, l.totalMonths),
      totalMonths: l.totalMonths,
      plannedCzk: num(l.plannedCzk),
      executedCzk: num(l.executedCzk),
      status: l.status,
      monthLabel: monthLabel(l.monthYear)
    })),
    timeline,
    nextMonth:
      nextCalendarIndex <= totalMonths
        ? {
            monthYear: nextMonthYear,
            monthIndex: nextCalendarIndex,
            plannedCzk: plannedPerMonth
          }
        : null,
    totalPlanned,
    totalExecuted,
    remainingCzk,
    onTrack,
    reminder
  }
}

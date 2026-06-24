export type DigestScheduleSettings = {
  telegramDigestHour?: number | null
  telegramDigestMinute?: number | null
  timezone?: string | null
}

/** Whether the daily digest should run at this instant (Europe/Prague clock). */
export function isDigestDueNow(settings: DigestScheduleSettings, now = new Date()): boolean {
  const tz = settings.timezone?.trim() || 'Europe/Prague'
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: 'numeric',
    minute: 'numeric',
    hour12: false
  }).formatToParts(now)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0)
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0)
  const targetH = settings.telegramDigestHour ?? 8
  const targetM = settings.telegramDigestMinute ?? 0
  return hour === targetH && minute === targetM
}

export function clampDigestHour(h: number): number {
  if (!Number.isFinite(h)) return 8
  return Math.min(23, Math.max(0, Math.floor(h)))
}

export function clampDigestMinute(m: number): number {
  if (!Number.isFinite(m)) return 0
  return Math.min(59, Math.max(0, Math.floor(m)))
}

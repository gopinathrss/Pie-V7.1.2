import type { AllocationPlan } from '@prisma/client'
import type { AllocationRow, BuyRow } from '../allocationRowTypes'
import { getPrisma } from '../prisma'
import { getTelegramBot } from './bot'

function toAscii(str: string): string {
  return String(str).replace(/[^\x00-\x7F]/g, '')
}

/** Telegram summary after plan generation when AppSettings.telegramPlanNotify is on. */
export async function maybeSendPlanReadyTelegram(
  plan: AllocationPlan,
  allocations: AllocationRow[]
): Promise<void> {
  const prisma = await getPrisma()
  const app = await prisma.appSettings.findUnique({ where: { id: 'default' } }).catch(() => null)
  if (!app || (app as { telegramPlanNotify?: boolean }).telegramPlanNotify === false) return

  const settings = await prisma.settings.findFirst()
  const chatId = settings?.telegramChatId?.trim()
  if (!chatId) return

  const bot = getTelegramBot()
  if (!bot) return

  const buys = allocations.filter((r): r is BuyRow => r.type === 'BUY' && Number(r.amountCzk) > 0)
  const first = buys[0]
  const top =
    first != null
      ? `${toAscii(String(first.destination || 'action'))} ${Math.round(Number(first.amountCzk))} Kč`
      : 'none'
  const baseUrl = (process.env.PIE_PUBLIC_URL || 'http://localhost:3003').replace(/\/$/, '')
  const investable = Math.round(Number(plan.investableCzk) || 0)
  const text = toAscii(
    `PIE plan for ${plan.monthYear} ready.\n` +
      `Investable: ${investable} Kč\n` +
      `${buys.length} actions. Top action: ${top}\n` +
      `Open: ${baseUrl}/this-month`
  )

  try {
    await bot.sendMessage(chatId, text)
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[Telegram] Plan ready notify failed:', e instanceof Error ? e.message : e)
  }
}

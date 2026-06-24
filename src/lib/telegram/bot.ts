import TelegramBot from 'node-telegram-bot-api'
import { getPrisma, realPrisma } from '../prisma'
import { getPortfolioSummary } from '../portfolio'
import { computeAdherenceStats } from '../adherence'
import { getPlanForMonth, currentMonthYear } from '../allocationPlanner'
import { markPlanRowDone } from '../planRowUpdate'
import { ensureRowType } from '../allocationRowTypes'
import { askPie } from '../aiIntelligence'
import { readPlanAllocationsOrEmpty } from '../planAllocationsRead'
import { countPendingInPlan } from '../followThrough'
import { getSecret } from '../secrets'
import { getProviderDecrypted, upsertIntegrationProvider } from '../integrations/store'
import { envAnthropicApiKey, envOpenaiApiKey, envTelegramBotToken } from '../integrations/env-fallback'

let botInstance: TelegramBot | null = null

function formatCzk(n: number) {
  return (Math.round(n) || 0).toLocaleString('cs-CZ')
}

export function getTelegramBot(): TelegramBot | null {
  return botInstance
}

export function stopTelegramBot() {
  if (botInstance) {
    try {
      botInstance.stopPolling()
    } catch {
      // ignore
    }
    botInstance = null
  }
}

let lastAiDegradedTelegramAt = 0

/** After 3+ AI_CALL_FAILURE rows in 1h, deduped alert + at most one Telegram per hour. */
export async function notifyAiDegradedIfNeeded(): Promise<void> {
  const prisma = await getPrisma()
  const since = new Date(Date.now() - 3600000)
  const n = await prisma.systemHealth.count({
    where: { checkName: 'AI_CALL_FAILURE', checkedAt: { gte: since } }
  })
  if (n < 3) return
  if (Date.now() - lastAiDegradedTelegramAt < 3600000) return
  lastAiDegradedTelegramAt = Date.now()

  const { fireAlertWithDedup } = await import('../alerts/dedup')
  await fireAlertWithDedup({
    alertKey: 'ai:provider-degraded',
    severity: 'HIGH',
    category: 'SYSTEM_MONITOR',
    title: 'PIE — AI provider',
    message: 'AI provider degraded — check /api/ai/recent-errors.',
    metadata: { failuresIn1h: n }
  })

  const settings = await realPrisma.settings.findFirst()
  const bot = getTelegramBot()
  if (settings?.telegramChatId && bot) {
    await bot
      .sendMessage(
        settings.telegramChatId,
        '*PIE* — AI provider degraded. Check /api/ai/recent-errors for details.',
        { parse_mode: 'Markdown' }
      )
      .catch(() => {})
  }
}

export async function buildDailyDigest(): Promise<string> {
  const settings = await realPrisma.settings.findFirst()
  const s = await getPortfolioSummary()
  if (!s.success || !s.data) {
    return `*PIE — Daily digest*\n\nPortfolio unavailable. Check database / profile.`
  }
  const d = s.data
  const nw = d.netWorth?.totalCzk ?? 0
  const mom = d.momChange || { czk: 0, pct: 0 }
  const adh = await computeAdherenceStats(6).catch(() => ({ adherencePct: 0 }))
  const my = currentMonthYear()
  const plan = await getPlanForMonth(my)
  const rows = plan ? await readPlanAllocationsOrEmpty(plan) : []
  const pending = rows
    .map((r, i) => ({ i, r }))
    .filter((x) => (String(x.r.executionStatus || 'PENDING').toUpperCase() === 'PENDING'))
  const top = pending[0]
  const destLabel =
    top && (top.r.type === 'BUY' || top.r.type === 'RESERVE')
      ? (top.r as { destination?: string }).destination || 'row'
      : 'row'
  const action = top
    ? `Top action: *${destLabel.replace(/\*/g, '')}* — ${formatCzk(Number(top.r.amountCzk) || 0)} Kč (PENDING)`
    : 'No pending lines in the current plan (or no plan).'
  const y = new Date()
  y.setDate(y.getDate() - 1)
  const prisma = await getPrisma()
  const yAlerts = await prisma.alertLog
    .findMany({ where: { firedAt: { gte: y } }, orderBy: { firedAt: 'desc' }, take: 3 })
    .catch(() => [])
  const al =
    yAlerts.length === 0
      ? 'No alerts fired yesterday (or log empty).'
      : (yAlerts as { urgency?: string; title?: string }[])
          .map((a) => `${a.urgency || 'INFO'}: ${(a.title || '').replace(/\*/g, '')}`)
          .join('\n')
  const fds = await prisma.indiaFixedDeposit.findMany({ where: { maturityDate: { gte: new Date() } } }).catch(() => [])
  const soon = (fds as { bank: string; maturityDate: Date }[])
    .map((f) => {
      const days = Math.ceil((new Date(f.maturityDate).getTime() - Date.now()) / 86400000)
      return { f, days }
    })
    .filter((x) => x.days > 0 && x.days <= 10)
  const fdline =
    soon.length === 0
      ? 'No FDs maturing in 10d.'
      : `FD: *${soon[0]!.f.bank}* matures in *${soon[0]!.days}d*.`

  return [
    `*PIE — Daily digest*`,
    ``,
    `Net worth: *${formatCzk(nw)}* Kč`,
    `MoM: ${(mom.czk ?? 0) >= 0 ? '+' : ''}${formatCzk(mom.czk ?? 0)} Kč (${mom.pct == null ? 'n/a' : `${Number(mom.pct).toFixed(2)}%`})`,
    `Adherence (6m): *${(Number(adh.adherencePct) || 0).toFixed(0)}%*`,
    ``,
    action,
    ``,
    `*Alerts (since yesterday sample)*\n${al}`,
    ``,
    fdline,
    settings?.alertEmail && settings?.smtpUser
      ? `\n_Also sent to your alert email if SMTP is working._`
      : ''
  ].join('\n')
}

const MORNING_BRIEF_MAX = 500

/** Short proactive brief (plain text, scannable). */
export async function buildMorningBriefTelegram(): Promise<string> {
  const s = await getPortfolioSummary()
  const tz = new Date().toLocaleString('cs-CZ', {
    timeZone: 'Europe/Prague',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  })
  if (!s.success || !s.data) {
    return `PIE Morning Brief — ${tz}\nPortfolio unavailable.`.slice(0, MORNING_BRIEF_MAX)
  }
  const d = s.data
  const nw = Math.round(d.netWorth?.totalCzk ?? 0)
  const mom = d.momChange || { czk: 0 }
  const momCzk = Math.round(Number(mom.czk) || 0)
  const eq = d.allocation?.equityPct != null ? `${Number(d.allocation.equityPct).toFixed(1)}%` : 'n/a'
  let ins = ''
  try {
    const { getSmartInsights } = await import('../../intelligence/insights/smartInsights')
    const pack = await getSmartInsights(false)
    ins = pack.allInsights
      .filter((i) => !i.dismissed)
      .slice(0, 3)
      .map((i) => {
        const line = `${i.headline || ''}: ${(i.detail || '').slice(0, 80)}`.replace(/\s+/g, ' ').trim()
        return `• ${line}`
      })
      .join('\n')
  } catch {
    ins = '• (insights unavailable)'
  }
  const my = currentMonthYear()
  const plan = await getPlanForMonth(my)
  let planLine = ''
  if (plan) {
    const rows = await readPlanAllocationsOrEmpty(plan)
    const pend = countPendingInPlan(rows)
    const total = rows.length
    const done = Math.max(0, total - pend)
    planLine = `Plan ${my}: ${done}/${total} rows done.`
    const top = rows.find((r) => String((r as { executionStatus?: string }).executionStatus || 'PENDING').toUpperCase() === 'PENDING')
    if (top && (top as { type?: string }).type === 'BUY') {
      const dest = String((top as { destination?: string }).destination || '')
      const amt = Math.round(Number((top as { amountCzk?: unknown }).amountCzk) || 0)
      planLine += ` Pending: BUY ${dest} (${formatCzk(amt)} Kč).`
    }
  } else {
    planLine = 'No plan this month.'
  }
  const head = `PIE Morning Brief — ${tz}`
  const body = `Net: ${formatCzk(nw)} Kč (${momCzk >= 0 ? '+' : ''}${formatCzk(momCzk)} vs prior)
Equity sleeve: ${eq} (see /this-month for targets)

Today:
${ins}

${planLine}
/plan /goals /net /insight /ask /price`
  return `${head}\n\n${body}`.slice(0, MORNING_BRIEF_MAX)
}

export async function sendMorningBriefTelegram(): Promise<void> {
  const settings = await realPrisma.settings.findFirst()
  const bot = getTelegramBot()
  if (!settings?.telegramChatId || !bot) return
  const text = await buildMorningBriefTelegram()
  await bot.sendMessage(settings.telegramChatId, text).catch(() => {})
}

async function resolveTelegramBotToken(): Promise<string> {
  try {
    const integ = await getProviderDecrypted(realPrisma, 'comms.telegram')
    if (integ?.secrets?.botToken) return integ.secrets.botToken.trim()
  } catch {
    /* */
  }
  try {
    const t = await getSecret('telegramBotToken')
    if (t) return t.trim()
  } catch {
    /* */
  }
  return envTelegramBotToken()
}

export async function startTelegramBot() {
  stopTelegramBot()
  const settings = await realPrisma.settings.findFirst()
  let token = await resolveTelegramBotToken()
  if (!token) {
    // eslint-disable-next-line no-console
    console.log('[Telegram] No token, skipping bot start')
    return
  }
  try {
    botInstance = new TelegramBot(token, { polling: true })
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[Telegram] Failed to create bot', e)
    return
  }

  botInstance.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id
    const s0 = (await realPrisma.settings.findFirst()) || (await realPrisma.settings.create({ data: {} }))
    await realPrisma.settings.update({
      where: { id: s0.id },
      data: { telegramChatId: String(chatId) }
    })
    try {
      const row = await realPrisma.integrationProvider.findUnique({ where: { key: 'comms.telegram' } })
      const cfg = (row?.config as Record<string, unknown>) || {}
      await upsertIntegrationProvider(realPrisma, 'comms.telegram', {
        config: { ...cfg, chatId: String(chatId) },
        enabled: row?.enabled ?? true
      })
    } catch {
      /* */
    }
    await botInstance!.sendMessage(
      chatId,
      'PIE bot connected. Commands: /summary /net /plan /goals /insight /alert /ai or /ask <question> /price <ISIN> /done <n>'
    )
  })

  botInstance.onText(/\/summary/, async (msg) => {
    const s = await getPortfolioSummary()
    if (!s.success || !s.data) {
      await botInstance!.sendMessage(msg.chat.id, 'Portfolio not available right now.')
      return
    }
    const d = s.data
    const nw = d.netWorth?.totalCzk ?? 0
    const mom = d.momChange || { czk: 0, pct: 0 }
    const adh = await computeAdherenceStats(6)
    const text =
      `*PIE — Today*\n\n` +
      `Net worth: *${formatCzk(nw)}* Kč\n` +
      `MoM: ${(mom.czk ?? 0) >= 0 ? '+' : ''}${formatCzk(mom.czk ?? 0)} ` +
      `(${mom.pct == null ? 'n/a' : `${Number(mom.pct).toFixed(2)}%`})\n\n` +
      `Adherence (6m): ${(Number(adh.adherencePct) || 0).toFixed(0)}%\n` +
      `XIRR: ${
        d.xirr && d.xirr.displayState === 'OK' && d.xirr.displayValue != null
          ? (Number(d.xirr.displayValue) || 0).toFixed(2) + '%'
          : 'n/a'
      }`
    await botInstance!.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' })
  })

  botInstance.onText(/\/plan/, async (msg) => {
    const plan = await getPlanForMonth(currentMonthYear())
    if (!plan) {
      await botInstance!.sendMessage(msg.chat.id, 'No plan for this month yet.')
      return
    }
    const all = await readPlanAllocationsOrEmpty(plan)
    let text = `*Plan for ${plan.monthYear}*\n\n`
    if (all.length === 0) {
      text += 'No rows.'
    } else {
      all.forEach((raw, i) => {
        const row = ensureRowType(raw)
        const status =
          (row.executionStatus || 'PENDING').toUpperCase() === 'DONE'
            ? '✓'
            : (row.executionStatus || 'PENDING').toUpperCase() === 'SKIPPED'
              ? '✗'
              : '○'
        const label =
          row.type === 'SELL'
            ? `SELL ${(row as { source?: string }).source || '—'}`
            : row.type === 'HOLD'
              ? `HOLD ${(row as { isin?: string }).isin || '—'}`
              : (row as { destination?: string }).destination || '—'
        const amt =
          row.type === 'HOLD'
            ? formatCzk(Number((row as { currentValueCzk?: number }).currentValueCzk) || 0)
            : formatCzk(Number(row.amountCzk) || 0)
        text += `${status} ${i + 1}. ${label.replace(/\*/g, '')}\n`
        text += `   ${amt} Kč — ${String(row.reason || '—')}\n\n`
      })
    }
    text += `Use /done <n> to mark a row done (1-based).`
    await botInstance!.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' })
  })

  botInstance.onText(/\/done (\d+)/, async (msg, match) => {
    const n = match && match[1] ? parseInt(match[1], 10) - 1 : -1
    if (!isFinite(n) || n < 0) {
      await botInstance!.sendMessage(msg.chat.id, 'Invalid row number')
      return
    }
    const plan = await getPlanForMonth(currentMonthYear())
    if (!plan) {
      await botInstance!.sendMessage(msg.chat.id, 'No plan for this month.')
      return
    }
    const parsed = await readPlanAllocationsOrEmpty(plan)
    if (n >= parsed.length) {
      await botInstance!.sendMessage(msg.chat.id, 'Invalid row number')
      return
    }
    const row = ensureRowType(parsed[n])
    try {
      await markPlanRowDone(plan.id, n, { source: 'TELEGRAM' })
      const label =
        row.type === 'SELL' ? (row as { source?: string }).source || 'row' : (row as { destination?: string }).destination || 'row'
      await botInstance!.sendMessage(msg.chat.id, `✓ Marked row ${n + 1} as executed: ${String(label).replace(/</g, '')}`)
    } catch (e) {
      await botInstance!.sendMessage(
        msg.chat.id,
        `Failed: ${e instanceof Error ? e.message : 'error'}`
      )
    }
  })

  botInstance.onText(/\/alert/, async (msg) => {
    const prisma = await getPrisma()
    const logs = await prisma.alertLog
      .findMany({ orderBy: { firedAt: 'desc' }, take: 5 })
      .catch(() => [])
    if (logs.length === 0) {
      await botInstance!.sendMessage(msg.chat.id, 'No active alerts in log. All clear ✓')
      return
    }
    let text = `*Recent alerts*\n\n`
    ;(logs as { urgency?: string; title?: string; message?: string }[]).forEach((a) => {
      const t = (a.title || 'Alert').replace(/\*/g, '')
      const d = (a.message || '').replace(/\*/g, '')
      text += `${a.urgency || 'INFO'}: ${t}\n${d}\n\n`
    })
    await botInstance!.sendMessage(msg.chat.id, text, { parse_mode: 'Markdown' })
  })

  botInstance.onText(/\/net/, async (msg) => {
    const s = await getPortfolioSummary()
    if (!s.success || !s.data) {
      await botInstance!.sendMessage(msg.chat.id, 'Portfolio not available right now.')
      return
    }
    const d = s.data
    const nw = d.netWorth?.totalCzk ?? 0
    const mom = d.momChange || { czk: 0, pct: 0 }
    await botInstance!.sendMessage(
      msg.chat.id,
      `Net worth: ${formatCzk(nw)} Kč\nMoM: ${(mom.czk ?? 0) >= 0 ? '+' : ''}${formatCzk(mom.czk ?? 0)} Kč (${mom.pct == null ? 'n/a' : `${Number(mom.pct).toFixed(2)}%`})`
    )
  })

  botInstance.onText(/\/goals/, async (msg) => {
    const prisma = await getPrisma()
    const goals = await prisma.lifeGoal.findMany({ where: { status: 'ACTIVE' }, orderBy: { priority: 'asc' } }).catch(() => [])
    if (!goals.length) {
      await botInstance!.sendMessage(msg.chat.id, 'No active goals.')
      return
    }
    let t = '*Goals*\n\n'
    for (const g of goals) {
      const tgt = Number(g.targetAmountCzk) || 0
      const cur = Number(g.currentAmountCzk) || 0
      const pct = tgt > 0 ? ((cur / tgt) * 100).toFixed(1) : '0'
      t += `• ${String(g.name).replace(/\*/g, '')}: ${pct}% funded (${formatCzk(cur)} / ${formatCzk(tgt)} Kč)\n`
    }
    await botInstance!.sendMessage(msg.chat.id, t, { parse_mode: 'Markdown' })
  })

  botInstance.onText(/\/insight/, async (msg) => {
    try {
      const { getSmartInsights } = await import('../../intelligence/insights/smartInsights')
      const pack = await getSmartInsights(false)
      const top = pack.allInsights.filter((i) => !i.dismissed).slice(0, 3)
      if (!top.length) {
        await botInstance!.sendMessage(msg.chat.id, 'No insights right now. Try /summary.')
        return
      }
      let t = "*Today's top insights*\n\n"
      top.forEach((i, idx) => {
        t += `${idx + 1}. [${i.enginePriority || i.urgency}] ${String(i.headline).replace(/\*/g, '')}\n${String(i.detail).slice(0, 200).replace(/\*/g, '')}\n\n`
      })
      await botInstance!.sendMessage(msg.chat.id, t, { parse_mode: 'Markdown' })
    } catch (e) {
      await botInstance!.sendMessage(msg.chat.id, `Insights failed: ${e instanceof Error ? e.message : 'error'}`)
    }
  })

  botInstance.onText(/^\/price(?:@\S+)?\s+(\S+)/i, async (msg, match) => {
    const raw = match && match[1] ? match[1].trim().toUpperCase() : ''
    if (!raw) {
      await botInstance!.sendMessage(msg.chat.id, 'Usage: /price <ISIN>')
      return
    }
    const prisma = await getPrisma()
    const inst = await prisma.instrumentLibrary.findUnique({ where: { isin: raw } })
    if (!inst) {
      await botInstance!.sendMessage(msg.chat.id, `Unknown ISIN ${raw} in library.`)
      return
    }
    const holdings = await prisma.holding.findMany({ where: { status: 'ACTIVE' } })
    const lib = await prisma.instrumentLibrary.findMany().catch(() => [])
    const { resolveFundWithConviction } = await import('../../intelligence/funds/fundConviction')
    const { getFundIntelligenceCard } = await import('../../intelligence/funds/fundIntelligence')
    const pick = await resolveFundWithConviction(raw, lib, holdings, getFundIntelligenceCard, {
      jobTransitionActive: false
    }).catch(() => null)
    const conv = pick != null && typeof pick.conviction.conviction === 'number' ? pick.conviction.conviction : 'n/a'
    const lp = inst.lastPrice != null ? Number(inst.lastPrice) : null
    const line = `${inst.name}\nISIN ${raw}\nLast price: ${lp != null && lp > 0 ? lp.toFixed(4) : 'n/a'} (${String(inst.lastPriceSource || '')})\nConviction: ${conv}`
    await botInstance!.sendMessage(msg.chat.id, line)
  })

  botInstance.onText(/^\/ask(?:@\S+)? (.+)/i, async (msg, match) => {
    const q = (match && match[1] ? match[1] : '').trim()
    if (!q) {
      await botInstance!.sendMessage(msg.chat.id, 'Usage: /ask <question>')
      return
    }
    await botInstance!.sendMessage(msg.chat.id, 'Thinking…')
    const s = await getPortfolioSummary()
    const mem = await askPie(q, s.success && s.data ? s.data : {}, {
      anthropicKey: envAnthropicApiKey(),
      openaiKey: envOpenaiApiKey()
    })
    const ans = (mem as { aiResponse?: string }).aiResponse || '—'
    await botInstance!.sendMessage(msg.chat.id, ans)
  })

  botInstance.onText(/\/ai (.+)/, async (msg, match) => {
    const q = (match && match[1] ? match[1] : '').trim()
    if (!q) {
      await botInstance!.sendMessage(msg.chat.id, 'Usage: /ai <question>')
      return
    }
    await botInstance!.sendMessage(msg.chat.id, '🤔 Thinking…')
    const s = await getPortfolioSummary()
    const mem = await askPie(q, s.success && s.data ? s.data : {}, {
      anthropicKey: envAnthropicApiKey(),
      openaiKey: envOpenaiApiKey()
    })
    const ans = (mem as { aiResponse?: string }).aiResponse || '—'
    await botInstance!.sendMessage(msg.chat.id, ans)
  })

  // eslint-disable-next-line no-console
  console.log('[Telegram] Bot started, listening for commands')
}

/**
 * /this-month — V5 rebuild.
 *
 * Reads /api/this-month, splits the plan into BUY / SELL / RESERVE / HOLD
 * groups, and renders each group as a section card containing one .plan-row
 * per allocation. PENDING rows expose Done/Skip; non-pending rows show a
 * status badge instead. Generate / Delete plan reuse the existing endpoints.
 *
 * Decimals from Prisma serialise as strings — every value that hits Math or
 * .toFixed must pass through Number() first (the bug that bricked the page in
 * Sprint 2). Helpers fmt0/fmt1 do this implicitly.
 */
;(function () {
  'use strict'

  const fmt0 = (n) =>
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(
      Math.round(Number(n) || 0)
    )
  const fmt1 = (n) => (Number(n) || 0).toFixed(1)

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function toAscii(s) {
    const U = window.PieIntelligenceUi
    if (U && U.sanitize) return U.sanitize(s)
    return String(s ?? '').replace(/[^\x00-\x7F]/g, '')
  }

  function esc(s) {
    return escapeHtml(toAscii(s))
  }

  /** Decode HTML entities and normalize text for display (fixes S&amp;P → S&P). */
  function decodeHtmlEntities(s) {
    const el = document.createElement('textarea')
    el.innerHTML = String(s ?? '')
    return el.value
  }

  function plainText(s) {
    let t = toAscii(String(s ?? ''))
    for (let i = 0; i < 3; i++) {
      const d = decodeHtmlEntities(t)
      t = d
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
      if (d === t && !t.includes('&amp;')) break
    }
    return t.replace(/\u2019/g, "'")
  }

  function escPlain(s) {
    return escapeHtml(plainText(s))
  }

  const GEORGE_TICKERS = {
    IE00B3XXRP09: 'VUSA',
    IE00B4X0QJ59: 'IMEU',
    IE00BK5BQT80: 'VWRA',
    IE00B3RBWM25: 'VEVE',
    IE00B4L5Y983: 'IWDA'
  }

  const GEORGE_SEARCH_TERMS = {
    IE00B3XXRP09: 'VUSA or Vanguard S&P 500',
    IE00B4X0QJ59: 'IEEA or iShares MSCI Europe',
    IE00B3RBWM25: 'VEVE or Vanguard FTSE Developed',
    IE00BK5BQT80: 'VWRA or Vanguard All-World',
    IE00B4L5Y983: 'SWDA or iShares MSCI World'
  }

  function georgeSearchTerm(isin, fundName) {
    const key = String(isin || '').toUpperCase()
    if (GEORGE_SEARCH_TERMS[key]) return GEORGE_SEARCH_TERMS[key]
    const name = plainText(fundName || '')
    if (name) {
      const first = name.split(/\s+/)[0] || name
      return `"${first}" or "${name.slice(0, 24)}"`
    }
    return 'fund name or ISIN'
  }

  function fundNameForRow(row) {
    const isin = row.isin ? plainText(String(row.isin)) : ''
    if (row.type === 'SELL') {
      if (row.source) return plainText(row.source)
      if (row.name) return plainText(row.name)
      if (isin && holdingNamesByIsin[isin]) return plainText(holdingNamesByIsin[isin])
      return isin || 'Holding'
    }
    if (row.fundName) return plainText(row.fundName)
    if (isin && holdingNamesByIsin[isin]) return plainText(holdingNamesByIsin[isin])
    const dest = row.destination || row.name || ''
    if (dest && !/^IE00|^CZ/i.test(dest)) return plainText(dest)
    if (isin && libraryByIsin[isin]?.name) return plainText(libraryByIsin[isin].name)
    return dest ? plainText(dest) : isin || 'Fund'
  }

  function isEmergencyCompletedRow(row) {
    const dest = plainText(row.destination || row.source || '')
    if (!/emergency/i.test(dest)) return false
    if (row.type === 'RESERVE') return true
    return shouldSkipSalaryRow(row)
  }

  function convictionDisplay(row) {
    const isin = row.isin ? String(row.isin).toUpperCase() : ''
    const inst = isin ? libraryByIsin[isin] : null
    const score = Number(row.convictionScore ?? row.confidenceScore ?? inst?.score)
    if (!Number.isFinite(score)) return ''
    let icon = '🔴'
    let label = 'PIE LOW CONVICTION'
    let cls = 'low'
    if (score >= 90) {
      icon = '🟢'
      label = 'HIGH CONVICTION'
      cls = 'high'
    } else if (score >= 70) {
      icon = '🟡'
      label = 'MEDIUM CONVICTION'
      cls = 'medium'
    } else if (score === 60) {
      icon = '🟡'
      label = 'MINIMUM (EUR exception)'
      cls = 'medium'
    } else {
      icon = '🔴'
      label = 'LOW CONVICTION'
      cls = 'low'
    }
    const sharpeVal = row.sharpeRatio ?? inst?.sharpeRatio
    const sharpe = sharpeVal != null ? `Sharpe ${fmt1(sharpeVal)}` : ''
    const dd = row.maxDrawdownPct != null ? `Max drawdown ${fmt1(row.maxDrawdownPct)}%` : ''
    const ter = inst?.terPct != null ? `TER ${fmt1(inst.terPct)}%` : ''
    const metrics = [sharpe, dd, ter].filter(Boolean).join(' · ')
    return (
      `<div class="tm-conviction tm-conviction--${cls}">` +
      `<span class="tm-conviction-badge">${icon} ${label}</span>` +
      (metrics ? `<span class="tm-conviction-metrics">${escPlain(metrics)}</span>` : '') +
      '</div>'
    )
  }

  function georgePriceFreshnessHtml(inst) {
    if (!inst?.lastPriceDate) {
      return '<p class="tm-george-price tm-george-price--stale">No price date — verify in George before ordering.</p>'
    }
    const d = new Date(inst.lastPriceDate)
    const ageDays = Math.floor((Date.now() - d.getTime()) / 86400000)
    const dateStr = d.toISOString().slice(0, 10)
    const priceEur = Number(inst.lastPriceEur ?? inst.lastPrice ?? 0)
    const priceStr = priceEur ? `€${priceEur.toFixed(2)}` : '—'
    if (ageDays > 7) {
      return `<p class="tm-george-price tm-george-price--critical">Stale price. Units estimate unreliable. Check live price in George before ordering. (${priceStr}, ${ageDays} days ago)</p>`
    }
    if (ageDays > 3) {
      return `<p class="tm-george-price tm-george-price--warn">Price: ${priceStr} (${dateStr} — ${ageDays} days ago — verify in George)</p>`
    }
    const ageLabel = ageDays <= 0 ? 'today' : ageDays === 1 ? '1 day ago' : `${ageDays} days ago`
    return `<p class="tm-george-price tm-george-price--ok">Price: ${priceStr} (as of ${dateStr} — ${ageLabel})</p>`
  }

  function georgeGuideHtml(row, amountCzk) {
    const isin = row.isin ? String(row.isin).toUpperCase() : ''
    if (!isin) return ''
    const inst = libraryByIsin[isin]
    const fundName = fundNameForRow(row)
    const ticker = GEORGE_TICKERS[isin] || plainText(georgeSearchTerm(isin, fundName).split(' or ')[0] || '')
    const priceEur = Number(inst?.lastPriceEur ?? inst?.lastPrice ?? 0) || null
    if (!priceEur) {
      return (
        `<details class="tm-george-guide"><summary>Show George instructions</summary>` +
        `<div class="tm-george-guide-body">` +
        `<p><strong>Search:</strong> ${escPlain(ticker)} or ${escPlain(isin)}</p>` +
        `<p><strong>Order:</strong> Limit order in George investicnicentrum.cz</p>` +
        `<p class="tm-george-guide-note">Price data unavailable — check current NAV in George before placing order.</p>` +
        `</div></details>`
      )
    }
    const fx = eurCzkRate > 0 ? eurCzkRate : 24.7
    const amt = Number(amountCzk) || 0
    const units = Math.max(1, Math.floor(amt / (priceEur * fx)))
    const limitEur = (priceEur * 1.02).toFixed(2)
    const approxCost = Math.round(units * priceEur * fx)
    const freshness = georgePriceFreshnessHtml(inst)
    return (
      `<details class="tm-george-guide"><summary>Show George instructions</summary>` +
      `<div class="tm-george-guide-body">` +
      `<p><strong>Search:</strong> ${escPlain(ticker)} or ${escPlain(isin)}</p>` +
      freshness +
      `<p><strong>Order:</strong> Limit · Units: ${units} · Max price: €${limitEur}</p>` +
      `<p><strong>Approx cost:</strong> ${fmt0(approxCost)} Kč</p>` +
      `</div></details>`
    )
  }

  function renderSystemHealthBanner(systemHealth) {
    const el = document.getElementById('system-health-banner')
    if (!el || !systemHealth || systemHealth.priceRefreshStatus === 'HEALTHY') {
      if (el) el.hidden = true
      return
    }
    el.hidden = false
    const cls =
      systemHealth.priceRefreshStatus === 'CRITICAL'
        ? 'tm-system-health-banner--critical'
        : 'tm-system-health-banner--warn'
    el.className = `tm-system-health-banner ${cls}`
    el.textContent = plainText(systemHealth.message || '')
  }

  function renderDcaProgress(dcaStatus, deploymentPlan) {
    if (!dcaStatus?.timeline?.length) return ''
    const pct =
      dcaStatus.totalPlanned > 0
        ? Math.round((dcaStatus.totalExecuted / dcaStatus.totalPlanned) * 100)
        : 0
    const rows = dcaStatus.timeline
      .map((m) => {
        const icon =
          m.icon === 'done' ? 'done' : m.icon === 'skipped' ? 'skip' : m.icon === 'pending' ? 'pending' : 'upcoming'
        const label =
          icon === 'done'
            ? `${fmt0(m.executedCzk || m.plannedCzk)} Kč EXECUTED`
            : icon === 'pending'
              ? `${fmt0(m.plannedCzk)} Kč PENDING`
              : `~${fmt0(m.plannedCzk)} Kč upcoming`
        return `<div class="tm-dca-row tm-dca-row--${icon}">Month ${m.monthIndex} (${escPlain(m.monthLabel)}): ${label}</div>`
      })
      .join('')
    const current = dcaStatus.currentMonth
    const markBtn =
      current && current.status === 'PENDING'
        ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-mark-dca-done" data-month="${esc(current.monthYear)}" data-amount="${current.plannedCzk}">Mark month ${current.monthIndex} as done</button>` +
          `<button type="button" class="btn btn-ghost btn-sm" id="btn-mark-dca-skip" data-month="${esc(current.monthYear)}">I skipped it</button>`
        : ''
    const reminder = dcaStatus.reminder
      ? `<p class="tm-dca-reminder">${escPlain(dcaStatus.reminder)}</p>`
      : ''
    return (
      `<section class="tm-dca-progress" aria-label="Savings deployment progress">` +
      `<h3 class="tm-dca-progress-title">Savings deployment progress</h3>` +
      rows +
      `<p class="tm-dca-totals">Total planned: ${fmt0(dcaStatus.totalPlanned)} Kč · Executed: ${fmt0(dcaStatus.totalExecuted)} Kč (${pct}%) · Remaining: ${fmt0(dcaStatus.remainingCzk)} Kč</p>` +
      reminder +
      `<div class="tm-dca-actions">${markBtn}</div>` +
      `</section>`
    )
  }

  function renderIndiaSection(indiaContext) {
    if (!indiaContext) return ''
    const nreInr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(
      Math.round(Number(indiaContext.nreBalanceInr || indiaContext.balanceInr) || 0)
    )
    const nroInr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(
      Math.round(Number(indiaContext.nroBalanceInr) || 0)
    )
    const nro = indiaContext.nroOptimization
    let nroBlock = ''
    if (nro && Number(indiaContext.nroBalanceInr) > 0) {
      const opt1 = nro.options?.[1]
      const opt2 = nro.options?.[0]
      nroBlock =
        `<div class="tm-india-nro">` +
        `<p><strong>NRO ${nroInr} INR</strong> ~${nro.currentRatePct}% idle</p>` +
        `<p>${escPlain(nro.urgencyNote)}</p>` +
        (opt1
          ? `<p><strong>OPTION 1 (quick win):</strong> ${escPlain(opt1.name)} at ${opt1.expectedReturnPct}% — ${escPlain(opt1.rationale)}</p>`
          : '') +
        (opt2
          ? `<p><strong>OPTION 2 (long term):</strong> ${opt2.suggestedSipInr?.toLocaleString('en-IN') || '10,000'} INR/month ${escPlain(opt2.name)} — ${escPlain(opt2.rationale)}</p>`
          : '') +
        (nro.options?.[2]
          ? `<p><strong>OPTION 3 (needs CA):</strong> ${escPlain(nro.options[2].name)} — ${escPlain(nro.options[2].rationale)}</p>`
          : '') +
        `</div>`
    }
    return (
      `<section class="tm-india-full" aria-label="India money">` +
      `<h3 class="tm-india-full-title">India — your money</h3>` +
      `<p><strong>NRE ${nreInr} INR</strong> — 7% FD. ${escPlain(indiaContext.pieRecommendation || '')}</p>` +
      nroBlock +
      `</section>`
    )
  }

  function attachDcaHandlers() {
    document.getElementById('btn-mark-dca-done')?.addEventListener('click', async (btn) => {
      const el = btn.currentTarget || btn.target
      const monthYear = el.getAttribute('data-month')
      const amount = Number(el.getAttribute('data-amount')) || 0
      if (!monthYear) return
      el.disabled = true
      try {
        const res = await fetch('/api/deployment/dca/mark-executed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ monthYear, executedCzk: amount })
        })
        if (res.ok) await load()
        else el.disabled = false
      } catch {
        el.disabled = false
      }
    })
    document.getElementById('btn-mark-dca-skip')?.addEventListener('click', async (btn) => {
      const el = btn.currentTarget || btn.target
      const monthYear = el.getAttribute('data-month')
      if (!monthYear) return
      el.disabled = true
      try {
        const res = await fetch('/api/deployment/dca/mark-executed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ monthYear, action: 'SKIPPED', notes: 'User skipped' })
        })
        if (res.ok) await load()
        else el.disabled = false
      } catch {
        el.disabled = false
      }
    })
  }

  function renderIdleMoneyBanner(monthlyContext, deployTotalKc) {
    const el = document.getElementById('monthly-wealth-stats')
    if (!el || !monthlyContext) return
    const idlePct = Number(monthlyContext.idlePct) || 0
    const total = Number(monthlyContext.totalWealth) || 0
    const workingPct = Number(monthlyContext.workingPct) || 0
    const idleCzk = Math.round(total * (idlePct / 100))
    const oppCost = Math.round(idleCzk * 0.09)
    const deploy = Number(deployTotalKc) || 0
    el.className = 'tm-idle-banner' + (idlePct >= 90 ? ' tm-idle-banner--critical' : '')
    el.innerHTML =
      `<strong>${idlePct.toFixed(1)}% of your wealth is sitting idle</strong>` +
      `<span>That's ${fmt0(idleCzk)} Kč earning almost nothing (${workingPct.toFixed(1)}% invested).</span>` +
      `<span>Opportunity cost: ~${fmt0(oppCost)} Kč/year in lost gains vs ~9% equity.</span>` +
      (deploy > 0
        ? `<span>This month's plan deploys ${fmt0(deploy)} Kč — good start.</span>`
        : `<span>Generate a plan to start deploying idle cash.</span>`)
  }

  function shouldSkipSalaryRow(row) {
    const dest = plainText(row.destination || '')
    if (!/emergency/i.test(dest)) return false
    const reason = plainText(row.reason || '')
    if (/target already met|already met|fully funded|no new allocation/i.test(reason)) return true
    const goal = goalForRow(row)
    if (goal?.status === 'COMPLETED') return true
    const cur = Number(goal?.currentAmountCzk)
    const tgt = Number(goal?.targetAmountCzk)
    if (Number.isFinite(cur) && Number.isFinite(tgt) && tgt > 0 && cur >= tgt) return true
    return false
  }

  const POOL_ICONS = {
    SAVINGS: '💤',
    INDIA: '🇮🇳',
    SALARY: '💼',
    INVESTED: '📈'
  }

  function renderMonthlyPools(monthlyContext) {
    const card = document.getElementById('monthly-pools-card')
    const grid = document.getElementById('monthly-pools-grid')
    const stats = document.getElementById('monthly-wealth-stats')
    if (!card || !grid || !monthlyContext?.pools?.length) {
      if (card) card.hidden = true
      return
    }
    card.hidden = false
    const titleEl = document.getElementById('monthly-pools-title')
    const subEl = document.getElementById('monthly-pools-subtitle')
    if (titleEl) titleEl.textContent = toAscii(`Your money — ${monthlyContext.monthYear || ''}`)
    if (subEl) subEl.textContent = plainText('Four pools — one monthly command')
    grid.innerHTML = monthlyContext.pools
      .map(
        (p) => `
      <div class="wealth-money-card" data-pool-id="${esc(p.id)}">
        <span class="wealth-money-card__icon" aria-hidden="true">${POOL_ICONS[p.id] || ''}</span>
        <div class="wealth-money-card__label">${escPlain(p.label)}</div>
        <div class="wealth-money-card__amount">${fmt0(p.amountCzk)} Kč</div>
        <div class="wealth-money-card__meta">${escPlain(p.meta)}</div>
      </div>`
      )
      .join('')
    if (stats) {
      renderIdleMoneyBanner(monthlyContext, 0)
    }
  }

  function renderInactionCost(analysis) {
    const card = document.getElementById('inaction-cost-card')
    if (!card || !analysis?.idleCzk) {
      if (card) card.hidden = true
      return
    }
    card.hidden = false
    const fmt = (n) => new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 }).format(Math.round(n))
    const idlePct = Number(analysis.idleRatePctAnnual)
    const mktPct = Number(analysis.marketRatePctAnnual)
    const idleLabel = Number.isFinite(idlePct) ? idlePct : 3
    const mktLabel = Number.isFinite(mktPct) ? mktPct : 10
    const rows = (analysis.doNothing || []).map((d, i) => {
      const pie = analysis.withPie[i]
      return `<tr><td>${d.years} year${d.years > 1 ? 's' : ''}:</td><td class="tm-inaction-col-nothing">${fmt(d.value)} Kč</td><td class="tm-inaction-col-pie">${fmt(pie?.value || 0)} Kč</td></tr>`
    }).join('')
    const salaryLine = analysis.salaryYearsLost
      ? ` — ${analysis.salaryYearsLost} years of your salary`
      : ''
    card.innerHTML =
      `<h2 class="tm-inaction-title">Cost of waiting — What if you do nothing?</h2>` +
      `<p class="tm-inaction-idle">Your idle money: <strong>${fmt(analysis.idleCzk)} Kč</strong></p>` +
      `<table class="tm-inaction-table"><thead><tr><th></th><th class="tm-inaction-col-nothing">Do nothing (${idleLabel}%)</th><th class="tm-inaction-col-pie">PIE deploys (${mktLabel}%)</th></tr></thead><tbody>${rows}</tbody></table>` +
      `<div class="tm-inaction-cost"><strong>Cost of inaction over 10 years: ${fmt(analysis.costAt10Years)} Kč</strong>${escPlain(salaryLine)}</div>` +
      `<p class="tm-inaction-delay">Every month you delay: ~${fmt(analysis.costPerMonth)} Kč lost</p>` +
      `<p class="tm-inaction-delay">Every day you delay: ~${fmt(analysis.costPerDay)} Kč lost</p>` +
      `<p class="tm-inaction-disclaimer">Illustrative rates from Settings (Plan assumptions). Not a forecast of fund returns.</p>`
  }

  function renderPensionContext(pension) {
    const card = document.getElementById('pension-context-card')
    if (!card || !pension?.balanceCzk) {
      if (card) card.hidden = true
      return
    }
    card.hidden = false
    const locked = pension.lockedUntil
      ? new Date(pension.lockedUntil).toLocaleDateString('cs-CZ', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric'
        })
      : '—'
    const bonus = pension.stateBonus || {}
    const incomplete = pension.message || pension.projectedAtRetirement == null
    const projLine = incomplete
      ? `<p class="tm-pension-incomplete">${escPlain(String(pension.message || pension.recommendation || ''))}</p>`
      : `<p>Projected at retirement: ~${fmt0(pension.projectedAtRetirement)} Kč</p>`
    card.innerHTML =
      `<p><strong>Pension: ${fmt0(pension.balanceCzk)} Kč` +
      (pension.lockedUntil ? ` locked until ${escPlain(locked)}` : '') +
      `</strong></p>` +
      projLine +
      (incomplete
        ? ''
        : `<p>Czech state bonus: up to ${fmt0(bonus.maxBonusCzk || 3400)} Kč/year (${escPlain(bonus.rule || '20% of contribution')})</p>`) +
      (bonus.disclaimer ? `<p class="tm-pension-disclaimer">${escPlain(bonus.disclaimer)}</p>` : '')
  }

  function renderExecutionProgress(summary, monthLabel) {
    if (!summary) return ''
    const pct = summary.completionPct || 0
    return (
      `<div class="tm-exec-progress" aria-label="Execution progress">` +
      `<strong>${escPlain(monthLabel)}: ${summary.completedRows} of ${summary.totalRows} actions done (${fmt0(summary.totalExecutedCzk)} Kč executed)</strong>` +
      `<div class="tm-exec-progress-bar"><div class="tm-exec-progress-fill" style="width:${pct}%"></div></div>` +
      `</div>`
    )
  }

  function renderGoalRealitySection(realityChecks) {
    if (!Array.isArray(realityChecks) || realityChecks.length === 0) return ''
    const bad = realityChecks.filter((r) => r.severity === 'IMPOSSIBLE' || r.severity === 'STRETCH')
    if (bad.length === 0) return ''
    const lines = bad.map((r) => {
      const rec = r.recommendedDate
        ? new Date(r.recommendedDate).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
        : '—'
      const cls =
        r.severity === 'IMPOSSIBLE' ? 'tm-reality-banner--impossible' : 'tm-reality-banner--stretch'
      const icon = r.severity === 'IMPOSSIBLE' ? 'Not achievable' : 'Tight'
      const target = r.targetDate
        ? new Date(r.targetDate).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
        : 'target date'
      return (
        `<div class="tm-reality-banner ${cls}">` +
        `<p><strong>Goal reality: ${escPlain(r.goalName)}</strong> — ${escPlain(icon)} by ${escPlain(target)} at current pace. Realistic: ${escPlain(rec)}.</p>` +
        `<p>${escPlain(r.message)}</p>` +
        `<button type="button" class="btn btn-ghost btn-sm tm-reality-update-btn" data-goal-id="${esc(r.goalId)}" data-target-date="${esc(r.recommendedDate || '')}">Update target date</button>` +
        `</div>`
      )
    }).join('')
    return `<section class="tm-action-group" aria-label="Goal reality">${lines}</section>`
  }

  function attachRealityHandlers() {
    document.querySelectorAll('.tm-reality-update-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const goalId = btn.getAttribute('data-goal-id')
        const targetDate = btn.getAttribute('data-target-date')
        if (!goalId || !targetDate) return
        try {
          btn.disabled = true
          const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetDate: targetDate.slice(0, 10) })
          })
          if (res.ok) await load()
          else btn.disabled = false
        } catch {
          btn.disabled = false
        }
      })
    })
  }

  function europeExplainHtml() {
    return (
      `<div class="tm-europe-explain">` +
      `<p class="tm-europe-explain-title">Why MSCI Europe and not more S&P 500?</p>` +
      `<p>MSCI Europe is chosen for ONE specific reason: EUR currency exposure before your job move to Netherlands/Germany.</p>` +
      `<p>This is NOT a performance pick. S&P 500 is the better long-term investment (conviction 100).</p>` +
      `<p>This allocation gives you EUR-denominated assets so when your salary becomes EUR, you are not 100% exposed to CZK/EUR exchange risk.</p>` +
      `<p>Conviction 60/100 = minimum threshold. As soon as EUR bonds recover (Sharpe > 0), PIE will switch to a EUR bond fund instead.</p>` +
      `<p>If you are not planning a job move: skip this row.</p>` +
      `</div>`
    )
  }

  function renderDeploymentUnavailable(note) {
    const el = document.getElementById('deployment-unavailable-note')
    if (!el) return
    if (!note) {
      el.hidden = true
      el.textContent = ''
      return
    }
    el.hidden = false
    el.textContent = toAscii(note)
  }

  function renderDcaDeployment(deployPlan, deployCtx) {
    const card = document.getElementById('dca-deployment-card')
    const body = document.getElementById('dca-deployment-body')
    const title = document.getElementById('dca-deployment-title')
    const sub = document.getElementById('dca-deployment-subtitle')
    if (!card || !body) return
    if (!deployPlan?.allocations?.length) {
      card.hidden = false
      if (title) title.textContent = toAscii('From your savings surplus')
      if (sub) sub.textContent = toAscii('No DCA slice this month')
      body.innerHTML =
        '<p class="card-subtitle" style="margin-bottom: var(--space-3)">Surplus savings can be deployed in stages.</p>' +
        '<a href="/deployment" class="btn btn-primary btn-sm">Deploy your savings</a>'
      return
    }
    card.hidden = false
    const m = deployPlan.monthIndex || 1
    const t = deployPlan.totalMonths || 1
    if (title) {
      title.textContent = toAscii(
        `From your savings surplus (DCA month ${m} of ${t})`
      )
    }
    if (sub) {
      sub.textContent = toAscii(
        `This month deploy: ${fmt0(deployPlan.thisMonthDeployCzk)} Kč` +
          (deployPlan.remainingAfterMonthCzk > 0
            ? ` · Remaining after month ${m}: ${fmt0(deployPlan.remainingAfterMonthCzk)} Kč in savings`
            : '')
      )
    }
    const rows = deployPlan.allocations
      .filter((a) => Number(a.amountCzk) > 0)
      .map(
        (a) => `
        <div class="plan-row plan-row--buy" style="border-bottom: 1px solid var(--color-border-subtle); padding: var(--space-3) 0;">
          <div class="plan-row-command"><strong>BUY</strong> ${fmt0(a.amountCzk)} Kč → ${esc(a.fundName || a.isin)}</div>
          <div class="plan-row-meta">${esc(a.isin || '')} · ${esc(a.platformNote || 'via George')}</div>
          ${a.rationale ? `<p class="plan-row-reason">${esc(firstSentence(a.rationale, 160))}</p>` : ''}
        </div>`
      )
      .join('')
    const sleeping = deployCtx?.totalSleepingCzk
    body.innerHTML =
      (sleeping != null
        ? `<p class="hero-meta" style="margin-bottom: var(--space-3)">Sleeping savings: ${fmt0(sleeping)} Kč · Buffer: ${fmt0(deployCtx?.suggestedBufferCzk || 0)} Kč</p>`
        : '') + rows
  }

  function renderIndiaMonthly(india) {
    const card = document.getElementById('india-monthly-card')
    const body = document.getElementById('india-monthly-body')
    const sub = document.getElementById('india-monthly-subtitle')
    if (!card || !body || !india) {
      if (card) card.hidden = true
      return
    }
    if (!india.balanceCzk && !india.balanceInr) {
      card.hidden = true
      return
    }
    card.hidden = false
    const inrFmt = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(
      Math.round(Number(india.balanceInr) || 0)
    )
    if (sub) {
      sub.textContent = toAscii(`${inrFmt} INR (~${fmt0(india.balanceCzk)} Kč)`)
    }
    body.innerHTML = `<p>${esc(india.pieRecommendation || india.recommendation || '')}</p>`
  }

  function renderCombinedImpact(impact) {
    const card = document.getElementById('combined-impact-card')
    const body = document.getElementById('combined-impact-body')
    if (!card || !body || !impact) {
      if (card) card.hidden = true
      return
    }
    card.hidden = false
    const goals = (impact.goalProgressAfter || [])
      .filter((g) => Math.abs(Number(g.deltaPp) || 0) >= 0.1)
      .slice(0, 8)
      .map(
        (g) =>
          `<li>${esc(g.goalName)}: ${fmt1(g.beforePct)}% → ${fmt1(g.afterPct)}% (${g.deltaPp >= 0 ? '+' : ''}${fmt1(g.deltaPp)}pp)</li>`
      )
      .join('')
    const dcaLine =
      impact.trueEquityAfterDca3Mo != null
        ? `<p class="hero-meta">After ${3} months DCA (full deploy): equity ~${fmt1(impact.trueEquityAfterDca3Mo)}%</p>`
        : ''
    body.innerHTML =
      '<div class="hero-stats" style="grid-template-columns: repeat(2, 1fr); margin-bottom: var(--space-4)">' +
      `<div class="hero-stat"><div class="hero-stat-label">True equity (before)</div><div class="hero-stat-value">${fmt1(impact.trueEquityBefore)}%</div></div>` +
      `<div class="hero-stat"><div class="hero-stat-label">After this month</div><div class="hero-stat-value">${fmt1(impact.trueEquityAfter)}%</div></div>` +
      `<div class="hero-stat"><div class="hero-stat-label">EUR exposure (before)</div><div class="hero-stat-value">${fmt1(impact.eurExposureBefore)}%</div></div>` +
      `<div class="hero-stat"><div class="hero-stat-label">EUR after</div><div class="hero-stat-value">${fmt1(impact.eurExposureAfter)}%</div></div>` +
      '</div>' +
      dcaLine +
      (goals ? `<ul class="card-subtitle" style="margin:0;padding-left:1.25rem">${goals}</ul>` : '')
  }

  function firstSentence(text, maxLen = 140) {
    const t = toAscii(String(text || '')).trim()
    if (!t) return ''
    const cut = t.split(/(?<=[.!?])\s+/)[0] || t
    const s = (cut || t).trim()
    if (s.length <= maxLen) return s
    return s.slice(0, maxLen - 3).trim() + '...'
  }

  /** Normalize planner / goal allocation reason strings for display. */
  function formatPlanReason(reason) {
    let t = toAscii(String(reason || ''))
    t = t.replace(
      /Fully funded at\s+([\d\s,]+)\s*K[cč]\/mo\s*\(([^)]+)\)/gi,
      'Monthly contribution: $1 Kč via $2'
    )
    return t
  }

  function goalForRow(row) {
    const dest = row.destination || row.goalName
    if (!dest) return null
    return goalsByName[dest] || null
  }

  function isTransferAction(row, goal) {
    if (!row.isin) return true
    const dest = toAscii(row.destination || '').toLowerCase()
    if (
      dest.includes('savings') ||
      dest.includes('emergency') ||
      dest.includes('cash buffer') ||
      dest.includes('spending')
    ) {
      return true
    }
    if (goal && String(goal.strategy || '').toUpperCase() === 'CASH_SAVE') return true
    return false
  }

  function platformHintLine(row, goal) {
    if (isTransferAction(row, goal)) return 'via savings transfer'
    const blob = toAscii(
      `${row.destination || ''} ${row.isin || ''} ${goal?.strategy || ''}`
    ).toLowerCase()
    if (blob.includes('india') || blob.includes('hdfc') || blob.includes('nre') || blob.includes('nro')) {
      return 'via HDFC/India brokerage'
    }
    return 'via George app (investicnicentrum.cz)'
  }

  function actionCommandLine(row, goal) {
    const amt = fmt0(row.amountCzk)
    const dest = toAscii(row.destination || row.name || row.title || 'allocation')
    const isin = row.isin ? toAscii(String(row.isin)) : ''
    const vehicle =
      (isin && holdingNamesByIsin[isin]) ||
      (goal?.recommendedVehicle ? toAscii(goal.recommendedVehicle) : '')

    if (isTransferAction(row, goal)) {
      if (vehicle && vehicle !== dest) {
        return `Transfer ${amt} Kč → ${dest} (${vehicle})`
      }
      return `Transfer ${amt} Kč → ${dest}`
    }

    const fundLabel = (isin && holdingNamesByIsin[isin]) || dest
    if (isin) {
      return `Allocate ${amt} Kč → ${fundLabel} (${isin})`
    }
    return `Transfer ${amt} Kč → ${dest}`
  }

  function whyLineForBuy(row) {
    const rationale = row.aiRationale ? toAscii(String(row.aiRationale)) : ''
    if (rationale && !rationale.toLowerCase().includes('ai analysis unavailable')) {
      return firstSentence(rationale, 120)
    }
    const reason = formatPlanReason(row.reason || '')
    if (reason) return firstSentence(reason, 120)
    return ''
  }

  const SELL_BADGE = {
    TAX_FREE_EXIT: 'positive',
    REBALANCE_DRIFT: 'warning',
    FD_MATURITY: 'info'
  }

  const ICON_BUY =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 13 V3 M3 8 L8 3 L13 8"/></svg>'
  const ICON_SELL =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M8 3 V13 M3 8 L8 13 L13 8"/></svg>'
  const ICON_RESERVE =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="4" y="7" width="8" height="6" rx="1"/><path d="M6 7 V5 A2 2 0 0 1 10 5 V7"/></svg>'
  const ICON_NOTE = '<span class="plan-row-note-icon" aria-hidden="true">ℹ</span>'

  function buyRowBlocked(row) {
    if (!row || row.type !== 'BUY') return false
    const conv = Number(row.convictionScore ?? row.confidenceScore)
    if (Number.isFinite(conv) && conv < 60) return true
    const flags = Array.isArray(row.riskFlags) ? row.riskFlags : []
    if (flags.some((f) => /BLOCKED|NO_QUALIFYING_FUND/i.test(String(f)))) return true
    if (String(row.reason || '').includes('BLOCKED:')) return true
    return false
  }

  function renderXRayBanner(data) {
    const el = document.getElementById('this-month-xray-banner')
    if (!el) return
    const x = data?.totalPortfolioXRay
    if (!x || x.trueEquityPct == null) {
      el.hidden = true
      el.innerHTML = ''
      return
    }
    const eq = Number(x.trueEquityPct) || 0
    const target = Number(data?.allocationTargets?.equityPct) || 65
    const gap = Number(x.equityGap) || Math.round((target - eq) * 10) / 10
    const total = Number(x.totalCzk || data?.netWorth?.totalCzk) || 0
    const cashPct = Number(x.trueCashPct) || Math.max(0, 100 - eq - Number(x.trueBondsPct || 0))
    const deployKc = gap > 0 && total > 0 ? Math.round((gap / 100) * total) : 0
    let tone = 'green'
    let title = 'Portfolio equity exposure'
    let body =
      `True equity: ${fmt1(eq)}% of ${fmt0(total)} Kč net worth. Target ${fmt1(target)}% equity.`
    if (eq < 10) {
      tone = 'red'
      title = 'Critical: almost no equity exposure'
      body =
        `True equity: ${fmt1(eq)}% of ${fmt0(total)} Kč net worth (${fmt1(cashPct)}% cash). ` +
        `Target: ${fmt1(target)}% equity (${fmt1(gap)}% gap` +
        (deployKc > 0 ? ` = ${fmt0(deployKc)} Kč to deploy` : '') +
        ').'
    } else if (eq < 30) {
      tone = 'amber'
      title = 'Low equity exposure across net worth'
      body =
        `True equity: ${fmt1(eq)}% of ${fmt0(total)} Kč net worth. Gap ${fmt1(gap)}%` +
        (deployKc > 0 ? ` (~${fmt0(deployKc)} Kč to deploy)` : '') +
        '.'
    }
    const cta =
      eq < 50
        ? '<a class="overview-xray-banner__cta" href="#action-checklist-slot">See actions below</a>'
        : ''
    el.hidden = false
    el.className = 'overview-xray-banner overview-xray-banner--' + tone
    el.innerHTML =
      '<div class="overview-xray-banner__inner">' +
      '<div class="overview-xray-banner__title">' +
      escapeHtml(plainText(title)) +
      '</div>' +
      '<p class="overview-xray-banner__body">' +
      escapeHtml(plainText(body)) +
      '</p>' +
      cta +
      '</div>'
  }

  let currentPlan = null
  let situationAlertsCache = []

  function trustScoreClass(score, good = 80, mid = 60) {
    const n = Number(score)
    if (!Number.isFinite(n)) return ''
    if (n >= good) return 'trust-score-good'
    if (n >= mid) return 'trust-score-mid'
    return 'trust-score-low'
  }

  function buyConfidenceClass(score) {
    return trustScoreClass(score, 75, 50)
  }

  function geoRiskClass(risk) {
    const r = String(risk || '').toUpperCase()
    if (r === 'LOW') return 'trust-score-good'
    if (r === 'ELEVATED' || r === 'MODERATE') return 'trust-score-mid'
    if (r === 'HIGH' || r === 'CRITICAL') return 'trust-score-low'
    return 'text-secondary'
  }

  function formatUpdatedAgo(iso) {
    if (!iso) return ''
    const ms = Date.now() - new Date(iso).getTime()
    if (!Number.isFinite(ms) || ms < 0) return ''
    const h = Math.floor(ms / (1000 * 60 * 60))
    if (h < 1) return 'just now'
    if (h === 1) return '1h ago'
    return `${h}h ago`
  }

  function hasTrustData(trust) {
    if (!trust || typeof trust !== 'object') return false
    if (trust.trustScore != null || trust.overallConfidence != null) return true
    if (trust.macroSummary) return true
    if (trust.overallRationale && !String(trust.overallRationale).includes('Enrichment failed')) return true
    if (Array.isArray(trust.planWarnings) && trust.planWarnings.length > 0) return true
    return false
  }

  const GOAL_ICONS = {
    EMERGENCY: '🚨',
    VEHICLE: '🚗',
    PROPERTY: '🏠',
    MARRIAGE: '💍',
    WEALTH: '📈',
    OTHER: '🎯'
  }

  let goalsByName = {}
  let holdingNamesByIsin = {}
  let libraryByIsin = {}
  let eurCzkRate = 24.7

  function goalBadgeHtml(row) {
    const dest = row.destination || row.goalName
    if (!dest || row.type !== 'BUY') return ''
    const goal = goalsByName[dest]
    const cat = goal?.category || 'OTHER'
    const icon = goal?.icon || GOAL_ICONS[cat] || '🎯'
    const U = window.PieIntelligenceUi
    const label = U && U.escapeHtml ? U.escapeHtml(dest) : escapeHtml(dest)
    return '<span class="goal-attribution-badge" title="Life goal">' + icon + ' ' + label + '</span>'
  }

  async function loadWisdomStrip() {
    const slot = document.getElementById('wisdom-strip-slot')
    if (!slot) return
    try {
      const res = await fetch('/api/wisdom/summary').then((r) => r.json())
      const insights = (res?.data?.insights || []).slice(0, 2)
      if (!insights.length) {
        slot.innerHTML = ''
        return
      }
      const U = window.PieIntelligenceUi
      slot.innerHTML =
        '<div class="pie-wisdom-strip">' +
        insights
          .map((w) => {
            const icon = U && U.sanitize ? U.sanitize(w.icon || '💡') : '💡'
            const headline = U && U.escapeHtml ? U.escapeHtml(w.headline || '') : escapeHtml(w.headline || '')
            const actionText = w.action
              ? U && U.escapeHtml
                ? U.escapeHtml(w.action)
                : escapeHtml(w.action)
              : ''
            const action = actionText
              ? '<p class="text-tertiary" style="font-size:var(--text-xs);margin:var(--space-2) 0 0">' +
                '<strong>Action:</strong> ' +
                actionText +
                '</p>'
              : ''
            return (
              '<div class="pie-wisdom-card">' +
              '<div class="pie-wisdom-card-head">' +
              '<span aria-hidden="true">' +
              icon +
              '</span>' +
              '<p class="pie-wisdom-card-headline">' +
              headline +
              '</p></div>' +
              action +
              '</div>'
            )
          })
          .join('') +
        '</div>'
    } catch {
      slot.innerHTML = ''
    }
  }

  async function renderPlanMetaFooter(plan, trust) {
    const slot = document.getElementById('plan-meta-footer-slot')
    if (!slot || !plan) {
      if (slot) slot.innerHTML = ''
      return
    }
    let learningLine = ''
    try {
      const lr = await fetch('/api/intelligence/learning/accuracy').then((r) => r.json())
      const pending = Number(lr?.data?.pendingEvaluation) || 0
      const total =
        Number(lr?.data?.overall?.totalRecommendations) ||
        Number(lr?.data?.trackRecord?.totalMonths) ||
        pending
      if (pending > 0 || total > 0) {
        learningLine =
          'Learning loop: ' +
          (pending > 0 ? pending + ' pending 30-day evaluation' : '') +
          (pending > 0 && total > 0 ? ' · ' : '') +
          (total > 0 ? total + ' recommendations tracked' : '') +
          '.'
      }
    } catch {
      /* */
    }
    const gen = plan.generatedAt || plan.createdAt
    const genStr = gen
      ? new Date(gen).toLocaleString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit'
        })
      : '—'
    const conf = trust?.overallConfidence
    const confExplain =
      conf != null
        ? 'Trust score ' +
          Math.round(Number(conf)) +
          '/100 reflects data quality, macro environment, and how well recent PIE calls matched outcomes.'
        : ''
    slot.innerHTML =
      '<div class="pie-plan-meta-footer">' +
      '<div><strong>Plan generated</strong> ' +
      escapeHtml(genStr) +
      '</div>' +
      (confExplain ? '<div style="margin-top:var(--space-2)">' + escapeHtml(confExplain) + '</div>' : '') +
      (learningLine ? '<div style="margin-top:var(--space-2)">' + escapeHtml(learningLine) + '</div>' : '') +
      '</div>'
  }

  function clearV7Slots() {
    const ids = [
      'wisdom-strip-slot',
      'trust-panel-slot',
      'situation-alerts-slot',
      'macro-context-slot',
      'plan-meta-footer-slot'
    ]
    for (const id of ids) {
      const el = document.getElementById(id)
      if (el) el.innerHTML = ''
    }
  }

  function renderTrustPanel(trust) {
    const slot = document.getElementById('trust-panel-slot')
    if (!slot) return
    if (!hasTrustData(trust)) {
      slot.innerHTML = ''
      return
    }

    const conf = trust.overallConfidence
    const ts = trust.trustScore
    const confCls = trustScoreClass(conf)
    const tsCls = trustScoreClass(ts)
    const macro = trust.macroSummary ? String(trust.macroSummary) : ''
    const rationale = trust.overallRationale ? String(trust.overallRationale) : ''
    const rationaleHtml = rationale
      ? `<div class="trust-panel-rationale">${renderReasonCollapsed(rationale, 220)}</div>`
      : ''
    const confReasonRaw = trust.confidenceReason ? toAscii(String(trust.confidenceReason).trim()) : ''
    const confReasonShort = confReasonRaw ? firstSentence(confReasonRaw) : ''
    const confSubtitle = confReasonShort
      ? `<p class="trust-panel-stat-sub" title="${escapeHtml(confReasonRaw)}">${escapeHtml(
          confReasonShort
        )}</p>`
      : ''

    const warnings = Array.isArray(trust.planWarnings) ? trust.planWarnings.filter(Boolean) : []
    const warningsHtml =
      warnings.length > 0
        ? `<div class="trust-panel-warnings">${warnings
            .map(
              (w) =>
                `<div class="trust-warning-item"><span aria-hidden="true">⚠</span><span>${escapeHtml(
                  String(w)
                )}</span></div>`
            )
            .join('')}</div>`
        : ''

    slot.innerHTML = `
      <section class="card trust-panel">
        <div class="trust-panel-stats">
          <div>
            <div class="trust-panel-stat-label">PIE Confidence</div>
            <div class="trust-panel-stat-value ${confCls}">${conf != null ? `${Math.round(Number(conf))}/100` : '—'}</div>
            ${confSubtitle}
          </div>
          <div>
            <div class="trust-panel-stat-label">Trust Score</div>
            <div class="trust-panel-stat-value ${tsCls}">${ts != null ? `${Math.round(Number(ts))}/100` : '—'}</div>
          </div>
          <div>
            <div class="trust-panel-stat-label">Macro</div>
            <div class="trust-panel-stat-value" style="font-size: var(--text-md)">${macro ? escapeHtml(macro) : '—'}</div>
          </div>
        </div>
        ${rationaleHtml}
        ${warningsHtml}
      </section>`
  }

  function renderSituationAlerts(alerts) {
    const slot = document.getElementById('situation-alerts-slot')
    if (!slot) return
    const list = (alerts || []).filter((a) => a && !a.dismissed)
    situationAlertsCache = list
    if (list.length === 0) {
      slot.innerHTML = ''
      return
    }

    const body = list
      .map((a) => {
        const sev = String(a.severity || 'INFO').toUpperCase()
        let mod = 'situation-alert--info'
        let label = 'ℹ Info'
        if (sev === 'ACTION_REQUIRED') {
          mod = 'situation-alert--action'
          label = '🚨 Action required'
        } else if (sev === 'WARNING') {
          mod = 'situation-alert--warning'
          label = '⚠ Warning'
        }
        const actionable = a.actionable
          ? `<div class="situation-alert-actionable">→ ${escapeHtml(String(a.actionable))}</div>`
          : ''
        return `
          <article class="situation-alert ${mod}" data-alert-id="${escapeHtml(a.id)}">
            <div>
              <div class="situation-alert-severity">${escapeHtml(label)}</div>
              <div class="situation-alert-title">${escapeHtml(a.title || '')}</div>
              <div class="situation-alert-message">${escapeHtml(a.message || '')}</div>
              ${actionable}
            </div>
            <button class="btn btn-ghost btn-sm" type="button" data-dismiss-alert="${escapeHtml(
              a.id
            )}">Dismiss</button>
          </article>`
      })
      .join('')

    slot.innerHTML = `
      <section class="card situation-alerts-panel">
        ${body}
      </section>`
    attachAlertDismissHandlers()
  }

  async function loadSituationAlerts() {
    try {
      const res = await fetch('/api/intelligence/situation/alerts').then((r) => r.json())
      const alerts = res?.data?.alerts
      renderSituationAlerts(Array.isArray(alerts) ? alerts : [])
    } catch {
      renderSituationAlerts([])
    }
  }

  function attachAlertDismissHandlers() {
    document.querySelectorAll('[data-dismiss-alert]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-dismiss-alert')
        if (!id) return
        const card = btn.closest('[data-alert-id]')
        if (card) card.remove()
        situationAlertsCache = situationAlertsCache.filter((a) => a.id !== id)
        const slot = document.getElementById('situation-alerts-slot')
        if (slot && !slot.querySelector('[data-alert-id]')) slot.innerHTML = ''
        try {
          await fetch(`/api/intelligence/situation/alerts/${encodeURIComponent(id)}/dismiss`, {
            method: 'POST'
          })
        } catch {
          await loadSituationAlerts()
        }
      })
    })
  }

  function renderMacroContext(pulse) {
    const slot = document.getElementById('macro-context-slot')
    if (!slot) return
    if (!pulse) {
      slot.innerHTML = ''
      return
    }

    const ago = formatUpdatedAgo(pulse.fetchedAt)
    const spCh = pulse.sp500Change1d
    const spPart =
      spCh != null
        ? `S&P500 ${Number(spCh) >= 0 ? '+' : ''}${Number(spCh).toFixed(1)}% today`
        : pulse.sp500Level != null
          ? `S&P500 ${fmt0(pulse.sp500Level)}`
          : null
    const cnb = pulse.cnbRate != null ? `CNB ${Number(pulse.cnbRate).toFixed(2)}%` : null
    const ecb = pulse.ecbRate != null ? `ECB ${Number(pulse.ecbRate).toFixed(2)}%` : null
    const cpi =
      pulse.czechCpi != null
        ? `Czech CPI ${Number(pulse.czechCpi).toFixed(1)}%${pulse.czechCpiStale ? ' (stale)' : ''}`
        : null
    const geo = pulse.geopoliticalRisk
      ? `<span class="${geoRiskClass(pulse.geopoliticalRisk)}">Geopolitical: ${escapeHtml(
          String(pulse.geopoliticalRisk).toUpperCase()
        )}</span>`
      : null
    const line1 = [spPart, cnb, ecb].filter(Boolean).join(' · ')
    const line2 = [cpi, geo].filter(Boolean).join(' · ')
    const czkEur = pulse.czkEurTrend ? `CZK/EUR: ${escapeHtml(String(pulse.czkEurTrend).toLowerCase())}` : null
    const eurInr = pulse.eurInrTrend ? `EUR/INR: ${escapeHtml(String(pulse.eurInrTrend).toLowerCase())}` : null
    const line3 = [czkEur, eurInr].filter(Boolean).join(' · ')

    slot.innerHTML = `
      <section class="card macro-context-strip">
        <div class="macro-context-title">Market Context${ago ? ` <span class="text-tertiary">(updated ${escapeHtml(ago)})</span>` : ''}</div>
        ${line1 ? `<div class="macro-context-line">${line1}</div>` : ''}
        ${line2 ? `<div class="macro-context-line">${line2}</div>` : ''}
        ${line3 ? `<div class="macro-context-line">${line3}</div>` : ''}
      </section>`
  }

  async function loadMacroContext() {
    try {
      const res = await fetch('/api/macro/pulse').then((r) => r.json())
      renderMacroContext(res?.data?.pulse || null)
    } catch {
      renderMacroContext(null)
    }
  }

  function strategyMonthFromStrategyApi(s) {
    const approvedAt = s.approvedAt || s.createdAt || s.proposedAt
    if (!approvedAt) return 1
    const ms = new Date(approvedAt).getTime()
    if (!Number.isFinite(ms)) return 1
    return Math.floor((Date.now() - ms) / (1000 * 60 * 60 * 24 * 30.4)) + 1
  }

  async function loadPriorMonthCard() {
    const slot = document.getElementById('prior-month-slot')
    if (!slot) return
    try {
      const res = await fetch('/api/outcomes/prior-month-summary').then((r) => r.json())
      const d = res?.data
      if (!d?.show) {
        slot.innerHTML = ''
        return
      }
      const pct = d.followedPct != null ? `${d.followedPct}%` : '—'
      const best =
        d.best != null
          ? `${escapeHtml(d.best.fundName)} (${Number(d.best.gainPct).toFixed(1)}%)`
          : '—'
      const worst =
        d.worst != null
          ? `${escapeHtml(d.worst.fundName)} (${Number(d.worst.gainPct).toFixed(1)}%)`
          : '—'
      slot.innerHTML = `
        <section class="card" style="margin-top: var(--space-5);">
          <div class="card-header">
            <div>
              <h2 class="card-title">Last month’s plan — how it played out</h2>
              <p class="card-subtitle">Plan ${escapeHtml(d.monthYear || '')} · ${Number(d.evaluatedCount) || 0} evaluated rows</p>
            </div>
          </div>
          <div style="padding: 0 var(--space-5) var(--space-5)">
            <div class="hero-stats" style="grid-template-columns: repeat(3, 1fr); margin-bottom: var(--space-4)">
              <div class="hero-stat">
                <div class="hero-stat-label">Followed</div>
                <div class="hero-stat-value">${pct}</div>
              </div>
              <div class="hero-stat">
                <div class="hero-stat-label">Best outcome</div>
                <div class="hero-stat-value" style="font-size: var(--text-sm)">${best}</div>
              </div>
              <div class="hero-stat">
                <div class="hero-stat-label">Worst outcome</div>
                <div class="hero-stat-value" style="font-size: var(--text-sm)">${worst}</div>
              </div>
            </div>
            <a class="btn btn-secondary btn-sm" href="/reports#track-record">View full track record →</a>
          </div>
        </section>`
    } catch {
      slot.innerHTML = ''
    }
  }

  function renderActionChecklist(plan, deploymentPlan, indiaContext, extras) {
    const slot = document.getElementById('action-checklist-slot')
    if (!slot || !plan?.allocations) {
      if (slot) slot.innerHTML = ''
      return
    }

    const dcaMonthStatus = extras?.dcaStatus?.currentMonth?.status || 'PENDING'
    const dcaDone = dcaMonthStatus === 'EXECUTED' || dcaMonthStatus === 'PARTIAL'
    const dcaSkipped = dcaMonthStatus === 'SKIPPED'

    const sells = (plan.allocations || []).filter(
      (r) => r.type === 'SELL' && Number(r.amountCzk) > 0
    )
    const completedRows = (plan.allocations || []).filter((r) => isEmergencyCompletedRow(r))
    const salaryBuys = (plan.allocations || []).filter(
      (r) =>
        r.type === 'BUY' &&
        Number(r.amountCzk) > 0 &&
        !buyRowBlocked(r) &&
        !isEmergencyCompletedRow(r)
    )
    const deployAllocs = (deploymentPlan?.allocations || []).filter(
      (a) => Number(a.amountCzk) > 0
    )
    const investable = Number(plan.investableCzk) || 0
    const dcaTotal = Number(deploymentPlan?.thisMonthDeployCzk) || 0
    const dcaMeta = deploymentPlan
      ? {
          monthIndex:
            extras?.dcaStatus?.currentMonth?.monthIndex ??
            (deploymentPlan.monthIndex || 1),
          totalMonths: deploymentPlan.totalMonths || 1,
          thisMonthDeployCzk: dcaTotal
        }
      : null

    const items = []
    let step = 0
    for (const r of sells) {
      step += 1
      items.push({ step, type: 'SELL', group: 'housekeeping', row: r, localId: `sell-${step}` })
    }
    for (let i = 0; i < deployAllocs.length; i++) {
      const a = deployAllocs[i]
      const localKey = `dca-${i}`
      step += 1
      items.push({
        step,
        type: 'BUY',
        group: 'savings',
        row: {
          type: 'BUY',
          amountCzk: a.amountCzk,
          isin: a.isin,
          destination: a.goalName || a.fundName,
          fundName: a.fundName,
          reason: a.rationale,
          convictionScore: a.conviction,
          executionStatus: dcaDone ? 'DONE' : dcaSkipped ? 'SKIPPED' : 'PENDING',
          executedAmountCzk: dcaDone ? a.amountCzk : 0
        },
        deployMeta: dcaMeta,
        localId: localKey
      })
    }
    for (const r of salaryBuys) {
      step += 1
      items.push({ step, type: 'BUY', group: 'salary', row: r, localId: `salary-${step}` })
    }

    const totalKc = items.reduce((s, it) => s + (Number(it.row.amountCzk) || 0), 0)
    const monthLabel = plainText(plan.monthYear || '')
    renderIdleMoneyBanner(window.__tmMonthlyContext || null, totalKc)

    let html = renderExecutionProgress(extras?.executionSummary, monthLabel)

    html +=
      '<div class="tm-checklist-header">' +
      `<h2 class="tm-checklist-title">This month's actions — ${escPlain(monthLabel)}</h2>` +
      `<p class="tm-checklist-meta">${items.length} ${items.length === 1 ? 'step' : 'steps'} · ${fmt0(totalKc)} Kč</p>` +
      '</div>'

    if (sells.length > 0) {
      html +=
        '<section class="tm-action-group tm-action-group--housekeeping" aria-label="Housekeeping">' +
        '<h3 class="tm-action-group-title">Housekeeping — do this first</h3>' +
        items.filter((it) => it.group === 'housekeeping').map((it) => renderActionCard(it)).join('') +
        '</section>'
    }

    if (deployAllocs.length > 0 && dcaMeta) {
      html += renderDcaProgress(extras?.dcaStatus, deploymentPlan)
      html +=
        '<section class="tm-action-group tm-action-group--savings" aria-label="Savings DCA">' +
        `<h3 class="tm-action-group-title">From savings this month — DCA ${dcaMeta.monthIndex} of ${dcaMeta.totalMonths}</h3>` +
        `<div class="tm-dca-transfer-warn">Transfer ${fmt0(dcaTotal)} Kč from your savings account to George first, then execute these buys.</div>` +
        items.filter((it) => it.group === 'savings').map((it) => renderActionCard(it)).join('') +
        '</section>'
    }

    if (salaryBuys.length > 0) {
      html +=
        '<section class="tm-action-group tm-action-group--salary" aria-label="Monthly SIP">' +
        `<h3 class="tm-action-group-title">Monthly SIP — from salary (${fmt0(investable)} Kč investable)</h3>` +
        items.filter((it) => it.group === 'salary').map((it) => renderActionCard(it)).join('') +
        '</section>'
      html += renderGoalRealitySection(extras?.realityChecks || [])
    }

    if (indiaContext) {
      html += renderIndiaSection(indiaContext)
    }

    if (completedRows.length > 0) {
      html +=
        '<section class="tm-action-group tm-action-group--completed" aria-label="Completed goals">' +
        '<h3 class="tm-action-group-title">Completed goals — no action needed</h3>' +
        completedRows.map((r) => renderCompletedGoalCard(r)).join('') +
        '</section>'
    }

    const pendingPlanRows = items.filter(
      (it) => it.row.rowKey && it.row.executionStatus === 'PENDING' && it.group !== 'savings'
    ).length
    html +=
      '<div class="tm-checklist-footer">' +
      `<button type="button" class="btn btn-primary btn-sm" id="btn-mark-all-done"${
        pendingPlanRows === 0 ? ' disabled' : ''
      }>Mark all plan steps done</button>` +
      '</div>'

    slot.innerHTML = html
    document.getElementById('btn-mark-all-done')?.addEventListener('click', markAllDone)
    attachActionHandlers()
    attachCopyHandlers()
    attachRealityHandlers()
    attachDcaHandlers()
  }

  function renderCompletedGoalCard(row) {
    const name = plainText(row.destination || 'Emergency Fund')
    const goal = goalForRow(row)
    const saved = goal?.currentAmountCzk != null ? fmt0(goal.currentAmountCzk) : ''
    const reason = plainText(row.reason || '')
    const savedLine = saved
      ? `${saved} Kč saved`
      : reason.includes('620') || reason.includes('Target')
        ? reason
        : 'Target already met'
    return (
      `<article class="tm-info-card">` +
      `<p class="tm-info-card-title">${escPlain(name)} — Already complete</p>` +
      `<p class="tm-info-card-body">${escPlain(savedLine)}. No action needed this month.</p>` +
      '</article>'
    )
  }

  function renderActionCard(item) {
    const { row, type, group, deployMeta } = item
    const isSell = type === 'SELL'
    const fundName = fundNameForRow(row)
    const amt = fmt0(row.amountCzk)
    const isin = row.isin ? plainText(String(row.isin)) : ''
    const status = row.executionStatus || 'PENDING'
    const done = status === 'DONE'
    const skipped = status === 'SKIPPED'
    const rowKey = row.rowKey || ''
    const localId = item.localId || ''
    const canMutatePlan = Boolean(rowKey && group !== 'savings')
    const canMutateDca = group === 'savings' && localId && !done && !skipped

    let goalLine = ''
    if (!isSell && row.destination && group === 'salary') {
      goalLine = `Goal: ${plainText(row.destination)}`
    } else if (!isSell && row.destination && group === 'savings') {
      goalLine = plainText(row.destination)
      if (deployMeta) goalLine += ` · DCA month ${deployMeta.monthIndex}/${deployMeta.totalMonths}`
    }

    const sellReason = isSell ? firstSentence(row.reason, 100) : ''
    const taxBit =
      isSell && row.taxImpactCzk != null
        ? `Tax: ${Number(row.taxImpactCzk) === 0 ? '0 Kč' : fmt0(row.taxImpactCzk) + ' Kč'}`
        : ''

    const actionsHtml = done
      ? '<span class="badge badge-positive">Done</span>'
      : skipped
        ? '<span class="badge badge-neutral">Skipped</span>'
        : canMutatePlan
          ? `<button class="btn btn-secondary btn-sm" data-action="done" data-key="${escapeHtml(rowKey)}" type="button">Done</button>` +
            `<button class="btn btn-ghost btn-sm" data-action="skip" data-key="${escapeHtml(rowKey)}" type="button">Skip</button>`
          : canMutateDca
            ? `<button class="btn btn-secondary btn-sm" data-action="done-dca" data-local-id="${escapeHtml(localId)}" data-amount="${Number(row.amountCzk) || 0}" type="button">Done</button>` +
              `<button class="btn btn-ghost btn-sm" data-action="skip-dca" data-local-id="${escapeHtml(localId)}" type="button">Skip</button>`
            : done || skipped
              ? ''
              : `<button class="btn btn-secondary btn-sm" data-action="done-local" data-local-id="${escapeHtml(
                  String(item.localId)
                )}" type="button">Done</button>` +
                `<button class="btn btn-ghost btn-sm" data-action="skip-local" data-local-id="${escapeHtml(
                  String(item.localId)
                )}" type="button">Skip</button>`

    const convictionHtml = !isSell ? convictionDisplay(row) : ''
    const europeHtml =
      !isSell && Number(row.convictionScore) === 60 ? europeExplainHtml() : ''
    const georgeHtml = !isSell && isin ? georgeGuideHtml(row, row.amountCzk) : ''

    return (
      `<article class="tm-action-card${done ? ' is-done' : ''}" data-row-key="${escapeHtml(rowKey)}" data-local-id="${escapeHtml(
        String(item.localId)
      )}">` +
      '<div class="tm-action-card-body">' +
      '<div class="tm-action-headline">' +
      `<span class="tm-action-pill tm-action-pill--${isSell ? 'sell' : 'buy'}">${isSell ? 'SELL' : 'BUY'}</span>` +
      `<span class="action-fund-name" title="${escPlain(fundName)}">${escPlain(fundName)}</span>` +
      `<span class="tm-action-amount">${amt} Kč</span>` +
      '</div>' +
      (isin
        ? `<div class="tm-action-isin-row"><span class="tm-action-isin-label">ISIN:</span>` +
          `<button type="button" class="action-isin" data-copy-isin="${escPlain(isin)}" title="Click to copy">${escPlain(isin)}</button>` +
          `<span class="tm-action-platform-inline">· via George app</span></div>`
        : `<p class="tm-action-platform">via George app</p>`) +
      (goalLine ? `<p class="tm-action-goal">${escPlain(goalLine)}</p>` : '') +
      (sellReason
        ? `<p class="tm-action-sell-reason">${escPlain(sellReason)}${taxBit ? ' · ' + escPlain(taxBit) : ''}</p>`
        : '') +
      convictionHtml +
      georgeHtml +
      '</div>' +
      europeHtml +
      `<div class="tm-action-card-actions">${actionsHtml}</div>` +
      '</article>'
    )
  }

  function attachCopyHandlers() {
    document.querySelectorAll('[data-copy-isin]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const isin = btn.getAttribute('data-copy-isin') || ''
        if (!isin) return
        try {
          await navigator.clipboard.writeText(isin)
          const prev = btn.textContent
          btn.textContent = 'Copied!'
          setTimeout(() => {
            btn.textContent = prev
          }, 1500)
        } catch {
          /* ignore */
        }
      })
    })
  }

  function attachActionHandlers() {
    document.querySelectorAll('[data-action="done"], [data-action="skip"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-action')
        const key = btn.getAttribute('data-key')
        if (!currentPlan?.id || !key) return
        const allocs = currentPlan.allocations || []
        const idx = allocs.findIndex((r) => r.rowKey === key)
        if (idx < 0) return

        const body =
          action === 'done'
            ? {
                action: 'DONE',
                executedAmountCzk: Number(allocs[idx].amountCzk) || 0,
                executedAt: new Date().toISOString()
              }
            : { action: 'SKIPPED', skipReason: 'User skipped' }

        try {
          btn.disabled = true
          const res = await fetch(
            `/api/this-month/plan/${encodeURIComponent(currentPlan.id)}/row/${idx}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body)
            }
          )
          if (res.ok) await load()
          else btn.disabled = false
        } catch {
          btn.disabled = false
        }
      })
    })

    document.querySelectorAll('[data-action="done-dca"], [data-action="skip-dca"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const isDone = btn.getAttribute('data-action') === 'done-dca'
        const dca = window.__tmDcaStatus?.currentMonth
        if (!dca?.monthYear) return
        const body = isDone
          ? {
              monthYear: dca.monthYear,
              executedCzk: Number(dca.plannedCzk) || Number(btn.getAttribute('data-amount')) || 0,
              totalMonths: dca.totalMonths
            }
          : { monthYear: dca.monthYear, action: 'SKIPPED', notes: 'User skipped' }
        try {
          btn.disabled = true
          const res = await fetch('/api/deployment/dca/mark-executed', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          })
          if (res.ok) await load()
          else btn.disabled = false
        } catch {
          btn.disabled = false
        }
      })
    })

    document.querySelectorAll('[data-action="done-local"], [data-action="skip-local"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const card = btn.closest('.tm-action-card')
        if (!card) return
        const isDone = btn.getAttribute('data-action') === 'done-local'
        card.classList.add('is-done')
        const actions = card.querySelector('.tm-action-card-actions')
        if (actions) {
          actions.innerHTML = `<span class="badge badge-${isDone ? 'positive' : 'neutral'}">${isDone ? 'Done' : 'Skipped'}</span>`
        }
      })
    })
  }

  function renderPlanDetailsCollapsed(plan, trust, macroPulse) {
    const section = document.getElementById('plan-details-section')
    const body = document.getElementById('plan-details-body')
    if (!section || !body || !plan) {
      if (section) section.hidden = true
      return
    }
    section.hidden = false

    const allocs = plan.allocations || []
    const done = allocs.filter((a) => a.executionStatus === 'DONE').length
    const tracked = allocs.filter((a) => a.type === 'BUY' || a.type === 'SELL').length
    const adherence = tracked > 0 ? Math.round((done / tracked) * 100) : 0
    const gen = plan.generatedAt || plan.createdAt
    const genStr = gen
      ? new Date(gen).toLocaleString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric'
        })
      : '—'
    const ts = trust?.trustScore
    const conf = trust?.overallConfidence
    const macro = trust?.macroSummary ? plainText(trust.macroSummary) : ''
    const investable = Number(plan.investableCzk) || 0

    let learningLine = ''
    /* filled async below if needed — keep sync placeholder */

    body.innerHTML =
      `<div class="tm-plan-details-row"><strong>Plan generated:</strong> ${escPlain(genStr)} · ${escPlain(plan.status || '')}</div>` +
      `<div class="tm-plan-details-row"><strong>Investable:</strong> ${fmt0(investable)} Kč · Adherence ${adherence}% (${done}/${tracked})</div>` +
      (ts != null
        ? `<div class="tm-plan-details-row"><strong>Trust score:</strong> ${Math.round(Number(ts))}/100</div>`
        : '') +
      (conf != null
        ? `<div class="tm-plan-details-row"><strong>Confidence:</strong> ${Math.round(Number(conf))}/100</div>`
        : '') +
      (macro ? `<div class="tm-plan-details-row"><strong>Macro:</strong> ${escPlain(macro)}</div>` : '') +
      (macroPulse?.sp500Change1d != null
        ? `<div class="tm-plan-details-row"><strong>Market:</strong> S&P500 ${Number(macroPulse.sp500Change1d) >= 0 ? '+' : ''}${Number(macroPulse.sp500Change1d).toFixed(1)}% today</div>`
        : '') +
      `<div class="tm-plan-details-row" id="plan-details-learning">Loading learning stats…</div>`

    fetch('/api/intelligence/learning/accuracy')
      .then((r) => r.json())
      .then((lr) => {
        const el = document.getElementById('plan-details-learning')
        if (!el) return
        const pending = Number(lr?.data?.pendingEvaluation) || 0
        if (pending > 0) {
          el.innerHTML = `<strong>Learning loop:</strong> ${pending} pending 30-day evaluations`
        } else {
          el.innerHTML = ''
        }
      })
      .catch(() => {
        const el = document.getElementById('plan-details-learning')
        if (el) el.innerHTML = ''
      })
  }

  function renderCombinedImpactCollapsed(impact) {
    const details = document.getElementById('combined-impact-details')
    const body = document.getElementById('combined-impact-body')
    if (!details || !body || !impact) {
      if (details) details.hidden = true
      return
    }
    details.hidden = false
    const goals = (impact.goalProgressAfter || [])
      .filter((g) => Math.abs(Number(g.deltaPp) || 0) >= 0.1)
      .slice(0, 8)
      .map(
        (g) =>
          `<li>${escPlain(g.goalName)}: ${fmt1(g.beforePct)}% → ${fmt1(g.afterPct)}% (${g.deltaPp >= 0 ? '+' : ''}${fmt1(g.deltaPp)}pp)</li>`
      )
      .join('')
    const dcaLine =
      impact.trueEquityAfterDca3Mo != null
        ? `<p>After full DCA (3 mo): equity ~${fmt1(impact.trueEquityAfterDca3Mo)}%</p>`
        : ''
    body.innerHTML =
      `<p>True equity: ${fmt1(impact.trueEquityBefore)}% → ${fmt1(impact.trueEquityAfter)}% after this month</p>` +
      `<p>EUR exposure: ${fmt1(impact.eurExposureBefore)}% → ${fmt1(impact.eurExposureAfter)}%</p>` +
      dcaLine +
      (goals ? `<ul style="margin:0.5rem 0 0;padding-left:1.25rem">${goals}</ul>` : '')
  }

  async function load() {
    const ph = window.PiePageHealth
    const t0 = performance.now()
    try {
      const [res, stratRes, ovRes, goalsRes, libRes] = await Promise.all([
        fetch('/api/this-month').then((r) => r.json()),
        fetch('/api/strategies').then((r) => r.json()).catch(() => ({ success: false })),
        fetch('/api/overview').then((r) => r.json()).catch(() => ({ data: {} })),
        fetch('/api/goals').then((r) => r.json()).catch(() => ({ success: false })),
        fetch('/api/library').then((r) => r.json()).catch(() => ({ success: false }))
      ])
      libraryByIsin = {}
      if (libRes?.success && libRes.data?.instruments) {
        for (const inst of libRes.data.instruments) {
          if (inst?.isin) libraryByIsin[inst.isin] = inst
        }
      }
      if (ovRes?.data?.fx?.EURCZK) {
        eurCzkRate = Number(ovRes.data.fx.EURCZK) || 24.7
      }
      const loadMs = Math.round(performance.now() - t0)
      const data = res?.data || {}
      renderMonthlyPools(data.monthlyContext)
      window.__tmMonthlyContext = data.monthlyContext || null
      window.__tmDcaStatus = data.dcaStatus || null
      renderInactionCost(data.inactionAnalysis)
      renderPensionContext(data.pensionContext)
      renderSystemHealthBanner(data.systemHealth)
      renderDeploymentUnavailable(
        data.deploymentUnavailable
          ? data.deploymentError || 'Deployment data unavailable — showing salary plan only.'
          : null
      )
      goalsByName = {}
      if (goalsRes?.success && goalsRes.data?.goals) {
        for (const g of goalsRes.data.goals) {
          if (g?.name) goalsByName[g.name] = g
        }
      }
      await loadWisdomStrip()
      const plan = data.plan || null
      currentPlan = plan
      const deleteTop = document.getElementById('btn-delete-plan-top')
      if (deleteTop) {
        deleteTop.hidden = !(plan && plan.status === 'PROPOSED')
        deleteTop.onclick = deletePlan
      }
      const xrayData = data.portfolioXRay
        ? { totalPortfolioXRay: data.portfolioXRay, allocationTargets: ovRes?.data?.allocationTargets }
        : ovRes?.data || null
      const holdings = ovRes?.data?.holdings || []
      const holdingIsins = new Set((holdings || []).map((h) => h && h.isin).filter(Boolean))
      const holdingMap = {}
      holdingNamesByIsin = {}
      for (const h of holdings || []) {
        if (h && h.isin) {
          holdingMap[h.isin] = h.name || h.isin
          holdingNamesByIsin[h.isin] = h.name || h.isin
        }
      }
      /** @type {Record<string, object>} */
      const strategyByIsin = {}
      if (stratRes?.success && Array.isArray(stratRes.data)) {
        for (const s of stratRes.data) {
          const isin = s.holding?.isin
          if (isin && (s.status === 'APPROVED' || s.status === 'MONITORING')) strategyByIsin[isin] = s
        }
      }
      if (!plan || !Array.isArray(plan.allocations)) {
        renderXRayBanner(xrayData)
        renderEmpty()
        clearV7Slots()
        const checklistSlot = document.getElementById('action-checklist-slot')
        if (checklistSlot) checklistSlot.innerHTML = ''
        document.getElementById('plan-details-section')?.setAttribute('hidden', '')
        document.getElementById('combined-impact-details')?.setAttribute('hidden', '')
        await Promise.all([loadSituationAlerts(), loadMacroContext(), loadPriorMonthCard()])
        if (ph) {
          ph.updatePageHealthDot(
            'thisMonth',
            null,
            false,
            `No plan yet · loaded in ${loadMs}ms`
          )
        }
        return
      }
      const trust = data.trust || null
      renderXRayBanner(xrayData)
      document.getElementById('summary-card').hidden = true
      renderActionChecklist(plan, data.deploymentPlan, data.indiaContext, {
        executionSummary: data.executionSummary,
        realityChecks: data.realityChecks,
        dcaStatus: data.dcaStatus
      })
      renderCombinedImpactCollapsed(data.combinedImpact)
      let macroPulse = null
      try {
        const mr = await fetch('/api/macro/pulse').then((r) => r.json())
        macroPulse = mr?.data?.pulse || null
      } catch {
        /* optional */
      }
      renderPlanDetailsCollapsed(plan, trust, macroPulse)
      await loadPriorMonthCard()
      if (ph) {
        const planAge = plan.generatedAt || null
        const tt =
          planAge != null
            ? `Plan generated ${new Date(planAge).toLocaleDateString('cs-CZ')}`
            : 'Plan loaded'
        ph.updatePageHealthDot(
          'thisMonth',
          planAge || new Date().toISOString(),
          false,
          `${tt} · ${loadMs}ms`
        )
      }
    } catch (e) {
      renderEmpty()
      clearV7Slots()
      await loadPriorMonthCard()
      if (ph) ph.updatePageHealthDot('thisMonth', null, true, 'Failed to load plan')
    }
  }

  function renderActionPanel(plan, deploymentPlan) {
    const slot = document.getElementById('action-panel-slot')
    if (!slot) return
    if (!plan || !Array.isArray(plan.allocations)) {
      slot.innerHTML = ''
      return
    }

    const salaryBuys = (plan.allocations || []).filter(
      (r) => r.type === 'BUY' && Number(r.amountCzk) > 0 && !buyRowBlocked(r)
    )
    const deployBuys = (deploymentPlan?.allocations || [])
      .filter((a) => Number(a.amountCzk) > 0)
      .map((a, idx) => ({
        type: 'BUY',
        amountCzk: a.amountCzk,
        isin: a.isin,
        destination: a.fundName || a.isin,
        reason: a.rationale || 'Savings DCA deployment',
        executionStatus: 'PENDING',
        _deploy: true,
        _idx: idx
      }))
    const sells = (plan.allocations || []).filter(
      (r) => r.type === 'SELL' && Number(r.amountCzk) > 0
    )
    const buys = [...deployBuys, ...salaryBuys]
    if (buys.length === 0 && sells.length === 0) {
      slot.innerHTML = ''
      return
    }

    const totalDeploy =
      buys.reduce((s, r) => s + (Number(r.amountCzk) || 0), 0) +
      sells.reduce((s, r) => s + (Number(r.amountCzk) || 0), 0)
    const monthLabel = toAscii(plan.monthYear || '')
    const pendingCount = buys.filter((r) => r.executionStatus === 'PENDING').length

    const sellSteps = sells
      .map((row, idx) => {
        const cmd = `SELL ${fmt0(row.amountCzk)} Kč → ${esc(row.destination || row.isin || 'holding')}`
        return `
          <article class="pie-action-step">
            <div class="pie-action-step-num">${idx + 1}.</div>
            <div class="pie-action-step-body">
              <div class="pie-action-step-command">${esc(cmd)}</div>
              <p class="pie-action-step-platform">via George (tax-aware)</p>
              ${row.reason ? `<p class="pie-action-step-why">Why: ${esc(firstSentence(row.reason, 120))}</p>` : ''}
            </div>
          </article>`
      })
      .join('')

    const buySteps = buys
      .map((row, idx) => {
        const goal = row._deploy ? null : goalForRow(row)
        const why = row._deploy ? firstSentence(row.reason, 120) : whyLineForBuy(row)
        const platformLine = row._deploy
          ? toAscii(row.platformNote || 'via George app (investicnicentrum.cz)')
          : platformHintLine(row, goal)
        const cmd = row._deploy
          ? `BUY ${fmt0(row.amountCzk)} Kč → ${esc(row.destination)} (savings DCA)`
          : actionCommandLine(row, goal)
        return `
          <article class="pie-action-step">
            <div class="pie-action-step-num">${sells.length + idx + 1}.</div>
            <div class="pie-action-step-body">
              <div class="pie-action-step-command">${esc(cmd)}</div>
              <p class="pie-action-step-platform">${esc(platformLine)}</p>
              ${why ? `<p class="pie-action-step-why">Why: ${esc(why)}</p>` : ''}
            </div>
          </article>`
      })
      .join('')

    const stepsHtml = sellSteps + buySteps

    slot.innerHTML = `
      <section class="card pie-action-panel" aria-label="What to do this month">
        <div class="pie-action-panel-header">
          <div>
            <h2 class="pie-action-panel-title">This month&apos;s actions
              <span class="pie-action-panel-month">${esc(monthLabel)}</span>
            </h2>
            <p class="pie-action-panel-meta">${sells.length + buys.length} ${
              sells.length + buys.length === 1 ? 'step' : 'steps'
            } · ${fmt0(totalDeploy)} Kč total actions</p>
          </div>
        </div>
        <div class="pie-action-steps">${stepsHtml}</div>
        <div class="pie-action-panel-footer">
          <button type="button" class="btn btn-primary btn-sm" id="btn-mark-all-done"${
            pendingCount === 0 ? ' disabled' : ''
          }>Mark all done</button>
        </div>
      </section>`

    document.getElementById('btn-mark-all-done')?.addEventListener('click', markAllDone)
  }

  async function markAllDone() {
    if (!currentPlan?.id) return
    const btn = document.getElementById('btn-mark-all-done')
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Saving…'
    }
    try {
      const res = await fetch(
        `/api/this-month/plan/${encodeURIComponent(currentPlan.id)}/mark-all-done`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      )
      if (res.ok) await load()
      else if (btn) {
        btn.disabled = false
        btn.textContent = 'Mark all done'
      }
    } catch {
      if (btn) {
        btn.disabled = false
        btn.textContent = 'Mark all done'
      }
    }
  }

  function renderEmpty() {
    const actionSlot = document.getElementById('action-checklist-slot')
    if (actionSlot) actionSlot.innerHTML = ''
    const summary = document.getElementById('summary-card')
    if (summary) summary.hidden = false
    summary.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-message">No plan generated for this month yet.</div>
        <button class="btn btn-primary" id="btn-generate-empty" type="button">Generate plan</button>
      </div>
    `
    document.getElementById('rows-container').innerHTML = ''
    clearV7Slots()
    document.getElementById('btn-generate-empty')?.addEventListener('click', generatePlan)
  }

  function renderSummary(plan) {
    const allocs = plan.allocations || []
    const done = allocs.filter((a) => a.executionStatus === 'DONE').length
    const skipped = allocs.filter((a) => a.executionStatus === 'SKIPPED').length
    const open = allocs.filter((a) => a.executionStatus === 'PENDING').length
    const tracked = allocs.filter((a) => a.type === 'BUY' || a.type === 'SELL').length
    const adherence = tracked > 0 ? Math.round((done / tracked) * 100) : 0

    const statusLabel = plan.status === 'PROPOSED' ? 'Proposed' : plan.status || ''
    const investable = Number(plan.investableCzk) || 0
    const totalAvail = Number(plan.totalAvailableCzk) || 0
    const fixedExp = Number(plan.fixedExpensesCzk) || 0
    const reservedEv = Number(plan.reservedEventsCzk) || 0

    document.getElementById('summary-card').innerHTML = `
      <div class="card-header">
        <div>
          <h2 class="card-title">Active plan</h2>
          <p class="card-subtitle">${escapeHtml(plan.monthYear || '')} · ${escapeHtml(statusLabel)}</p>
        </div>
        ${
          plan.status === 'PROPOSED'
            ? '<button class="btn btn-ghost btn-sm" id="btn-delete-plan" type="button">Delete plan</button>'
            : ''
        }
      </div>

      <div class="hero-eyebrow" style="margin-top: var(--space-3);">Investable this month</div>
      <div class="hero-value-row">
        <div class="hero-value">${fmt0(investable)} Kč</div>
      </div>
      <div class="hero-meta">
        Available ${fmt0(totalAvail)} · Fixed ${fmt0(fixedExp)} · Reserved ${fmt0(reservedEv)}
      </div>

      <div class="hero-stats" style="grid-template-columns: repeat(4, 1fr);">
        <div class="hero-stat">
          <div class="hero-stat-label">Adherence</div>
          <div class="hero-stat-value">${adherence}%</div>
        </div>
        <div class="hero-stat">
          <div class="hero-stat-label">Done</div>
          <div class="hero-stat-value">${done}</div>
        </div>
        <div class="hero-stat">
          <div class="hero-stat-label">Skipped</div>
          <div class="hero-stat-value">${skipped}</div>
        </div>
        <div class="hero-stat">
          <div class="hero-stat-label">Open</div>
          <div class="hero-stat-value">${open}</div>
        </div>
      </div>
    `

    document.getElementById('btn-delete-plan')?.addEventListener('click', deletePlan)
  }

  function renderRows(plan, strategyByIsin, holdingIsins, holdingMap) {
    const byIsin = strategyByIsin || {}
    const allocs = plan.allocations || []
    const sells = allocs.filter((a) => a.type === 'SELL')
    const reserves = allocs.filter((a) => a.type === 'RESERVE')
    const buys = allocs.filter((a) => a.type === 'BUY')
    const notes = allocs.filter((a) => a.type === 'NOTE')
    const onHoldBuys = buys.filter((r) => buyRowBlocked(r))
    const actionableBuys = buys.filter((r) => !buyRowBlocked(r))
    const onHoldRows = [...notes, ...onHoldBuys]
    const holds = allocs.filter((a) => a.type === 'HOLD')

    const sum = (arr) => arr.reduce((s, a) => s + (Number(a.amountCzk) || 0), 0)
    const html = []

    if (sells.length > 0) {
      html.push(
        sectionCard(
          'Sells (free up cash)',
          `${sells.length} ${sells.length === 1 ? 'action' : 'actions'} · ${fmt0(sum(sells))} Kč freed`,
          sells.map((r) => rowActionable(r, byIsin, holdingIsins, holdingMap)).join('')
        )
      )
    }
    if (reserves.length > 0) {
      html.push(
        sectionCard(
          'Reserves',
          `For upcoming events · ${fmt0(sum(reserves))} Kč`,
          reserves.map((r) => rowActionable(r, byIsin, holdingIsins, holdingMap)).join('')
        )
      )
    }
    if (actionableBuys.length > 0) {
      html.push(
        sectionCard(
          'Buys from monthly salary',
          `${actionableBuys.length} ${actionableBuys.length === 1 ? 'action' : 'actions'} · ${fmt0(sum(actionableBuys))} Kč deployed`,
          actionableBuys.map((r) => rowActionable(r, byIsin, holdingIsins, holdingMap)).join('')
        )
      )
    }
    if (onHoldRows.length > 0) {
      html.push(
        sectionCard(
          'On hold — quality threshold not met',
          `${onHoldRows.length} ${onHoldRows.length === 1 ? 'item' : 'items'} · ${fmt0(sum(onHoldRows))} Kč — hold as savings this month`,
          onHoldRows.map((r) => rowActionable(r, byIsin, holdingIsins, holdingMap)).join('')
        )
      )
    }
    if (holds.length > 0) {
      html.push(
        sectionCardCollapsible(
          'Holding (no changes needed)',
          `${holds.length} ${holds.length === 1 ? 'holding' : 'holdings'} unchanged`,
          holds.map((r) => rowHold(r, holdingMap)).join('')
        )
      )
    }

    document.getElementById('rows-container').innerHTML = html.join('')
    attachRowHandlers()
    attachBuyAiHandlers()
  }

  function attachBuyAiHandlers() {
    document.querySelectorAll('[data-buy-ai-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-buy-ai-toggle')
        if (!key) return
        const panel = document.querySelector(`[data-buy-ai-panel="${CSS.escape(key)}"]`)
        if (!panel) return
        const open = panel.hidden
        panel.hidden = !open
        btn.textContent = open ? 'Hide reasoning ▲' : "See PIE's reasoning ▼"
      })
    })
  }

  function sectionCard(title, subtitle, body) {
    return `
      <section class="card" style="margin-bottom: var(--space-5);">
        <div class="card-header">
          <div>
            <h2 class="card-title">${escapeHtml(title)}</h2>
            <p class="card-subtitle">${escapeHtml(subtitle)}</p>
          </div>
        </div>
        ${body}
      </section>
    `
  }

  function sectionCardCollapsible(title, subtitle, body) {
    return `
      <details class="card plan-hold-details" style="margin-bottom: var(--space-5);">
        <summary class="card-header plan-hold-summary">
          <div>
            <h2 class="card-title">${escapeHtml(title)}</h2>
            <p class="card-subtitle">${escapeHtml(subtitle)}</p>
          </div>
        </summary>
        ${body}
      </details>
    `
  }

  function renderReasonCollapsed(text, maxLen = 100) {
    const t = formatPlanReason(text)
    if (!t) return ''
    if (t.length <= maxLen) return escapeHtml(t)
    const short = t.slice(0, maxLen).trim()
    return (
      '<span data-reasoning-wrapper>' +
      '<span class="reasoning-preview">' +
      escapeHtml(short) +
      '… ' +
      '<button class="btn-link reasoning-toggle" type="button" onclick="toggleReasoningText(this)">' +
      'Show more ▼' +
      '</button>' +
      '</span>' +
      '<span class="reasoning-full" style="display:none">' +
      escapeHtml(t) +
      '</span>' +
      '</span>'
    )
  }

  window.toggleReasoningText = function toggleReasoningText(btn) {
    try {
      const wrapper = btn && btn.closest ? btn.closest('[data-reasoning-wrapper]') : null
      if (!wrapper) return
      const preview = wrapper.querySelector('.reasoning-preview')
      const full = wrapper.querySelector('.reasoning-full')
      if (!preview || !full) return

      const isExpanded = full.style.display !== 'none' && full.style.display !== ''
      if (isExpanded) {
        full.style.display = 'none'
        preview.style.display = ''
        btn.textContent = 'Show more ▼'
      } else {
        preview.style.display = 'none'
        full.style.display = 'inline'
        btn.textContent = 'Show less ▲'
      }
    } catch {
      /* */
    }
  }

  function buyRowHasAi(row) {
    if (row.type !== 'BUY') return false
    const rationale = row.aiRationale ? String(row.aiRationale) : ''
    if (rationale && !rationale.toLowerCase().includes('ai analysis unavailable')) return true
    if (row.confidenceScore != null) return true
    if (row.evidenceSummary) return true
    if (Array.isArray(row.riskFlags) && row.riskFlags.length > 0) return true
    if (row.scenarioBull || row.scenarioBear) return true
    return false
  }

  function buyAiPending(row) {
    const rationale = row.aiRationale ? String(row.aiRationale) : ''
    return (
      !buyRowHasAi(row) ||
      !rationale ||
      rationale.toLowerCase().includes('ai analysis unavailable') ||
      rationale.toLowerCase().includes('ai analysis pending')
    )
  }

  function rowBuyWithAi(row, strategyByIsin, holdingIsins) {
    const name = row.destination || row.name || row.title || row.isin || '—'
    const pending = buyAiPending(row)
    const conf = row.confidenceScore
    const confCls = buyConfidenceClass(conf)
    const confLabel =
      conf != null ? `Confidence: ${Math.round(Number(conf))}/100` : 'Confidence: —'

    let strategyBadge = ''
    if (strategyByIsin && row.isin) {
      const reasonText = row.reason || ''
      const isStrategyBuy =
        reasonText.includes('[Strategy:') || reasonText.includes('Approved strategy')
      const st = strategyByIsin[row.isin]
      if (isStrategyBuy && st) {
        const cm = strategyMonthFromStrategyApi(st)
        const mt = Number(st.monthsToTarget) || 0
        strategyBadge = `<span class="badge badge-strategy" title="Strategy: month ${cm} of ${mt}">Month ${cm}/${mt}</span>`
      }
    }

    const isNew = row.isin && holdingIsins && !holdingIsins.has(row.isin)
    const newBadge = isNew ? '<span class="badge badge--new" title="First time in this plan">First time</span>' : ''

    const blocked = buyRowBlocked(row)
    const status = row.executionStatus
    const actions = blocked
      ? `<div class="plan-row-actions"><span class="badge badge-warning" title="PIE blocked this fund. Open Deploy Wealth for alternatives.">On hold</span></div>`
      : status === 'PENDING'
        ? `<div class="plan-row-actions">
             <button class="btn btn-secondary btn-sm" data-action="done" data-key="${escapeHtml(row.rowKey)}" type="button">Done</button>
             <button class="btn btn-ghost btn-sm" data-action="skip" data-key="${escapeHtml(row.rowKey)}" type="button">Skip</button>
           </div>`
        : `<div class="plan-row-actions">
             <span class="badge badge-${status === 'DONE' ? 'positive' : 'neutral'}">${status === 'DONE' ? 'Done' : 'Skipped'}</span>
           </div>`

    const isinLine = row.isin ? `<span class="fund-isin">${escapeHtml(String(row.isin))}</span>` : ''

    const riskFlags = Array.isArray(row.riskFlags) ? row.riskFlags.filter(Boolean) : []
    const riskHtml =
      riskFlags.length > 0
        ? `<div class="buy-ai-section">
             <div class="buy-ai-section-title">Risk flags</div>
             <div class="buy-ai-risk-list">${riskFlags
               .map((f) => `<div class="buy-ai-risk-flag">🔴 ${escapeHtml(String(f))}</div>`)
               .join('')}</div>
           </div>`
        : ''

    const evidence = row.evidenceSummary
      ? `<div class="buy-ai-section">
           <div class="buy-ai-section-title">Evidence</div>
           <div class="buy-ai-section-body">${escapeHtml(String(row.evidenceSummary))}</div>
         </div>`
      : ''

    const scenarios =
      row.scenarioBull || row.scenarioBear
        ? `<div class="buy-ai-section">
             <div class="buy-ai-section-title">Scenarios</div>
             <div class="buy-ai-scenarios">
               ${
                 row.scenarioBull
                   ? `<div class="buy-ai-scenario buy-ai-scenario-bull">📈 Bull: ${escapeHtml(
                       String(row.scenarioBull)
                     )}</div>`
                   : ''
               }
               ${
                 row.scenarioBear
                   ? `<div class="buy-ai-scenario buy-ai-scenario-bear">📉 Bear: ${escapeHtml(
                       String(row.scenarioBear)
                     )}</div>`
                   : ''
               }
             </div>
           </div>`
        : ''

    const rationale = row.aiRationale ? String(row.aiRationale) : ''
    const whyHtml = rationale
      ? `<div class="buy-ai-section">
           <div class="buy-ai-section-title">Why this fund</div>
           <div class="buy-ai-section-body">${escapeHtml(rationale)}</div>
         </div>`
      : ''

    const aiHeader = pending
      ? `<p class="buy-ai-pending">${
          conf != null
            ? `<span class="buy-ai-confidence ${confCls}">${escapeHtml(confLabel)}</span> · `
            : ''
        }AI analysis pending</p>`
      : `<div class="buy-ai-header">
           <span class="buy-ai-confidence ${confCls}">${escapeHtml(confLabel)}</span>
           <button class="btn-link buy-ai-toggle" type="button" data-buy-ai-toggle="${escapeHtml(
             row.rowKey
           )}">See PIE&rsquo;s reasoning ▼</button>
         </div>
         <div class="buy-ai-panel" hidden data-buy-ai-panel="${escapeHtml(row.rowKey)}">
           ${whyHtml}
           ${evidence}
           ${riskHtml}
           ${scenarios}
         </div>`

    const fallbackReason =
      !pending && !rationale
        ? `<div class="plan-row-reason">${renderReasonCollapsed(row.reason || '')}</div>`
        : pending
          ? `<div class="plan-row-reason text-tertiary">${renderReasonCollapsed(row.reason || '', 80)}</div>`
          : ''

    const rowCls = blocked ? 'plan-row plan-row-buy-ai plan-row--blocked-buy' : 'plan-row plan-row-buy-ai'
    const onHoldLabel = blocked
      ? '<div class="plan-row-on-hold-label">⚠ On hold — quality threshold not met</div>'
      : ''

    return `
      <div class="${rowCls}" data-row-key="${escapeHtml(row.rowKey)}"${
        blocked ? ' title="PIE blocked this fund. Open Deploy Wealth for alternatives."' : ''
      }>
        <div class="plan-row-icon plan-row-icon-BUY">${ICON_BUY}</div>
        <div class="plan-row-main">
          <div class="plan-row-title-line">
            <span class="plan-row-name">${escapeHtml(name)}</span>
            ${goalBadgeHtml(row)}
            ${newBadge}
            ${strategyBadge}
          </div>
          ${isinLine}
          ${onHoldLabel}
          ${aiHeader}
          ${fallbackReason}
        </div>
        <div class="plan-row-amount">${fmt0(row.amountCzk)} Kč</div>
        ${actions}
      </div>
    `
  }

  function rowNote(row) {
    const name = row.destination || row.fundName || row.name || 'Goal'
    const goalBadge = goalBadgeHtml(row)
    return `
      <div class="plan-row plan-row--note" data-row-key="${escapeHtml(row.rowKey || '')}">
        <div class="plan-row-icon plan-row-icon-NOTE">${ICON_NOTE}</div>
        <div class="plan-row-main">
          <div class="plan-row-title-line">
            <span class="plan-row-name">${escapeHtml(name)}</span>
            ${goalBadge}
          </div>
          <div class="plan-row-on-hold-label">Hold in savings this month — no qualifying fund in category</div>
          <div class="plan-row-reason">${renderReasonCollapsed(row.reason || '')}</div>
        </div>
        <div class="plan-row-amount">${fmt0(row.amountCzk)} Kč</div>
      </div>`
  }

  function rowBuyOnHold(row, strategyByIsin, holdingIsins) {
    const name = row.destination || row.name || row.isin || '—'
    const goalBadge = goalBadgeHtml(row)
    const isinLine = row.isin ? `<span class="fund-isin">${escapeHtml(String(row.isin))}</span>` : ''
    const tooltip =
      'PIE blocked this fund. Open Deploy Wealth for alternatives.'
    return `
      <div class="plan-row plan-row--blocked-buy" data-row-key="${escapeHtml(row.rowKey || '')}" title="${escapeHtml(tooltip)}">
        <div class="plan-row-icon plan-row-icon-BUY">${ICON_BUY}</div>
        <div class="plan-row-main">
          <div class="plan-row-title-line">
            <span class="plan-row-name">${escapeHtml(name)}</span>
            ${goalBadge}
          </div>
          ${isinLine}
          <div class="plan-row-on-hold-label">⚠ On hold — quality threshold not met</div>
          <div class="plan-row-reason">${renderReasonCollapsed(row.reason || '')}</div>
        </div>
        <div class="plan-row-amount">${fmt0(row.amountCzk)} Kč</div>
      </div>`
  }

  function rowActionable(row, strategyByIsin, holdingIsins, holdingMap) {
    if (row.type === 'NOTE') return rowNote(row)
    if (row.type === 'BUY' && buyRowBlocked(row)) {
      return rowBuyOnHold(row, strategyByIsin, holdingIsins)
    }
    if (row.type === 'BUY' && (buyRowHasAi(row) || row.confidenceScore != null || row.aiRationale)) {
      return rowBuyWithAi(row, strategyByIsin, holdingIsins)
    }

    const name =
      row.type === 'SELL'
        ? row.source || row.name || row.isin || '—'
        : row.destination || row.name || row.title || row.isin || '—'

    const goalBadge = row.type === 'BUY' ? goalBadgeHtml(row) : ''

    const icon =
      row.type === 'BUY' ? ICON_BUY : row.type === 'SELL' ? ICON_SELL : ICON_RESERVE

    const badgeColor = SELL_BADGE[row.sellSubtype] || 'neutral'
    const badge = row.sellSubtype
      ? `<span class="badge badge-${badgeColor}">${escapeHtml(row.sellSubtype.replace(/_/g, ' '))}</span>`
      : ''

    let strategyBadge = ''
    if (row.type === 'BUY' && strategyByIsin && row.isin) {
      const reasonText = row.reason || ''
      const isStrategyBuy =
        reasonText.includes('[Strategy:') || reasonText.includes('Approved strategy')
      const st = strategyByIsin[row.isin]
      if (isStrategyBuy && st) {
        const cm = strategyMonthFromStrategyApi(st)
        const mt = Number(st.monthsToTarget) || 0
        strategyBadge = `<span class="badge badge-strategy" title="Strategy: month ${cm} of ${mt}">Month ${cm}/${mt}</span>`
      }
    }

    const taxLine =
      row.type === 'SELL' && row.taxImpactCzk !== undefined && row.taxImpactCzk !== null
        ? `<div class="plan-row-tax">Tax: ${
            Number(row.taxImpactCzk) === 0
              ? '<span class="text-positive">0 Kč</span>'
              : fmt0(row.taxImpactCzk) + ' Kč'
          }</div>`
        : ''

    const blockedBuy = row.type === 'BUY' && buyRowBlocked(row)
    const status = row.executionStatus
    const actions = blockedBuy
      ? `<div class="plan-row-actions"><span class="badge badge-warning" title="PIE blocked this fund. Open Deploy Wealth for alternatives.">On hold</span></div>`
      : status === 'PENDING'
        ? `<div class="plan-row-actions">
             <button class="btn btn-secondary btn-sm" data-action="done" data-key="${escapeHtml(row.rowKey)}" type="button">Done</button>
             <button class="btn btn-ghost btn-sm" data-action="skip" data-key="${escapeHtml(row.rowKey)}" type="button">Skip</button>
           </div>`
        : `<div class="plan-row-actions">
             <span class="badge badge-${status === 'DONE' ? 'positive' : 'neutral'}">${status === 'DONE' ? 'Done' : 'Skipped'}</span>
           </div>`

    const isinLine =
      row.type === 'BUY' && row.isin
        ? `<span class="fund-isin">${escapeHtml(String(row.isin))}</span>`
        : ''

    const isNew = row.type === 'BUY' && row.isin && holdingIsins && !holdingIsins.has(row.isin)
    const newBadge = isNew ? '<span class="badge badge--new" title="First time in this plan">First time</span>' : ''

    const rowExtraCls = blockedBuy ? ' plan-row--blocked-buy' : ''
    const onHoldLabel = blockedBuy
      ? '<div class="plan-row-on-hold-label">⚠ On hold — quality threshold not met</div>'
      : ''

    return `
      <div class="plan-row${rowExtraCls}" data-row-key="${escapeHtml(row.rowKey)}"${
        blockedBuy ? ' title="PIE blocked this fund. Open Deploy Wealth for alternatives."' : ''
      }>
        <div class="plan-row-icon plan-row-icon-${row.type}">${icon}</div>
        <div class="plan-row-main">
          <div class="plan-row-title-line">
            <span class="plan-row-name">${escapeHtml(name)}</span>
            ${goalBadge}
            ${newBadge}
            ${strategyBadge}
            ${badge}
          </div>
          ${isinLine}
          ${onHoldLabel}
          <div class="plan-row-reason">${renderReasonCollapsed(row.reason || '')}</div>
          ${taxLine}
        </div>
        <div class="plan-row-amount">${fmt0(row.amountCzk)} Kč</div>
        ${actions}
      </div>
    `
  }

  function rowHold(row, holdingMap) {
    const days = row.daysToAction
    const daysBadge = days != null ? `<span class="badge badge-info">${escapeHtml(String(days))}d</span>` : ''
    const hr = row.holdReason ? String(row.holdReason).toUpperCase() : ''
    const holdBadge =
      hr && hr !== 'NONE'
        ? `<span class="badge badge-${hr === 'STRATEGY_CAP' ? 'warning' : 'neutral'}">${escapeHtml(
            hr.replace(/_/g, ' ')
          )}</span>`
        : ''
    const isin = row.isin || ''
    const nm = (holdingMap && isin && holdingMap[isin]) || row.name || isin || '—'
    return `
      <div class="plan-row plan-row-hold">
        <div class="plan-row-icon plan-row-icon-hold">·</div>
        <div class="plan-row-main">
          <div class="plan-row-title-line">
            <span class="plan-row-name plan-row-name-muted">${escapeHtml(nm)}</span>
            ${daysBadge}
            ${holdBadge}
          </div>
          ${isin ? `<span class="fund-isin">${escapeHtml(String(isin))}</span>` : ''}
          <div class="plan-row-reason">${escapeHtml(row.reason || '')}</div>
        </div>
        <div class="plan-row-amount plan-row-amount-muted">${fmt0(row.currentValueCzk || 0)} Kč</div>
      </div>
    `
  }

  function attachRowHandlers() {
    document.querySelectorAll('[data-action="done"], [data-action="skip"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.getAttribute('data-action')
        const key = btn.getAttribute('data-key')
        if (!currentPlan?.id || !key) return
        const allocs = currentPlan.allocations || []
        const idx = allocs.findIndex((r) => r.rowKey === key)
        if (idx < 0) return

        const body =
          action === 'done'
            ? {
                action: 'DONE',
                executedAmountCzk: Number(allocs[idx].amountCzk) || 0,
                executedAt: new Date().toISOString()
              }
            : { action: 'SKIPPED', skipReason: 'User skipped' }

        try {
          btn.disabled = true
          const res = await fetch(
            `/api/this-month/plan/${encodeURIComponent(currentPlan.id)}/row/${idx}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body)
            }
          )
          if (res.ok) {
            await load()
          } else {
            btn.disabled = false
          }
        } catch {
          btn.disabled = false
        }
      })
    })
  }

  async function generatePlan() {
    const topBtn = document.getElementById('generate-btn')
    const emptyBtn = document.getElementById('btn-generate-empty')
    ;[topBtn, emptyBtn].forEach((b) => {
      if (b) {
        b.disabled = true
        b.textContent = 'Generating…'
      }
    })
    try {
      await fetch('/api/this-month/generate-now', { method: 'POST' })
      await load()
    } finally {
      if (topBtn) {
        topBtn.disabled = false
        topBtn.textContent = 'Generate plan'
      }
    }
  }

  async function deletePlan() {
    if (!currentPlan?.id) return
    if (!window.confirm('Delete this proposed plan?')) return
    try {
      await fetch(`/api/this-month/plan/${encodeURIComponent(currentPlan.id)}`, {
        method: 'DELETE'
      })
      await load()
    } catch {}
  }

  document.getElementById('refresh-btn')?.addEventListener('click', () => location.reload())
  document.getElementById('generate-btn')?.addEventListener('click', generatePlan)

  load()
})()

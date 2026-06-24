/**
 * /deployment — Wealth Command Center (auto-analyze on load).
 */
;(function () {
  'use strict'

  let lastPlan = null
  let lastAuto = null
  let ctx = null

  const MONEY_ICONS = {
    SLEEPING: '\uD83D\uDCA4',
    INVESTED: '\u26A1',
    INDIA: '\uD83C\uDDEE\uD83C\uDDF3',
    LOCKED: '\uD83D\uDD12'
  }

  const fmtCzk = (n) =>
    new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 }).format(
      Math.round(Number(n) || 0)
    ) + ' Kč'

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function monthYearTitle() {
    const d = new Date()
    return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  }

  function platformBadgesHtml(a) {
    const p = a.platforms || {}
    const parts = []
    if (p.george) parts.push('<span class="badge badge-positive">George</span>')
    else if (p.degiro) {
      parts.push('<span class="badge" style="background:var(--color-warning-muted,#fef3c7);color:var(--color-warning,#b45309)">Degiro</span>')
    }
    if (!p.george && !p.degiro && p.ibkr) {
      parts.push('<span class="badge badge-neutral">New broker</span>')
    }
    return parts.length
      ? `<div class="deployment-platform-badges">${parts.join(' ')}</div>`
      : ''
  }

  function renderDeploymentXRay(x) {
    const el = document.getElementById('deployment-xray-insight')
    if (!el) return
    if (!x || x.trueEquityPct == null) {
      el.hidden = true
      el.textContent = ''
      return
    }
    const eq = Number(x.trueEquityPct) || 0
    const gap = Number(x.equityGap) || 0
    const target = Math.round((eq + gap) * 10) / 10
    const total = Number(x.totalCzk) || 0
    const deployKc = gap > 0 && total > 0 ? Math.round((gap / 100) * total) : 0
    el.hidden = false
    el.className =
      'wealth-xray-insight' + (eq < 10 ? ' wealth-xray-insight--critical' : '')
    el.textContent =
      `True portfolio equity: ${eq.toFixed(1)}% | Target: ${target}% | Gap: ${gap.toFixed(1)}pp` +
      (deployKc > 0 ? ` (${fmtCzk(deployKc)})` : '')
  }

  function renderMoneyStatus(cards) {
    const root = document.getElementById('money-status-section')
    if (!root || !cards?.length) return
    root.innerHTML = cards
      .map(
        (c) => `
      <div class="wealth-money-card" data-money-id="${esc(c.id)}">
        <span class="wealth-money-card__icon" aria-hidden="true">${MONEY_ICONS[c.id] || ''}</span>
        <div class="wealth-money-card__label">${esc(c.label)}</div>
        <div class="wealth-money-card__amount">${fmtCzk(c.amountCzk)}</div>
        <div class="wealth-money-card__subtitle">${esc(c.subtitle)}</div>
        <div class="wealth-money-card__meta">${esc(c.meta)}</div>
      </div>`
      )
      .join('')
  }

  function renderTimingBanner(analysis) {
    const el = document.getElementById('timing-banner')
    if (!el || !analysis) return
    const v = analysis.timingVerdict || 'GOOD_TIME'
    const cls =
      v === 'WAIT' ? 'wait' : v === 'CAUTION' ? 'caution' : 'good'
    const title =
      v === 'WAIT'
        ? 'Consider waiting — market conditions'
        : v === 'CAUTION'
          ? 'Deploy gradually (DCA)'
          : 'Good time to deploy'
    el.hidden = false
    el.className = `wealth-timing-banner wealth-timing-banner--${cls}`
    el.innerHTML =
      `<strong>${esc(title)}</strong><span>${esc(analysis.timingReason || '')}</span>`
  }

  function unwrapApiData(json, label) {
    if (!json || json.success !== true) {
      throw new Error(json?.error || `${label} failed`)
    }
    let plan = json.data
    if (plan?.data && Array.isArray(plan.data.recommendations)) {
      plan = plan.data
    }
    return plan
  }

  function hideAnalysisLoading() {
    const loading = document.getElementById('analysis-loading')
    if (loading) {
      loading.hidden = true
      loading.style.display = 'none'
    }
  }

  function showAnalysisError(message) {
    hideAnalysisLoading()
    const loading = document.getElementById('analysis-loading')
    if (loading) {
      loading.hidden = false
      loading.style.display = ''
      loading.textContent = String(message || 'Analysis failed')
    }
  }

  function allocListHtml(allocations) {
    if (!allocations?.length) return '<p class="text-tertiary">No fund allocations in this card.</p>'
    return (
      '<ul class="wealth-alloc-list">' +
      allocations
        .map(
          (a) =>
            `<li><strong>${esc(a.fundName)}</strong> ${fmtCzk(a.amountCzk)}` +
            platformBadgesHtml(a) +
            `<span class="text-tertiary"> — ${esc(a.goalName || a.rationale || '')}</span></li>`
        )
        .join('') +
      '</ul>'
    )
  }

  function allocTableHtml(allocations) {
    if (!allocations?.length) {
      return '<p class="text-tertiary">No fund allocations in this plan.</p>'
    }
    return (
      '<table class="data-table wealth-alloc-table"><thead><tr><th>Fund</th><th>Amount</th><th>Goal / note</th></tr></thead><tbody>' +
      allocations
        .map(
          (a) =>
            `<tr><td>${esc(a.fundName)}${platformBadgesHtml(a)}</td><td class="num">${fmtCzk(a.amountCzk)}</td><td>${esc(a.goalName || a.rationale || '')}</td></tr>`
        )
        .join('') +
      '</tbody></table>'
    )
  }

  function reasoningPanelHtml(plan, auto, card) {
    const safeAuto = auto || {}
    const allocations = card.allocations?.length ? card.allocations : plan.allocations || []
    const fundsTab = allocations
      .map((a) => {
        return (
          `<div class="wealth-reason-block"><h4>${esc(a.fundName)} <span class="text-tertiary">${esc(a.isin)}</span></h4>` +
          `<p>${esc(a.rationale || a.diversificationContribution)}</p>` +
          `<p class="text-sm text-secondary">Expected return ~${esc(String(a.expectedReturn))}% · ${esc(a.riskLevel)}</p>` +
          platformBadgesHtml(a) +
          '</div>'
        )
      })
      .join('')

    const timingTab =
      `<p><strong>Macro:</strong> ${esc(safeAuto.macroContext || '')}</p>` +
      `<p><strong>Verdict:</strong> ${esc(safeAuto.timingVerdict || '')} — ${esc(safeAuto.timingReason || '')}</p>` +
      `<p><strong>Horizon:</strong> ${esc(plan.timeHorizon || '')}</p>` +
      `<p class="text-secondary">${esc(safeAuto.learningContext || '')}</p>`

    const goalsTab =
      (plan.goalImpact || []).length === 0
        ? '<p class="text-tertiary">No goal timeline shift in this plan.</p>'
        : `<table class="data-table"><thead><tr><th>Goal</th><th>Progress</th><th>Months saved</th></tr></thead><tbody>` +
          plan.goalImpact
            .map(
              (g) =>
                `<tr><td>${esc(g.goalName)}</td><td class="num">${g.currentProgressPct}% → ${g.afterDeploymentPct}%</td><td class="num">${g.monthsSaved}</td></tr>`
            )
            .join('') +
          '</tbody></table>'

    const wisdomTab =
      (plan.wisdomInsights || [])
        .concat(safeAuto.wisdomHighlights || [])
        .map((w) => `<div class="wealth-wisdom-line"><p>${esc(w)}</p></div>`)
        .join('') || '<p class="text-tertiary">Standard balanced rules applied.</p>'

    const scenTab = (plan.scenarios || [])
      .map(
        (s) =>
          `<div class="wealth-scenario-row"><strong>${esc(s.label)}</strong> — 10yr ${fmtCzk(s.expectedReturn10yr)} · risk ${s.riskScore}/100 · div ${s.diversificationScore}/100</div>`
      )
      .join('')

    const uid = 'r-' + card.priority
    return (
      `<details class="wealth-reasoning-details"><summary>See full reasoning</summary>` +
      `<div class="wealth-tabs" data-tabs="${uid}">` +
      `<div class="wealth-tabs__nav">` +
      [
        ['funds', 'Why these funds'],
        ['timing', 'Timing analysis'],
        ['goals', 'Goal impact'],
        ['wisdom', 'Wisdom applied'],
        ['scenarios', 'Scenarios']
      ]
        .map(
          ([t, label], i) =>
            `<button type="button" class="wealth-tabs__btn${i === 0 ? ' is-active' : ''}" data-tab="${uid}-${t}">${esc(label)}</button>`
        )
        .join('') +
      `</div>` +
      `<div class="wealth-tabs__panel is-active" id="${uid}-funds">${fundsTab}</div>` +
      `<div class="wealth-tabs__panel" id="${uid}-timing">${timingTab}</div>` +
      `<div class="wealth-tabs__panel" id="${uid}-goals">${goalsTab}</div>` +
      `<div class="wealth-tabs__panel" id="${uid}-wisdom">${wisdomTab}</div>` +
      `<div class="wealth-tabs__panel" id="${uid}-scenarios">${scenTab || '<p class="text-tertiary">—</p>'}</div>` +
      '</div></details>'
    )
  }

  function bindTabs(root) {
    root.querySelectorAll('.wealth-tabs').forEach((wrap) => {
      const buttons = wrap.querySelectorAll('.wealth-tabs__btn')
      buttons.forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-tab')
          buttons.forEach((b) => b.classList.remove('is-active'))
          btn.classList.add('is-active')
          wrap.querySelectorAll('.wealth-tabs__panel').forEach((p) => {
            p.classList.toggle('is-active', p.id === id)
          })
        })
      })
    })
  }

  function recommendationCardHtml(plan, auto, card) {
    const p = Number(card.priority) || 1
    const urg = String(card.urgency || 'MEDIUM').toLowerCase()
    const borderCls = ['', 'wealth-rec-card--p1', 'wealth-rec-card--p2', 'wealth-rec-card--p3']
    const badgeCls =
      urg === 'high' ? 'negative' : urg === 'low' ? 'neutral' : 'warning'
    const allocs =
      card.allocations?.length > 0
        ? card.allocations
        : p === 1
          ? plan.allocations || []
          : []

    let body = ''
    if (p === 1) {
      body =
        `<h3 class="wealth-rec-card__title wealth-rec-card__title--lg">${esc(card.headline)}</h3>` +
        `<p class="wealth-rec-card__why">${esc(card.why)}</p>` +
        allocTableHtml(allocs) +
        (card.goalImpactSummary
          ? `<p class="wealth-rec-card__goal-impact"><strong>Goal impact:</strong> ${esc(card.goalImpactSummary)}</p>`
          : '') +
        (plan.id
          ? `<button type="button" class="btn btn-primary wealth-approve-btn" data-plan-id="${esc(plan.id)}">Approve this plan</button>`
          : '') +
        reasoningPanelHtml(plan, auto, card)
    } else if (p === 2) {
      body =
        `<h3 class="wealth-rec-card__title">${esc(card.headline)}</h3>` +
        `<p class="wealth-rec-card__why">${esc(card.why)}</p>` +
        `<p class="wealth-rec-card__india-link"><a href="#india-deployment-card">See India deployment options below</a></p>`
    } else {
      body =
        `<h3 class="wealth-rec-card__title">${esc(card.headline)}</h3>` +
        `<p class="wealth-rec-card__why">${esc(card.why)}</p>`
    }

    return (
      `<article class="wealth-rec-card ${borderCls[p] || 'wealth-rec-card--p3'}">` +
      `<div class="wealth-rec-card__head">` +
      `<span class="wealth-rec-card__num">${p}</span>` +
      `<span class="badge badge-${badgeCls}">${esc(card.urgency)}</span>` +
      '</div>' +
      body +
      '</article>'
    )
  }

  function renderRecommendations(plan) {
    const root = document.getElementById('recommendations-root')
    hideAnalysisLoading()
    if (!root) return
    root.hidden = false
    root.removeAttribute('hidden')
    root.style.display = ''

    const auto = plan.autoAnalysis
    const cards = plan.recommendations || []
    const narrative = plan.recommendation
      ? `<p class="wealth-plan-narrative text-secondary">${esc(plan.recommendation)}</p>`
      : ''

    root.innerHTML =
      narrative +
      (cards.length
        ? cards.map((card) => recommendationCardHtml(plan, auto, card)).join('')
        : '<p class="text-tertiary">No recommendations returned.</p>')

    bindTabs(root)
    root.querySelectorAll('.wealth-approve-btn').forEach((btn) => {
      btn.addEventListener('click', onApprove)
    })
  }

  function renderIndia(plan) {
    const el = document.getElementById('india-options')
    const sub = document.getElementById('india-subtitle')
    if (!el) return
    if (!plan?.indiaOptions?.length) {
      el.innerHTML = '<p class="text-tertiary">No India data available.</p>'
      return
    }
    if (sub) sub.textContent = esc(plan.indiaRecommendation?.slice(0, 120) || 'Three options compared')
    const rec = String(plan.indiaRecommendation || '').toLowerCase()
    el.innerHTML =
      `<p class="text-secondary mb-4">${esc(plan.indiaRecommendation)}</p>` +
      plan.indiaOptions
        .map((o) => {
          const highlight =
            rec.includes(o.id.toLowerCase()) ||
            rec.includes('repatriat') && o.id === 'REPATRIATE' ||
            rec.includes('nre') && o.id === 'NRE_FD' ||
            rec.includes('nifty') && o.id === 'NIFTY50'
          return (
            `<div class="wealth-india-option${highlight ? ' wealth-india-option--highlight' : ''}">` +
            (highlight ? '<span class="badge badge-positive">PIE pick</span> ' : '') +
            `<h3 class="card-title" style="font-size:var(--text-base)">${esc(o.label)}</h3>` +
            `<p class="text-secondary">${esc(o.detail)}</p>` +
            `<p><strong>${Math.round(o.amountInr).toLocaleString('en-IN')} INR</strong> (~${fmtCzk(o.amountCzk)}) · ~${o.expectedReturnPct}%</p>` +
            '</div>'
          )
        })
        .join('')
  }

  function fillAdvancedForm(data) {
    const input = data.inputUsed || {}
    const availEl = document.getElementById('available-czk')
    const bufEl = document.getElementById('keep-buffer')
    if (availEl) availEl.value = String(input.availableCzk ?? data.availableCzk ?? 0)
    if (bufEl) bufEl.value = String(input.keepBufferCzk ?? data.keepingCzk ?? 0)
    const th = document.getElementById('time-horizon')
    const pm = document.getElementById('priority-mode')
    const rt = document.getElementById('risk-tolerance')
    if (th && input.timeHorizon) th.value = input.timeHorizon
    if (pm && input.priorityMode) pm.value = input.priorityMode
    if (rt && input.riskTolerance) rt.value = input.riskTolerance
    updateDeployHint()
    const hint = document.getElementById('buffer-hint')
    if (hint && ctx) {
      const floor = Number(ctx.bufferFloorCzk) || 0
      const suggested = Number(ctx.suggestedBufferCzk) || floor
      hint.textContent =
        suggested > floor
          ? `Buffer = 40% of surplus above emergency (${fmtCzk(suggested)}). Floor: ${fmtCzk(floor)}.`
          : 'Buffer = 3 months expenses + safety margin'
    }
  }

  function updateDeployHint() {
    const avail = Number(document.getElementById('available-czk')?.value || 0)
    const buf = Number(document.getElementById('keep-buffer')?.value || 0)
    const el = document.getElementById('deploy-amount-hint')
    if (el) el.textContent = `Deploy this much: ${fmtCzk(Math.max(0, avail - buf))}`
  }

  function applyAutoData(plan) {
    lastPlan = plan
    lastAuto = plan.autoAnalysis
    const n = plan.autoAnalysis?.wisdomStrategyCount || 24
    const titleEl = document.getElementById('analysis-title')
    const subEl = document.getElementById('analysis-subtitle')
    if (titleEl) {
      titleEl.textContent = 'PIE WEALTH ANALYSIS — ' + monthYearTitle()
    }
    if (subEl) {
      subEl.textContent = `Based on your accounts, goals, macro conditions, and ${n} financial wisdom strategies`
    }
    if (plan.moneyStatus?.length) renderMoneyStatus(plan.moneyStatus)
    renderTimingBanner(plan.autoAnalysis)
    renderRecommendations(plan)
    renderIndia(plan)
    fillAdvancedForm(plan)
  }

  async function loadContextFast() {
    const res = await fetch('/api/deployment/context')
    const json = await res.json()
    const data = unwrapApiData(json, 'Context')
    ctx = data
    if (data.moneyStatus?.length) renderMoneyStatus(data.moneyStatus)
    renderDeploymentXRay(data.totalPortfolioXRay)
    fillAdvancedForm({
      inputUsed: {
        availableCzk: ctx.totalSleepingCzk ?? ctx.sleepingMoneyCzk,
        keepBufferCzk: ctx.suggestedBufferCzk
      },
      availableCzk: ctx.totalSleepingCzk,
      keepingCzk: ctx.suggestedBufferCzk
    })
    return data
  }

  async function loadAutoRecommend() {
    const res = await fetch('/api/deployment/auto-recommend')
    const json = await res.json()
    console.log('[WCC] auto-recommend response:', json)
    const plan = unwrapApiData(json, 'Auto-recommend')
    try {
      applyAutoData(plan)
    } catch (err) {
      console.error('[WCC] applyAutoData failed:', err)
      showAnalysisError(err.message || 'Render failed')
      throw err
    }
    return plan
  }

  async function onRegenerate(e) {
    e.preventDefault()
    const btn = document.getElementById('regenerate-plan-btn')
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Regenerating…'
    }
    try {
      const body = {
        availableCzk: Number(document.getElementById('available-czk')?.value || 0),
        keepBufferCzk: Number(document.getElementById('keep-buffer')?.value || 0),
        timeHorizon: document.getElementById('time-horizon')?.value,
        priorityMode: document.getElementById('priority-mode')?.value,
        riskTolerance: document.getElementById('risk-tolerance')?.value
      }
      const res = await fetch('/api/deployment/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Plan failed')
      lastPlan = json.data
      const detail = document.getElementById('custom-plan-detail')
      if (detail) {
        detail.classList.remove('hidden')
        detail.innerHTML =
          `<p class="text-secondary">${esc(json.data.recommendation)}</p>` +
          allocListHtml(json.data.allocations) +
          `<button type="button" class="btn btn-primary btn-sm mt-2 wealth-approve-btn" data-plan-id="${esc(json.data.id)}">Approve this plan</button>`
        detail.querySelector('.wealth-approve-btn')?.addEventListener('click', onApprove)
      }
      renderIndia(json.data)
      if (window.PieIntelligenceUi?.toast) {
        window.PieIntelligenceUi.toast('Custom plan generated', 'success')
      }
    } catch (err) {
      if (window.PieIntelligenceUi?.toast) {
        window.PieIntelligenceUi.toast(err.message || 'Failed', 'error')
      }
    } finally {
      if (btn) {
        btn.disabled = false
        btn.textContent = 'Regenerate with custom parameters'
      }
    }
  }

  async function onApprove(ev) {
    const planId = ev.currentTarget?.getAttribute('data-plan-id') || lastPlan?.id
    if (!planId) return
    const btn = ev.currentTarget
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Approving…'
    }
    try {
      const res = await fetch(`/api/deployment/execute/${encodeURIComponent(planId)}`, {
        method: 'POST'
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Approve failed')
      if (window.PieIntelligenceUi?.toast) {
        window.PieIntelligenceUi.toast(json.data?.message || 'Plan approved', 'success')
      }
      if (btn) btn.textContent = 'Approved'
      loadDeploymentHistory()
    } catch (err) {
      if (window.PieIntelligenceUi?.toast) {
        window.PieIntelligenceUi.toast(err.message || 'Approve failed', 'error')
      }
      if (btn) {
        btn.disabled = false
        btn.textContent = 'Approve this plan'
      }
    }
  }

  function formatPlanMonth(iso) {
    if (!iso) return '—'
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return '—'
    return d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  }

  function planStatusLabel(status) {
    const s = String(status || 'DRAFT').toUpperCase()
    if (s === 'EXECUTED') return 'Executed'
    if (s === 'APPROVED') return 'Approved'
    return 'Pending'
  }

  function renderDeploymentHistory(items) {
    const root = document.getElementById('deployment-history-list')
    const section = document.getElementById('deployment-history-section')
    if (!root) return
    const rows = (items || []).slice(0, 3)
    if (!rows.length) {
      if (section) section.hidden = true
      return
    }
    if (section) section.hidden = false
    root.innerHTML = rows
      .map((row) => {
        const plan = row.plan || row
        const fundCount = (plan.allocations || []).filter((a) => a.isin && a.isin !== 'BUFFER').length
        const amount = plan.deployingCzk ?? 0
        const label = formatPlanMonth(row.createdAt || plan.createdAt)
        const status = planStatusLabel(row.status)
        const planId = row.id || plan.id
        return (
          '<div class="wealth-deploy-history-row">' +
          '<div class="wealth-deploy-history-row__main">' +
          `<span class="wealth-deploy-history-row__title">${esc(label)}</span>` +
          `<span class="wealth-deploy-history-row__meta">${fmtCzk(amount)} · ${fundCount} fund${fundCount === 1 ? '' : 's'} · ${esc(status)}</span>` +
          '</div>' +
          `<button type="button" class="btn btn-ghost btn-sm wealth-deploy-history-view" data-plan-id="${esc(planId)}">View</button>` +
          '</div>'
        )
      })
      .join('')
    root.querySelectorAll('.wealth-deploy-history-view').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-plan-id')
        const row = rows.find((r) => (r.id || r.plan?.id) === id)
        if (row?.plan) {
          applyAutoData({
            ...row.plan,
            autoAnalysis: lastAuto,
            recommendations: row.plan.recommendations || lastPlan?.recommendations
          })
        }
        document.getElementById('analysis-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    })
  }

  async function loadDeploymentHistory() {
    const root = document.getElementById('deployment-history-list')
    if (!root) return
    try {
      const res = await fetch('/api/deployment/plans')
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Plans failed')
      renderDeploymentHistory(json.data || [])
    } catch (e) {
      root.innerHTML = `<p class="text-tertiary">${esc(e.message || 'Could not load history')}</p>`
    }
  }

  let lastRebalancer = null

  function switchWealthTab(tab) {
    const command = document.getElementById('wealth-panel-command')
    const rebalancer = document.getElementById('wealth-panel-rebalancer')
    document.querySelectorAll('.wealth-tab').forEach((b) => {
      b.classList.toggle('wealth-tab--active', b.getAttribute('data-wealth-tab') === tab)
    })
    if (command) command.hidden = tab !== 'command'
    if (rebalancer) rebalancer.hidden = tab !== 'rebalancer'
    if (tab === 'rebalancer') {
      if (!lastRebalancer) loadRebalancerAnalysis()
      else loadRebalancerHistory()
    }
  }

  function driftStatHtml(label, currentPct, targetPct, driftPp) {
    const warn = Math.abs(Number(driftPp) || 0) > 10
    const v = Number(driftPp) || 0
    const deltaSign = v > 0 ? '+' : v < 0 ? '−' : ''
    const deltaAbs = Math.abs(v).toFixed(1)
    return (
      `<div class="rebalancer-drift-stat${warn ? ' rebalancer-drift-stat--warn' : ''}">` +
      `<div class="rebalancer-drift-stat-label">${esc(label)}</div>` +
      `<div class="rebalancer-drift-stat-value">${Number(currentPct || 0).toFixed(1)}%</div>` +
      `<div class="rebalancer-drift-stat-target">/ ${Number(targetPct || 0).toFixed(0)}% target</div>` +
      `<div class="rebalancer-drift-stat-delta${warn ? ' rebalancer-drift-stat-delta--warn' : ''}">${deltaSign}${deltaAbs}pp</div>` +
      '</div>'
    )
  }

  function renderRebalancerDrift(d) {
    const body = document.getElementById('rebalancer-drift-body')
    const sub = document.getElementById('rebalancer-drift-subtitle')
    if (!body || !d) return
    const drift = d.drift || {}
    // eslint-disable-next-line no-console
    console.log('[rebalancer] drift data:', drift)
    if (sub) {
      sub.textContent = drift.needsRebalancing
        ? `Rebalancing needed — urgency ${drift.urgency || 'MEDIUM'}`
        : 'Portfolio within drift tolerance'
    }
    body.innerHTML =
      '<div class="rebalancer-drift-grid">' +
      driftStatHtml('Equity', drift.currentEquityPct, drift.targetEquityPct, drift.equityDrift) +
      driftStatHtml('Bonds', drift.currentBondsPct, drift.targetBondsPct, drift.bondsDrift) +
      driftStatHtml('Cash', drift.currentCashPct, drift.targetCashPct, drift.cashDrift) +
      '</div>' +
      `<p class="text-secondary" style="font-size:var(--text-sm)">Czech funds only: ${fmtCzk(drift.totalPortfolioCzk || 0)} total · threshold ${Number(drift.driftThreshold || 10)}pp</p>`
  }

  function renderRebalancerHistory(entries) {
    const root = document.getElementById('rebalancer-history-body')
    if (!root) return
    const list = Array.isArray(entries) ? entries.slice(0, 5) : []
    if (!list.length) {
      root.innerHTML = '<p class="text-tertiary">No rebalancing actions recorded yet.</p>'
      return
    }
    const rows = list
      .map((e) => {
        const actions = Array.isArray(e.actions) ? e.actions : []
        const sell = actions.find((a) => a && a.type === 'SELL_MICRO')
        const date = (e.executedAt || '').slice(0, 10)
        const name = sell?.fundName || sell?.isin || 'SIP redirect'
        const amt = sell?.amountCzk != null ? fmtCzk(sell.amountCzk) : '—'
        const tax = sell?.taxCzk != null ? fmtCzk(sell.taxCzk) : '—'
        return (
          `<tr><td>${esc(date)}</td><td>${esc(String(sell?.type || 'RECORD'))}</td>` +
          `<td>${esc(name)}</td><td>${esc(amt)}</td><td>${esc(tax)}</td>` +
          `<td><span class="badge badge-neutral">Recorded</span></td></tr>`
        )
      })
      .join('')
    root.innerHTML =
      '<table class="data-table" style="width:100%;font-size:var(--text-sm)">' +
      '<thead><tr><th>Date</th><th>Action</th><th>Fund</th><th>Amount</th><th>Tax</th><th>Status</th></tr></thead>' +
      `<tbody>${rows}</tbody></table>`
  }

  async function loadRebalancerHistory() {
    const root = document.getElementById('rebalancer-history-body')
    if (!root) return
    try {
      const res = await fetch('/api/rebalancer/history')
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'History failed')
      renderRebalancerHistory(json.data)
    } catch (e) {
      root.innerHTML = `<p class="text-tertiary">${esc(e.message || 'Could not load history')}</p>`
    }
  }

  function renderRebalancerTax(tax) {
    const body = document.getElementById('rebalancer-tax-body')
    const sub = document.getElementById('rebalancer-tax-subtitle')
    if (!body || !tax) return
    if (sub) {
      sub.textContent = tax.allInWindow
        ? `${tax.daysUntilTaxFree || 0} days until earliest tax-free date`
        : 'Some positions may be tax-free'
    }
    body.innerHTML =
      `<p class="text-secondary" style="font-size:var(--text-sm)">${esc(tax.message || '')}</p>` +
      (tax.taxFreeDate
        ? `<p style="margin-top:var(--space-2);font-size:var(--text-sm)"><strong>Tax-free from:</strong> ${esc(tax.taxFreeDate)}</p>`
        : '')
  }

  function renderRebalancerConsolidation(items) {
    const body = document.getElementById('rebalancer-consolidation-body')
    const sub = document.getElementById('rebalancer-consolidation-subtitle')
    const list = items || []
    if (sub) sub.textContent = `${list.length} item(s) flagged`
    if (!body) return
    if (!list.length) {
      body.innerHTML = '<p class="text-tertiary">No consolidation flags.</p>'
      return
    }
    body.innerHTML = list
      .map(
        (c) =>
          `<div class="rebalancer-consolidation-item">` +
          `<strong>${esc(c.fundName || c.isin)}</strong> ` +
          `<span class="badge badge-${c.type === 'MICRO_HOLDING' ? 'warning' : 'neutral'}">${esc(c.type || '')}</span>` +
          `<div class="text-secondary" style="margin-top:4px">${esc(c.recommendation || '')}</div>` +
          (c.taxImpactCzk != null
            ? `<div class="text-tertiary" style="font-size:var(--text-xs)">Est. tax: ${fmtCzk(c.taxImpactCzk)}</div>`
            : '') +
          '</div>'
      )
      .join('')
  }

  function renderRebalancerPlan(plan) {
    const body = document.getElementById('rebalancer-plan-body')
    const sub = document.getElementById('rebalancer-plan-subtitle')
    if (!body || !plan) return
    if (sub) {
      sub.textContent = `${plan.mode || '—'} · ~${plan.estimatedMonthsToBalance || '?'} month(s) to balance`
    }
    const actions = (plan.actions || [])
      .map(
        (a) =>
          `<li><strong>${esc(a.type || '')}</strong>: ${esc(a.reason || '')}` +
          (a.monthlyCzk ? ` (${fmtCzk(a.monthlyCzk)}/mo)` : '') +
          '</li>'
      )
      .join('')
    const micro = (plan.microHoldingActions || [])
      .map(
        (a) =>
          `<li><strong>Micro sell</strong> ${esc(a.fundName || a.isin)} — ${fmtCzk(a.amountCzk)} ` +
          `(tax ~${fmtCzk(a.taxCzk || 0)})</li>`
      )
      .join('')
    const proj = plan.projectedDriftAfter || {}
    body.innerHTML =
      `<p class="text-secondary">${esc(plan.reason || '')}</p>` +
      (actions ? `<ul style="margin:var(--space-3) 0;padding-left:1.2rem;font-size:var(--text-sm)">${actions}</ul>` : '') +
      (micro
        ? `<p style="font-weight:600;font-size:var(--text-sm)">Micro-holding sells</p><ul style="padding-left:1.2rem;font-size:var(--text-sm)">${micro}</ul>`
        : '') +
      `<p class="text-tertiary" style="font-size:var(--text-xs);margin-top:var(--space-3)">Projected: equity ${Number(proj.equityPct || 0).toFixed(0)}% · bonds ${Number(proj.bondsPct || 0).toFixed(0)}% · cash ${Number(proj.cashPct || 0).toFixed(0)}%</p>`
  }

  async function loadRebalancerAnalysis() {
    const body = document.getElementById('rebalancer-drift-body')
    if (body) body.innerHTML = '<p class="text-tertiary">Loading rebalancer analysis…</p>'
    try {
      const res = await fetch('/api/rebalancer/analysis')
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Analysis failed')
      lastRebalancer = json.data
      renderRebalancerDrift(json.data)
      renderRebalancerTax(json.data.taxSituation)
      renderRebalancerConsolidation(json.data.consolidation)
      renderRebalancerPlan(json.data.rebalancePlan)
      loadRebalancerHistory()
      const btn = document.getElementById('rebalancer-execute-btn')
      const micro = json.data?.rebalancePlan?.microHoldingActions || []
      if (btn) btn.disabled = micro.length === 0
    } catch (e) {
      if (body) body.innerHTML = `<p class="text-tertiary">${esc(e.message || 'Failed')}</p>`
    }
  }

  async function onExecuteMicroSells() {
    const micro = lastRebalancer?.rebalancePlan?.microHoldingActions || []
    if (!micro.length) return
    const btn = document.getElementById('rebalancer-execute-btn')
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Recording…'
    }
    try {
      const res = await fetch('/api/rebalancer/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions: micro })
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Execute failed')
      alert(json.data?.message || 'Recorded. Regenerate This Month plan to apply SELL rows.')
      await loadRebalancerAnalysis()
    } catch (e) {
      alert(e.message || 'Execute failed')
    } finally {
      if (btn) {
        btn.disabled = false
        btn.textContent = 'Execute micro-sells'
      }
    }
  }

  async function init() {
    document.querySelectorAll('.wealth-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchWealthTab(btn.getAttribute('data-wealth-tab') || 'command'))
    })
    document.getElementById('rebalancer-execute-btn')?.addEventListener('click', onExecuteMicroSells)

    document.getElementById('deployment-form')?.addEventListener('submit', onRegenerate)
    document.getElementById('refresh-btn')?.addEventListener('click', () => location.reload())
    ;['available-czk', 'keep-buffer'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', updateDeployHint)
    })

    loadDeploymentHistory()

    loadContextFast().catch((e) => {
      console.error('[WCC] context failed:', e)
      const root = document.getElementById('money-status-section')
      if (root) {
        root.innerHTML = `<p class="text-tertiary">${esc(e.message || 'Context failed')}</p>`
      }
    })

    loadAutoRecommend().catch((e) => {
      console.error('[WCC] auto-recommend failed:', e)
      showAnalysisError(e.message || 'Analysis failed')
    })
  }

  init()
})()

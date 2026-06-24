/**
 * /goals — Life goals dashboard (PIE V7).
 * APIs: /api/goals, /api/goals/scenarios, /api/goals/allocation
 */
;(function () {
  'use strict'

  const EUR_SALARY_CZK = 109500
  const EUR_SALARY_LABEL = 'EUR salary (NL/DE)'

  const CATEGORY_ICON = {
    EMERGENCY: '🚨',
    VEHICLE: '🚗',
    PROPERTY: '🏠',
    MARRIAGE: '💍',
    WEALTH: '📈',
    EDUCATION: '🎓',
    TRAVEL: '✈️',
    OTHER: '🎯'
  }

  const STRATEGY_VEHICLE = {
    CASH_SAVE: 'Czech savings account',
    LIQUID_FUND: 'Sporoinvest or short-term bond fund',
    BALANCED_FUND: 'ERSTE Balanced or Sporobond mix',
    EQUITY_FUND: 'Vanguard S&P500 or Top Stocks',
    LOAN_PLUS_INVEST: 'Invest in Balanced fund, use returns for EMI'
  }

  const ON_TRACK_CLASS = {
    AHEAD: 'goals-badge--ahead',
    ON_TRACK: 'goals-badge--on-track',
    BEHIND: 'goals-badge--behind',
    AT_RISK: 'goals-badge--risk',
    COMPLETED: 'goals-badge--completed'
  }

  const PROGRESS_CLASS = {
    AHEAD: 'goals-progress--ahead',
    ON_TRACK: 'goals-progress--on-track',
    BEHIND: 'goals-progress--behind',
    AT_RISK: 'goals-progress--at-risk',
    COMPLETED: 'goals-progress--completed'
  }

  let state = {
    goals: [],
    projections: [],
    realityChecks: [],
    scenarios: null,
    allocation: null,
    scenarioView: 'current',
    wisdomByGoalId: {},
    monteCarlo: null,
    monteCarloLoading: false
  }

  const fmtCzk = (n) =>
    new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 }).format(
      Math.round(Number(n) || 0)
    ) + ' Kč'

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

  function dateLabel(d) {
    if (!d) return '—'
    const dt = new Date(d)
    if (Number.isNaN(dt.getTime())) return '—'
    return dt.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
  }

  function projectionFor(goalId) {
    return state.projections.find((p) => p.goalId === goalId) || null
  }

  function scenarioFor(goalName) {
    const rows = state.scenarios?.goals || []
    return rows.find((g) => g.goalName === goalName) || null
  }

  function allocationFor(goalId) {
    const rows = state.allocation?.allocation?.allocations || []
    return rows.find((a) => a.goalId === goalId) || null
  }

  function monteCarloFor(goalId) {
    const rows = state.monteCarlo?.goals || []
    return rows.find((g) => g.goalId === goalId) || null
  }

  function probClass(p) {
    const pct = Number(p) || 0
    if (pct >= 0.85) return 'goals-mc-prob--high'
    if (pct >= 0.6) return 'goals-mc-prob--mid'
    return 'goals-mc-prob--low'
  }

  function monteCarloSectionHtml(goalId) {
    if (state.monteCarloLoading) {
      return (
        '<div class="goals-mc-section">' +
        '<div class="goals-mc-title">Probability analysis</div>' +
        '<div class="goals-mc-skeleton" aria-hidden="true"></div>' +
        '</div>'
      )
    }
    const row = monteCarloFor(goalId)
    if (!row || !row.monteCarlo) return ''

    const mc = row.monteCarlo
    const sp = row.simulationParams || {}
    const pct = Math.round(
      (Number(row.headlineProbability ?? mc.probabilityOnTime ?? mc.probabilityByHorizon) || 0) * 100
    )
    const targetDt = dateLabel(mc.targetDate)
    const headlineLabel = row.headlineLabel || 'Probability of funding by target date'
    const maxM = Math.max(
      Number(mc.p10MonthsToGoal) || 1,
      Number(mc.p50MonthsToGoal) || 1,
      Number(mc.p90MonthsToGoal) || 1,
      Number(mc.conservativeP50MonthsToGoal) || 0,
      1
    )
    const bar = (months, cls) =>
      Math.max(6, Math.round((Math.min(months, maxM * 1.2) / (maxM * 1.2)) * 100))

    let action = ''
    const probForClass =
      Number(row.headlineProbability ?? mc.probabilityOnTime ?? mc.probabilityByHorizon) || 0

    if (probForClass < 0.6 && mc.contributionFor85Pct != null) {
      const extra = Math.max(0, Number(mc.contributionFor85Pct) - Number(row.monthlyContributionCzk || 0))
      action =
        '<p class="goals-mc-action">To reach ~85% probability, increase monthly contribution by ' +
        fmtCzk(extra) +
        '/month.</p>'
    }

    const fundLabel = sp.fundIsin
      ? `Based on: ${sp.fundIsin} return ${Number(sp.expectedAnnualReturn || sp.expectedReturn || 0).toFixed(1)}%, vol ${Number(sp.annualVolatility || sp.volatility || 0).toFixed(1)}%`
      : `Based on: conservative default (${Number(sp.expectedAnnualReturn || 8).toFixed(1)}% return, ${Number(sp.annualVolatility || 15).toFixed(1)}% vol)`

    const recentReturn = Number(sp.expectedAnnualReturn || 0)
    const showReturnCaution =
      String(sp.return1yrSource || '') === 'COMPUTED' && recentReturn > 15
    const cautionHtml = showReturnCaution
      ? '<div class="mc-caution">&#9888; Recent 1yr return (' +
        recentReturn.toFixed(1) +
        '%). Long-term S&P500 average: ~10%/yr. Optimistic scenario uses recent performance; pessimistic uses long-term average.</div>'
      : ''

    let conservativeBar = ''
    if (mc.conservativeP50Date != null && mc.conservativeP50MonthsToGoal != null) {
      conservativeBar =
        '<div class="goals-mc-timeline-row">' +
        '<span class="goals-mc-timeline-label">Conservative (10% LT avg): ' +
        esc(dateLabel(mc.conservativeP50Date)) +
        '</span>' +
        `<div class="goals-mc-timeline-track"><div class="goals-mc-timeline-fill goals-mc-timeline-fill--conservative" style="width:${bar(mc.conservativeP50MonthsToGoal)}%"></div></div>` +
        '</div>'
    }

    return (
      '<div class="goals-mc-section">' +
      '<div class="goals-mc-title">Probability analysis</div>' +
      '<p class="goals-mc-sub">Based on 10,000 simulations (on-time = by plan date; horizon = within 20yr max)</p>' +
      `<p class="goals-mc-prob ${probClass(probForClass)}">${pct}% ${esc(headlineLabel)} (${esc(targetDt)})</p>` +
      (sp.warning ? `<p class="goals-mc-params">${esc(sp.warning)}</p>` : '') +
      '<div class="goals-mc-timeline">' +
      '<div class="goals-mc-timeline-row">' +
      '<span class="goals-mc-timeline-label">Pessimistic (10%): ' +
      esc(dateLabel(mc.p10Date)) +
      '</span>' +
      `<div class="goals-mc-timeline-track"><div class="goals-mc-timeline-fill goals-mc-timeline-fill--p10" style="width:${bar(mc.p10MonthsToGoal)}%"></div></div>` +
      '</div>' +
      '<div class="goals-mc-timeline-row">' +
      '<span class="goals-mc-timeline-label">Expected (50%): ' +
      esc(dateLabel(mc.p50Date)) +
      '</span>' +
      `<div class="goals-mc-timeline-track"><div class="goals-mc-timeline-fill goals-mc-timeline-fill--p50" style="width:${bar(mc.p50MonthsToGoal)}%"></div></div>` +
      '</div>' +
      '<div class="goals-mc-timeline-row">' +
      '<span class="goals-mc-timeline-label">Optimistic (90%): ' +
      esc(dateLabel(mc.p90Date)) +
      '</span>' +
      `<div class="goals-mc-timeline-track"><div class="goals-mc-timeline-fill goals-mc-timeline-fill--p90" style="width:${bar(mc.p90MonthsToGoal)}%"></div></div>` +
      '</div>' +
      conservativeBar +
      '</div>' +
      `<p class="goals-mc-params">${esc(fundLabel)}</p>` +
      cautionHtml +
      action +
      '</div>'
    )
  }

  function monthlyCommitted() {
    return state.goals.reduce((s, g) => s + Number(g.monthlyContributionCzk || 0), 0)
  }

  function onTrackCount() {
    const track = new Set(['AHEAD', 'ON_TRACK', 'COMPLETED'])
    let n = 0
    for (const g of state.goals) {
      const p = projectionFor(g.id)
      if (p && track.has(p.onTrackStatus)) n += 1
    }
    return n
  }

  function scaleFactorLabel() {
    const total = monthlyCommitted()
    if (total <= 0) return ''
    const x = EUR_SALARY_CZK / total
    return `(×${x.toFixed(2)})`
  }

  function formFieldsHtml(prefix) {
    const p = prefix ? prefix + '_' : ''
    return `
      <div class="form-row">
        <div class="form-field">
          <label class="form-field-label" for="${p}name">Goal name</label>
          <input id="${p}name" type="text" class="form-field-input" required />
        </div>
        <div class="form-field">
          <label class="form-field-label" for="${p}category">Category</label>
          <select id="${p}category" class="form-field-select">
            <option value="EMERGENCY">Emergency</option>
            <option value="VEHICLE">Vehicle</option>
            <option value="PROPERTY">Property</option>
            <option value="MARRIAGE">Marriage</option>
            <option value="WEALTH">Wealth</option>
            <option value="EDUCATION">Education</option>
            <option value="TRAVEL">Travel</option>
            <option value="OTHER">Other</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-field-label" for="${p}priority">Priority</label>
          <select id="${p}priority" class="form-field-select">
            <option value="1">1 — Critical</option>
            <option value="2">2 — High</option>
            <option value="3" selected>3 — Medium</option>
            <option value="4">4 — Low</option>
            <option value="5">5 — Optional</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-field-label" for="${p}target">Target amount (CZK)</label>
          <input id="${p}target" type="number" min="0" step="1000" class="form-field-input" required />
        </div>
        <div class="form-field">
          <label class="form-field-label" for="${p}monthly">Monthly contribution (CZK)</label>
          <input id="${p}monthly" type="number" min="0" step="500" class="form-field-input" />
        </div>
        <div class="form-field">
          <label class="form-field-label" for="${p}strategy">Strategy</label>
          <select id="${p}strategy" class="form-field-select">
            <option value="CASH_SAVE">Cash save</option>
            <option value="LIQUID_FUND">Liquid fund</option>
            <option value="BALANCED_FUND">Balanced fund</option>
            <option value="EQUITY_FUND">Equity fund</option>
            <option value="LOAN_PLUS_INVEST">Loan + invest</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-field-label" for="${p}targetDate">Target date (optional)</label>
          <input id="${p}targetDate" type="date" class="form-field-input" />
        </div>
      </div>
      <div class="goals-loan-fields" id="${p}loan-fields" hidden>
        <div class="form-row">
          <div class="form-field">
            <label class="form-field-label" for="${p}loanAmount">Loan amount (CZK)</label>
            <input id="${p}loanAmount" type="number" min="0" class="form-field-input" />
          </div>
          <div class="form-field">
            <label class="form-field-label" for="${p}loanRate">Loan rate (%)</label>
            <input id="${p}loanRate" type="number" min="0" step="0.1" class="form-field-input" />
          </div>
          <div class="form-field">
            <label class="form-field-label" for="${p}loanTerm">Loan term (years)</label>
            <input id="${p}loanTerm" type="number" min="1" max="40" class="form-field-input" />
          </div>
        </div>
      </div>
      <div class="form-field">
        <label class="form-field-label" for="${p}notes">Notes</label>
        <textarea id="${p}notes" class="form-field-input" rows="2"></textarea>
      </div>
      <div class="goals-form-actions">
        <button type="submit" class="btn btn-primary btn-sm">Save goal</button>
      </div>
    `
  }

  function bindLoanToggle(prefix) {
    const strat = document.getElementById(prefix ? prefix + '_strategy' : 'strategy')
    const loan = document.getElementById(prefix ? prefix + '_loan-fields' : 'loan-fields')
    if (!strat || !loan) return
    const sync = () => {
      loan.hidden = strat.value !== 'LOAN_PLUS_INVEST'
    }
    strat.addEventListener('change', sync)
    sync()
  }

  function readForm(prefix) {
    const g = (id) => document.getElementById(prefix ? prefix + '_' + id : id)?.value
    const body = {
      name: g('name'),
      category: g('category'),
      priority: Number(g('priority') || 3),
      targetAmountCzk: Number(g('target') || 0),
      monthlyContributionCzk: Number(g('monthly') || 0),
      strategy: g('strategy'),
      targetDate: g('targetDate') || null,
      notes: g('notes') || null,
      loanEnabled: g('strategy') === 'LOAN_PLUS_INVEST'
    }
    if (body.loanEnabled) {
      body.loanAmountCzk = Number(g('loanAmount') || 0) || null
      body.loanRatePct = Number(g('loanRate') || 0) || null
      body.loanTermYears = Number(g('loanTerm') || 0) || null
    }
    return body
  }

  function fillForm(prefix, goal) {
    const s = (id, v) => {
      const el = document.getElementById(prefix ? prefix + '_' + id : id)
      if (el != null && v != null && v !== undefined) el.value = v
    }
    s('name', goal.name)
    s('category', goal.category)
    s('priority', goal.priority)
    s('target', goal.targetAmountCzk)
    s('monthly', goal.monthlyContributionCzk)
    s('strategy', goal.strategy)
    if (goal.targetDate) {
      const d = new Date(goal.targetDate)
      if (!Number.isNaN(d.getTime())) {
        s(
          'targetDate',
          `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
        )
      }
    }
    s('notes', goal.notes)
    s('loanAmount', goal.loanAmountCzk)
    s('loanRate', goal.loanRatePct)
    s('loanTerm', goal.loanTermYears)
    bindLoanToggle(prefix)
  }

  function renderSummary() {
    const active = state.goals.length
    const committed = monthlyCommitted()
    const onTrack = onTrackCount()
    document.getElementById('goals-summary-card').innerHTML = `
      <div class="hero-stats goals-summary-stats">
        <div class="hero-stat">
          <div class="hero-stat-label">Active goals</div>
          <div class="hero-stat-value">${active}</div>
        </div>
        <div class="hero-stat">
          <div class="hero-stat-label">Monthly committed</div>
          <div class="hero-stat-value">${fmtCzk(committed)}</div>
        </div>
        <div class="hero-stat">
          <div class="hero-stat-label">On track</div>
          <div class="hero-stat-value">${onTrack} of ${active}</div>
        </div>
      </div>
    `
  }

  function renderScenarioToggle() {
    const eurBtn = document.getElementById('goals-scenario-eur-btn')
    if (eurBtn) {
      eurBtn.textContent = `${EUR_SALARY_LABEL} ${scaleFactorLabel()}`
    }
  }

  function renderScenarioNarrative() {
    const el = document.getElementById('goals-scenario-narrative')
    if (!el) return
    const rec = state.scenarios?.recommendation
    if (!rec || !String(rec).trim()) {
      el.hidden = true
      el.textContent = ''
      return
    }
    el.hidden = false
    const U = window.PieIntelligenceUi
    el.textContent = U && U.sanitize ? U.sanitize(rec) : String(rec)
  }

  async function loadWisdomForGoals() {
    const wisdom = {}
    await Promise.allSettled(
      state.goals.map(async (g) => {
        try {
          const res = await fetch('/api/wisdom/goal/' + encodeURIComponent(g.id)).then((r) =>
            r.json()
          )
          if (res?.success && res.data?.insights?.length) {
            wisdom[g.id] = res.data.insights[0]
          }
        } catch {
          /* */
        }
      })
    )
    state.wisdomByGoalId = wisdom
  }

  function goalChannelLabel(goal, alloc) {
    const vehicle = toAscii(alloc?.recommendedVehicle || STRATEGY_VEHICLE[goal.strategy] || '')
    const strat = String(goal.strategy || '').toUpperCase()
    if (strat === 'CASH_SAVE' || strat === 'MARRIAGE') {
      if (vehicle.toLowerCase().includes('savings')) return vehicle
      return 'Transfer to savings'
    }
    if (strat === 'LIQUID_FUND' || strat === 'EQUITY_FUND') {
      if (vehicle.toLowerCase().includes('george') || vehicle.toLowerCase().includes('vanguard')) {
        return `George app (${vehicle})`
      }
      return vehicle ? `George app (${vehicle})` : 'George app'
    }
    if (strat === 'BALANCED_FUND') {
      return vehicle || 'ERSTE Balanced or savings'
    }
    return vehicle || 'Your savings'
  }

  function realityBannerHtml(reality, goal) {
    if (!reality || reality.severity === 'OK') return ''
    const rec = reality.recommendedDate
      ? new Date(reality.recommendedDate).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
      : '—'
    const target = reality.targetDate
      ? new Date(reality.targetDate).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
      : 'target date'
    if (reality.severity === 'IMPOSSIBLE') {
      return (
        '<div class="goals-action-banner goals-action-banner--risk">' +
        `Not achievable by ${esc(target)} at current contribution. Realistic date: ${esc(rec)}. ` +
        `<button type="button" class="btn btn-ghost btn-sm goals-reality-update-btn" data-id="${esc(goal.id)}" data-date="${esc(reality.recommendedDate || '')}">Update target date</button>` +
        '</div>'
      )
    }
    return (
      '<div class="goals-action-banner goals-action-banner--warn">' +
      `Tight. Needs ~130% of current contribution pace for ${esc(target)}.` +
      '</div>'
    )
  }

  function goalActionHtml(goal, p, alloc) {
    const status = String(p?.onTrackStatus || 'ON_TRACK').toUpperCase()
    const pct = Math.min(100, Math.max(0, Number(p?.progressPct || 0)))

    if (status === 'COMPLETED' || pct >= 100) {
      if (goal.category === 'EMERGENCY') {
        return (
          '<div class="goals-action-banner goals-action-banner--done">' +
          'DONE — Emergency fund fully covered by savings. No monthly contribution needed.' +
          '</div>'
        )
      }
      return (
        '<div class="goals-action-banner goals-action-banner--done">' +
        `DONE — ${esc(goal.name)} target reached. No monthly contribution needed.` +
        '</div>'
      )
    }

    const amt =
      alloc && Number(alloc.allocatedCzk) > 0
        ? Number(alloc.allocatedCzk)
        : Number(goal.monthlyContributionCzk || 0)
    if (amt <= 0) return ''

    const channel = goalChannelLabel(goal, alloc)
    return (
      '<p class="goals-card-action">' +
      `<strong>This month:</strong> ${fmtCzk(amt)} → ${esc(channel)}` +
      '</p>'
    )
  }

  function wisdomPanelHtml(goalId) {
    const w = state.wisdomByGoalId[goalId]
    if (!w) return ''
    const U = window.PieIntelligenceUi
    const icon = U && U.sanitize ? U.sanitize(w.icon || '💡') : '💡'
    const headline = escapeHtml(w.headline || w.summary || '')
    const action = w.action ? ' — ' + escapeHtml(w.action) : ''
    return (
      '<div class="goals-wisdom-panel">' +
      '<span aria-hidden="true">' +
      icon +
      '</span> ' +
      headline +
      action +
      '</div>'
    )
  }

  function renderCards() {
    const container = document.getElementById('goals-cards-container')
    if (!container) return

    if (state.goals.length === 0) {
      container.innerHTML = `
        <section class="card">
          <div class="empty-state">
            <div class="empty-state-message">No active goals yet. Click &quot;+ Add Goal&quot; to create one.</div>
          </div>
        </section>
      `
      return
    }

    const sorted = [...state.goals].sort(
      (a, b) => Number(a.priority) - Number(b.priority) || a.name.localeCompare(b.name)
    )

    container.innerHTML = sorted
      .map((goal) => {
        const p = projectionFor(goal.id)
        const sc = scenarioFor(goal.name)
        const alloc = allocationFor(goal.id)
        const icon = goal.icon || CATEGORY_ICON[goal.category] || '🎯'
        const status = p?.onTrackStatus || 'ON_TRACK'
        const badgeCls = ON_TRACK_CLASS[status] || 'goals-badge--on-track'
        const progCls = PROGRESS_CLASS[status] || 'goals-progress--on-track'
        const pct = Math.min(100, Math.max(0, Number(p?.progressPct || 0)))
        const progressHint =
          pct <= 0
            ? '<span class="goals-progress-hint">Not yet started — first contribution this month</span>'
            : ''
        const actionHtml = goalActionHtml(goal, p, alloc)
        const reality = (state.realityChecks || []).find((r) => r.goalId === goal.id)
        const realityBanner = realityBannerHtml(reality, goal)
        const vehicle =
          alloc?.recommendedVehicle ||
          STRATEGY_VEHICLE[goal.strategy] ||
          goal.strategy

        const s1Months = sc?.scenario1Months ?? p?.monthsToTarget ?? '—'
        const s2Months = sc?.scenario2Months ?? '—'
        const s1Date = sc?.scenario1Date || p?.projectedCompletionDate
        const s2Date = sc?.scenario2Date
        const monthsSaved = Number(sc?.monthsSaved || 0)
        const eurFaster = monthsSaved > 0
        const eurLineClass = eurFaster ? 'goals-timeline-eur goals-timeline-eur--fast' : 'goals-timeline-eur'
        const eurSuffix = eurFaster ? '' : monthsSaved === 0 && sc ? ' <span class="goals-timeline-same">(same)</span>' : ''
        const highlightEur = state.scenarioView === 'eur' && eurFaster

        return `
          <article class="card goals-card ${highlightEur ? 'goals-card--eur-highlight' : ''}" data-goal-id="${escapeHtml(goal.id)}">
            <div class="goals-card-header">
              <div class="goals-card-title">
                <span class="goals-card-icon" aria-hidden="true">${escapeHtml(icon)}</span>
                <h2 class="goals-card-name">${escapeHtml(goal.name)}</h2>
              </div>
              <span class="goals-badge ${badgeCls}">${escapeHtml(status.replace('_', ' '))}</span>
            </div>
            <p class="goals-card-target">Target: ${fmtCzk(goal.targetAmountCzk)}</p>
            <div class="goals-progress-wrap">
              <div class="goals-progress-track">
                <div class="goals-progress-fill ${progCls}" style="width:${pct}%"></div>
              </div>
              <span class="goals-progress-pct">${pct.toFixed(1)}%</span>
            </div>
            ${progressHint}
            ${realityBanner}
            ${actionHtml}
            <div class="goals-card-metrics">
              <span>Monthly: <strong>${fmtCzk(goal.monthlyContributionCzk)}</strong></span>
              <span>Needed: <strong>${fmtCzk(p?.monthlyNeeded ?? 0)}</strong></span>
            </div>
            <div class="goals-timelines">
              <div class="goals-timeline-row">
                <span class="goals-timeline-label">Current salary:</span>
                <span>${s1Months} months <span class="goals-timeline-date">(${dateLabel(s1Date)})</span></span>
              </div>
              <div class="goals-timeline-row ${eurLineClass}">
                <span class="goals-timeline-label">${escapeHtml(EUR_SALARY_LABEL)}:</span>
                <span>${s2Months} months <span class="goals-timeline-date">(${dateLabel(s2Date)})</span>${eurSuffix}</span>
              </div>
            </div>
            <p class="goals-card-vehicle">Vehicle: ${escapeHtml(vehicle)}</p>
            ${monteCarloSectionHtml(goal.id)}
            ${wisdomPanelHtml(goal.id)}
            <div class="goals-card-actions">
              <button type="button" class="btn btn-ghost btn-sm goals-edit-btn" data-id="${escapeHtml(goal.id)}">Edit</button>
              <button type="button" class="btn btn-ghost btn-sm goals-delete-btn" data-id="${escapeHtml(goal.id)}">Delete</button>
            </div>
          </article>
        `
      })
      .join('')

    container.querySelectorAll('.goals-edit-btn').forEach((btn) => {
      btn.addEventListener('click', () => openEdit(btn.getAttribute('data-id')))
    })
    container.querySelectorAll('.goals-delete-btn').forEach((btn) => {
      btn.addEventListener('click', () => deleteGoal(btn.getAttribute('data-id')))
    })
    container.querySelectorAll('.goals-reality-update-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id')
        const date = btn.getAttribute('data-date')
        if (!id || !date) return
        btn.disabled = true
        try {
          const res = await fetch('/api/goals/' + encodeURIComponent(id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targetDate: date.slice(0, 10) })
          })
          if (res.ok) await load()
          else btn.disabled = false
        } catch {
          btn.disabled = false
        }
      })
    })
  }

  function renderAllocation() {
    const card = document.getElementById('goals-allocation-card')
    const strip = document.getElementById('goals-allocation-strip')
    const sub = document.getElementById('goals-allocation-subtitle')
    if (!card || !strip) return

    const data = state.allocation
    const items = (data?.allocation?.allocations || []).filter((a) => Number(a.allocatedCzk) > 0)
    if (items.length === 0) {
      card.hidden = true
      return
    }

    card.hidden = false
    const investable = Number(data.investableCzk || 0)
    if (sub) sub.textContent = `${fmtCzk(investable)} investable this month`
    const max = Math.max(...items.map((i) => Number(i.allocatedCzk)), 1)

    strip.innerHTML = items
      .map((item) => {
        const w = Math.max(4, Math.round((Number(item.allocatedCzk) / max) * 100))
        const vehicle = item.recommendedVehicle || '—'
        return `
          <div class="goals-alloc-row">
            <div class="goals-alloc-head">
              <span class="goals-alloc-name">${escapeHtml(item.goalName)}</span>
              <span class="goals-alloc-amount">${fmtCzk(item.allocatedCzk)}</span>
            </div>
            <div class="goals-alloc-bar-track">
              <div class="goals-alloc-bar-fill" style="width:${w}%"></div>
            </div>
            <span class="goals-alloc-vehicle">${escapeHtml(vehicle)}</span>
          </div>
        `
      })
      .join('')
  }

  function renderWealth() {
    const card = document.getElementById('goals-wealth-card')
    const panel = document.getElementById('goals-wealth-panel')
    const sc = state.scenarios
    if (!card || !panel || !sc) {
      if (card) card.hidden = true
      return
    }

    card.hidden = false
    const w1 = Number(sc.totalWealthScenario1 || 0)
    const w2 = Number(sc.totalWealthScenario2 || 0)
    const diff = Number(sc.wealthDifference || 0)
    const max = Math.max(w1, w2, 1)
    const pct1 = Math.round((w1 / max) * 100)
    const pct2 = Math.round((w2 / max) * 100)

    const wp = state.monteCarlo?.wealthProjection
    let mcRange = ''
    if (wp) {
      const srcLabel =
        wp.source === 'WEIGHTED_PORTFOLIO'
          ? 'weighted active holdings'
          : 'moderate default assumptions'
      mcRange =
        '<div class="goals-wealth-mc-range">' +
        '<strong>Probability analysis</strong> (10,000 simulations, full monthly investable ' +
        fmtCzk(wp.monthlyInvestableCzk) +
        '/mo, ' +
        srcLabel +
        ', ' +
        Number(wp.expectedReturn).toFixed(1) +
        '% return, ' +
        Number(wp.volatility).toFixed(1) +
        '% vol)<br>' +
        '80% confidence range in 10 years: ' +
        fmtCzk(wp.p10Czk) +
        ' – ' +
        fmtCzk(wp.p90Czk) +
        ' CZK (median ' +
        fmtCzk(wp.p50Czk) +
        ', deterministic ' +
        fmtCzk(wp.deterministicCzk) +
        ')</div>'
    }

    panel.innerHTML = `
      <div class="goals-wealth-stats">
        <div class="goals-wealth-stat">
          <div class="goals-wealth-stat-label">${escapeHtml(sc.scenario1Label || 'Current salary')}</div>
          <div class="goals-wealth-stat-value">${fmtCzk(w1)}</div>
        </div>
        <div class="goals-wealth-stat">
          <div class="goals-wealth-stat-label">${escapeHtml(sc.scenario2Label || EUR_SALARY_LABEL)}</div>
          <div class="goals-wealth-stat-value goals-wealth-stat-value--eur">${fmtCzk(w2)}</div>
        </div>
        <div class="goals-wealth-stat">
          <div class="goals-wealth-stat-label">Difference</div>
          <div class="goals-wealth-stat-value goals-wealth-stat-value--pos">+${fmtCzk(diff)}</div>
        </div>
      </div>
      <div class="goals-wealth-bars">
        <div class="goals-wealth-bar-row">
          <span class="goals-wealth-bar-label">Current</span>
          <div class="goals-wealth-bar-track"><div class="goals-wealth-bar-fill" style="width:${pct1}%"></div></div>
        </div>
        <div class="goals-wealth-bar-row">
          <span class="goals-wealth-bar-label">EUR</span>
          <div class="goals-wealth-bar-track"><div class="goals-wealth-bar-fill goals-wealth-bar-fill--eur" style="width:${pct2}%"></div></div>
        </div>
      </div>
      ${mcRange}
      <p class="goals-wealth-rec">${escapeHtml(sc.recommendation || '')}</p>
    `
  }

  function renderStress() {
    const card = document.getElementById('goals-stress-card')
    const panel = document.getElementById('goals-stress-panel')
    const st = state.monteCarlo?.stressTest
    if (!card || !panel || !st) {
      if (card) card.hidden = true
      return
    }
    card.hidden = false
    const keys = ['scenario2008', 'scenario2020', 'scenario2022']
    panel.innerHTML =
      '<div class="goals-stress-grid">' +
      keys
        .map((k) => {
          const s = st[k]
          if (!s) return ''
          const delays =
            (s.goalDelays || [])
              .slice(0, 4)
              .map((g) => esc(g.goalName) + ': +' + g.delayMonths + ' mo')
              .join(' · ') || 'Minimal delay on current goals'
          return (
            '<article class="goals-stress-item">' +
            '<h3>' +
            esc(s.label) +
            ' (~' +
            s.portfolioDropPct +
            '% drop, ~' +
            s.recoveryMonths +
            ' mo recovery)</h3>' +
            '<p>' +
            esc(s.message) +
            '</p>' +
            '<p class="goals-mc-params">' +
            esc(delays) +
            '</p>' +
            '</article>'
          )
        })
        .join('') +
      '</div>'
  }

  function setScenarioView(view) {
    state.scenarioView = view
    document.querySelectorAll('.goals-scenario-btn').forEach((btn) => {
      const on = btn.getAttribute('data-scenario') === view
      btn.classList.toggle('is-active', on)
      btn.setAttribute('aria-selected', on ? 'true' : 'false')
    })
    renderCards()
  }

  function renderAll() {
    renderSummary()
    renderScenarioToggle()
    renderScenarioNarrative()
    renderCards()
    renderAllocation()
    renderWealth()
    renderStress()
  }

  async function loadMonteCarlo() {
    state.monteCarloLoading = true
    renderCards()
    try {
      const res = await fetch('/api/goals/monte-carlo').then((r) => r.json())
      if (res?.success && res.data) {
        state.monteCarlo = res.data
      }
    } catch {
      state.monteCarlo = null
    }
    state.monteCarloLoading = false
    renderCards()
    renderWealth()
    renderStress()
  }

  async function load() {
    const altQ = new URLSearchParams({
      altMonthly: String(EUR_SALARY_CZK),
      altLabel: EUR_SALARY_LABEL
    })
    try {
      const [goalsRes, scenRes, allocRes] = await Promise.all([
        fetch('/api/goals').then((r) => r.json()),
        fetch('/api/goals/scenarios?' + altQ.toString()).then((r) => r.json()),
        fetch('/api/goals/allocation').then((r) => r.json())
      ])

      if (!goalsRes.success) throw new Error(goalsRes.error || 'Goals load failed')
      state.goals = (goalsRes.data?.goals || []).filter((g) => g.status !== 'CANCELLED')
      state.projections = goalsRes.data?.projections || []
      state.realityChecks = goalsRes.data?.realityChecks || []
      state.scenarios = scenRes.success ? scenRes.data : null
      state.allocation = allocRes.success ? allocRes.data : null
      await loadWisdomForGoals()
      renderAll()
      loadMonteCarlo()
    } catch (e) {
      document.getElementById('goals-summary-card').innerHTML = `
        <div class="empty-state">
          <div class="empty-state-message">${escapeHtml(e.message || 'Failed to load goals')}</div>
        </div>
      `
      document.getElementById('goals-cards-container').innerHTML = ''
    }
  }

  function openEdit(id) {
    const goal = state.goals.find((g) => g.id === id)
    if (!goal) return
    fillForm('edit', goal)
    const overlay = document.getElementById('goal-edit-overlay')
    overlay.hidden = false
    overlay.style.display = 'flex'
    overlay.setAttribute('aria-hidden', 'false')
    overlay.dataset.goalId = id
  }

  function closeEdit() {
    const overlay = document.getElementById('goal-edit-overlay')
    overlay.hidden = true
    overlay.style.display = 'none'
    overlay.setAttribute('aria-hidden', 'true')
    delete overlay.dataset.goalId
  }

  async function deleteGoal(id) {
    const goal = state.goals.find((g) => g.id === id)
    if (!goal) return
    if (!window.confirm(`Cancel goal "${goal.name}"?`)) return
    try {
      const res = await fetch('/api/goals/' + encodeURIComponent(id), { method: 'DELETE' })
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Delete failed')
      await load()
    } catch (e) {
      window.alert(e.message || 'Delete failed')
    }
  }

  function initForms() {
    const addForm = document.getElementById('goals-add-form')
    const editForm = document.getElementById('goals-edit-form')
    if (addForm) {
      addForm.innerHTML = formFieldsHtml('')
      bindLoanToggle('')
      addForm.addEventListener('submit', async (ev) => {
        ev.preventDefault()
        try {
          const body = readForm('')
          const res = await fetch('/api/goals', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          })
          const json = await res.json()
          if (!json.success) throw new Error(json.error || 'Create failed')
          document.getElementById('goals-add-card').hidden = true
          addForm.reset()
          await load()
        } catch (e) {
          window.alert(e.message || 'Create failed')
        }
      })
    }
    if (editForm) {
      editForm.innerHTML = formFieldsHtml('edit')
      bindLoanToggle('edit')
      editForm.addEventListener('submit', async (ev) => {
        ev.preventDefault()
        const overlay = document.getElementById('goal-edit-overlay')
        const id = overlay?.dataset.goalId
        if (!id) return
        try {
          const body = readForm('edit')
          const res = await fetch('/api/goals/' + encodeURIComponent(id), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          })
          const json = await res.json()
          if (!json.success) throw new Error(json.error || 'Update failed')
          closeEdit()
          await load()
        } catch (e) {
          window.alert(e.message || 'Update failed')
        }
      })
    }
  }

  function initUi() {
    document.getElementById('refresh-btn')?.addEventListener('click', () => {
      load()
      loadMonteCarlo()
    })
    document.getElementById('add-goal-toggle-btn')?.addEventListener('click', () => {
      const card = document.getElementById('goals-add-card')
      card.hidden = !card.hidden
    })
    document.getElementById('add-goal-cancel-btn')?.addEventListener('click', () => {
      document.getElementById('goals-add-card').hidden = true
    })
    document.getElementById('goal-edit-close-btn')?.addEventListener('click', closeEdit)
    document.getElementById('goal-edit-cancel-btn')?.addEventListener('click', closeEdit)
    document.getElementById('goal-edit-overlay')?.addEventListener('click', (ev) => {
      if (ev.target.id === 'goal-edit-overlay') closeEdit()
    })

    document.querySelectorAll('.goals-scenario-btn').forEach((btn) => {
      btn.addEventListener('click', () => setScenarioView(btn.getAttribute('data-scenario')))
    })
  }

  initForms()
  initUi()
  load()
})()

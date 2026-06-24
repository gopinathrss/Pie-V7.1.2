;(function () {
  'use strict'

  const fmt0 = (n) =>
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0))
  const fmt1 = (n) => (Number(n) || 0).toFixed(1)
  const fmt2 = (n) => (Number(n) || 0).toFixed(2)
  const fmt4 = (n) => (Number(n) || 0).toFixed(4)

  const ui = () => window.PieIntelligenceUi

  function escapeHtml(s) {
    const U = ui()
    if (U && U.escapeHtml) return U.escapeHtml(s)
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function renderInsightsStrip(insights) {
    const slot = document.getElementById('overview-insights-slot')
    if (!slot) return
    const U = ui()
    if (!U || !insights || !insights.length) {
      slot.innerHTML = ''
      return
    }
    slot.innerHTML = U.insightStripHtml(insights)
  }

  function renderGoalsProgressStrip(goalsPayload) {
    const slot = document.getElementById('overview-goals-slot')
    if (!slot) return
    const goals = goalsPayload?.goals || []
    const projections = goalsPayload?.projections || []
    if (!goals.length) {
      slot.innerHTML = ''
      return
    }
    const byId = {}
    for (const p of projections) byId[p.goalId] = p
    const sorted = goals
      .filter((g) => g.status === 'ACTIVE')
      .slice()
      .sort((a, b) => Number(a.priority) - Number(b.priority))
    const GOAL_BAR_COLOR = {
      COMPLETED: '#22c55e',
      AHEAD: '#3b82f6',
      ON_TRACK: '#f59e0b',
      BEHIND: '#f97316',
      AT_RISK: '#ef4444'
    }
    const MINI_DOT = {
      AHEAD: 'pie-goal-mini-dot--ahead',
      ON_TRACK: 'pie-goal-mini-dot--on-track',
      BEHIND: 'pie-goal-mini-dot--behind',
      AT_RISK: 'pie-goal-mini-dot--at-risk',
      COMPLETED: 'pie-goal-mini-dot--completed'
    }
    const rows = sorted
      .map((g) => {
        const p = byId[g.id] || {}
        const pct = Math.min(100, Math.max(0, Number(p.progressPct || 0)))
        const months = p.monthsToTarget != null ? Math.round(Number(p.monthsToTarget)) : '—'
        const st = String(p.onTrackStatus || 'ON_TRACK').toUpperCase()
        const statusColor = GOAL_BAR_COLOR[st] || '#3b82f6'
        const dotCls = MINI_DOT[st] || 'pie-goal-mini-dot--on-track'
        const pctHint =
          pct <= 0
            ? '<span class="goals-progress-hint" style="grid-column:1/-1">Not yet started</span>'
            : ''
        return (
          '<a class="pie-goal-mini" href="/goals">' +
          '<span class="pie-goal-mini-name">' +
          '<span class="pie-goal-mini-dot ' +
          dotCls +
          '" aria-hidden="true"></span>' +
          escapeHtml(g.name) +
          '</span>' +
          '<div class="goal-bar-track">' +
          '<div class="goal-bar-fill" style="width:' +
          pct +
          '%;background:' +
          statusColor +
          '"></div></div>' +
          '<span class="pie-goal-mini-pct">' +
          pct.toFixed(0) +
          '%</span>' +
          '<span class="pie-goal-mini-months">' +
          months +
          ' mo</span>' +
          pctHint +
          '</a>'
        )
      })
      .join('')
    slot.innerHTML =
      '<div class="pie-goals-progress-strip">' +
      '<div class="pie-goals-progress-strip-title">Life goals</div>' +
      rows +
      '</div>'
  }

  function renderConfidencePanel(report, simpleConfidence) {
    const slot = document.getElementById('overview-confidence-slot')
    if (!slot) return
    if (!report) {
      const sc = simpleConfidence != null ? Number(simpleConfidence) : null
      if (Number.isFinite(sc)) {
        slot.innerHTML =
          '<div class="pie-confidence-panel">' +
          '<div class="pie-confidence-scores">' +
          '<div><div class="pie-confidence-score-label">Portfolio confidence</div>' +
          '<div class="pie-confidence-score-value">' +
          Math.round(sc) +
          '/100</div></div></div></div>'
      } else {
        slot.innerHTML = ''
      }
      return
    }
    const dq = Math.round(Number(report.dataQualityScore) || 0)
    const ma = Math.round(Number(report.macroAwareScore) || 0)
    const mc = Number(report.macroComponent) || 0
    const reasons = Array.isArray(report.reasons) ? report.reasons : []
    const snap = report.macroSnapshot || {}
    const reasonsHtml = reasons.length
      ? '<ul class="pie-confidence-reasons">' +
        reasons.map((r) => '<li>' + escapeHtml(r) + '</li>').join('') +
        '</ul>'
      : ''
    const macroChips = [
      snap.geopoliticalRisk ? 'Geo: ' + snap.geopoliticalRisk : '',
      snap.sp500Trend ? 'S&P 30d: ' + snap.sp500Trend : '',
      snap.czkEurTrend ? 'CZK/EUR: ' + snap.czkEurTrend : '',
      snap.cnbRate != null ? 'CNB: ' + snap.cnbRate + '%' : ''
    ]
      .filter(Boolean)
      .map(
        (t) =>
          '<span class="pie-confidence-macro-chip">' + escapeHtml(t) + '</span>'
      )
      .join('')
    slot.innerHTML =
      '<div class="pie-confidence-panel">' +
      '<div class="pie-confidence-scores">' +
      '<div><div class="pie-confidence-score-label">Data quality</div>' +
      '<div class="pie-confidence-score-value">' +
      dq +
      '/100</div></div>' +
      '<div><div class="pie-confidence-score-label">Macro-aware</div>' +
      '<div class="pie-confidence-score-value">' +
      ma +
      '/100</div></div>' +
      '<div><div class="pie-confidence-score-label">Macro adjustment</div>' +
      '<div class="pie-confidence-score-value">' +
      (mc >= 0 ? '+' : '') +
      mc +
      '</div></div>' +
      '</div>' +
      reasonsHtml +
      (macroChips ? '<div class="pie-confidence-macro">' + macroChips + '</div>' : '') +
      '</div>'
  }

  async function loadGoalsStrip() {
    try {
      const res = await fetch('/api/goals').then((r) => r.json())
      if (res?.success && res.data) renderGoalsProgressStrip(res.data)
    } catch {
      /* hide on failure */
    }
  }

  function showOverviewError(msg) {
    const el = document.getElementById('overview-error')
    if (!el) return
    el.style.display = 'block'
    el.textContent = msg
  }

  function hideOverviewError() {
    const el = document.getElementById('overview-error')
    if (!el) return
    el.style.display = 'none'
    el.textContent = ''
  }

  const DISPLAY_CCY_STORAGE = 'pie-overview-display-ccy'
  const ALLOC_VIEW_STORAGE = 'pie-overview-alloc-view'
  let cachedOverviewData = null
  let cachedRatesPayload = null
  let allocViewMode = 'czech'

  function getAllocViewMode() {
    try {
      const v = sessionStorage.getItem(ALLOC_VIEW_STORAGE)
      if (v === 'full' || v === 'czech') return v
    } catch {
      /* */
    }
    return 'czech'
  }

  function setAllocViewMode(mode) {
    allocViewMode = mode === 'full' ? 'full' : 'czech'
    try {
      sessionStorage.setItem(ALLOC_VIEW_STORAGE, allocViewMode)
    } catch {
      /* */
    }
    document.querySelectorAll('.alloc-view-btn').forEach((btn) => {
      const active = btn.getAttribute('data-view') === allocViewMode
      btn.classList.toggle('alloc-view-btn--active', active)
    })
    if (cachedOverviewData) renderAllocation(cachedOverviewData)
  }

  function renderXRayBanner(data) {
    const el = document.getElementById('overview-xray-banner')
    if (!el) return
    const x = data.totalPortfolioXRay
    if (!x || x.trueEquityPct == null) {
      el.hidden = true
      el.innerHTML = ''
      return
    }
    const eq = Number(x.trueEquityPct) || 0
    const target = Number(data.allocationTargets?.equityPct) || 65
    const gap = Number(x.equityGap) || Math.round((target - eq) * 10) / 10
    const total = Number(x.totalCzk || data.netWorth?.totalCzk) || 0
    const deployKc = gap > 0 && total > 0 ? Math.round((gap / 100) * total) : 0
    let tone = 'green'
    let title = 'Portfolio equity exposure'
    let body =
      `True equity exposure: ${fmt1(eq)}% of your ${fmt0(total)} Kč net worth. ` +
      `On track toward ${fmt1(target)}% equity target.`
    if (eq < 10) {
      tone = 'red'
      title = 'Critical: almost no equity exposure'
      body =
        `True equity exposure: ${fmt1(eq)}% of your ${fmt0(total)} Kč net worth. ` +
        `Your savings and India accounts are ~${fmt1(Number(x.trueCashPct) || 98)}% cash. ` +
        `Target: ${fmt1(target)}% equity (${fmt1(gap)}% gap` +
        (deployKc > 0 ? ` = ${fmt0(deployKc)} Kč to deploy` : '') +
        ').'
    } else if (eq < 30) {
      tone = 'amber'
      title = 'Low equity exposure across net worth'
      body =
        `True equity exposure: ${fmt1(eq)}% of ${fmt0(total)} Kč net worth. ` +
        `Target ${fmt1(target)}% equity — gap ${fmt1(gap)}%` +
        (deployKc > 0 ? ` (~${fmt0(deployKc)} Kč to deploy)` : '') +
        '.'
    }
    const cta =
      eq < 50
        ? '<a class="overview-xray-banner__cta" href="/deployment">Deploy Wealth now</a>'
        : ''
    el.hidden = false
    el.className = 'overview-xray-banner overview-xray-banner--' + tone
    el.innerHTML =
      '<div class="overview-xray-banner__inner">' +
      '<div class="overview-xray-banner__title">' +
      (tone === 'red' ? '&#9888; ' : '') +
      escapeHtml(title) +
      '</div>' +
      '<p class="overview-xray-banner__body">' +
      escapeHtml(body) +
      '</p>' +
      cta +
      '</div>'
  }

  function getDisplayCurrency() {
    try {
      const v = sessionStorage.getItem(DISPLAY_CCY_STORAGE)
      if (v === 'EUR' || v === 'USD' || v === 'INR' || v === 'CZK') return v
    } catch {
      /* */
    }
    return 'CZK'
  }

  function formatNetWorthDisplay(totalCzk, totalEurBackend, rates, ccy) {
    const czk = Number(totalCzk) || 0
    const cpu = (rates && rates.czkPerUnit) || {}
    const eurR = Number(cpu.EUR)
    const eurFromRates = eurR > 0 ? czk / eurR : Number(totalEurBackend) || 0
    const usd = Number(cpu.USD) > 0 ? czk / Number(cpu.USD) : null
    const inr = Number(cpu.INR) > 0 ? czk / Number(cpu.INR) : null

    if (ccy === 'CZK') {
      return {
        primary: fmt0(czk) + ' Kč',
        secondary: '≈ €' + fmt0(Number(totalEurBackend) || eurFromRates)
      }
    }
    if (ccy === 'EUR') {
      return { primary: '€' + fmt0(eurFromRates), secondary: '≈ ' + fmt0(czk) + ' Kč' }
    }
    if (ccy === 'USD') {
      if (usd == null) {
        return {
          primary: fmt0(czk) + ' Kč',
          secondary: 'USD: add CZK/USD rate (refresh FX) to convert here.'
        }
      }
      return { primary: '$' + fmt0(usd), secondary: '≈ ' + fmt0(czk) + ' Kč' }
    }
    if (ccy === 'INR') {
      if (inr == null) {
        return {
          primary: fmt0(czk) + ' Kč',
          secondary: 'INR: add CZK/INR rate (refresh FX) to convert here.'
        }
      }
      return { primary: '₹' + fmt0(inr), secondary: '≈ ' + fmt0(czk) + ' Kč' }
    }
    return {
      primary: fmt0(czk) + ' Kč',
      secondary: '≈ €' + fmt0(Number(totalEurBackend) || eurFromRates)
    }
  }

  function formatNetWorthHero(czk) {
    const v = Number(czk) || 0
    const abs = Math.abs(v)
    let compact = ''
    let unit = ''
    if (abs >= 1_000_000) {
      compact = (v / 1_000_000).toFixed(2).replace(/\.?0+$/, '')
      unit = 'M'
    } else if (abs >= 1_000) {
      compact = (v / 1_000).toFixed(1).replace(/\.?0+$/, '')
      unit = 'K'
    } else {
      compact = v.toLocaleString('cs-CZ')
      unit = ''
    }
    return {
      primary: `${compact}${unit} Kč`,
      secondary: v.toLocaleString('cs-CZ') + ' Kč'
    }
  }

  function renderFxStrip(ratesPayload) {
    const fxRates = (ratesPayload && ratesPayload.czkPerUnit) || {}
    const entries = []
    const eurCzk = Number(fxRates.EUR)
    const inrCzk = Number(fxRates.INR)
    if (eurCzk) {
      entries.push(`1 EUR = ${eurCzk.toFixed(2)} Kč`)
    }
    if (inrCzk) {
      entries.push(`1 INR = ${inrCzk.toFixed(4)} Kč`)
      entries.push(`1 Kč = ${(1 / inrCzk).toFixed(2)} INR`)
    }
    if (entries.length === 0) return ''
    const ageMin = ratesPayload && ratesPayload.ageMinutes != null ? Number(ratesPayload.ageMinutes) : null
    const ageText = ageMin != null && Number.isFinite(ageMin) ? `FX age ${Math.round(ageMin)}m` : ''
    return (
      '<div class="fx-strip" title="Exchange rates — updated hourly">' +
      entries.map((e) => `<span class="fx-strip__item">${escapeHtml(e)}</span>`).join('') +
      `<span class="fx-strip__age" id="fx-age">${escapeHtml(ageText)}</span>` +
      '</div>'
    )
  }

  async function loadOverview() {
    const ph = window.PiePageHealth
    try {
      hideOverviewError()
      const [overviewRes, ratesRes, healthRes, planRes, alertsRes, strategiesRes] =
        await Promise.allSettled([
          fetch('/api/overview').then((r) => r.json()),
          fetch('/api/currency/rates').then((r) => r.json()),
          fetch('/api/health').then((r) => r.json()),
          fetch('/api/this-month').then((r) => r.json()),
          fetch('/api/alerts?limit=5&urgency=HIGH,CRITICAL').then((r) => r.json()),
          fetch('/api/strategies').then((r) => r.json())
        ])

      let ratesPayload = null
      if (ratesRes.status === 'fulfilled' && ratesRes.value?.success && ratesRes.value?.data) {
        ratesPayload = ratesRes.value.data
      }
      cachedRatesPayload = ratesPayload

      const fetchedAtIso = new Date().toISOString()
      if (overviewRes.status === 'fulfilled') {
        const ov = overviewRes.value
        if (!ov.success) {
          showOverviewError(ov.error || 'Overview request failed')
          if (ph) ph.updatePageHealthDot('overview', null, true, 'Failed to load overview')
        } else if (ov.data) {
          cachedOverviewData = ov.data
          renderInsightsStrip(ov.data.insights)
          renderHero(ov.data, ratesPayload)
          renderXRayBanner(ov.data)
          renderConfidencePanel(ov.data.confidenceReport, ov.data.confidence)
          renderAllocation(ov.data)
          renderHoldings(ov.data)
          renderTaxCalendar(ov.data)
          loadGoalsStrip()
          if (window.PieIntelligenceUi) window.PieIntelligenceUi.loadSidebarBadge()
          if (ph) {
            const tt = 'Data fresh as of ' + new Date(fetchedAtIso).toLocaleTimeString('cs-CZ')
            ph.updatePageHealthDot('overview', fetchedAtIso, false, tt)
          }
        }
      } else {
        showOverviewError('Network error loading overview')
        if (ph) ph.updatePageHealthDot('overview', null, true, 'Network error loading overview')
      }
      if (healthRes.status === 'fulfilled' && healthRes.value?.data) {
        renderHealth(healthRes.value.data)
        try {
          window.dispatchEvent(new CustomEvent('pie-health', { detail: healthRes.value.data }))
          window.dispatchEvent(new CustomEvent('artha-health', { detail: healthRes.value.data }))
        } catch {
          /* */
        }
      }
      if (strategiesRes.status === 'fulfilled' && strategiesRes.value?.success && Array.isArray(strategiesRes.value.data)) {
        renderStrategySummary(strategiesRes.value.data)
      } else {
        renderStrategySummary(null)
      }
      if (alertsRes.status === 'fulfilled' && alertsRes.value?.success && alertsRes.value?.data?.alerts) {
        renderOverviewAlerts(alertsRes.value.data.alerts)
      }
      if (planRes.status === 'fulfilled') {
        renderThisMonth(planRes.value)
      } else {
        renderThisMonthEmpty()
      }
    } catch (e) {
      console.error('[Overview] load failed:', e)
      showOverviewError(String(e && e.message ? e.message : e))
      try {
        const ph = window.PiePageHealth
        if (ph) ph.updatePageHealthDot('overview', null, true, 'Failed to load data')
      } catch {
        /* */
      }
    }
  }

  function renderOverviewAlerts(alerts) {
    const card = document.getElementById('overview-alerts-card')
    const list = document.getElementById('overview-alerts-list')
    if (!card || !list) return
    if (!alerts || alerts.length === 0) {
      card.style.display = 'none'
      return
    }
    card.style.display = 'block'
    list.innerHTML = alerts
      .map(
        (a) => `
      <div class="tax-calendar-item">
        <a href="/alerts" style="text-decoration:none;color:inherit">
          <div class="tax-calendar-item-title">${escapeHtml(a.urgency || '')}: ${escapeHtml(a.title || '')}</div>
          <div class="tax-calendar-item-meta">${escapeHtml((a.message || '').slice(0, 120))}</div>
        </a>
      </div>`
      )
      .join('')
  }

  function renderHero(data, ratesPayload) {
    const nw = data.netWorth || {}
    const total = Number(nw.totalCzk || 0)
    const ccy = getDisplayCurrency()
    const lines = formatNetWorthDisplay(total, nw.totalEur, ratesPayload, ccy)
    const hero = ccy === 'CZK' ? formatNetWorthHero(total) : { primary: lines.primary, secondary: lines.secondary }
    const heroEl = document.getElementById('hero-networth')
    if (heroEl) {
      heroEl.textContent = hero.primary
      heroEl.classList.add('net-worth-hero__primary')
    }
    const metaEl = document.getElementById('hero-eur')
    if (metaEl) {
      metaEl.textContent = hero.secondary
      metaEl.classList.add('net-worth-hero__secondary')
    }
    const fxSlot = document.getElementById('fx-strip-slot')
    if (fxSlot) {
      fxSlot.innerHTML = renderFxStrip(ratesPayload)
    }

    const sel = document.getElementById('hero-display-ccy')
    if (sel) {
      sel.value = ccy
    }

    const mom = data.momChange || {}
    const momEl = document.getElementById('hero-mom')
    const pctNum = mom.pct != null ? Number(mom.pct) : NaN
    if (!Number.isFinite(pctNum)) {
      momEl.textContent = mom.label || '—'
      momEl.className = 'badge badge-neutral'
      momEl.setAttribute('title', mom.label || '')
    } else {
      const positive = pctNum >= 0
      const pctPart =
        (positive ? '↑ ' : '↓ ') + (positive ? '+' : '') + fmt1(pctNum) + '%'
      const tier = mom.tier
      if (tier === 2 && mom.label) {
        momEl.textContent = pctPart + ' — ' + mom.label
      } else {
        momEl.textContent = pctPart + ' MoM'
      }
      momEl.className = 'badge ' + (positive ? 'badge-positive' : 'badge-negative')
      momEl.setAttribute(
        'title',
        tier === 1
          ? 'Change vs snapshot near 30 days ago (±10 days).'
          : String(mom.label || '')
      )
    }

    const xi = data.xirr || {}
    const xirrEl = document.getElementById('stat-xirr')
    const xirrInfo = document.getElementById('stat-xirr-info')
    if (xirrEl) {
      if (xi.displayState === 'OK' && xi.displayValue != null && Number.isFinite(Number(xi.displayValue))) {
        xirrEl.textContent = fmt2(xi.displayValue) + '%'
      } else {
        xirrEl.textContent = xi.displayLabel || '—'
      }
    }
    if (xirrInfo) {
      const st = xi.displayState
      if (st === 'INSUFFICIENT_HISTORY') {
        xirrInfo.setAttribute(
          'title',
          `We need at least ${Number(xi.minMonthsForDisplay ?? 12)} months of cashflow before showing IRR. You have ${Number(xi.monthsOfHistory ?? 0)} months so far.`
        )
      } else if (st === 'ESTIMATE_HIDDEN') {
        xirrInfo.setAttribute(
          'title',
          'IRR solver could not find a stable rate; short-horizon proxy hidden to avoid misleading values.'
        )
      } else if (st === 'OK') {
        xirrInfo.setAttribute('title', 'Money-weighted IRR (XIRR) over your recorded cashflows.')
      } else {
        xirrInfo.setAttribute('title', '')
      }
    }

    document.getElementById('stat-czech-funds').textContent = fmt0(nw.czechFundsCzk) + ' Kč'
    document.getElementById('stat-cz-savings').textContent = fmt0(nw.czechSavingsCzk) + ' Kč'
    document.getElementById('stat-india-nre').textContent =
      fmt0((Number(nw.indiaNRECzk) || 0) + (Number(nw.indiaNROCzk) || 0)) + ' Kč'
    document.getElementById('stat-india-mf').textContent = fmt0(nw.indiaMfCzk) + ' Kč'
  }

  function renderAllocation(data) {
    const t = data.allocationTargets || {}
    const sub = document.getElementById('alloc-target-subtitle')
    const x = data.totalPortfolioXRay
    const useFull = allocViewMode === 'full' && x
    const a = useFull
      ? {
          equityPct: x.trueEquityPct,
          bondsPct: x.trueBondsPct,
          cashPct: x.trueCashPct,
          equityGap: x.equityGap,
          bondsGap: (t.bondsPct ?? 0) - (x.trueBondsPct ?? 0),
          cashGap: (t.cashPct ?? 0) - (x.trueCashPct ?? 0)
        }
      : data.allocation || {}
    if (sub && t.equityPct != null) {
      const viewNote = useFull
        ? `Full net worth: ${fmt1(a.equityPct)}% equity (honest)`
        : `Czech funds only: ${fmt1(Number(data.allocation?.equityPct) || 0)}% equity`
      sub.textContent =
        `vs. target ${fmt1(t.equityPct)} / ${fmt1(t.bondsPct)} / ${fmt1(t.cashPct)} — ${viewNote}`
    }
    const eq = Number(a.equityPct) || 0
    const bd = Number(a.bondsPct) || 0
    const cs = Number(a.cashPct) || 0
    const eqGap = Number(a.equityGap) || 0
    const bdGap = Number(a.bondsGap) || 0
    const csGap = Number(a.cashGap) || 0

    const bar = document.getElementById('alloc-bar-current')
    bar.innerHTML = `
      <div class="alloc-bar-segment alloc-bar-equity" style="width: ${eq}%"></div>
      <div class="alloc-bar-segment alloc-bar-bonds" style="width: ${bd}%"></div>
      <div class="alloc-bar-segment alloc-bar-cash" style="width: ${cs}%"></div>
    `

    document.getElementById('alloc-equity-pct').textContent = fmt1(eq) + '%'
    document.getElementById('alloc-bonds-pct').textContent = fmt1(bd) + '%'
    document.getElementById('alloc-cash-pct').textContent = fmt1(cs) + '%'

    const drift = Math.max(Math.abs(eqGap), Math.abs(bdGap), Math.abs(csGap))
    const driftEl = document.getElementById('alloc-drift-status')
    if (drift > 10) {
      driftEl.textContent = fmt1(drift) + 'pp drift'
      driftEl.className = 'badge badge-warning'
    } else if (drift > 5) {
      driftEl.textContent = fmt1(drift) + 'pp drift'
      driftEl.className = 'badge badge-info'
    } else {
      driftEl.textContent = 'on target'
      driftEl.className = 'badge badge-positive'
    }

    const rows = document.getElementById('alloc-drift-rows')
    const buckets = [
      { name: 'Equity', current: eq, gap: eqGap, color: 'alloc-bar-equity' },
      { name: 'Bonds', current: bd, gap: bdGap, color: 'alloc-bar-bonds' },
      { name: 'Cash', current: cs, gap: csGap, color: 'alloc-bar-cash' }
    ]
    rows.innerHTML = buckets
      .map((b) => {
        const arrow = b.gap > 0.5 ? '↑' : b.gap < -0.5 ? '↓' : '·'
        const direction = b.gap > 0.5 ? 'over' : b.gap < -0.5 ? 'under' : 'on'
        const colorClass = Math.abs(b.gap) > 10 ? 'text-warning' : 'text-secondary'
        return `
          <div class="alloc-drift-row">
            <div class="alloc-drift-row-label">
              <span class="alloc-legend-dot ${b.color}"></span>
              ${escapeHtml(b.name)}
            </div>
            <div class="alloc-drift-row-current">${fmt1(b.current)}%</div>
            <div class="alloc-drift-row-gap ${colorClass}">${arrow} ${fmt1(Math.abs(b.gap))}pp ${direction} target</div>
          </div>
        `
      })
      .join('')
  }

  function renderHoldings(data) {
    const all = (data.holdings || []).slice()
    const active = all.filter((h) => h.status === 'ACTIVE')
    const invested = Number(data.totalInvested) || 0
    const el = document.getElementById('holdings-compact-summary')
    if (el) {
      el.textContent =
        active.length +
        ' ' +
        (active.length === 1 ? 'holding' : 'holdings') +
        (invested > 0 ? ' · ' + fmt0(invested) + ' Kč invested' : '')
    }
  }

  function renderTaxCalendar(data) {
    const list = document.getElementById('tax-calendar-list')
    const items = (data.taxCalendar || [])
      .filter((h) => {
        const days = h.tax?.daysUntilTaxFree
        return typeof days === 'number' && days >= -7 && days <= 90
      })
      .slice(0, 5)

    if (items.length === 0) {
      list.innerHTML = `<div style="font-size: var(--text-sm); color: var(--color-text-tertiary); padding: var(--space-3);">No tax events in the next 90 days.</div>`
      return
    }

    list.innerHTML = items
      .map((h) => {
        const days = Number(h.tax?.daysUntilTaxFree) || 0
        const isFree = h.tax?.isTaxFree
        const dt = h.tax?.taxFreeDate ? new Date(h.tax.taxFreeDate) : null
        const dateStr = dt
          ? dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
          : ''
        const cls = isFree ? 'positive' : days < 30 ? 'warning' : 'info'
        return `
          <div class="tax-calendar-item">
            <div>
              <div class="tax-calendar-item-name">${escapeHtml(h.name)}</div>
              <div class="tax-calendar-item-date">${dateStr}</div>
            </div>
            <span class="badge badge-${cls}">${isFree ? 'Tax-free' : days + 'd'}</span>
          </div>
        `
      })
      .join('')
  }

  function renderThisMonth(json) {
    const summary = document.getElementById('this-month-summary')
    const subtitle = document.getElementById('this-month-subtitle')
    const plan = json?.data?.plan || null

    if (!plan || !Array.isArray(plan.allocations)) {
      renderThisMonthEmpty()
      return
    }

    const allocs = plan.allocations || []
    const buys = allocs.filter((a) => a.type === 'BUY')
    const sells = allocs.filter((a) => a.type === 'SELL')
    const buyTotal = buys.reduce((s, a) => s + (Number(a.amountCzk) || 0), 0)
    const sellTotal = sells.reduce((s, a) => s + (Number(a.amountCzk) || 0), 0)

    subtitle.textContent = `${plan.monthYear || ''} · ${allocs.length} rows`

    const reasonText = sells[0]?.reason || buys[0]?.reason || 'No actions this month'

    summary.innerHTML = `
      <div style="display: grid; grid-template-columns: ${sells.length > 0 ? '1fr 1fr' : '1fr'}; gap: var(--space-4); margin-bottom: var(--space-4);">
        ${sells.length > 0
          ? `<div>
              <div style="font-size: var(--text-xs); color: var(--color-text-tertiary); margin-bottom: 4px;">Sell</div>
              <div style="font-size: var(--text-xl); font-weight: var(--weight-semibold); color: var(--color-negative-text); font-variant-numeric: tabular-nums; line-height: 1.2;">${fmt0(sellTotal)} Kč</div>
              <div style="font-size: var(--text-xs); color: var(--color-text-tertiary); margin-top: 2px;">${sells.length} ${sells.length === 1 ? 'fund' : 'funds'}</div>
            </div>`
          : ''}
        <div>
          <div style="font-size: var(--text-xs); color: var(--color-text-tertiary); margin-bottom: 4px;">Buy</div>
          <div style="font-size: var(--text-xl); font-weight: var(--weight-semibold); color: var(--color-positive-text); font-variant-numeric: tabular-nums; line-height: 1.2;">${fmt0(buyTotal)} Kč</div>
          <div style="font-size: var(--text-xs); color: var(--color-text-tertiary); margin-top: 2px;">${buys.length} ${buys.length === 1 ? 'fund' : 'funds'}</div>
        </div>
      </div>
      <div style="font-size: var(--text-sm); color: var(--color-text-secondary); line-height: var(--leading-relaxed); padding-top: var(--space-3); border-top: 1px solid var(--color-border-subtle);">
        ${escapeHtml(reasonText)}
      </div>
    `
  }

  function renderThisMonthEmpty() {
    const sub = document.getElementById('this-month-subtitle')
    if (sub) sub.textContent = 'No plan yet'
    const summary = document.getElementById('this-month-summary')
    if (!summary) return
    summary.innerHTML = `
      <div style="text-align: center; padding: var(--space-5);">
        <div style="font-size: var(--text-sm); color: var(--color-text-tertiary); margin-bottom: var(--space-3);">No plan generated for this month yet.</div>
        <button class="btn btn-primary btn-sm" id="btn-gen-plan" type="button">Generate plan</button>
      </div>
    `
    const btn = document.getElementById('btn-gen-plan')
    if (btn) {
      btn.addEventListener('click', async () => {
        btn.textContent = 'Generating…'
        btn.disabled = true
        try {
          await fetch('/api/this-month/generate-now', { method: 'POST' })
          location.reload()
        } catch {
          btn.textContent = 'Generate plan'
          btn.disabled = false
        }
      })
    }
  }

  function renderStrategySummary(strategies) {
    const el = document.getElementById('strategy-summary-slot')
    if (!el) return
    if (!strategies || strategies.length === 0) {
      el.innerHTML = ''
      return
    }
    const approved = strategies.filter((s) => ['APPROVED', 'MONITORING'].includes(s.status)).length
    const proposed = strategies.filter((s) => s.status === 'PROPOSED').length
    const total = strategies.length
    const signals = strategies
      .flatMap((s) => s.signals || [])
      .filter(
        (sig) =>
          ['STRONG_SELL', 'SOFT_SELL'].includes(sig.strength) &&
          (sig.acknowledgedAt == null || sig.acknowledgedAt === '')
      )
    const signalAlert =
      signals.length > 0
        ? `
        <div class="strategy-summary__alert">
          <span>${signals.length} signal(s) need attention</span>
          <a href="/portfolio">Review →</a>
        </div>`
        : ''
    el.innerHTML = `
      <div class="strategy-summary">
        <div class="strategy-summary__header">
          <span class="strategy-summary__title">Strategies</span>
          <a href="/portfolio" class="strategy-summary__link">View all →</a>
        </div>
        <div class="strategy-summary__stats">
          <span>${approved} approved</span>
          <span class="strategy-summary__sep">·</span>
          <span>${proposed} proposed</span>
          <span class="strategy-summary__sep">·</span>
          <span>${total} total</span>
        </div>
        ${signalAlert}
      </div>`
  }

  function renderHealth(data) {
    const checks = data.checks || []
    const passing = checks.filter((c) => c.status === 'PASS').length
    const trust = data.trustScore ?? 0

    const line = document.getElementById('health-compact-line')
    if (line) {
      line.textContent =
        'System health: ' +
        passing +
        '/' +
        checks.length +
        ' checks passing · Trust ' +
        trust +
        '%'
    }

    const sidebarTrust = document.getElementById('trust-score')
    if (sidebarTrust && typeof data.trustScore === 'number') {
      sidebarTrust.textContent = data.trustScore + '%'
      sidebarTrust.style.color =
        data.trustScore >= 80
          ? 'var(--color-positive-text)'
          : data.trustScore >= 50
            ? 'var(--color-warning-text)'
            : 'var(--color-negative-text)'
    }
  }

  function wireDisplayCurrencyOnce() {
    const sel = document.getElementById('hero-display-ccy')
    if (!sel || sel.dataset.pieWired === '1') return
    sel.dataset.pieWired = '1'
    sel.addEventListener('change', () => {
      try {
        sessionStorage.setItem(DISPLAY_CCY_STORAGE, sel.value)
      } catch {
        /* */
      }
      if (cachedOverviewData) renderHero(cachedOverviewData, cachedRatesPayload)
    })
  }

  function wireAllocViewToggleOnce() {
    const group = document.getElementById('alloc-view-toggle')
    if (!group || group.dataset.pieWired === '1') return
    group.dataset.pieWired = '1'
    allocViewMode = getAllocViewMode()
    setAllocViewMode(allocViewMode)
    group.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.alloc-view-btn')
      if (!btn) return
      const view = btn.getAttribute('data-view')
      if (view) setAllocViewMode(view)
    })
  }

  wireDisplayCurrencyOnce()
  wireAllocViewToggleOnce()
  loadOverview()

  document.getElementById('refresh-btn')?.addEventListener('click', () => location.reload())
})()

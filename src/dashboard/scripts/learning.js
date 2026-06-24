;(function () {
  'use strict'

  const EVAL_DAYS = 30

  function escapeHtml(s) {
    const U = window.PieIntelligenceUi
    if (U && U.escapeHtml) return U.escapeHtml(s)
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function fmtAmt(n) {
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0))
  }

  function accuracyColor(pct) {
    if (pct == null || !Number.isFinite(pct)) return 'var(--color-text-secondary)'
    if (pct > 70) return 'var(--color-success, #16a34a)'
    if (pct >= 50) return 'var(--color-warning, #d97706)'
    return 'var(--color-danger, #dc2626)'
  }

  function daysSince(d) {
    if (!d) return 0
    return Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000)
  }

  function daysUntilEval(createdAt) {
    const elapsed = daysSince(createdAt)
    return Math.max(0, EVAL_DAYS - elapsed)
  }

  function daysUntil(isoDate) {
    if (!isoDate) return null
    const ms = new Date(isoDate).getTime() - Date.now()
    return Math.max(0, Math.ceil(ms / 86_400_000))
  }

  function renderStrategyPerformance(data) {
    const root = document.getElementById('strategy-performance-root')
    if (!root) return
    const rows = data.strategyAccuracy || []
    const firstEval = data.firstEvaluationDate
    const daysLeft = daysUntil(firstEval)

    const note =
      '<p class="text-secondary" style="font-size:var(--text-sm);margin:0 0 var(--space-3)">' +
      'Strategy weights update automatically as PIE evaluates its recommendations. ' +
      (firstEval
        ? `First evaluations: <strong>${escapeHtml(firstEval)}</strong>` +
          (daysLeft != null ? ` (${daysLeft} day(s) away).` : '.')
        : 'First evaluations pending.') +
      '</p>'

    if (!rows.length) {
      root.innerHTML = note + '<p class="text-tertiary">No strategy data.</p>'
      return
    }

    const body = rows
      .map((r) => {
        const avg =
          r.avgScore != null ? String(Math.round(r.avgScore)) : '—'
        return (
          '<tr>' +
          `<td>${escapeHtml(r.strategyId)}</td>` +
          `<td>${escapeHtml(r.strategyName)}</td>` +
          `<td>${r.timesTriggered}</td>` +
          `<td>${Number(r.weight).toFixed(2)}</td>` +
          `<td>${escapeHtml(r.trend)}</td>` +
          `<td>${avg}</td>` +
          '</tr>'
        )
      })
      .join('')

    root.innerHTML =
      note +
      '<div style="overflow-x:auto"><table class="data-table" style="width:100%"><thead><tr>' +
      '<th>Strategy ID</th><th>Name</th><th>Times fired</th><th>Weight</th><th>Trend</th><th>Avg score</th>' +
      '</tr></thead><tbody>' +
      body +
      '</tbody></table></div>'
  }

  function renderFundTrackRecord(data) {
    const root = document.getElementById('fund-track-record-root')
    if (!root) return
    const rows = data.fundAccuracy || []
    if (!rows.length) {
      root.innerHTML =
        '<p class="text-tertiary" style="font-size:var(--text-sm)">No fund recommendations tracked yet.</p>'
      return
    }

    const body = rows
      .map((f) => {
        const outcome =
          f.timesEvaluated > 0 && f.outcomeScore != null
            ? String(Math.round(f.outcomeScore))
            : 'Pending'
        const warn = f.underperformWarning
          ? `<br><span class="text-secondary" style="font-size:var(--text-xs)">${escapeHtml(f.underperformWarning)}</span>`
          : ''
        return (
          '<tr>' +
          `<td>${escapeHtml(f.fundName)}<br><span class="text-tertiary" style="font-size:var(--text-xs)">${escapeHtml(f.isin)}</span>${warn}</td>` +
          `<td>${f.timesRecommended}</td>` +
          `<td>${outcome}</td>` +
          `<td>${f.computedScore != null ? f.computedScore : '—'}</td>` +
          '</tr>'
        )
      })
      .join('')

    root.innerHTML =
      '<div style="overflow-x:auto"><table class="data-table" style="width:100%"><thead><tr>' +
      '<th>Fund</th><th>Times recommended</th><th>Outcome score</th><th>Computed score</th>' +
      '</tr></thead><tbody>' +
      body +
      '</tbody></table></div>'
  }

  function renderTimeline(data) {
    const root = document.getElementById('timeline-root')
    if (!root) return
    const firstEval = formatEvalDate(data.firstEvaluationDate || '2026-06-16')
    const tracked = Number(data.totalTracked) || 0
    const items = [
      ['May 22, 2026', `PIE started tracking ${tracked} recommendations`],
      [firstEval, 'First 30-day evaluations (upcoming)'],
      ['Jul 1, 2026', 'Monthly strategy weight update'],
      ['Aug 1, 2026', 'PIE accuracy report (first real measurement)']
    ]

    root.innerHTML =
      '<ul class="pie-learning-timeline" style="margin:0;padding-left:1.25rem">' +
      items
        .map(
          ([when, what]) =>
            `<li style="margin-bottom:var(--space-2)"><strong>${escapeHtml(when)}:</strong> ${escapeHtml(what)}</li>`
        )
        .join('') +
      '</ul>'
  }

  function formatEvalDate(iso) {
    if (!iso) return iso
    const d = new Date(iso + 'T12:00:00')
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleDateString('en-GB', { month: 'short', day: 'numeric', year: 'numeric' })
  }

  function renderAccuracy(data) {
    const root = document.getElementById('accuracy-root')
    if (!root) return
    const tracked = Number(data.totalTracked) || 0
    const evaluated = Number(data.evaluatedTotal) || 0
    const days = Number(data.pieRunningDays) || 0
    const tr = data.trackRecord || {}
    const avg = tr.avgAccuracyPct
    const overall = data.overall
    const hasEval = evaluated > 0 && avg > 0

    let accuracyHtml = '<span style="color:var(--color-text-secondary)">Pending</span>'
    let subHtml =
      `PIE has been running for <strong>${days}</strong> day(s). First evaluations appear 30 days after each recommendation.`

    if (hasEval) {
      const excellent = overall?.excellentCount ?? 0
      const good = overall?.goodCount ?? 0
      const poor = (overall?.poorCount ?? 0) + (overall?.badCount ?? 0)
      const strong = excellent + good
      accuracyHtml =
        `<span style="font-size:var(--text-xl);font-weight:600;color:${accuracyColor(avg)}">${avg}%</span>`
      subHtml =
        `Strong calls: <strong>${strong}</strong> · Weak calls: <strong>${poor}</strong> · Calibration: ${escapeHtml(tr.confidenceCalibration || 'CALIBRATED')}`
    }

    root.innerHTML =
      '<div class="pie-learning-stats" style="display:grid;grid-template-columns:repeat(3,1fr);gap:var(--space-4);margin-bottom:var(--space-4)">' +
      '<div><div class="text-tertiary" style="font-size:var(--text-xs)">Recommendations</div>' +
      `<div style="font-weight:600">${tracked} tracked</div></div>` +
      '<div><div class="text-tertiary" style="font-size:var(--text-xs)">Evaluated</div>' +
      `<div style="font-weight:600">${evaluated} evaluated</div></div>` +
      '<div><div class="text-tertiary" style="font-size:var(--text-xs)">Accuracy</div>' +
      `<div style="font-weight:600">${accuracyHtml}</div></div>` +
      '</div>' +
      `<p class="text-secondary" style="font-size:var(--text-sm);margin:0">${subHtml}</p>`
  }

  function renderConfidence(report) {
    const root = document.getElementById('confidence-root')
    if (!root) return
    if (!report) {
      root.innerHTML =
        '<p class="text-tertiary" style="font-size:var(--text-sm)">Confidence report unavailable.</p>'
      return
    }
    const dq = Math.round(Number(report.dataQualityScore) || 0)
    const ma = Math.round(Number(report.macroAwareScore) || 0)
    const mc = Number(report.macroComponent) || 0
    const reasons = Array.isArray(report.reasons) ? report.reasons : []
    const snap = report.macroSnapshot || {}
    const reasonsHtml = reasons
      .map((r) => {
        const neg = /unavailable|stale|high geo|downtrend|weakening|unknown/i.test(r)
        const icon = neg ? '✗' : '✓'
        return `<li>${icon} ${escapeHtml(r)}</li>`
      })
      .join('')
    root.innerHTML =
      '<div class="pie-confidence-panel">' +
      '<div class="pie-confidence-scores">' +
      `<div><div class="pie-confidence-score-label">Data quality</div><div class="pie-confidence-score-value">${dq}/100</div></div>` +
      `<div><div class="pie-confidence-score-label">Macro adjustment</div><div class="pie-confidence-score-value">${mc >= 0 ? '+' : ''}${mc}</div></div>` +
      `<div><div class="pie-confidence-score-label">Final score</div><div class="pie-confidence-score-value">${ma}/100</div></div>` +
      '</div>' +
      (reasonsHtml ? `<div style="margin-top:var(--space-3)"><div class="text-tertiary" style="font-size:var(--text-xs);margin-bottom:var(--space-2)">Reasons</div><ul class="pie-confidence-reasons">${reasonsHtml}</ul></div>` : '') +
      '<div style="margin-top:var(--space-3)"><div class="text-tertiary" style="font-size:var(--text-xs);margin-bottom:var(--space-2)">Macro snapshot</div>' +
      '<div class="pie-confidence-macro">' +
      `<span class="pie-confidence-macro-chip">S&P500: ${escapeHtml(String(snap.sp500Trend || '—'))}</span>` +
      `<span class="pie-confidence-macro-chip">CNB: ${snap.cnbRate != null ? snap.cnbRate + '%' : '—'}</span>` +
      `<span class="pie-confidence-macro-chip">Geo risk: ${escapeHtml(String(snap.geopoliticalRisk || '—'))}</span>` +
      '</div></div></div>'
  }

  function renderLearningInsights(insights, tracked) {
    const root = document.getElementById('insights-root')
    if (!root) return
    if (!insights || !insights.length) {
      root.innerHTML =
        `<p class="text-secondary" style="font-size:var(--text-sm)">Learning insights appear after PIE evaluates its first recommendations (30 days from first plan). Currently tracking <strong>${tracked}</strong> recommendation(s).</p>`
      return
    }
    root.innerHTML = insights
      .map((ins) => {
        const lessons = Array.isArray(ins.lessons) ? ins.lessons : []
        const period = `${new Date(ins.periodStart).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })} – ${new Date(ins.periodEnd).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })}`
        const evalPct =
          ins.totalRecommendations > 0
            ? Math.round((ins.evaluatedCount / ins.totalRecommendations) * 100)
            : 0
        return (
          '<article class="card" style="margin-bottom:var(--space-3);padding:var(--space-4)">' +
          `<h3 style="margin:0 0 var(--space-2);font-size:var(--text-md)">${escapeHtml(period)}</h3>` +
          `<p class="text-secondary" style="font-size:var(--text-sm);margin:0 0 var(--space-3)">Evaluated ${ins.evaluatedCount} of ${ins.totalRecommendations} recommendations (${evalPct}% of period).</p>` +
          '<p style="margin:0 0 var(--space-2)"><strong>What PIE observed:</strong> ' +
          `Equity accuracy ${ins.equityAccuracyPct != null ? ins.equityAccuracyPct.toFixed(0) + '%' : '—'}, ` +
          `bond accuracy ${ins.bondAccuracyPct != null ? ins.bondAccuracyPct.toFixed(0) + '%' : '—'}, ` +
          `timing ${ins.timingAccuracyPct != null ? ins.timingAccuracyPct.toFixed(0) + '%' : '—'}.</p>` +
          '<p style="margin:0 0 var(--space-2)"><strong>What PIE learned:</strong></p>' +
          '<ul style="margin:0;padding-left:1.25rem">' +
          lessons.map((l) => `<li>${escapeHtml(l)}</li>`).join('') +
          '</ul>' +
          '<p class="text-tertiary" style="font-size:var(--text-xs);margin:var(--space-3) 0 0">Future plans incorporate these calibration lessons in trust scoring.</p>' +
          '</article>'
        )
      })
      .join('')
  }

  function renderOutcomes(payload) {
    const root = document.getElementById('outcomes-root')
    if (!root) return
    const outcomes = payload?.outcomes || []
    const totalPending = Number(payload?.totalPending) || 0
    const shown = Number(payload?.shown) || outcomes.length
    if (!totalPending) {
      root.innerHTML =
        '<p class="text-tertiary" style="font-size:var(--text-sm)">No pending evaluations.</p>'
      return
    }
    const rows = outcomes
      .map((o) => {
        const created = o.createdAt
        const month = escapeHtml(o.monthYear || '')
        const fund = escapeHtml(o.fundName || '—')
        const action = escapeHtml(`${o.action || ''} ${fmtAmt(o.amountCzk)}`)
        const left = daysUntilEval(created)
        const status = `Pending (${left}d)`
        const date = created
          ? new Date(created).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })
          : '—'
        return `<tr><td>${fund}</td><td>${action}</td><td>${month || date}</td><td>${escapeHtml(status)}</td></tr>`
      })
      .join('')
    root.innerHTML =
      '<div style="overflow-x:auto"><table class="data-table" style="width:100%"><thead><tr>' +
      '<th>Fund / goal</th><th>Recommended</th><th>Period</th><th>Status</th></tr></thead><tbody>' +
      rows +
      '</tbody></table></div>' +
      `<p class="text-tertiary" style="font-size:var(--text-sm);margin:var(--space-3) 0 0">Showing ${shown} of ${totalPending} pending evaluations</p>`
  }

  function renderAiDependency() {
    const root = document.getElementById('ai-dependency-root')
    if (!root) return
    const core = [
      'Monthly plan generation',
      'Goal projections',
      'Wealth deployment',
      'Wisdom strategies (24 strategies)',
      'Smart insights',
      'Situation awareness'
    ]
    const enhanced = [
      'Plan rationale text (template fallback)',
      'Monthly narrative (template fallback)',
      'Goal insights (static fallback)',
      'Fund AI summary (omitted if no AI)',
      'Smart report narrative (template fallback)'
    ]
    root.innerHTML =
      '<div style="display:grid;gap:var(--space-4)">' +
      '<div><div style="font-weight:600;margin-bottom:var(--space-2)">PIE CORE (always works without AI)</div><ul style="margin:0;padding-left:1.25rem">' +
      core.map((x) => `<li>✅ ${escapeHtml(x)}</li>`).join('') +
      '</ul></div>' +
      '<div><div style="font-weight:600;margin-bottom:var(--space-2)">AI ENHANCED (better with AI, works without)</div><ul style="margin:0;padding-left:1.25rem">' +
      enhanced.map((x) => `<li>⚡ ${escapeHtml(x)}</li>`).join('') +
      '</ul></div>' +
      '<div><div style="font-weight:600;margin-bottom:var(--space-2)">AI REQUIRED</div><ul style="margin:0;padding-left:1.25rem"><li>🤖 Ask PIE (<a href="/intelligence#ask-pie">/intelligence</a> chat)</li></ul></div>' +
      '</div>'
  }

  function planAllocRows(plan) {
    if (!plan) return []
    if (Array.isArray(plan.rows)) return plan.rows
    const a = plan.allocations
    if (Array.isArray(a)) return a
    if (a && typeof a === 'object' && Array.isArray(a.rows)) return a.rows
    return []
  }

  function renderFeedback(planPayload, existingFeedback) {
    const card = document.getElementById('feedback-card')
    const root = document.getElementById('feedback-root')
    if (!card || !root) return
    const plan = planPayload?.plan || planPayload
    const rows = planAllocRows(plan)
    const done = rows.filter((r) => String(r.executionStatus || '').toUpperCase() === 'DONE').length
    if (done < 1) {
      card.hidden = true
      return
    }
    card.hidden = false
    if (existingFeedback) {
      root.innerHTML =
        `<p class="text-secondary" style="font-size:var(--text-sm)">Thanks — you rated the last plan: <strong>${escapeHtml(existingFeedback)}</strong>.</p>`
      return
    }
    const ratings = [
      ['VERY_ACCURATE', 'Very accurate'],
      ['MOSTLY_ACCURATE', 'Mostly accurate'],
      ['MIXED', 'Mixed'],
      ['INACCURATE', 'Off target']
    ]
    root.innerHTML =
      '<p style="margin:0 0 var(--space-3)">How did these recommendations work out?</p>' +
      '<div style="display:flex;flex-wrap:wrap;gap:var(--space-2)">' +
      ratings
        .map(
          ([id, label]) =>
            `<button type="button" class="btn btn-ghost btn-sm" data-feedback="${id}">${escapeHtml(label)}</button>`
        )
        .join('') +
      '</div><p id="feedback-msg" class="text-tertiary" style="font-size:var(--text-xs);margin-top:var(--space-2)"></p>'

    root.querySelectorAll('[data-feedback]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rating = btn.getAttribute('data-feedback')
        const msg = document.getElementById('feedback-msg')
        try {
          const res = await fetch('/api/this-month/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rating })
          }).then((r) => r.json())
          if (res.success) {
            if (msg) msg.textContent = 'Saved — thank you.'
            renderFeedback(planPayload, rating)
          } else if (msg) msg.textContent = res.error || 'Could not save feedback'
        } catch (e) {
          if (msg) msg.textContent = String(e && e.message ? e.message : e)
        }
      })
    })
  }

  async function load() {
    renderAiDependency()
    try {
      const [accRes, confRes, insRes, outRes, planRes] = await Promise.all([
        fetch('/api/intelligence/learning/accuracy').then((r) => r.json()),
        fetch('/api/intelligence/confidence').then((r) => r.json()),
        fetch('/api/intelligence/learning/insights').then((r) => r.json()),
        fetch('/api/intelligence/learning/outcomes').then((r) => r.json()),
        fetch('/api/this-month').then((r) => r.json())
      ])
      if (accRes.success && accRes.data) {
        renderAccuracy(accRes.data)
        renderStrategyPerformance(accRes.data)
        renderFundTrackRecord(accRes.data)
        renderTimeline(accRes.data)
      }
      if (confRes.success && confRes.data) renderConfidence(confRes.data)
      const tracked = accRes.data?.totalTracked ?? 0
      if (insRes.success && insRes.data) renderLearningInsights(insRes.data.insights, tracked)
      if (outRes.success && outRes.data) renderOutcomes(outRes.data)
      const planData = planRes.success ? planRes.data : null
      const fb = planData?.plan?.userOverride?.recommendationFeedback || null
      renderFeedback(planData, fb)
    } catch (e) {
      console.error('[Learning]', e)
    }
  }

  document.getElementById('refresh-btn')?.addEventListener('click', load)
  load()
})()

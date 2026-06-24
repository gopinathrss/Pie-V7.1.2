/**
 * Smart Insights section on /intelligence
 */
;(function () {
  'use strict'

  const slot = document.getElementById('smart-insights-root')
  if (!slot) return

  const U = window.PieIntelligenceUi
  if (!U) return

  async function load(refresh) {
    try {
      const url = refresh ? '/api/insights/refresh' : '/api/insights'
      const method = refresh ? 'POST' : 'GET'
      const res = await fetch(url, { method }).then((r) => r.json())
      if (!res?.success || !res.data) {
        slot.innerHTML = ''
        return
      }
      render(res.data)
      U.loadSidebarBadge()
    } catch {
      slot.innerHTML = ''
    }
  }

  function render(data) {
    const narrative = U.sanitize(data.monthlyNarrative || '')
    const narrativeHtml = narrative
      ? '<div class="pie-insights-narrative">' +
        '<span class="pie-insights-narrative-label">PIE says this month</span>' +
        U.escapeHtml(narrative) +
        '</div>'
      : ''

    const groups = U.groupInsightsByUrgency(
      (data.allInsights || []).filter((i) => !i.dismissed)
    )

    const groupsHtml = groups
      .map((g) => {
        const tone = U.urgencyTone(g.urgency)
        const cards = g.items.map((i) => U.insightFullCard(i)).join('')
        return (
          '<section class="pie-insights-group">' +
          '<div class="pie-insights-group-head">' +
          '<span class="pie-insights-group-count badge badge-' +
          (tone === 'critical' ? 'negative' : tone === 'high' ? 'warning' : 'info') +
          '">' +
          g.items.length +
          ' ' +
          U.escapeHtml(g.urgency) +
          '</span></div>' +
          cards +
          '</section>'
        )
      })
      .join('')

    const stats =
      '<p class="card-subtitle" style="margin-bottom:var(--space-4)">' +
      U.escapeHtml(String(data.totalInsights || 0)) +
      ' insights · ' +
      U.escapeHtml(String(data.criticalCount || 0)) +
      ' critical · ' +
      U.escapeHtml(String(data.highCount || 0)) +
      ' high</p>'

    slot.innerHTML =
      narrativeHtml +
      stats +
      '<div style="margin-bottom:var(--space-4)">' +
      '<button type="button" class="btn btn-ghost btn-sm" id="insights-refresh-btn">Refresh insights</button>' +
      '</div>' +
      groupsHtml

    document.getElementById('insights-refresh-btn')?.addEventListener('click', () => load(true))
    U.bindInsightActions(slot, () => load(false))
  }

  load(false)
})()

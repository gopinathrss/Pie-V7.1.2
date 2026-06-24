/**
 * PIE V7 — shared intelligence UI helpers (sanitize, insight cards, sidebar badge).
 */
;(function () {
  'use strict'

  function sanitize(str) {
    return str ? String(str).replace(/[^\x00-\x7F]/g, '') : ''
  }

  function escapeHtml(s) {
    return sanitize(String(s ?? ''))
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  const URGENCY_TONE = {
    CRITICAL: 'critical',
    HIGH: 'high',
    MEDIUM: 'medium',
    LOW: 'low',
    INFO: 'info'
  }

  function urgencyTone(u) {
    return URGENCY_TONE[String(u || '').toUpperCase()] || 'info'
  }

  function insightStripCard(insight) {
    if (!insight) return ''
    const tone = urgencyTone(insight.urgency)
    const icon = sanitize(insight.icon || '')
    const headline = escapeHtml(insight.headline || '')
    const urg = escapeHtml(String(insight.urgency || ''))
    return (
      '<a class="pie-insight-strip-card pie-insight-strip-card--' +
      tone +
      '" href="/intelligence" title="View in Smart Insights">' +
      '<span class="pie-insight-strip-icon" aria-hidden="true">' +
      icon +
      '</span>' +
      '<span class="pie-insight-strip-body">' +
      '<span class="pie-insight-strip-urg">' +
      urg +
      '</span>' +
      '<span class="pie-insight-strip-headline">' +
      headline +
      '</span>' +
      '</span></a>'
    )
  }

  function insightStripHtml(insights) {
    const list = Array.isArray(insights) ? insights.slice(0, 3) : []
    if (!list.length) return ''
    return (
      '<section class="pie-insight-strip" aria-label="Top insights">' +
      list.map(insightStripCard).join('') +
      '</section>'
    )
  }

  function riskBadge(level) {
    const l = String(level || '').toUpperCase()
    if (!l || l === 'UNKNOWN') return ''
    const tone = l === 'HIGH' ? 'high' : l === 'MEDIUM' ? 'medium' : 'low'
    return (
      '<span class="pie-fi-badge pie-fi-badge--' +
      tone +
      '" title="Concentration risk">' +
      escapeHtml(l) +
      ' conc.</span>'
    )
  }

  function overlapBadge(level) {
    const l = String(level || '').toUpperCase()
    if (!l || l === 'LOW' || l === 'NONE') return ''
    const tone = l === 'HIGH' ? 'high' : 'medium'
    return (
      '<span class="pie-fi-badge pie-fi-badge--overlap-' +
      tone +
      '" title="Overlap risk">' +
      escapeHtml(l) +
      ' overlap</span>'
    )
  }

  function dataQualityBadge(score) {
    const n = Number(score)
    if (!Number.isFinite(n)) return ''
    const tone = n >= 70 ? 'low' : n >= 40 ? 'medium' : 'high'
    return (
      '<span class="pie-fi-badge pie-fi-badge--dq-' +
      tone +
      '" title="Fund data quality">' +
      'DQ ' +
      Math.round(n) +
      '</span>'
    )
  }

  function fxTrendArrow(trend) {
    const t = String(trend || '').toLowerCase()
    if (t === 'weakening' || t === 'down') return { arrow: '↓', label: 'weakening', cls: 'fx-trend--down' }
    if (t === 'strengthening' || t === 'up') return { arrow: '↑', label: 'strengthening', cls: 'fx-trend--up' }
    return { arrow: '→', label: 'stable', cls: 'fx-trend--flat' }
  }

  function insightFullCard(insight, opts) {
    if (!insight) return ''
    const o = opts || {}
    const tone = urgencyTone(insight.urgency)
    const id = escapeHtml(insight.id || '')
    const dismissed = insight.dismissed ? ' is-dismissed' : ''
    const acted = insight.acted ? ' is-acted' : ''
    const actions =
      o.showActions !== false
        ? '<div class="pie-insight-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-insight-dismiss="' +
          id +
          '">Dismiss</button>' +
          '<button type="button" class="btn btn-primary btn-sm" data-insight-acted="' +
          id +
          '">Mark as acted</button>' +
          '</div>'
        : ''
    return (
      '<article class="pie-insight-card pie-insight-card--' +
      tone +
      dismissed +
      acted +
      '" data-insight-id="' +
      id +
      '">' +
      '<div class="pie-insight-card-head">' +
      '<span class="pie-insight-card-icon" aria-hidden="true">' +
      sanitize(insight.icon || '') +
      '</span>' +
      '<div class="pie-insight-card-titles">' +
      '<span class="pie-insight-source badge badge-neutral">' +
      escapeHtml(insight.source || '') +
      '</span>' +
      '<span class="pie-insight-urgency badge badge-' +
      (tone === 'critical' ? 'negative' : tone === 'high' ? 'warning' : 'info') +
      '">' +
      escapeHtml(insight.urgency || '') +
      '</span>' +
      '<h3 class="pie-insight-headline">' +
      escapeHtml(insight.headline || '') +
      '</h3>' +
      '</div></div>' +
      '<p class="pie-insight-detail">' +
      escapeHtml(insight.detail || '') +
      '</p>' +
      (insight.action
        ? '<div class="pie-insight-action-box"><strong>What to do</strong><p>' +
          escapeHtml(insight.action) +
          '</p></div>'
        : '') +
      (insight.impact
        ? '<p class="pie-insight-impact"><span class="pie-insight-impact-label">Impact</span> ' +
          escapeHtml(insight.impact) +
          '</p>'
        : '') +
      actions +
      '</article>'
    )
  }

  function groupInsightsByUrgency(all) {
    const order = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']
    const groups = {}
    for (const u of order) groups[u] = []
    for (const i of all || []) {
      const u = String(i.urgency || 'INFO').toUpperCase()
      if (groups[u]) groups[u].push(i)
      else groups.INFO.push(i)
    }
    return order.map((u) => ({ urgency: u, items: groups[u] })).filter((g) => g.items.length > 0)
  }

  async function loadSidebarBadge() {
    const el = document.getElementById('sidebar-insights-badge')
    if (!el) return
    try {
      const res = await fetch('/api/insights').then((r) => r.json())
      const n = Number(res?.data?.criticalCount) || 0
      if (n > 0) {
        el.textContent = String(n)
        el.hidden = false
      } else {
        el.hidden = true
      }
    } catch {
      el.hidden = true
    }
  }

  function bindInsightActions(root, onRefresh) {
    const container = root || document
    container.querySelectorAll('[data-insight-dismiss]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-insight-dismiss')
        if (!id) return
        try {
          await fetch('/api/insights/' + encodeURIComponent(id) + '/dismiss', { method: 'POST' })
          if (typeof onRefresh === 'function') onRefresh()
          else loadSidebarBadge()
        } catch {
          /* */
        }
      })
    })
    container.querySelectorAll('[data-insight-acted]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-insight-acted')
        if (!id) return
        try {
          await fetch('/api/insights/' + encodeURIComponent(id) + '/acted', { method: 'POST' })
          if (typeof onRefresh === 'function') onRefresh()
        } catch {
          /* */
        }
      })
    })
  }

  window.PieIntelligenceUi = {
    sanitize,
    escapeHtml,
    urgencyTone,
    insightStripCard,
    insightStripHtml,
    insightFullCard,
    groupInsightsByUrgency,
    riskBadge,
    overlapBadge,
    dataQualityBadge,
    fxTrendArrow,
    loadSidebarBadge,
    bindInsightActions
  }
})()

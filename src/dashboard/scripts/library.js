/**
 * /library — V5 rebuild + PIE V7 real metrics.
 *
 * GET /api/library returns Prisma rows where every numeric field
 * (terPct, return3yr, score, etc.) is a Decimal serialised as string.
 * EVERY arithmetic / .toFixed / Math op MUST wrap with Number().
 */
;(function () {
  'use strict'

  const fmt0 = (n) =>
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0))
  const fmt1 = (n) => (Number(n) || 0).toFixed(1)
  const fmt2 = (n) => (Number(n) || 0).toFixed(2)

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function scoreBucket(score) {
    const s = Number(score) || 0
    if (s >= 90) return { cls: 'strong', label: 'Strong ' + s }
    if (s >= 75) return { cls: 'good', label: 'Good ' + s }
    if (s >= 50) return { cls: 'fair', label: 'Fair ' + s }
    return { cls: 'weak', label: 'Weak ' + s }
  }

  function metricTone(kind, value) {
    const v = Number(value)
    if (!Number.isFinite(v)) return 'neutral'
    if (kind === 'sharpe') {
      if (v >= 1.0) return 'positive'
      if (v >= 0.5) return 'warning'
      return 'negative'
    }
    if (kind === 'drawdown') {
      if (v <= 15) return 'positive'
      if (v <= 30) return 'warning'
      return 'negative'
    }
    if (kind === 'dataQuality') {
      if (v >= 80) return 'positive'
      if (v >= 60) return 'warning'
      return 'negative'
    }
    return 'neutral'
  }

  function badge(cls, text) {
    return '<span class="lib-metric-badge lib-metric-badge--' + cls + '">' + escapeHtml(text) + '</span>'
  }

  function georgeBadge(i) {
    const verified = String(i.georgeVerifiedBy || '').toUpperCase() === 'USER_CONFIRMED'
    if (verified) {
      return (
        '<span class="lib-george-badge lib-george-badge--confirmed" title="You confirmed this fund in George">' +
        '&#10003; Confirmed in George</span>'
      )
    }
    return (
      '<button type="button" class="lib-george-badge lib-george-badge--unverified" data-verify-isin="' +
      escapeHtml(i.isin || '') +
      '" title="Click only after you verified this ISIN in George broker">' +
      '&#9888; Unverified — click to confirm</button>'
    )
  }

  function returnSourceBadge(i) {
    const src = String(i.return1yrSource || 'SEEDED').toUpperCase()
    const cls = src === 'COMPUTED' ? 'positive' : 'warning'
    const stale = i.metricsStaleDays != null && Number(i.metricsStaleDays) > 5
    const age =
      i.metricsStaleDays != null && Number(i.metricsStaleDays) === 0
        ? 'today'
        : stale
          ? Number(i.metricsStaleDays) + 'd stale'
          : i.metricsStaleDays != null
            ? Number(i.metricsStaleDays) + 'd ago'
            : ''
    return badge(cls, src + (age ? ' (' + age + ')' : ''))
  }

  let allInstruments = []

  async function load() {
    let data = {}
    try {
      const res = await fetch('/api/library').then((r) => r.json())
      data = res?.data || {}
    } catch {}

    allInstruments = data.instruments || []
    renderHero(allInstruments)
    applyFilters()
  }

  function renderHero(insts) {
    document.getElementById('hero-count').textContent = String(insts.length)

    const inGeorge = insts.filter((i) => String(i.georgeVerifiedBy || '').toUpperCase() === 'USER_CONFIRMED').length
    document.getElementById('stat-george').textContent =
      inGeorge + ' verified / ' + insts.length

    const scores = insts.map((i) => Number(i.score) || 0).filter((s) => s > 0)
    const avgScore =
      scores.length > 0
        ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
        : 0
    document.getElementById('stat-avg-score').textContent = avgScore > 0 ? String(avgScore) : '—'

    const ters = insts.map((i) => Number(i.terPct) || 0).filter((t) => t > 0)
    const avgTer = ters.length > 0 ? ters.reduce((a, b) => a + b, 0) / ters.length : 0
    document.getElementById('stat-avg-ter').textContent =
      avgTer > 0 ? fmt2(avgTer) + '%' : '—'

    const counts = { EQUITY: 0, BONDS: 0, CASH: 0, COMMODITY: 0, OTHER: 0 }
    insts.forEach((i) => {
      const c = String(i.category || 'OTHER').toUpperCase()
      counts[c] = (counts[c] || 0) + 1
    })
    document.getElementById('stat-mix').textContent =
      counts.EQUITY + ' / ' + counts.BONDS + ' / ' + counts.CASH
  }

  function applyFilters() {
    const cat = document.getElementById('filter-category').value
    const search = document.getElementById('filter-search').value.trim().toLowerCase()
    const georgeOnly = document.getElementById('filter-george').checked

    let filtered = allInstruments.slice()

    if (cat) {
      filtered = filtered.filter((i) => String(i.category).toUpperCase() === cat)
    }
    if (search) {
      filtered = filtered.filter((i) => {
        const hay = (
          (i.name || '') + ' ' + (i.isin || '') + ' ' + (i.ticker || '')
        ).toLowerCase()
        return hay.includes(search)
      })
    }
    if (georgeOnly) {
      filtered = filtered.filter(
        (i) => String(i.georgeVerifiedBy || '').toUpperCase() === 'USER_CONFIRMED'
      )
    }

    filtered.sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))

    document.getElementById('lib-subtitle').textContent =
      filtered.length + ' ' + (filtered.length === 1 ? 'fund' : 'funds') +
      ' shown - sorted by score'

    const tbody = document.getElementById('lib-tbody')
    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr><td colspan="10" class="empty-state">
          <div class="empty-state-message">No funds match these filters.</div>
        </td></tr>
      `
      return
    }

    tbody.innerHTML = filtered
      .map((i) => {
        const ter = Number(i.terPct) || 0
        const ret3 = Number(i.return3yr)
        const ret3Str = Number.isFinite(ret3)
          ? (ret3 >= 0 ? '+' : '') + fmt1(ret3) + '%'
          : '—'
        const ret3Cls = Number.isFinite(ret3)
          ? ret3 >= 0
            ? 'text-positive'
            : 'text-negative'
          : 'text-tertiary'

        const bucket = scoreBucket(i.score)
        const dq = i.dataQuality != null ? Number(i.dataQuality) : null
        const sharpe = i.sharpeRatio != null ? Number(i.sharpeRatio) : null
        const dd = i.maxDrawdownPct != null ? Number(i.maxDrawdownPct) : null
        const vol = i.volatility1yr != null ? Number(i.volatility1yr) : null
        const days = Number(i.priceHistoryDays) || 0

        const dqBadge =
          dq != null
            ? badge(metricTone('dataQuality', dq), 'DQ ' + Math.round(dq) + '/100')
            : badge('neutral', 'DQ —')
        const sharpeBadge =
          sharpe != null
            ? badge(metricTone('sharpe', sharpe), 'Sharpe ' + fmt2(sharpe))
            : badge('neutral', 'Sharpe —')
        const ddBadge =
          dd != null
            ? badge(metricTone('drawdown', dd), 'DD ' + fmt1(dd) + '%')
            : badge('neutral', 'DD —')
        const volText =
          vol != null ? fmt1(vol) + '%/yr' : days > 0 ? 'pending' : '—'
        const updated =
          i.metricsStaleDays != null && Number(i.metricsStaleDays) === 0
            ? 'today'
            : i.metricsStaleDays != null
              ? Number(i.metricsStaleDays) + 'd ago'
              : '—'

        return `
          <tr>
            <td>
              <div class="fund-name">${escapeHtml(i.name || '—')}</div>
              <div class="fund-isin">${escapeHtml(i.isin || '')}</div>
              <div class="lib-metrics-row">${dqBadge}${sharpeBadge}${ddBadge}</div>
            </td>
            <td><span class="text-secondary">${escapeHtml(i.category || '—')}</span></td>
            <td class="num">${fmt2(ter)}</td>
            <td class="num"><span class="${ret3Cls}">${ret3Str}</span></td>
            <td class="num">${escapeHtml(volText)}</td>
            <td>${returnSourceBadge(i)}</td>
            <td class="text-tertiary" style="font-size:0.8rem">${escapeHtml(updated)}${days > 0 ? ' · ' + days + 'd hist' : ''}</td>
            <td><span class="score-badge ${bucket.cls}">${escapeHtml(bucket.label)}</span></td>
            <td>${georgeBadge(i)}</td>
          </tr>
        `
      })
      .join('')
  }

  document.getElementById('filter-category')?.addEventListener('change', applyFilters)
  document.getElementById('filter-search')?.addEventListener('input', applyFilters)
  document.getElementById('filter-george')?.addEventListener('change', applyFilters)
  document.getElementById('refresh-btn')?.addEventListener('click', () => location.reload())

  document.getElementById('lib-tbody')?.addEventListener('click', async (ev) => {
    const t = ev.target
    if (!t || !t.getAttribute) return
    const isin = t.getAttribute('data-verify-isin')
    if (!isin) return
    ev.preventDefault()
    const ok = window.confirm(
      'Confirm you personally checked George (Erste) and this fund ISIN is available to buy there.\n\nISIN: ' +
        isin
    )
    if (!ok) return
    t.disabled = true
  const origText = t.textContent
    t.textContent = 'Saving…'
    try {
      const res = await fetch(
        '/api/library/instrument/' + encodeURIComponent(isin) + '/verify-george',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true })
        }
      )
      const j = await res.json().catch(() => ({}))
      if (!res.ok || j.success === false) throw new Error(j.error || 'Verify failed')
      const idx = allInstruments.findIndex((x) => x.isin === isin)
      if (idx >= 0 && j.data?.instrument) allInstruments[idx] = j.data.instrument
      renderHero(allInstruments)
      applyFilters()
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e))
      t.disabled = false
      t.textContent = origText
    }
  })

  document.getElementById('add-isin-btn')?.addEventListener('click', async () => {
    const input = document.getElementById('add-isin-input')
    const georgeEl = document.getElementById('add-isin-george')
    const panel = document.getElementById('add-isin-status')
    const raw = (input && input.value) || ''
    const isin = raw.trim().toUpperCase()
    if (!isin) {
      if (panel) {
        panel.style.display = 'block'
        panel.textContent = 'Enter an ISIN.'
        panel.className = 'ai-status-panel ai-status-error'
      }
      return
    }
    const btn = document.getElementById('add-isin-btn')
    const orig = btn && btn.textContent
    if (btn) {
      btn.disabled = true
      btn.textContent = 'Adding…'
    }
    if (panel) {
      panel.style.display = 'block'
      panel.textContent = 'Adding instrument…'
      panel.className = 'ai-status-panel ai-status-muted'
    }
    try {
      const res = await fetch('/api/library/add-isin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          isin,
          availableInGeorge: !!(georgeEl && georgeEl.checked)
        })
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok || j.success === false) throw new Error(j.error || 'Add failed')
      const d = j.data || {}
      const inst = d.instrument || {}
      const conv = d.conviction || {}
      const sharpe =
        conv.sharpeRatio != null && Number.isFinite(Number(conv.sharpeRatio))
          ? Number(conv.sharpeRatio).toFixed(2)
          : 'pending'
      const price = inst.lastPrice != null ? String(inst.lastPrice) : '—'
      if (panel) {
        panel.className = 'ai-status-panel ai-status-positive'
        panel.textContent =
          'Added: ' +
          (inst.name || isin) +
          ' — last price ' +
          price +
          ' — Sharpe ' +
          sharpe +
          (conv.canRecommend === false && conv.convictionReason
            ? ' — ' + String(conv.convictionReason)
            : '')
      }
      await load()
    } catch (e) {
      if (panel) {
        panel.className = 'ai-status-panel ai-status-error'
        panel.textContent = e instanceof Error ? e.message : String(e)
      }
    } finally {
      if (btn) {
        btn.disabled = false
        btn.textContent = orig || 'Add'
      }
    }
  })

  load().catch(() => {
    document.getElementById('lib-tbody').innerHTML = `
      <tr><td colspan="10" class="empty-state">
        <div class="empty-state-message">Could not load library. Try refresh.</div>
      </td></tr>
    `
  })
})()

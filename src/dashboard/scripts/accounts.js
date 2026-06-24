/**
 * /accounts — V6.
 * Full CRUD for the Account model: bank, savings, pension, NRE/NRO, FDs.
 * Uses PieFetch + PieUi.
 */
;(function () {
  'use strict'

  const TYPES = [
    { value: 'SAVINGS', label: 'Savings' },
    { value: 'CURRENT', label: 'Current / Checking' },
    { value: 'PENSION', label: 'Pension' },
    { value: 'FIXED_DEPOSIT', label: 'Fixed deposit' },
    { value: 'NRE', label: 'NRE' },
    { value: 'NRO', label: 'NRO' },
    { value: 'FCNR', label: 'FCNR' },
    { value: 'BROKERAGE_CASH', label: 'Brokerage cash' }
  ]
  const COUNTRIES = [
    { value: 'CZ', label: 'Czech Republic' },
    { value: 'IN', label: 'India' },
    { value: 'EU', label: 'EU (other)' },
    { value: 'US', label: 'United States' },
    { value: 'OTHER', label: 'Other' }
  ]
  const CURRENCIES = ['CZK', 'EUR', 'USD', 'INR', 'GBP']

  const fmt0 = (n) =>
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(
      Math.round(Number(n) || 0)
    )
  const fmt2 = (n) => (Number(n) || 0).toFixed(2)
  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  let cached = []
  let fxCzkPerUnit = { EUR: null, USD: null, INR: null, GBP: null }
  let macroPulse = null

  function toCzk(amount, currency) {
    const c = String(currency || 'CZK').toUpperCase()
    if (c === 'CZK') return Number(amount) || 0
    const rate = fxCzkPerUnit[c]
    if (!rate) return null
    return (Number(amount) || 0) * rate
  }

  async function load() {
    const ph = window.PiePageHealth
    try {
      const [a, fx, macro] = await Promise.all([
        PieFetch.get('/api/accounts'),
        PieFetch.get('/api/currency/rates').catch(() => null),
        fetch('/api/macro/pulse').then((r) => r.json()).catch(() => null)
      ])
      macroPulse = macro?.success ? macro.data?.pulse || macro.data : null
      cached = a?.data?.accounts || []
      const r = fx?.data?.czkPerUnit || {}
      fxCzkPerUnit = {
        EUR: Number(r.EUR) || null,
        USD: Number(r.USD) || null,
        INR: Number(r.INR) || null,
        GBP: Number(r.GBP) || null
      }
      renderHero(cached)
      renderDemoNamesBanner(cached)
      renderMacroBanner()
      renderTable(cached)
      if (ph) {
        let newestMs = null
        for (const row of cached || []) {
          const t = row && (row.updatedAt || row.createdAt)
          if (!t) continue
          const ms = new Date(t).getTime()
          if (!Number.isFinite(ms)) continue
          if (newestMs == null || ms > newestMs) newestMs = ms
        }
        const last = newestMs != null ? new Date(newestMs).toISOString() : new Date().toISOString()
        ph.updatePageHealthDot('accounts', last, false, 'Accounts loaded')
      }
    } catch (e) {
      document.getElementById('accounts-tbody').innerHTML =
        '<tr><td colspan="8" class="empty-state"><div class="empty-state-message">' +
        escapeHtml('Could not load accounts: ' + (e.message || e)) +
        '</div></td></tr>'
      if (ph) ph.updatePageHealthDot('accounts', null, true, 'Failed to load accounts')
    }
  }

  function renderDemoNamesBanner(accounts) {
    const el = document.getElementById('demo-names-banner')
    if (!el) return
    const demo = (accounts || []).filter((a) => String(a.name || '').includes('(demo)'))
    if (!demo.length) {
      el.hidden = true
      el.innerHTML = ''
      return
    }
    el.hidden = false
    el.innerHTML =
      '<section class="card" style="margin-bottom:var(--space-4);border-color:var(--color-warning-muted,#fef3c7)">' +
      '<p style="margin:0 0 var(--space-2);font-size:var(--text-sm)">' +
      escapeHtml(`${demo.length} account name(s) still contain "(demo)" — leftover from demo mode.`) +
      '</p>' +
      '<button type="button" class="btn btn-primary btn-sm" id="cleanup-demo-names-btn">Clean up names</button></section>'
    document.getElementById('cleanup-demo-names-btn')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget
      btn.disabled = true
      btn.textContent = 'Cleaning…'
      try {
        await PieFetch.post('/api/accounts/cleanup-demo-names', {})
        PieUi.toast('Account names updated', 'success')
        await load()
      } catch (e) {
        PieUi.toast('Cleanup failed: ' + (e.message || e), 'error')
        btn.disabled = false
        btn.textContent = 'Clean up names'
      }
    })
  }

  function renderHero(accounts) {
    const active = accounts.filter((a) => a.isActive !== false)
    let totalCzk = 0
    const sums = { CZK: 0, EUR: 0, INR: 0 }
    active.forEach((a) => {
      const c = String(a.currency || 'CZK').toUpperCase()
      const bal = Number(a.balanceLocal) || 0
      if (sums[c] != null) sums[c] += bal
      const inCzk = toCzk(bal, c)
      if (inCzk != null) totalCzk += inCzk
    })
    document.getElementById('hero-total').textContent = fmt0(totalCzk) + ' Kč'
    document.getElementById('stat-active').textContent = String(active.length)
    document.getElementById('stat-czk').textContent = fmt0(sums.CZK) + ' Kč'
    document.getElementById('stat-eur').textContent = fmt0(sums.EUR) + ' €'
    document.getElementById('stat-inr').textContent = '₹ ' + fmt0(sums.INR)
    document.getElementById('accounts-subtitle').textContent =
      active.length + ' active · ' + (accounts.length - active.length) + ' inactive'
  }

  function rateLabel(a) {
    const tiers = a && a.interestTiers
    if (Array.isArray(tiers) && tiers.length > 0) {
      return tiers
        .map((t) => {
          const upTo = t && t.upTo != null ? Number(t.upTo) : null
          const r = t && t.ratePct != null ? Number(t.ratePct) : null
          if (!Number.isFinite(r)) return null
          if (upTo != null && Number.isFinite(upTo)) return `${r}% (up to ${fmt0(upTo)})`
          return `${r}%`
        })
        .filter(Boolean)
        .join(' · ')
    }
    if (a && a.interestRatePct != null) return fmt2(a.interestRatePct) + '%'
    return '—'
  }

  function roleBadge(a) {
    const role = String(a?.accountRole || '').toUpperCase()
    const note = String(a?.capitalEfficiencyNote || '').trim()
    if ((role === 'SLEEPING' || role === 'LONG_TERM_RESERVE') && note) {
      return `<span class="badge badge-warning" title="${escapeHtml(note)}">💤 Sleeping</span>`
    }
    if (role === 'GEO_STRATEGIC') {
      return `<span class="badge badge-info" title="Strategic account (geo allocation / intentional idle)">Strategic</span>`
    }
    if (role === 'LOCKED') {
      return `<span class="badge badge-neutral" title="Locked / not deployable">Locked</span>`
    }
    return ''
  }

  function fxTrendHtml(currency) {
    const U = window.PieIntelligenceUi
    if (!U || !macroPulse) return ''
    const c = String(currency || '').toUpperCase()
    let trend = ''
    if (c === 'INR') trend = macroPulse.eurInrTrend || ''
    if (c === 'EUR') trend = macroPulse.czkEurTrend || ''
    if (!trend) return ''
    const t = U.fxTrendArrow(trend)
    return (
      '<span class="fx-trend ' +
      t.cls +
      '" title="30-day FX trend">' +
      t.arrow +
      ' ' +
      escapeHtml(t.label) +
      '</span>'
    )
  }

  function eurRateHint() {
    const r = fxCzkPerUnit.EUR
    if (!r) return ''
    return (
      '<span class="fx-trend fx-trend--flat" title="Spot rate">1 EUR = ' +
      escapeHtml(fmt2(r)) +
      ' Kč</span>'
    )
  }

  function renderMacroBanner() {
    const slot = document.getElementById('accounts-macro-banner-slot')
    if (!slot) return
    const inrTrend = String(macroPulse?.eurInrTrend || '').toLowerCase()
    if (inrTrend !== 'weakening' && inrTrend !== 'down') {
      slot.innerHTML = ''
      return
    }
    slot.innerHTML =
      '<div class="pie-accounts-macro-banner">' +
      '<strong>INR weakening detected</strong> — review FD strategy and EUR/INR conversion timing for India accounts.' +
      '</div>'
  }

  function renderTable(accounts) {
    const tbody = document.getElementById('accounts-tbody')
    if (!accounts.length) {
      tbody.innerHTML = `
        <tr><td colspan="8" class="empty-state">
          <div class="empty-state-cta">
            <div class="empty-state-message">No accounts yet. Add your first bank/savings/pension account.</div>
            <button class="btn btn-primary btn-sm" id="empty-add-btn" type="button">+ Add account</button>
          </div>
        </td></tr>`
      const a = document.getElementById('empty-add-btn')
      if (a) a.addEventListener('click', () => openDrawer(null))
      return
    }
    const czk = accounts.filter((a) => String(a.currency || 'CZK').toUpperCase() === 'CZK')
    const inr = accounts.filter((a) => String(a.currency || '').toUpperCase() === 'INR')
    const other = accounts.filter(
      (a) => !['CZK', 'INR'].includes(String(a.currency || 'CZK').toUpperCase())
    )

    const parts = []
    const sectionRow = (label) =>
      `<tr class="table-section-row"><td colspan="8" class="table-section-label">${escapeHtml(label)}</td></tr>`

    if (czk.length) {
      parts.push(sectionRow('Czech accounts'))
      parts.push(...czk)
    }
    if (inr.length) {
      parts.push(sectionRow('India accounts'))
      parts.push(...inr)
    }
    if (other.length) {
      parts.push(sectionRow('Other accounts'))
      parts.push(...other)
    }

    tbody.innerHTML = parts
      .map((a) => {
        if (typeof a === 'string') return a
        const c = String(a.currency || 'CZK').toUpperCase()
        const bal = Number(a.balanceLocal) || 0
        const czk = toCzk(bal, c)
        return `
        <tr data-id="${escapeHtml(a.id)}">
          <td>
            <div class="fund-name">${escapeHtml(a.name)}</div>
            ${a.notes ? '<div class="fund-isin">' + escapeHtml(a.notes) + '</div>' : ''}
          </td>
          <td><span class="pie-chip">${escapeHtml(a.type || '—')}</span> ${roleBadge(a)}</td>
          <td>${escapeHtml(a.institution || '—')}</td>
          <td>${escapeHtml(a.country || '—')}</td>
          <td class="num"><strong>${fmt0(bal)} ${escapeHtml(c)}</strong>${c === 'EUR' ? eurRateHint() : ''}${fxTrendHtml(c)}</td>
          <td class="num">${czk != null ? fmt0(czk) + ' Kč' : '—'}</td>
          <td class="num">${escapeHtml(rateLabel(a))}</td>
          <td class="num">
            <button class="btn btn-ghost btn-sm" data-act="edit" type="button">Edit</button>
          </td>
        </tr>`
      })
      .join('')
    Array.from(tbody.querySelectorAll('button[data-act="edit"]')).forEach((b) => {
      b.addEventListener('click', (e) => {
        const id = e.currentTarget.closest('tr').getAttribute('data-id')
        const a = cached.find((x) => x.id === id)
        if (a) openDrawer(a)
      })
    })
  }

  function openDrawer(a) {
    const isNew = !a
    const html = `
      <form class="pie-form" id="acc-form" autocomplete="off">
        <div class="pie-form-field">
          <label for="f_name">Name</label>
          <input id="f_name" name="name" value="${escapeHtml(a?.name || '')}" required />
        </div>
        <div class="pie-form-row">
          <div class="pie-form-field">
            <label for="f_type">Type</label>
            <select id="f_type" name="type">${TYPES.map(
              (t) => '<option value="' + t.value + '"' + (a?.type === t.value ? ' selected' : '') + '>' + t.label + '</option>'
            ).join('')}</select>
          </div>
          <div class="pie-form-field">
            <label for="f_country">Country</label>
            <select id="f_country" name="country">${COUNTRIES.map(
              (c) => '<option value="' + c.value + '"' + ((a?.country || 'CZ') === c.value ? ' selected' : '') + '>' + c.label + '</option>'
            ).join('')}</select>
          </div>
        </div>
        <div class="pie-form-field">
          <label for="f_institution">Institution</label>
          <input id="f_institution" name="institution" value="${escapeHtml(a?.institution || '')}" />
        </div>
        <div class="pie-form-row">
          <div class="pie-form-field">
            <label for="f_balance">Balance</label>
            <input id="f_balance" name="balanceLocal" type="number" step="0.01" value="${a?.balanceLocal != null ? a.balanceLocal : ''}" required />
          </div>
          <div class="pie-form-field">
            <label for="f_currency">Currency</label>
            <select id="f_currency" name="currency">${CURRENCIES.map(
              (c) => '<option value="' + c + '"' + ((a?.currency || 'CZK') === c ? ' selected' : '') + '>' + c + '</option>'
            ).join('')}</select>
          </div>
        </div>
        <div class="pie-form-row">
          <div class="pie-form-field">
            <label for="f_rate">Interest rate (% p.a.)</label>
            <input id="f_rate" name="interestRatePct" type="number" step="0.01" value="${a?.interestRatePct != null ? a.interestRatePct : ''}" />
          </div>
          <div class="pie-form-field">
            <label for="f_maturity">Maturity (FDs)</label>
            <input id="f_maturity" name="maturityDate" type="date" value="${
              a?.maturityDate ? new Date(a.maturityDate).toISOString().slice(0, 10) : ''
            }" />
          </div>
        </div>
        <div class="pie-form-field">
          <label for="f_notes">Notes</label>
          <textarea id="f_notes" name="notes" rows="2">${escapeHtml(a?.notes || '')}</textarea>
        </div>
        ${
          isNew
            ? ''
            : `<label style="display:flex;align-items:center;gap:var(--space-2);font-size:var(--text-sm);color:var(--color-text-secondary)">
                 <input type="checkbox" id="f_active" ${a.isActive !== false ? 'checked' : ''} /> Account is active (uncheck to archive)
               </label>`
        }
      </form>`
    const dr = PieUi.drawer({ title: isNew ? 'Add account' : 'Edit account', bodyHtml: html })
    dr.setFooter([
      isNew
        ? null
        : PieUi.btn(
            'Delete…',
            async () => {
              const ok = await PieUi.confirm({
                title: 'Archive account?',
                message: 'This soft-deletes (sets isActive=false). History is preserved.',
                tone: 'danger',
                confirmLabel: 'Archive'
              })
              if (!ok) return
              try {
                await PieFetch.delete('/api/accounts/' + encodeURIComponent(a.id))
                PieUi.toast('Account archived', 'success')
                dr.close()
                await load()
              } catch (e) {
                PieUi.toast('Delete failed: ' + (e.message || e), 'error')
              }
            }
          ),
      PieUi.btn('Cancel', () => dr.close()),
      PieUi.btn(
        isNew ? 'Create' : 'Save',
        async () => {
          const f = document.getElementById('acc-form')
          if (!f.reportValidity()) return
          const fd = new FormData(f)
          const body = {}
          fd.forEach((v, k) => {
            if (v === '' || v == null) return
            if (['balanceLocal', 'interestRatePct'].includes(k)) body[k] = Number(v)
            else body[k] = v
          })
          if (!isNew) body.isActive = !!document.getElementById('f_active')?.checked
          try {
            if (isNew) await PieFetch.post('/api/accounts', body)
            else await PieFetch.put('/api/accounts/' + encodeURIComponent(a.id), body)
            PieUi.toast('Saved', 'success')
            dr.close()
            await load()
          } catch (e) {
            PieUi.toast('Save failed: ' + (e.message || e), 'error')
          }
        },
        'primary'
      )
    ])
  }

  document.getElementById('add-account-btn')?.addEventListener('click', () => openDrawer(null))
  document.getElementById('refresh-btn')?.addEventListener('click', () => load())
  load()
})()

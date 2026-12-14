'use strict'

const $ = id => document.getElementById(id)
const state = { items: [], stats: null, jobs: [], bot: null, log: [] }
const prefs = Object.assign({ sortBy: 'count', dir: 'desc', search: '' }, JSON.parse(localStorage.getItem('terminalPrefs') || '{}'))
const savePrefs = () => localStorage.setItem('terminalPrefs', JSON.stringify(prefs))

// ---------- formatting ----------
function compact (n) {
  if (n < 1000) return String(n)
  const units = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k']]
  for (const [v, u] of units) {
    if (n >= v) {
      const x = n / v
      return (x < 10 ? (Math.floor(x * 10) / 10).toString() : Math.floor(x).toString()) + u
    }
  }
}
const fmt = n => n.toLocaleString('de-DE')
const roman = n => ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][n] || String(n)
const prettyId = s => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())

// ---------- grid ----------
const slotEls = new Map()
const busyKeys = new Set()

function iconFor (item) {
  const img = new Image()
  img.alt = ''
  img.loading = 'lazy'
  img.src = `/icon/${encodeURIComponent(item.name)}.png`
  img.onerror = () => {
    const ph = document.createElement('span')
    ph.className = 'ph'
    ph.textContent = item.displayName.slice(0, 2)
    img.replaceWith(ph)
  }
  return img
}

function slotFor (item) {
  let el = slotEls.get(item.key)
  if (!el) {
    el = document.createElement('button')
    el.className = 'slot'
    el.dataset.key = item.key
    el.appendChild(iconFor(item))
    const cnt = document.createElement('span')
    cnt.className = 'cnt'
    el.appendChild(cnt)
    if (item.enchants && item.enchants.length) el.classList.add('glint')
    slotEls.set(item.key, el)
  }
  el.querySelector('.cnt').textContent = item.count > 1 ? compact(item.count) : ''
  el.setAttribute('aria-label', `${item.displayName}, ${fmt(item.count)} Stück`)
  el.classList.toggle('busy', busyKeys.has(item.key))
  return el
}

const fillers = []
function fillerSlot (i) {
  if (!fillers[i]) {
    const el = document.createElement('div')
    el.className = 'slot filler'
    el.setAttribute('aria-hidden', 'true')
    fillers[i] = el
  }
  return fillers[i]
}

function matches (item, q) {
  if (!q) return true
  q = q.toLowerCase()
  if (item.displayName.toLowerCase().includes(q) || item.name.includes(q.replace(/ /g, '_'))) return true
  return (item.enchants || []).some(e => e.name.replace(/_/g, ' ').includes(q))
}

function renderGrid () {
  const q = prefs.search.trim()
  const list = state.items.filter(i => matches(i, q))
  const mul = prefs.dir === 'asc' ? 1 : -1
  list.sort((a, b) => prefs.sortBy === 'name'
    ? mul * a.displayName.localeCompare(b.displayName, 'de')
    : mul * (a.count - b.count) || a.displayName.localeCompare(b.displayName, 'de'))
  const grid = $('grid')
  const els = list.map(slotFor)
  // fill the visible area with empty slots, like the AE2 terminal
  const wrap = grid.parentElement
  const cols = Math.max(1, Math.floor((wrap.clientWidth - 4) / 36))
  const rows = Math.max(Math.ceil(els.length / cols), Math.floor((wrap.clientHeight - 4) / 36))
  for (let i = els.length; i < rows * cols; i++) els.push(fillerSlot(i - list.length))
  const cur = [...grid.children]
  if (cur.length !== els.length || cur.some((c, i) => c !== els[i])) grid.replaceChildren(...els)
  const live = new Set(state.items.map(i => i.key))
  for (const k of slotEls.keys()) if (!live.has(k)) slotEls.delete(k)
  $('empty').hidden = list.length > 0
  if (!state.items.length) $('empty').textContent = 'Lager ist leer'
  else $('empty').textContent = 'Keine Items gefunden'
}

function renderStats () {
  const s = state.stats
  if (!s) return
  const pct = s.totalSlots ? s.usedSlots / s.totalSlots : 0
  const fill = $('capFill')
  fill.style.width = (pct * 100).toFixed(1) + '%'
  fill.className = 'cap-fill' + (pct > 0.95 ? ' full' : pct > 0.8 ? ' warn' : '')
  $('capText').textContent = `${fmt(s.usedSlots)}/${fmt(s.totalSlots)} Slots · ${fmt(s.types)} Typen · ${fmt(s.items)} Items · ${s.containers} Kisten`
}

function renderBot () {
  const b = state.bot
  if (!b) return
  const dot = $('botDot')
  dot.className = 'dot ' + (b.status === 'online' ? 'on' : b.status === 'getrennt' ? 'off' : 'wait')
  $('botText').textContent = `${b.username} · ${b.status}`
  $('botPos').textContent = `${b.server}${b.pos ? ` · Position ${b.pos.x} ${b.pos.y} ${b.pos.z}` : ''}`
}

const statusText = { queued: 'wartet', running: 'läuft', done: 'fertig', failed: 'Fehler', cancelled: 'abgebr.' }
function renderJobs () {
  const ul = $('jobs')
  ul.replaceChildren()
  if (!state.jobs.length) {
    const li = document.createElement('li')
    li.className = 'none'
    li.textContent = 'Keine Aufträge'
    ul.appendChild(li)
    return
  }
  for (const j of state.jobs) {
    const li = document.createElement('li')
    const row = document.createElement('div')
    row.className = 'row'
    const lbl = document.createElement('span')
    lbl.className = 'lbl'
    lbl.textContent = j.label
    lbl.title = j.label
    const st = document.createElement('span')
    st.className = 'st ' + j.status
    st.textContent = statusText[j.status] || j.status
    row.append(lbl, st)
    if (j.status === 'queued' || j.status === 'running') {
      const x = document.createElement('button')
      x.className = 'x'
      x.textContent = '✕'
      x.title = 'Abbrechen'
      x.setAttribute('aria-label', `${j.label} abbrechen`)
      x.onclick = () => post(`/api/cancel/${j.id}`)
      row.append(x)
    }
    li.append(row)
    if (j.progress && j.status === 'running') {
      const bar = document.createElement('div')
      bar.className = 'bar'
      const f = document.createElement('div')
      f.style.width = Math.min(100, 100 * j.progress.done / Math.max(1, j.progress.total)) + '%'
      bar.append(f)
      li.append(bar)
    }
    const msg = j.error || j.note
    if (msg) {
      const m = document.createElement('div')
      m.className = 'msg'
      m.textContent = msg
      li.append(m)
    }
    ul.append(li)
  }
}

function renderLog () {
  const ul = $('log')
  ul.replaceChildren(...state.log.slice().reverse().map(l => {
    const li = document.createElement('li')
    const t = document.createElement('time')
    t.textContent = new Date(l.t).toLocaleTimeString('de-DE')
    li.append(t, document.createTextNode(l.msg))
    return li
  }))
}

function renderToolbar () {
  $('sortBy').textContent = prefs.sortBy === 'name' ? 'Az' : '#'
  $('sortBy').title = 'Sortieren nach: ' + (prefs.sortBy === 'name' ? 'Name' : 'Anzahl')
  $('sortDir').textContent = prefs.dir === 'asc' ? '▲' : '▼'
  $('sortDir').title = 'Richtung: ' + (prefs.dir === 'asc' ? 'aufsteigend' : 'absteigend')
}

function render () {
  busyKeys.clear()
  renderGrid()
  renderStats()
  renderBot()
  renderJobs()
  renderLog()
  if (dlg.item) {
    const fresh = state.items.find(i => i.key === dlg.item.key)
    if (fresh) { dlg.item = fresh; $('dlgAvail').textContent = `Verfügbar: ${fmt(fresh.count)}` }
  }
}

// ---------- tooltip ----------
const tip = $('tooltip')
function showTip (item, x, y) {
  tip.replaceChildren()
  const name = document.createElement('div')
  name.className = 't-name' + (item.enchants?.length ? ' ench' : '') + (item.customName ? ' custom' : '')
  name.textContent = item.displayName
  tip.append(name)
  for (const e of item.enchants || []) {
    const d = document.createElement('div')
    d.className = 't-ench'
    d.textContent = `${prettyId(e.name)} ${roman(e.lvl)}`
    tip.append(d)
  }
  if (item.damage && item.damage.max) {
    const d = document.createElement('div')
    d.textContent = `Haltbarkeit: ${item.damage.max - item.damage.used} / ${item.damage.max}`
    tip.append(d)
  }
  const c = document.createElement('div')
  c.textContent = `Im Lager: ${fmt(item.count)}`
  const id = document.createElement('div')
  id.className = 't-id'
  id.textContent = `minecraft:${item.name}`
  tip.append(c, id)
  tip.hidden = false
  moveTip(x, y)
}
function moveTip (x, y) {
  const r = tip.getBoundingClientRect()
  let left = x + 14; let top = y - 10
  if (left + r.width > innerWidth - 4) left = x - r.width - 10
  if (top + r.height > innerHeight - 4) top = innerHeight - r.height - 4
  tip.style.left = left + 'px'
  tip.style.top = Math.max(4, top) + 'px'
}
const itemOf = el => el && state.items.find(i => i.key === el.dataset.key)

const grid = $('grid')
grid.addEventListener('mouseover', e => {
  const it = itemOf(e.target.closest('.slot'))
  if (it) showTip(it, e.clientX, e.clientY)
})
grid.addEventListener('mousemove', e => { if (!tip.hidden) moveTip(e.clientX, e.clientY) })
grid.addEventListener('mouseleave', () => { tip.hidden = true })
grid.addEventListener('focusin', e => {
  const el = e.target.closest('.slot'); const it = itemOf(el)
  if (it) { const r = el.getBoundingClientRect(); showTip(it, r.right, r.top + 10) }
})
grid.addEventListener('focusout', () => { tip.hidden = true })

grid.addEventListener('click', e => {
  const it = itemOf(e.target.closest('.slot'))
  if (!it) return
  if (e.shiftKey) request(it, Math.min(it.stackSize, it.count))
  else openDialog(it)
})
grid.addEventListener('contextmenu', e => {
  const it = itemOf(e.target.closest('.slot'))
  if (!it) return
  e.preventDefault()
  request(it, 1)
})

// ---------- requests ----------
async function post (url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
  const data = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(data.error || r.statusText)
  return data
}
async function request (item, amount) {
  try {
    await post('/api/request', { key: item.key, amount })
    return null
  } catch (err) {
    return err.message
  }
}

// ---------- amount dialog ----------
const dlg = { item: null, lastFocus: null }
function openDialog (item) {
  tip.hidden = true
  dlg.item = item
  dlg.lastFocus = document.activeElement
  $('dlgName').textContent = item.displayName
  $('dlgAvail').textContent = `Verfügbar: ${fmt(item.count)}`
  $('dlgIcon').src = `/icon/${encodeURIComponent(item.name)}.png`
  $('dlgStack').textContent = `1 Stack (${item.stackSize})`
  $('dlgAmount').value = Math.min(item.stackSize, item.count)
  $('dlgError').hidden = true
  $('dialog').hidden = false
  $('dlgAmount').focus()
  $('dlgAmount').select()
}
function closeDialog () {
  $('dialog').hidden = true
  dlg.item = null
  if (dlg.lastFocus) dlg.lastFocus.focus()
}
function setAmount (n) {
  $('dlgAmount').value = Math.max(1, Math.min(dlg.item.count, Math.floor(n) || 1))
}
document.querySelectorAll('[data-add]').forEach(b => {
  b.onclick = () => setAmount(Number($('dlgAmount').value || 0) + Number(b.dataset.add))
})
$('dlgStack').onclick = () => setAmount(dlg.item.stackSize)
$('dlgAll').onclick = () => setAmount(dlg.item.count)
$('dlgCancel').onclick = closeDialog
$('dlgOk').onclick = async () => {
  const err = await request(dlg.item, Number($('dlgAmount').value))
  if (err) { $('dlgError').textContent = err; $('dlgError').hidden = false } else closeDialog()
}
$('dialog').addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDialog()
  if (e.key === 'Enter') $('dlgOk').click()
})
$('dialog').addEventListener('click', e => { if (e.target === $('dialog')) closeDialog() })

// ---------- toolbar ----------
$('search').value = prefs.search
$('search').addEventListener('input', e => { prefs.search = e.target.value; savePrefs(); renderGrid() })
$('sortBy').onclick = () => { prefs.sortBy = prefs.sortBy === 'name' ? 'count' : 'name'; savePrefs(); renderToolbar(); renderGrid() }
$('sortDir').onclick = () => { prefs.dir = prefs.dir === 'asc' ? 'desc' : 'asc'; savePrefs(); renderToolbar(); renderGrid() }
$('btnScan').onclick = () => post('/api/scan')
$('btnImport').onclick = () => post('/api/import')
$('btnDefrag').onclick = () => post('/api/defrag')
document.addEventListener('keydown', e => {
  if (!$('dialog').hidden) return
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && document.activeElement !== $('search')) $('search').focus()
})
renderToolbar()
let resizeTimer
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderGrid, 100) })

// ---------- live connection ----------
function connect () {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
  ws.onmessage = e => {
    const msg = JSON.parse(e.data)
    if (msg.type === 'state') {
      const first = !state.stats
      Object.assign(state, msg)
      render()
      if (first) requestAnimationFrame(renderGrid) // layout is final only after the first paint
      const open = first && new URLSearchParams(location.search).get('open')
      const it = open && state.items.find(i => i.key === open)
      if (it) openDialog(it)
    }
  }
  ws.onclose = () => {
    state.bot = Object.assign({}, state.bot || { username: 'Bot', server: '' }, { status: 'getrennt', pos: null })
    state.bot.status = 'Web-Verbindung weg'
    renderBot()
    $('botDot').className = 'dot off'
    setTimeout(connect, 2000)
  }
}
connect()

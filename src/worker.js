// Everything the bot physically does: walking, opening containers, moving items.
// All actions run as jobs in one queue, so two jobs never fight over the bot.
const { EventEmitter } = require('events')
const { Vec3 } = require('vec3')
const { Movements, goals: { GoalLookAtBlock } } = require('mineflayer-pathfinder')
const { describeItem, setRegistry } = require('./items')
const { posKey } = require('./storage')

const CW = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] }
const CCW = { north: [-1, 0], east: [0, -1], south: [1, 0], west: [0, 1] }
const toVec = p => new Vec3(p.x, p.y, p.z)
const fmtPos = p => `${p.x} ${p.y} ${p.z}`

function withTimeout (promise, ms, message, onTimeout) {
  let timer
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve, reject) => {
      timer = setTimeout(() => { if (onTimeout) onTimeout(); reject(new Error(message)) }, ms)
    })
  ])
}

class Worker extends EventEmitter {
  constructor (cfg, index) {
    super()
    this.cfg = cfg
    this.index = index
    this.bot = null
    this.ready = false
    this.queue = []
    this.jobs = [] // visible history, newest first
    this.running = null
    this.nextId = 1
    this.logLines = []
    this.excluded = new Set()
    this.inputBlocked = false
    this.lastActivity = Date.now()
    this.lastDefrag = 0
    this._poll = setInterval(() => this._pollInput(), Math.max(1, cfg.inputPollSeconds) * 1000)
  }

  // ---------- lifecycle ----------

  attach (bot) {
    this.bot = bot
    this.ready = false
  }

  async onReady () {
    setRegistry(this.bot.registry)
    const m = new Movements(this.bot)
    m.canDig = false
    m.allow1by1towers = false
    m.allowParkour = false
    m.scafoldingBlocks = []
    m.canOpenDoors = false
    this.bot.pathfinder.setMovements(m)
    this.excluded = new Set()
    for (const p of [this.cfg.input, this.cfg.output]) {
      this.excluded.add(posKey(p))
      const b = this.bot.blockAt(toVec(p))
      if (!b) this.log(`Warnung: Kiste bei ${fmtPos(p)} ist nicht geladen`)
      else {
        const partner = this.partnerOf(b)
        if (partner) this.excluded.add(posKey(partner))
      }
    }
    this.ready = true
    this.enqueue('sync', 'Lager abgleichen', job => this.syncJob(job))
    this._pump()
  }

  detach () {
    this.ready = false
    if (this.running) this.running.cancelled = true
  }

  log (msg) {
    const line = { t: Date.now(), msg }
    console.log(`[bot] ${msg}`)
    this.logLines.push(line)
    if (this.logLines.length > 100) this.logLines.shift()
    this.emit('log', line)
  }

  // ---------- job queue ----------

  enqueue (type, label, fn, opts = {}) {
    const job = { id: this.nextId++, type, label, status: 'queued', progress: null, note: null, error: null, created: Date.now(), silent: !!opts.silent }
    Object.defineProperty(job, 'fn', { value: fn, enumerable: false })
    this.queue.push(job)
    if (!job.silent) this._addHistory(job)
    this.emit('jobs')
    setImmediate(() => this._pump())
    return job
  }

  cancel (id) {
    const i = this.queue.findIndex(j => j.id === id)
    if (i >= 0) {
      const [job] = this.queue.splice(i, 1)
      job.status = 'cancelled'
      this.emit('jobs')
      return true
    }
    if (this.running && this.running.id === id) {
      this.running.cancelled = true
      return true
    }
    return false
  }

  _addHistory (job) {
    if (!this.jobs.includes(job)) this.jobs.unshift(job)
    const finished = this.jobs.filter(j => !['queued', 'running'].includes(j.status))
    if (finished.length > 25) {
      const drop = new Set(finished.slice(25))
      this.jobs = this.jobs.filter(j => !drop.has(j))
    }
  }

  async _pump () {
    if (this.running || !this.ready) return
    const job = this.queue.shift()
    if (!job) return
    this.running = job
    job.status = 'running'
    job.started = Date.now()
    this.emit('jobs')
    try {
      await job.fn(job)
      job.status = job.cancelled ? 'cancelled' : 'done'
    } catch (err) {
      job.status = 'failed'
      job.error = err.message
      this.log(`Auftrag "${job.label}" fehlgeschlagen: ${err.message}`)
      if (this.bot && this.bot.currentWindow) {
        try { this.bot.closeWindow(this.bot.currentWindow) } catch {}
      }
    } finally {
      job.finished = Date.now()
      this.running = null
      if (job.silent && (job.didWork || job.status === 'failed')) this._addHistory(job)
      if (job.type !== 'defrag' && (!job.silent || job.didWork)) this.lastActivity = Date.now()
      this.emit('jobs')
      setImmediate(() => this._pump())
    }
  }

  _pollInput () {
    if (!this.ready || this.running || this.queue.length) return
    const idleMs = this.cfg.defragIdleMinutes * 60000
    if (idleMs > 0 && Date.now() - this.lastActivity > idleMs && this.lastDefrag < this.lastActivity && this.index.needsDefrag()) {
      this.requestDefrag('Lager aufräumen (automatisch)')
      return
    }
    this.enqueue('import', 'Eingabe prüfen', job => this.importJob(job), { silent: true })
  }

  jobList () {
    return this.jobs.map(j => ({ id: j.id, type: j.type, label: j.label, status: j.status, progress: j.progress, note: j.note, error: j.error, created: j.created, finished: j.finished }))
  }

  // ---------- world helpers ----------

  /**
   * Other half of a double chest, or null. Same rule as vanilla: a "left" half connects
   * clockwise of its facing, a "right" half counter-clockwise (verified on a 1.21.4 server).
   */
  partnerOf (block) {
    if (!block || !['chest', 'trapped_chest'].includes(block.name)) return null
    const p = block.getProperties()
    if (p.type !== 'left' && p.type !== 'right') return null
    const d = (p.type === 'left' ? CW : CCW)[p.facing]
    if (!d) return null
    const pos = block.position.offset(d[0], 0, d[1])
    const b = this.bot.blockAt(pos)
    if (!b || b.name !== block.name) return null
    const bp = b.getProperties()
    return bp.facing === p.facing && bp.type === (p.type === 'left' ? 'right' : 'left') ? pos : null
  }

  /** Every storage container in the configured box, one entry per (double) chest. */
  discover () {
    const { corner1: a, corner2: b, containerBlocks } = this.cfg.storage
    const names = new Set(containerBlocks)
    const found = new Map()
    let unloaded = 0
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++) {
      for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) {
        for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++) {
          const block = this.bot.blockAt(new Vec3(x, y, z))
          if (!block) { unloaded++; continue }
          if (!names.has(block.name)) continue
          const partner = this.partnerOf(block)
          let pos = block.position
          if (partner && posKey(partner) < posKey(pos)) pos = partner
          const k = posKey(pos)
          if (this.excluded.has(posKey(block.position)) || (partner && this.excluded.has(posKey(partner)))) continue
          if (!found.has(k)) found.set(k, { pos: { x: pos.x, y: pos.y, z: pos.z }, block: block.name })
        }
      }
    }
    if (unloaded) this.log(`Warnung: ${unloaded} Blöcke im Lagerbereich sind nicht geladen (Bot zu weit weg?)`)
    return [...found.values()]
  }

  distTo (pos) {
    return this.bot.entity.position.distanceTo(toVec(pos).offset(0.5, 0.5, 0.5))
  }

  nearest (list, getPos = x => x.pos) {
    let best = null; let bestD = Infinity
    for (const e of list) {
      const d = this.distTo(getPos(e))
      if (d < bestD) { bestD = d; best = e }
    }
    return best
  }

  async goNear (pos) {
    const target = toVec(pos)
    const eye = this.bot.entity.position.offset(0, this.bot.entity.eyeHeight || 1.62, 0)
    if (eye.distanceTo(target.offset(0.5, 0.5, 0.5)) <= this.cfg.reach) return
    const goal = new GoalLookAtBlock(target, this.bot.world, { reach: this.cfg.reach })
    await withTimeout(this.bot.pathfinder.goto(goal), 60000, `Kein Weg zu ${fmtPos(pos)} (Timeout)`, () => this.bot.pathfinder.stop())
  }

  async openAt (pos) {
    if (!this.ready) throw new Error('Bot ist nicht verbunden')
    const block = this.bot.blockAt(toVec(pos))
    if (!block) throw new Error(`Block bei ${fmtPos(pos)} ist nicht geladen`)
    await this.goNear(pos)
    try {
      return await withTimeout(this.bot.openContainer(block), 10000, `Container bei ${fmtPos(pos)} öffnet nicht`)
    } catch (err) {
      if (/No path|noPath/i.test(err.message)) throw new Error(`Kein Weg zu ${fmtPos(pos)}`)
      throw err
    }
  }

  close (win) {
    try { this.bot.closeWindow(win) } catch {}
  }

  snapshot (win) {
    const out = []
    for (let i = 0; i < win.inventoryStart; i++) out.push(describeItem(win.slots[i]))
    return out
  }

  // ---------- slot level moves (exact, component-aware) ----------

  async click (slot, button) {
    await this.bot.clickWindow(slot, button, 0)
  }

  /** Move up to n items from slot `from` to slot `to` (empty or same item with room). */
  async moveItems (win, from, to, n) {
    const src = win.slots[from]
    if (!src) return 0
    const dst = win.slots[to]
    const space = dst ? dst.stackSize - dst.count : src.stackSize
    const amount = Math.min(n, src.count, space)
    if (amount <= 0) return 0
    const asMuchAsFits = amount === src.count || amount === space
    await this.click(from, 0) // pick up the whole stack
    if (asMuchAsFits) {
      await this.click(to, 0)
    } else {
      for (let i = 0; i < amount; i++) await this.click(to, 1) // drop one at a time
    }
    if (win.selectedItem) await this.click(from, 0) // put the rest back
    return amount
  }

  findTarget (win, start, end, key) {
    for (let i = start; i < end; i++) {
      const s = win.slots[i]
      if (s && s.count < s.stackSize && describeItem(s).key === key) return i
    }
    for (let i = start; i < end; i++) if (!win.slots[i]) return i
    return -1
  }

  /** Move up to n items from `from` into the range [start, end), merging first. */
  async moveInto (win, from, start, end, n) {
    let moved = 0
    while (n > moved && win.slots[from]) {
      const key = describeItem(win.slots[from]).key
      const to = this.findTarget(win, start, end, key)
      if (to < 0) break
      const m = await this.moveItems(win, from, to, n - moved)
      if (m === 0) break
      moved += m
    }
    return moved
  }

  async clearCursor (win) {
    if (!win.selectedItem) return
    const key = describeItem(win.selectedItem).key
    let to = this.findTarget(win, win.inventoryStart, win.inventoryEnd, key)
    if (to < 0) to = this.findTarget(win, 0, win.inventoryStart, key)
    if (to >= 0) await this.click(to, 0)
  }

  inventoryStacks () {
    return this.bot.inventory.items()
      .filter(it => it.slot >= 9 && it.slot <= 44)
      .map(it => ({ slot: it.slot, desc: describeItem(it) }))
  }

  /** How many of `desc` the bot can still carry. */
  inventoryRoom (desc) {
    let n = 0
    for (let s = 9; s <= 44; s++) {
      const it = this.bot.inventory.slots[s]
      if (!it) n += desc.stackSize
      else if (describeItem(it).key === desc.key) n += Math.max(0, it.stackSize - it.count)
    }
    return n
  }

  // ---------- jobs ----------

  async syncJob (job) {
    const found = this.discover()
    const removed = this.index.retainOnly(new Set(found.map(f => posKey(f.pos))))
    const todo = found.filter(f => !this.index.get(f.pos))
    if (removed) this.log(`${removed} Container sind weg und wurden aus dem Index entfernt`)
    this.log(`${found.length} Container im Lager, ${todo.length} neu`)
    await this.scanList(job, todo)
    if (this.bot.inventory.items().length) await this.storeInventory(job)
  }

  async scanJob (job) {
    const found = this.discover()
    this.index.retainOnly(new Set(found.map(f => posKey(f.pos))))
    await this.scanList(job, found)
    this.log(`Scan fertig: ${found.length} Container`)
  }

  async scanList (job, list) {
    const remaining = [...list]
    const total = remaining.length
    let done = 0
    while (remaining.length && !job.cancelled) {
      const next = this.nearest(remaining)
      remaining.splice(remaining.indexOf(next), 1)
      try {
        const win = await this.openAt(next.pos)
        try {
          this.index.setContainer(next.pos, next.block, this.snapshot(win))
        } finally { this.close(win) }
      } catch (err) {
        this.log(`Container ${fmtPos(next.pos)} übersprungen: ${err.message}`)
      }
      job.progress = { done: ++done, total }
      this.emit('jobs')
    }
  }

  /** Put everything the bot carries into storage. Returns how many items did not fit. */
  async storeInventory (job) {
    const tried = new Set()
    for (let guard = 0; guard < 500; guard++) {
      const inv = this.inventoryStacks()
      if (!inv.length) return 0
      const candidates = new Map()
      for (const { desc } of inv) {
        for (const c of this.index.depositTargets(desc)) {
          const k = posKey(c.pos)
          if (!tried.has(k)) candidates.set(k, c)
        }
      }
      if (!candidates.size) return inv.reduce((a, s) => a + s.desc.count, 0)
      const target = this.nearest([...candidates.values()])
      const cKey = posKey(target.pos)
      const win = await this.openAt(target.pos)
      let moved = 0
      try {
        for (let i = win.inventoryStart; i < win.inventoryEnd; i++) {
          if (job && job.cancelled) break
          const it = win.slots[i]
          if (!it) continue
          const desc = describeItem(it)
          let holds = false
          for (let j = 0; j < win.inventoryStart; j++) {
            if (win.slots[j] && describeItem(win.slots[j]).key === desc.key) { holds = true; break }
          }
          // keep item types together: only start a new pile here if no existing pile has room
          if (!holds && this.index.hasHomeWithRoom(desc, cKey)) continue
          moved += await this.moveInto(win, i, 0, win.inventoryStart, it.count)
        }
        await this.clearCursor(win)
        this.index.setContainer(target.pos, target.block, this.snapshot(win))
      } finally { this.close(win) }
      if (moved === 0) tried.add(cKey)
      else tried.clear()
      if (job && job.cancelled) break
    }
    return this.inventoryStacks().reduce((a, s) => a + s.desc.count, 0)
  }

  async importJob (job) {
    if (this.inventoryStacks().length) {
      const left = await this.storeInventory(job)
      if (left) { this._warnInputBlocked('Bot-Inventar kann nicht eingelagert werden (Lager voll?)'); return }
    }
    const win = await this.openAt(this.cfg.input)
    let took = 0; let skipped = 0
    try {
      for (let i = 0; i < win.inventoryStart; i++) {
        const it = win.slots[i]
        if (!it) continue
        const desc = describeItem(it)
        if (!this.index.depositTargets(desc).length) { skipped += it.count; continue }
        const m = await this.moveInto(win, i, win.inventoryStart, win.inventoryEnd, it.count)
        took += m
        if (m < desc.count) break // bot inventory full
      }
      await this.clearCursor(win)
    } finally { this.close(win) }
    if (skipped && !took) { this._warnInputBlocked(`${skipped} Items in der Eingabe passen nicht ins Lager`); return }
    this.inputBlocked = false
    if (!took) return
    job.didWork = true
    job.label = `Einlagern: ${took} Items`
    this.emit('jobs')
    const left = await this.storeInventory(job)
    if (left) {
      await this.returnInventoryTo(this.cfg.input)
      throw new Error(`Lager voll - ${left} Items zurück in die Eingabe`)
    }
    this.log(`${took} Items eingelagert`)
  }

  _warnInputBlocked (msg) {
    if (!this.inputBlocked) this.log(msg)
    this.inputBlocked = true
  }

  async returnInventoryTo (pos) {
    const win = await this.openAt(pos)
    try {
      for (let i = win.inventoryStart; i < win.inventoryEnd; i++) {
        if (win.slots[i]) await this.moveInto(win, i, 0, win.inventoryStart, win.slots[i].count)
      }
      await this.clearCursor(win)
    } finally { this.close(win) }
  }

  async exportJob (job, key, amount) {
    const proto = this.index.find(key)
    if (!proto) throw new Error('Item ist nicht im Lager')
    if (this.inventoryStacks().length) await this.storeInventory(job)
    let delivered = 0
    job.progress = { done: 0, total: amount }
    while (delivered < amount && !job.cancelled) {
      const want = amount - delivered
      let taken = 0
      for (const { container } of this.index.sourcesFor(key)) {
        if (taken >= want || job.cancelled) break
        if (this.inventoryRoom(proto) === 0) break
        const win = await this.openAt(container.pos)
        try {
          for (let i = 0; i < win.inventoryStart && taken < want; i++) {
            const it = win.slots[i]
            if (!it || describeItem(it).key !== key) continue
            const m = await this.moveInto(win, i, win.inventoryStart, win.inventoryEnd, want - taken)
            taken += m
            if (m === 0) break
          }
          await this.clearCursor(win)
          this.index.setContainer(container.pos, container.block, this.snapshot(win))
        } finally { this.close(win) }
      }
      if (!taken) break

      const out = await this.openAt(this.cfg.output)
      let put = 0
      try {
        for (let i = out.inventoryStart; i < out.inventoryEnd; i++) {
          const it = out.slots[i]
          if (!it || describeItem(it).key !== key) continue
          put += await this.moveInto(out, i, 0, out.inventoryStart, it.count)
        }
        await this.clearCursor(out)
      } finally { this.close(out) }
      delivered += put
      job.progress = { done: delivered, total: amount }
      this.emit('jobs')
      if (put < taken) {
        await this.storeInventory(job)
        throw new Error(`Ausgabe ist voll - ${delivered}/${amount} geliefert`)
      }
    }
    if (delivered < amount && !job.cancelled) job.note = `nur ${delivered} von ${amount} verfügbar`
    this.log(`${delivered}x ${proto.displayName} ausgegeben`)
  }

  /** Merge non-full stacks of the same item inside one open container. Returns freed slots. */
  async mergeStacks (win) {
    const groups = new Map()
    for (let i = 0; i < win.inventoryStart; i++) {
      const it = win.slots[i]
      if (!it || it.count >= it.stackSize) continue
      const key = describeItem(it).key
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(i)
    }
    let freed = 0
    for (const slots of groups.values()) {
      let i = 0; let j = slots.length - 1
      while (i < j) {
        const dst = win.slots[slots[i]]
        if (!dst || dst.count >= dst.stackSize) { i++; continue }
        const src = win.slots[slots[j]]
        if (!src) { j--; continue }
        await this.moveItems(win, slots[j], slots[i], src.count)
        if (!win.slots[slots[j]]) { freed++; j-- }
      }
    }
    await this.clearCursor(win)
    return freed
  }

  /** Move every stray stack of plan.key into the plan's home containers. Returns items moved. */
  async consolidate (job, plan) {
    const proto = this.index.find(plan.key)
    if (!proto) return 0
    const homeKeys = new Set(plan.homes.map(c => posKey(c.pos)))
    let moved = 0
    for (let round = 0; round < 50 && !job.cancelled; round++) {
      const strays = this.index.sourcesFor(plan.key).map(s => s.container).filter(c => !homeKeys.has(posKey(c.pos)))
      if (!strays.length) break

      // pick up stray stacks until the bot is full
      let carried = 0
      while (strays.length && this.inventoryRoom(proto) > 0 && !job.cancelled) {
        const c = this.nearest(strays)
        strays.splice(strays.indexOf(c), 1)
        const win = await this.openAt(c.pos)
        try {
          for (let i = 0; i < win.inventoryStart; i++) {
            const it = win.slots[i]
            if (!it || describeItem(it).key !== plan.key) continue
            const m = await this.moveInto(win, i, win.inventoryStart, win.inventoryEnd, it.count)
            carried += m
            if (m < it.count) break
          }
          await this.clearCursor(win)
          this.index.setContainer(c.pos, c.block, this.snapshot(win))
        } finally { this.close(win) }
      }
      if (!carried) break

      // drop them into the homes, nearest first
      const homes = [...homeKeys].map(k => this.index.containers.get(k)).filter(Boolean)
      while (homes.length && this.inventoryStacks().some(s => s.desc.key === plan.key)) {
        const h = this.nearest(homes)
        homes.splice(homes.indexOf(h), 1)
        const win = await this.openAt(h.pos)
        try {
          for (let i = win.inventoryStart; i < win.inventoryEnd; i++) {
            const it = win.slots[i]
            if (it && describeItem(it).key === plan.key) await this.moveInto(win, i, 0, win.inventoryStart, it.count)
          }
          await this.clearCursor(win)
          this.index.setContainer(h.pos, h.block, this.snapshot(win))
        } finally { this.close(win) }
      }
      const left = this.inventoryStacks().filter(s => s.desc.key === plan.key).reduce((a, s) => a + s.desc.count, 0)
      moved += carried - left
      if (left) { await this.storeInventory(job); break } // homes were fuller than the index said
    }
    return moved
  }

  async defragJob (job) {
    if (this.inventoryStacks().length && await this.storeInventory(job)) throw new Error('Bot-Inventar lässt sich nicht einlagern')
    const before = this.index.stats()
    const compact = this.index.compactTargets()
    const plans = this.index.consolidationPlans()
    let done = 0
    job.progress = { done, total: compact.length + plans.length }
    const tick = () => { job.progress = { done: ++done, total: compact.length + plans.length }; this.emit('jobs') }

    // 1) merge partial stacks inside each container
    const remaining = [...compact]
    while (remaining.length && !job.cancelled) {
      const c = this.nearest(remaining)
      remaining.splice(remaining.indexOf(c), 1)
      const win = await this.openAt(c.pos)
      try {
        await this.mergeStacks(win)
        this.index.setContainer(c.pos, c.block, this.snapshot(win))
      } finally { this.close(win) }
      tick()
    }

    // 2) gather each item type into as few containers as possible
    let moved = 0; let types = 0
    for (const p of plans) {
      if (job.cancelled) break
      const fresh = this.index.consolidationPlan(p.key) // earlier moves may have changed things
      if (fresh) {
        const m = await this.consolidate(job, fresh)
        if (m) { moved += m; types++ }
      }
      tick()
    }

    // moving stacks can leave new partial stacks next to each other: merge once more
    for (const c of this.index.compactTargets()) {
      if (job.cancelled) break
      const win = await this.openAt(c.pos)
      try {
        await this.mergeStacks(win)
        this.index.setContainer(c.pos, c.block, this.snapshot(win))
      } finally { this.close(win) }
    }

    const after = this.index.stats()
    const freed = before.usedSlots - after.usedSlots
    job.note = `${freed} Slots frei geworden, ${moved} Items von ${types} Sorten gebündelt`
    this.log(`Aufräumen fertig: ${job.note}`)
  }

  // ---------- public API ----------

  requestItem (key, amount) {
    const proto = this.index.find(key)
    if (!proto) throw new Error('Item ist nicht im Lager')
    amount = Math.floor(Number(amount))
    if (!(amount > 0)) throw new Error('Ungültige Anzahl')
    return this.enqueue('export', `${amount}x ${proto.displayName}`, job => this.exportJob(job, key, amount))
  }

  requestScan () {
    return this.enqueue('scan', 'Lager komplett scannen', job => this.scanJob(job))
  }

  requestDefrag (label = 'Lager aufräumen') {
    if (this.queue.some(j => j.type === 'defrag') || this.running?.type === 'defrag') return this.queue.find(j => j.type === 'defrag') || this.running
    this.lastDefrag = Date.now()
    return this.enqueue('defrag', label, job => this.defragJob(job))
  }

  requestImport () {
    return this.enqueue('import', 'Eingabe leeren', job => this.importJob(job))
  }
}

module.exports = { Worker }

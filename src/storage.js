// In-memory index of every storage container and its slots, persisted to disk.
// The index is only a cache: every time the bot opens a container it overwrites
// that container's entry with what it actually sees, so it heals itself.
const fs = require('fs')
const path = require('path')
const { EventEmitter } = require('events')

const posKey = p => `${p.x},${p.y},${p.z}`

class StorageIndex extends EventEmitter {
  constructor (file) {
    super()
    this.file = file
    this.containers = new Map() // posKey -> { pos, block, size, slots: [desc|null], scannedAt }
    this._saveTimer = null
  }

  load () {
    try {
      if (!fs.existsSync(this.file)) return
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      for (const c of raw.containers || []) this.containers.set(posKey(c.pos), c)
      console.log(`[storage] ${this.containers.size} Container aus ${this.file} geladen`)
    } catch (err) {
      console.error('[storage] Index konnte nicht geladen werden:', err.message)
    }
  }

  save () {
    clearTimeout(this._saveTimer)
    this._saveTimer = setTimeout(() => this.saveNow(), 500)
  }

  saveNow () {
    clearTimeout(this._saveTimer)
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, containers: [...this.containers.values()] }))
    fs.renameSync(tmp, this.file)
  }

  changed () {
    this.save()
    this.emit('change')
  }

  setContainer (pos, block, slots) {
    this.containers.set(posKey(pos), {
      pos: { x: pos.x, y: pos.y, z: pos.z },
      block,
      size: slots.length,
      slots,
      scannedAt: Date.now()
    })
    this.changed()
  }

  /** Drop index entries whose position is not in `keepKeys` (a Set of posKeys). */
  retainOnly (keepKeys) {
    let removed = 0
    for (const k of [...this.containers.keys()]) {
      if (!keepKeys.has(k)) { this.containers.delete(k); removed++ }
    }
    if (removed) this.changed()
    return removed
  }

  get (pos) { return this.containers.get(posKey(pos)) }

  /** All item types with totals, like the AE2 terminal grid. */
  aggregate () {
    const totals = new Map()
    for (const c of this.containers.values()) {
      for (const s of c.slots) {
        if (!s) continue
        let t = totals.get(s.key)
        if (!t) {
          t = { key: s.key, name: s.name, displayName: s.displayName, customName: s.customName, stackSize: s.stackSize, enchants: s.enchants, damage: s.damage, count: 0 }
          totals.set(s.key, t)
        }
        t.count += s.count
      }
    }
    return [...totals.values()]
  }

  count (key) {
    let n = 0
    for (const c of this.containers.values()) for (const s of c.slots) if (s && s.key === key) n += s.count
    return n
  }

  find (key) {
    for (const c of this.containers.values()) for (const s of c.slots) if (s && s.key === key) return s
    return null
  }

  stats () {
    let totalSlots = 0; let usedSlots = 0; let items = 0
    const types = new Set()
    for (const c of this.containers.values()) {
      totalSlots += c.size
      for (const s of c.slots) {
        if (!s) continue
        usedSlots++
        items += s.count
        types.add(s.key)
      }
    }
    return { containers: this.containers.size, totalSlots, usedSlots, items, types: types.size }
  }

  /** Containers holding `key`, most items first. */
  sourcesFor (key) {
    const out = []
    for (const c of this.containers.values()) {
      const n = c.slots.reduce((a, s) => a + (s && s.key === key ? s.count : 0), 0)
      if (n > 0) out.push({ container: c, count: n })
    }
    return out.sort((a, b) => b.count - a.count)
  }

  /** How many more of `desc` fit into container `c`, optionally using empty slots. */
  room (c, desc, useEmpty) {
    let n = 0
    for (const s of c.slots) {
      if (!s) { if (useEmpty) n += desc.stackSize } else if (s.key === desc.key) n += desc.stackSize - s.count
    }
    return n
  }

  /** True if some container already holding `key` still has room (other than `exceptKey`). */
  hasHomeWithRoom (desc, exceptKey) {
    for (const [k, c] of this.containers) {
      if (k === exceptKey) continue
      if (c.slots.some(s => s && s.key === desc.key) && this.room(c, desc, true) > 0) return true
    }
    return false
  }

  /**
   * Containers worth visiting to store `desc`. Containers that already hold the item
   * come first (keeps item types together); only if none of those has room do we fall
   * back to containers with empty slots.
   */
  depositTargets (desc) {
    const homes = []; const empties = []
    for (const c of this.containers.values()) {
      const holds = c.slots.some(s => s && s.key === desc.key)
      if (holds && this.room(c, desc, true) > 0) homes.push(c)
      else if (!holds && c.slots.some(s => !s)) empties.push(c)
    }
    return homes.length ? homes : empties
  }

  // ---------- defragmentation planning ----------

  /** Containers in which one item type sits in two or more non-full stacks. */
  compactTargets () {
    const out = []
    for (const c of this.containers.values()) {
      const partial = new Map()
      for (const s of c.slots) {
        if (s && s.count < s.stackSize) partial.set(s.key, (partial.get(s.key) || 0) + 1)
      }
      if ([...partial.values()].some(n => n > 1)) out.push(c)
    }
    return out
  }

  /**
   * For one item type: which containers should keep it ("homes") and which hold
   * stray stacks that should move there. Homes are the containers already holding
   * the most of it, just enough of them to fit everything.
   */
  consolidationPlan (key) {
    const holders = []
    let total = 0; let stackSize = 64
    for (const c of this.containers.values()) {
      let n = 0; let room = 0
      for (const s of c.slots) {
        if (!s) room += 1
        else if (s.key === key) { n += s.count; room += 1; stackSize = s.stackSize }
      }
      if (n > 0) { holders.push({ c, n, room }); total += n }
    }
    if (holders.length < 2) return null
    holders.sort((a, b) => b.n - a.n)
    const homes = []; let capacity = 0
    for (const h of holders) {
      if (capacity >= total) break
      homes.push(h.c)
      capacity += h.room * stackSize
    }
    if (capacity < total) return null // no room to consolidate
    const homeSet = new Set(homes)
    const strays = holders.filter(h => !homeSet.has(h.c)).map(h => h.c)
    return strays.length ? { key, homes, strays, moving: holders.filter(h => !homeSet.has(h.c)).reduce((a, h) => a + h.n, 0) } : null
  }

  /** Every item type that is spread over more containers than needed, worst first. */
  consolidationPlans () {
    const keys = new Set()
    for (const c of this.containers.values()) for (const s of c.slots) if (s) keys.add(s.key)
    return [...keys].map(k => this.consolidationPlan(k)).filter(Boolean).sort((a, b) => b.strays.length - a.strays.length)
  }

  needsDefrag () {
    return this.compactTargets().length > 0 || this.consolidationPlans().length > 0
  }

  totalFreeSlots () {
    let n = 0
    for (const c of this.containers.values()) for (const s of c.slots) if (!s) n++
    return n
  }
}

module.exports = { StorageIndex, posKey }

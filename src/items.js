// Turns a live prismarine Item into a plain, JSON-safe description.
// Items with the same `key` are interchangeable (same id + same components/NBT),
// exactly like AE2 treats item variants.
const crypto = require('crypto')

let registry = null
function setRegistry (r) { registry = r }

function safeJson (value) {
  return JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? v.toString() : v))
}

function chatToText (c) {
  if (c == null) return null
  if (typeof c === 'string') {
    if (c.startsWith('{') || c.startsWith('"')) {
      try { return chatToText(JSON.parse(c)) } catch { return c }
    }
    return c
  }
  // NBT-shaped chat component ({ type, value })
  if (c.type && c.value !== undefined) {
    if (c.type === 'string') return c.value
    if (c.type === 'compound') {
      const o = {}
      for (const [k, v] of Object.entries(c.value)) o[k] = v?.value ?? v
      return chatToText(o)
    }
    if (c.type === 'list') return (c.value.value || []).map(chatToText).join('')
  }
  if (Array.isArray(c)) return c.map(chatToText).join('')
  let s = c.text ?? c[''] ?? c.translate ?? ''
  if (c.extra) s += chatToText(c.extra)
  return s
}

function readEnchants (item) {
  try {
    const comp = item.componentMap?.get('stored_enchantments') || item.componentMap?.get('enchantments')
    const data = comp?.data
    const list = Array.isArray(data) ? data : (data?.enchantments || data?.levels)
    if (Array.isArray(list) && list.length) {
      return list.map(e => {
        const id = e.id ?? e.type ?? e.name
        const reg = typeof id === 'number' ? registry?.enchantments?.[id]?.name : id
        return { name: String(reg ?? id).replace('minecraft:', ''), lvl: e.level ?? e.lvl ?? 1 }
      })
    }
    return (item.enchants || []).map(e => ({ name: e.name, lvl: e.lvl }))
  } catch {
    return []
  }
}

function describeItem (item) {
  if (!item) return null
  // 1.20.5+: only components matter (prismarine-item invents a Damage:0 NBT for tools)
  const usesComponents = !!item.componentMap
  const variantData = {
    c: item.components?.length ? item.components : undefined,
    r: item.removedComponents?.length ? item.removedComponents : undefined,
    n: !usesComponents && item.nbt ? item.nbt : undefined
  }
  const hasVariant = variantData.c || variantData.r || variantData.n
  const key = hasVariant
    ? `${item.name}#${crypto.createHash('sha1').update(safeJson(variantData)).digest('hex').slice(0, 10)}`
    : item.name

  let customName = null
  try { customName = chatToText(item.customName) } catch {}
  const enchants = hasVariant ? readEnchants(item) : []
  let damage = null
  try {
    const d = item.componentMap?.get('damage')?.data
    if (typeof d === 'number' && d > 0) damage = { used: d, max: item.maxDurability }
  } catch {}

  return {
    key,
    name: item.name,
    displayName: customName || item.displayName || item.name,
    customName: !!customName,
    count: item.count,
    stackSize: item.stackSize || 64,
    enchants,
    damage
  }
}

module.exports = { describeItem, setRegistry }

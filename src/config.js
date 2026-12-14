const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const CONFIG_FILE = process.env.STORAGEBOT_CONFIG || path.join(ROOT, 'config.json')
const EXAMPLE_FILE = path.join(ROOT, 'config.example.json')

function loadConfig () {
  if (!fs.existsSync(CONFIG_FILE)) {
    fs.copyFileSync(EXAMPLE_FILE, CONFIG_FILE)
    console.log(`[config] ${CONFIG_FILE} angelegt (Kopie von config.example.json) - bitte anpassen.`)
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
  const vec = (v, name) => {
    if (!Array.isArray(v) || v.length !== 3 || v.some(n => !Number.isInteger(n))) {
      throw new Error(`config: "${name}" muss [x, y, z] (ganze Zahlen) sein`)
    }
    return { x: v[0], y: v[1], z: v[2] }
  }
  return {
    server: cfg.server,
    storage: {
      corner1: vec(cfg.storage.corner1, 'storage.corner1'),
      corner2: vec(cfg.storage.corner2, 'storage.corner2'),
      containerBlocks: cfg.storage.containerBlocks || ['chest', 'trapped_chest', 'barrel']
    },
    input: vec(cfg.input, 'input'),
    output: vec(cfg.output, 'output'),
    inputPollSeconds: cfg.inputPollSeconds ?? 3,
    reach: cfg.reach ?? 4,
    defragIdleMinutes: cfg.defragIdleMinutes ?? 5,
    web: { host: cfg.web?.host ?? '127.0.0.1', port: cfg.web?.port ?? 8080 },
    owners: (cfg.owners || []).map(o => o.toLowerCase()),
    dataFile: path.join(ROOT, 'data', 'storage.json')
  }
}

module.exports = { loadConfig }

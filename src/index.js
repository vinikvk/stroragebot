const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')
const { loadConfig } = require('./config')
const { StorageIndex } = require('./storage')
const { Worker } = require('./worker')
const { startWeb } = require('./web')

const cfg = loadConfig()
const index = new StorageIndex(cfg.dataFile)
index.load()
const worker = new Worker(cfg, index)

let bot = null
let status = 'verbindet'
let reconnectTimer = null

function botInfo () {
  return {
    status,
    username: bot?.username || cfg.server.username,
    server: `${cfg.server.host}:${cfg.server.port}`,
    pos: bot?.entity ? { x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) } : null
  }
}

const web = startWeb(cfg, index, worker, botInfo)

function setStatus (s) {
  status = s
  web.broadcast()
}

function connect () {
  clearTimeout(reconnectTimer)
  setStatus('verbindet')
  bot = mineflayer.createBot({
    host: cfg.server.host,
    port: cfg.server.port,
    username: cfg.server.username,
    auth: cfg.server.auth || 'offline',
    version: cfg.server.version || false
  })
  bot.loadPlugin(pathfinder)
  worker.attach(bot)

  bot.once('spawn', async () => {
    worker.log(`Verbunden als ${bot.username}`)
    setStatus('lädt Chunks')
    try { await bot.waitForChunksToLoad() } catch {}
    setStatus('online')
    await worker.onReady()
  })

  bot.on('whisper', (user, message) => handleWhisper(user, message))
  bot.on('kicked', reason => worker.log(`Gekickt: ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`))
  bot.on('error', err => worker.log(`Fehler: ${err.message}`))
  bot.on('end', reason => {
    worker.detach()
    setStatus('getrennt')
    worker.log(`Verbindung getrennt (${reason}), neuer Versuch in 10 s`)
    reconnectTimer = setTimeout(connect, 10000)
  })
}

function reply (user, text) {
  bot.chat(`/msg ${user} ${text}`)
}

function handleWhisper (user, message) {
  if (!cfg.owners.length || !cfg.owners.includes(user.toLowerCase())) return
  const [cmd, a, b] = message.trim().split(/\s+/)
  try {
    switch (cmd) {
      case 'get': {
        const item = index.aggregate().find(i => i.name === a || i.key === a)
        if (!item) return reply(user, `${a} ist nicht im Lager`)
        const amount = b ? parseInt(b, 10) : 1
        worker.requestItem(item.key, amount)
        return reply(user, `Hole ${amount}x ${item.displayName}`)
      }
      case 'count': {
        const n = index.aggregate().filter(i => i.name === a).reduce((s, i) => s + i.count, 0)
        return reply(user, `${a}: ${n}`)
      }
      case 'scan':
        worker.requestScan()
        return reply(user, 'Scanne das Lager')
      default:
        return reply(user, 'Befehle: get <item> [anzahl], count <item>, scan')
    }
  } catch (err) {
    reply(user, `Fehler: ${err.message}`)
  }
}

process.on('SIGINT', () => {
  index.saveNow()
  process.exit(0)
})

connect()

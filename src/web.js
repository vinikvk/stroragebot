const path = require('path')
const http = require('http')
const express = require('express')
const { WebSocketServer } = require('ws')

function loadAssets (version) {
  const mcAssets = require('minecraft-assets')
  const v = mcAssets.versions.includes(version) ? version : mcAssets.versions[mcAssets.versions.length - 1]
  return mcAssets(v)
}

function startWeb (cfg, index, worker, getBotInfo) {
  const app = express()
  app.use(express.json())
  app.use(express.static(path.join(__dirname, '..', 'web')))

  const assets = loadAssets(cfg.server.version)
  const iconCache = new Map()
  app.get('/icon/:name.png', (req, res) => {
    const name = req.params.name
    let buf = iconCache.get(name)
    if (buf === undefined) {
      const t = assets.textureContent[name]?.texture
      buf = t && t.startsWith('data:image/png;base64,') ? Buffer.from(t.slice(22), 'base64') : null
      iconCache.set(name, buf)
    }
    if (!buf) return res.status(404).end()
    res.set('Cache-Control', 'public, max-age=86400').type('png').send(buf)
  })

  const fail = (res, err) => res.status(400).json({ error: err.message })
  app.post('/api/request', (req, res) => {
    try { res.json({ job: worker.requestItem(req.body.key, req.body.amount).id }) } catch (e) { fail(res, e) }
  })
  app.post('/api/scan', (req, res) => res.json({ job: worker.requestScan().id }))
  app.post('/api/defrag', (req, res) => res.json({ job: worker.requestDefrag().id }))
  app.post('/api/import', (req, res) => res.json({ job: worker.requestImport().id }))
  app.post('/api/cancel/:id', (req, res) => res.json({ ok: worker.cancel(Number(req.params.id)) }))

  const state = () => ({
    type: 'state',
    items: index.aggregate(),
    stats: index.stats(),
    jobs: worker.jobList(),
    bot: getBotInfo(),
    log: worker.logLines.slice(-30)
  })
  app.get('/api/state', (req, res) => res.json(state()))

  const server = http.createServer(app)
  const wss = new WebSocketServer({ server, path: '/ws' })
  wss.on('connection', ws => ws.send(JSON.stringify(state())))

  let pending = null
  const broadcast = () => {
    if (pending) return
    pending = setTimeout(() => {
      pending = null
      const msg = JSON.stringify(state())
      for (const c of wss.clients) if (c.readyState === 1) c.send(msg)
    }, 200)
  }
  index.on('change', broadcast)
  worker.on('jobs', broadcast)
  worker.on('log', broadcast)

  server.listen(cfg.web.port, cfg.web.host, () => {
    console.log(`[web] Terminal: http://${cfg.web.host === '0.0.0.0' ? 'localhost' : cfg.web.host}:${cfg.web.port}`)
  })
  return { broadcast, close: () => { wss.close(); server.close() } }
}

module.exports = { startWeb }

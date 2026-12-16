import http from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import Redis from 'ioredis'
import { arena, handler, digest } from './arena.js'
import { view } from './public/game.js'
import { profiles, sharing } from './players.js'
import { database } from './storage.js'

function limitRequests(redis) {
  const memory = new Map()
  return async function limit(key, max) {
    const bucket = 'cc:rate:' + Math.floor(Date.now() / 60000) + ':' + digest(key)
    let count
    if (redis) {
      const result = await redis.multi().incr(bucket).expire(bucket, 70).exec()
      if (!result || result.some(([e]) => e)) throw Error('Redis unavailable')
      count = result[0][1]
    } else {
      if (memory.size > 3000)
        for (const [k, until] of memory) if (until.expires < Date.now()) memory.delete(k)
      const window = memory.get(bucket) ?? { count: 0, expires: Date.now() + 70000 }
      count = ++window.count
      memory.set(bucket, window)
    }
    if (count > max) throw Object.assign(Error('Too many requests. Wait a minute.'), { status: 429 })
  }
}
export async function startServer({
  port = 4173,
  host = '127.0.0.1',
  origin = '',
  url,
  dir,
  redisUrl,
  options = {},
  proxy = false,
} = {}) {
  if (origin && (!origin.startsWith('https://') || new URL(origin).origin !== origin))
    throw Error('Set an exact HTTPS public origin')
  const store = await database(url, dir)
  const redis = redisUrl
    ? new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 4000,
        enableOfflineQueue: false,
      })
    : null
  if (redis) {
    redis.on('error', () => {})
    try {
      await redis.connect()
      await redis.ping()
    } catch (e) {
      redis.disconnect()
      await store.close()
      throw e
    }
  }
  const limit = limitRequests(redis)
  const base = origin || 'http://127.0.0.1:' + port
  const service = arena({
    ...options,
    requireWallet: true,
    origin: base,
    players: profiles(null, store.restored.players),
    restored: store.restored,
    social: sharing({
      origin: base,
      client: process.env.X_CLIENT_ID,
      secret: process.env.X_CLIENT_SECRET,
    }),
  })
  const ws = new WebSocketServer({ noServer: true, maxPayload: 64, perMessageDeflate: false })
  let chain = Promise.resolve(),
    failed = false,
    closing = false
  const healthy = () => !failed && !closing && store.healthy() && (!redis || redis.status === 'ready')
  function serial(fn) {
    const job = chain.then(async () => {
      if (failed || !store.healthy()) throw Object.assign(Error('Storage unavailable'), { status: 503 })
      let result, problem
      try {
        result = fn()
      } catch (e) {
        problem = e
      }
      if (service.changed.size) {
        try {
          await store.save(service.snapshot())
        } catch (e) {
          failed = true
          console.error('Storage commit failed. Referee halted.', e.message)
          throw Object.assign(Error('Commit failed'), { status: 503 })
        }
        for (const c of ws.clients)
          if (c.readyState === 1 && service.changed.has(c.room) && c.bufferedAmount < 128)
            c.send('update')
        service.changed.clear()
      }
      if (problem) throw problem
      // External OAuth requests must never stall another player's clock.
      return { result }
    })
    chain = job.catch(() => {})
    return job.then(({ result }) => result)
  }
  const ip = (req) =>
    proxy
      ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim() || req.socket.remoteAddress
      : req.socket.remoteAddress
  const api = async (action, key, data, proof, req) => {
    if (!healthy()) throw Object.assign(Error('Temporarily unavailable'), { status: 503 })
    await limit(ip(req), 2400)
    if (action === 'session') await limit('create:' + ip(req), 30)
    if (key) await limit('session:' + key, 400)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Expected a JSON object')
    if (
      action === 'watch' &&
      typeof data.id === 'string' &&
      !service.hasGame(data.id) &&
      /^[a-f0-9]{16}$/.test(data.id)
    ) {
      const g = await store.archive(data.id)
      if (g) return { game: view(g), receipt: g.receipt }
    }
    return serial(() =>
      service.handle(action, key, data, proof, origin || 'http://' + req.headers.host),
    )
  }
  const route = handler(api, () => server.address()?.port, origin)
  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (req.url === '/healthz' && !healthy()) {
      res.writeHead(503)
      return res.end()
    }
    return route(req, res)
  })
  server.on('upgrade', (req, socket, head) => {
    const local = ['localhost', '127.0.0.1'].map((h) => h + ':' + server.address().port)
    const valid =
      (local.includes(req.headers.host) && req.headers.origin === 'http://' + req.headers.host) ||
      (origin && origin === req.headers.origin && new URL(origin).host === req.headers.host)
    const room = /^\/updates\/(lobby|[a-f0-9]{16})$/.exec(req.url)?.[1]
    if (!room || !valid || ws.clients.size >= 1000 || !healthy()) return socket.destroy()
    ws.handleUpgrade(req, socket, head, (c) => {
      c.room = room
      c.alive = true
      c.on('error', () => c.terminate())
      c.on('pong', () => (c.alive = true))
      c.on('message', () => c.close(1008))
      c.send('ready')
    })
  })
  const pulse = setInterval(() => {
    for (const c of ws.clients) {
      if (!c.alive) c.terminate()
      else {
        c.alive = false
        c.ping()
      }
    }
  }, 25000)
  let busy = false
  const timer = setInterval(async () => {
    if (busy || !healthy()) return
    busy = true
    try {
      await serial(service.tick)
    } catch (e) {
      failed = true
      console.error('Paused:', e.message)
    } finally {
      busy = false
    }
  }, 125)
  async function stop() {
    closing = true
    clearInterval(timer)
    clearInterval(pulse)
    for (const c of ws.clients) c.terminate()
    ws.close()
    await new Promise((done) => server.close(done))
    await chain
    redis?.disconnect()
    await store.close()
  }
  try {
    server.listen(port, host)
    await once(server, 'listening')
  } catch (e) {
    await stop()
    throw e
  }
  return { server, stop, port: server.address().port }
}
export async function boot() {
  const env = process.env
  if (env.NODE_ENV === 'production' && (!env.DATABASE_URL || !env.REDIS_URL || !env.CUCKCHESS_ORIGIN))
    throw Error('Production needs DATABASE_URL, REDIS_URL and CUCKCHESS_ORIGIN')
  const app = await startServer({
    port: Number(env.PORT || 4173),
    host: env.HOST || '127.0.0.1',
    origin: env.CUCKCHESS_ORIGIN,
    url: env.DATABASE_URL,
    dir: env.CC_DB,
    redisUrl: env.REDIS_URL,
    proxy: env.TRUST_PROXY === '1',
  })
  console.log('CuckChess listening at', env.CUCKCHESS_ORIGIN || 'http://127.0.0.1:' + app.port)
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () =>
      app.stop().catch(() => {
        process.exitCode = 1
      }),
    )
}

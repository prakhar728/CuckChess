import { MongoClient } from 'mongodb'
import { setTimeout as delay } from 'node:timers/promises'
import { arena, digest } from './arena.js'
import { profiles, sharing } from './players.js'
import { view } from './public/game.js'

let connection
export async function connect() {
  if (!connection) {
    const uri = process.env.MONGODB_URI
    if (!uri) throw Error('Storage configuration missing')
    const client = new MongoClient(uri, {
      maxPoolSize: 4,
      maxIdleTimeMS: 30000,
      serverSelectionTimeoutMS: 6000,
      connectTimeoutMS: 5000,
    })
    connection = (async () => {
      await client.connect()
      const db = client.db('cuckchess')
      const limits = db.collection('limits')
      const state = db.collection('arena')
      const history = db.collection('history')
      await limits.createIndex({ expires: 1 }, { expireAfterSeconds: 0 })
      await state.updateOne(
        { _id: 'beta-v1' },
        { $setOnInsert: { version: 0, body: '{}' } },
        { upsert: true },
      )
      return {
        state,
        limits,
        history,
        rooms: db.collection('devnet_rooms'),
        close: () => client.close(),
      }
    })().catch(async (error) => {
      connection = undefined
      await client.close()
      throw error
    })
  }
  return connection
}
const fail = (message, status = 400) => Object.assign(Error(message), { status })
const refId = 'beta-v1'

// Commit the complete small beta arena in one compare-and-swap. A competing
// worker must re-run move validation against the winning version before replying.
export async function dispatch({ state, history }, origin, action, key, data, proof) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await state.findOne({ _id: refId })
    const saved = JSON.parse(current.body)
    const restored = saved.players ? saved : { players: [], sessions: [], matches: [] }
    const game = arena({
      restored,
      requireWallet: true,
      origin,
      players: profiles(null, restored.players),
      social: sharing({ origin }),
    })
    if (action === 'watch' && !game.hasGame(data.id) && /^[a-f0-9]{16}$/.test(data.id)) {
      const archive = await history.findOne({ _id: data.id })
      if (archive) return archive.result
    }
    let result, problem
    try {
      result = await game.handle(action, key, data, proof)
    } catch (e) {
      problem = fail(e.message)
    }
    // Even failures can consume a nonce or cause a game clock to expire.
    const next = game.snapshot({ transient: true })
    const body = JSON.stringify(next)
    if (Buffer.byteLength(body) > 14 * 1024 * 1024) throw fail('Arena capacity reached', 503)
    if (body !== current.body) {
      // A receipt that was committed earlier is immutable. Archive it before eviction.
      const retained = new Set(next.matches.map(([id]) => id))
      for (const [id, g] of saved.matches ?? []) {
        if (g.receipt && !retained.has(id))
          await history.updateOne(
            { _id: id },
            { $setOnInsert: { result: { game: view(g), receipt: g.receipt } } },
            { upsert: true },
          )
      }
      const ack = await state.updateOne(
        { _id: refId, version: current.version },
        { $set: { body }, $inc: { version: 1 } },
      )
      if (!ack.matchedCount) {
        await delay(5 + Math.random() * 12 * (attempt + 1))
        continue
      }
    }
    if (problem) throw problem
    return result
  }
  throw fail('Arena busy. Retry shortly.', 503)
}

async function rateLimit(limits, ip, action) {
  const now = Date.now()
  const changes = action === 'session' ? { requests: 1, sessions: 1 } : { requests: 1 }
  const counter = await limits.findOneAndUpdate(
    { _id: digest([ip, Math.floor(now / 60000)]) },
    {
      $inc: changes,
      $setOnInsert: { expires: new Date(now + 120000) },
    },
    { upsert: true, returnDocument: 'after' },
  )
  if (counter.requests > 2400 || (action === 'session' && counter.sessions > 30))
    throw fail('Too many requests. Wait a minute.', 429)
}

export function endpoint(storage = connect) {
  return async (request) => {
    const send = (status, body, headers = {}) =>
      Response.json(body, {
        status,
        headers: { 'Cache-Control': 'no-store', 'X-Arena-Updates': 'poll', ...headers },
      })
    try {
      const url = new URL(request.url)
      const origin = url.origin
      if (
        url.protocol !== 'https:' ||
        (request.headers.has('origin') && request.headers.get('origin') !== origin)
      )
        throw fail('Wrong origin', 403)
      if (process.env.CUCKCHESS_ORIGIN && process.env.CUCKCHESS_ORIGIN !== origin)
        throw fail('Use the official game URL', 403)
      const action = url.pathname.split('/').at(-1)
      if (action === 'healthz' && request.method === 'GET') {
        const { state } = await storage()
        const ok = !!(await state.findOne({ _id: refId }, { projection: { _id: 1 } }))
        return send(ok ? 200 : 503, { ok })
      }
      if (request.method !== 'POST') throw fail('POST expected', 405)
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
        throw fail('Expected JSON', 415)
      if (Number(request.headers.get('content-length')) > 4096) throw fail('Request too large', 413)
      const raw = await request.text()
      if (Buffer.byteLength(raw) > 4096) throw fail('Request too large', 413)
      let data
      try {
        data = JSON.parse(raw || '{}')
      } catch {
        throw fail('Invalid JSON')
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('Expected JSON object')
      const key = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{40})$/)?.[1]
      const proof = request.headers.get('payment-signature')
      const store = await storage()
      const ip =
        request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-real-ip') || 'local'
      await rateLimit(store.limits, ip, action)
      const result =
        action === 'usdc'
          ? await (await import('./devnet/referee.js')).usdc(store, key, data, request)
          : await dispatch(store, origin, action, key, data, proof)
      if (result.challenge)
        return send(
          402,
          { error: action === 'usdc' ? 'Devnet voucher required' : 'Play points required' },
          { 'Payment-Required': result.challenge },
        )
      return send(200, result, result.payment ? { 'Payment-Response': result.payment } : {})
    } catch (e) {
      if (e.status) return send(e.status, { error: e.message })
      console.error('Storage failure', e.name, e.code)
      return send(503, { error: 'Arena temporarily unavailable' })
    }
  }
}

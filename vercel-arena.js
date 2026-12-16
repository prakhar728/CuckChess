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
      const rooms = db.collection('devnet_rooms')
      await Promise.all([
        limits.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        rooms.createIndex(
          { inviteExpiry: 1 },
          { expireAfterSeconds: 0, partialFilterExpression: { state: -2 } },
        ),
      ])
      await state.updateOne(
        { _id: 'beta-v1' },
        { $setOnInsert: { version: 0, body: '{}' } },
        { upsert: true },
      )
      return {
        state,
        limits,
        history,
        rooms,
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
const publicActions = new Set(['session', 'claim', 'watch', 'lobby'])
const privateActions = new Set([
  'wallet-login',
  'wallet-challenge',
  'state',
  'profile',
  'logout',
  'move',
  'delegate',
  'standby',
  'attach',
  'resign',
  'nudge',
  'join',
  'cancel',
  'ticket',
  'rekey',
  'usdc',
])
const pace = 940
const clock = 90000

// Store small, per-seat freshness hints in the same atomic write as the board.
// No token, wallet session or game state is cached across HTTP requests.
// Even if an older worker writes only the body, a version mismatch forces
// the full authorization and clock path.
function indexes(next) {
  const live = {},
    wallets = {}
  const owners = new Map(next.players.map(([, p]) => [p.code, p.address]))
  for (const [id, g] of next.matches) {
    if (g.result) continue
    const t = g.p.t
    const auto = !g.manual[t] && g.teams[t].bot !== 3
    live[id] = {
      cursor: digest([id, g.at, g.history.length, g.manual, g.pending, g.used, g.teams]),
      until: g.at + (auto ? pace : clock),
      auto,
    }
  }
  for (const [hash, u] of next.sessions) {
    const address = owners.get(u.player)
    if (address && !u.limited && !u.viewer) wallets[hash] = { address, last: u.last }
    const entry = live[u.g]
    if (entry && !u.queued) live[hash] = { ...entry, until: Math.min(entry.until, u.last + 60000) }
  }
  return { live, wallets }
}
function readFilter(action, key, data) {
  const scope =
    action === 'state' && key
      ? digest(key)
      : action === 'watch' && typeof data.id === 'string' && /^[a-f0-9]{16}$/.test(data.id)
        ? data.id
        : null
  if (!scope || typeof data.cursor !== 'string' || !/^[a-f0-9]{64}$/.test(data.cursor))
    return { _id: refId }
  return {
    _id: refId,
    $nor: [
      {
        $expr: { $eq: ['$indexVersion', '$version'] },
        ['live.' + scope + '.cursor']: data.cursor,
        ['live.' + scope + '.until']: { $gt: Date.now() },
      },
    ],
  }
}

// Commit the complete small beta arena in one compare-and-swap. A competing
// worker must re-run move validation against the winning version before replying.
export async function dispatch({ state, history }, origin, action, key, data, proof) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = await state.findOne(readFilter(action, key, data), {
      projection: { body: 1, version: 1 },
    })
    if (!current) return { unchanged: true }
    const saved = JSON.parse(current.body)
    const restored = saved.players ? saved : { players: [], sessions: [], matches: [] }
    const game = arena({
      restored,
      pace,
      clock,
      requireWallet: true,
      origin,
      players: profiles(null, restored.players),
      social: sharing({ origin }),
    })
    if (
      action === 'watch' &&
      typeof data.id === 'string' &&
      !game.hasGame(data.id) &&
      /^[a-f0-9]{16}$/.test(data.id)
    ) {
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
    const index = body !== current.body || result?.game ? indexes(next) : null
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
        { $set: { body, ...index, indexVersion: current.version + 1 }, $inc: { version: 1 } },
      )
      if (!ack.matchedCount) {
        await delay(5 + Math.random() * 12 * (attempt + 1))
        continue
      }
    }
    if (problem) throw problem
    const hint = result?.game && index.live[result.game.id]
    if (hint) {
      result.cursor = hint.cursor
      if (hint.auto) result.botIn = Math.max(0, hint.until - Date.now() + 30)
    }
    return result
  }
  throw fail('Arena busy. Retry shortly.', 503)
}

// Pre-charge a handful of read requests per worker to the shared IP bucket.
// A cold worker can waste a reservation but can never multiply the allowance.
const quotas = new WeakMap()
async function rateLimit(limits, ip, action, data) {
  const now = Date.now(),
    minute = Math.floor(now / 60000)
  const read = action === 'state' || action === 'watch' || (action === 'usdc' && data.action === 'read')
  let local = quotas.get(limits)
  if (!local || local.minute !== minute) {
    local = { minute, remaining: new Map() }
    quotas.set(limits, local)
  }
  const id = digest([ip, minute])
  const left = local.remaining.get(id) || 0
  if (read && left > 0) {
    local.remaining.set(id, left - 1)
    return
  }
  const amount = read ? 8 : 1
  const changes = { requests: amount }
  if (action === 'session') changes.sessions = 1
  if (action === 'usdc' && data.action === 'open') changes.rooms = 1
  const counter = await limits.findOneAndUpdate(
    { _id: id },
    { $inc: changes, $setOnInsert: { expires: new Date(now + 120000) } },
    { upsert: true, returnDocument: 'after' },
  )
  if (
    counter.requests > 2400 ||
    (changes.sessions && counter.sessions > 30) ||
    (changes.rooms && counter.rooms > 30)
  )
    throw fail('Too many requests. Wait a minute.', 429)
  if (read && local.remaining.size < 2048) local.remaining.set(id, amount - 1)
}

// Bound the stream itself as well as the declared content length.
async function bodyText(request) {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const parts = []
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    length += value.byteLength
    if (length > 4096) {
      reader.cancel().catch(() => {})
      throw fail('Request too large', 413)
    }
    parts.push(value)
  }
  return Buffer.concat(parts).toString()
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
      const raw = await bodyText(request)
      let data
      try {
        data = JSON.parse(raw || '{}')
      } catch {
        throw fail('Invalid JSON')
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('Expected JSON object')
      const key = request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{40})$/)?.[1]
      if (!publicActions.has(action)) {
        if (!privateActions.has(action)) throw fail('Unknown action')
        if (!key) throw fail('Session expired')
      }
      if (action === 'watch' && (typeof data.id !== 'string' || !/^[a-f0-9]{16}$/.test(data.id)))
        throw fail('Match unavailable or expired')
      const proof = request.headers.get('payment-signature')
      const store = await storage()
      const ip =
        request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-real-ip') || 'local'
      await rateLimit(store.limits, ip, action, data)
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
      if (e.status && [400, 403, 405, 413, 415, 429, 503].includes(e.status))
        return send(
          e.status,
          { error: e.message },
          e.status === 429 ? { 'Retry-After': String(60 - (Math.floor(Date.now() / 1000) % 60)) } : {},
        )
      console.error('Storage failure', e.name, e.code)
      return send(503, { error: 'Arena temporarily unavailable' })
    }
  }
}

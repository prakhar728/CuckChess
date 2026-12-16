import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import { nextCheck, retryDelay } from './public/sync.js'
import { validateLogin } from './public/wallet.js'
import { dispatch, endpoint } from './vercel-arena.js'
import { identify, act } from './devnet/referee.js'
import { memory } from './test-store.js'
import { newSession } from './devnet/client.js'

const origin = 'https://sync.example'
const command = (store, key, name, args = {}) => dispatch(store, origin, name, key, args)
async function login(store) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32))
  const { token } = await command(store, '', 'session')
  const { message } = await command(store, token, 'wallet-challenge', { address })
  validateLogin(message, origin, address)
  assert.throws(() => validateLogin(message + '\nExtra terms', origin, address))
  assert.throws(() => validateLogin(message, origin + '-wrong', address))
  assert.throws(() => validateLogin(message, origin, address + 'x'))
  const signature = sign(null, Buffer.from(message), privateKey).toString('base64')
  return command(store, token, 'wallet-login', { signature })
}
test('fast path honors deadlines, invalidation, private seats and old worker writes', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const store = await memory()()
  const a = await login(store),
    b = await login(store)
  const spec = { bot: 0, manual: true, order: 0, points: 0 }
  for (const p of [a, b]) await command(store, p.token, 'join', spec)
  const { game, cursor } = await command(store, a.token, 'state')
  assert.ok(game && cursor)
  const before = { ...store.counts }
  for (let i = 0; i < 30; i++)
    assert.deepEqual(await command(store, a.token, 'state', { cursor }), { unchanged: true })
  assert.deepEqual(store.counts, before)
  const guest = await command(store, '', 'session')
  assert.equal((await command(store, guest.token, 'state', { cursor })).game, null)
  await assert.rejects(command(store, a.token, 'watch', { cursor, id: '0'.repeat(16) }), /unavailable/)
  store.row.version++ // prior deployment wrote the body without its freshness hints
  assert.equal((await command(store, a.token, 'state', { cursor })).game.id, game.id)
  now += 61000
  const refreshed = await command(store, b.token, 'state', { cursor })
  assert.equal(refreshed.game.id, game.id)
  assert.deepEqual(await command(store, b.token, 'state', { cursor }), { unchanged: true })
  now += 30000
  const result = await command(store, b.token, 'state', { cursor })
  assert.equal(result.game.result[1], 'Agent timeout')
  assert.equal(
    (await command(store, a.token, 'state', { cursor })).receipt.sha256,
    result.receipt.sha256,
  )
})
test('per-wallet projections never grant Devnet access to a delegated, expired or signed-out session', async (t) => {
  const store = await memory()()
  const owner = await login(store)
  assert.equal(await identify(store, owner.token), owner.profile.address)
  const { ticket } = await command(store, owner.token, 'ticket', {
    provider: 'codex',
    points: 0,
    budget: 1,
  })
  const agent = await command(store, '', 'session', { ticket, agent: true })
  await assert.rejects(identify(store, agent.token))
  store.row.indexVersion--
  await assert.rejects(identify(store, agent.token))
  assert.equal(await identify(store, owner.token), owner.profile.address)
  await command(store, owner.token, 'logout')
  await assert.rejects(identify(store, owner.token))
  const fresh = await login(store)
  const later = Date.now() + 7201000
  t.mock.method(Date, 'now', () => later)
  await assert.rejects(identify(store, fresh.token))
})
test('Devnet read versions require ownership and never suppress changed seats', async () => {
  let row
  const rooms = {
    async findOne(q) {
      return q.version === undefined || (q.version === row.version && row.players.includes(q.players))
        ? structuredClone(row)
        : null
    },
    async insertOne(d) {
      row = structuredClone(d)
    },
    async replaceOne(q, d) {
      assert.equal(q.version, row.version)
      row = structuredClone(d)
      return { matchedCount: 1 }
    },
  }
  const ids = await Promise.all([newSession(), newSession(), newSession(), newSession(), newSession()])
  const run = (i, action, data) =>
    act(
      rooms,
      ids[i].address,
      { room: row?._id, action, ...data },
      new Headers(),
      { getAccountInfo: async () => null },
      '1'.repeat(64),
    )
  await run(0, 'open', { session: ids[2].address })
  assert(row.inviteExpiry)
  assert.deepEqual(await run(0, 'read', { version: 0 }), { unchanged: true })
  await run(1, 'accept', { session: ids[3].address })
  assert(!row.inviteExpiry)
  assert.equal((await run(0, 'read', { version: 0 })).state, -1)
  assert.deepEqual(await run(0, 'read', { version: 1 }), { unchanged: true })
  await assert.rejects(run(4, 'read', { version: 1 }), /full/)
})
test('bounded request bodies, invalid auth and invalid routes are rejected before database access', async () => {
  let calls = 0
  const handle = endpoint(async () => {
    calls++
    throw Error('Unexpected storage call')
  })
  for (const [path, data, expected] of [
    ['session', { pad: 'x'.repeat(4100) }, 413],
    ['unknown', {}, 400],
    ['state', {}, 400],
    ['watch', { id: ['0'.repeat(16)] }, 400],
  ]) {
    const res = await handle(
      new Request(origin + '/api/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      }),
    )
    assert.equal(res.status, expected)
  }
  assert.equal(calls, 0)
})
test('worker-local read reservations are charged to one shared, bounded counter', async (t) => {
  t.mock.method(Date, 'now', () => 1800000000000)
  let charged = 2384
  const bucket = {
    findOneAndUpdate: async (q, update) => ({ requests: (charged += update.$inc.requests) }),
  }
  const workers = [0, 1].map(() => {
    const db = { limits: { ...bucket }, state: { findOne: async () => null } }
    return endpoint(async () => db)
  })
  const req = () =>
    new Request(origin + '/api/state', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + 'a'.repeat(40), 'content-type': 'application/json' },
      body: JSON.stringify({ cursor: 'b'.repeat(64) }),
    })
  for (let i = 0; i < 8; i++) {
    const pair = await Promise.all(workers.map((worker) => worker(req())))
    assert.deepEqual(
      pair.map((r) => r.status),
      [200, 200],
    )
    assert.equal(charged, 2400)
  }
  const refused = await workers[1](req())
  assert.equal(refused.status, 429)
  assert.equal(refused.headers.get('retry-after'), '60')
})
test('scheduling respects match end, hidden tabs, clocks, built-in bots and reconnect backoff', () => {
  const game = { p: { t: 0 }, manual: [true, true], teams: [{ bot: 0 }, { bot: 0 }] }
  assert(nextCheck({ queued: true }, 20) < 10000)
  assert.equal(nextCheck({ game }, 10), 2000)
  assert.equal(nextCheck({ game, turn: {} }, 0), 12000)
  assert.equal(nextCheck({ game }, 0, { hidden: true }), 15000)
  assert.equal(nextCheck({ game, deadline: 500 }, 4, { now: 0 }), 560)
  assert.equal(nextCheck({ game }, 0, { push: true }), 12000)
  game.manual[0] = false
  assert.equal(nextCheck({ game, botIn: 725 }, 0), 725)
  game.result = [0, 'Checkmate']
  assert.equal(nextCheck({ game }, 0), null)
  assert(retryDelay(2) > retryDelay(1))
  assert(retryDelay(100) <= 34500)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import bs58 from 'bs58'
import { WebSocket } from 'ws'
import { arena } from './arena.js'
import { startServer } from './runtime.js'
import { createWallet, submit } from './public/wallet.js'
import { verify } from './verify.js'

const human = { manual: true, bot: 1, order: 0, points: 0 }
function identity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  return {
    address,
    proof: ({ message }) => sign(null, Buffer.from(message), privateKey).toString('base64'),
  }
}
function signIn(h, user = identity(), ref) {
  const guest = h('session').token
  const signature = user.proof(h('wallet-challenge', guest, { address: user.address }))
  return h('wallet-login', guest, { signature, ref })
}
test('guests can watch only, expired, swapped and replayed credentials fail', () => {
  const h = arena().handle,
    one = identity(),
    two = identity()
  const guest = h('session').token
  assert.throws(() => h('join', guest, human), /wallet/)
  assert.throws(() => h('ticket', guest), /wallet/)
  const msg = h('wallet-challenge', guest, { address: one.address })
  assert.throws(() => h('wallet-login', guest, { signature: two.proof(msg) }))
  assert.throws(() => h('wallet-login', guest, { signature: one.proof(msg) }))
  const good = one.proof(h('wallet-challenge', guest, { address: one.address }))
  const user = h('wallet-login', guest, { signature: good })
  assert.throws(() => h('wallet-login', guest, { signature: good }))
  assert.equal(user.profile.address, one.address)
  assert.equal(user.profile.passes, 5)
  h('logout', user.token)
  assert.throws(() => h('state', user.token))
})
test('a CLI ticket permits one specific seat and cannot be reused or change the cap', () => {
  const h = arena().handle
  const u = signIn(h)
  const spec = { bot: 3, order: 0, budget: 400, points: 0, provider: 'codex', ranked: true }
  const { ticket } = h('ticket', u.token, spec)
  const v = h('session', null, { agent: true, ticket })
  assert.throws(() => h('session', null, { agent: true, ticket }))
  for (const field of [{ budget: 401 }, { points: 100 }, { provider: 'claude' }, { ranked: false }]) {
    assert.throws(() => h('join', v.token, { ...spec, ...field }), /permission/)
  }
  assert.ok(h('join', v.token, spec).queued)
  const rival = signIn(h)
  h('join', rival.token, { ...human, ranked: true })
  const game = h('state', v.token).game
  assert.equal(game.ranked, true)
  h('resign', v.token, { id: game.id })
  assert.throws(() => h('join', v.token, spec))
  assert.equal(h('profile', u.token).passes, 4)
})
test('private tables are isolated from random matching, bot fallback and the lobby', () => {
  const h = arena({ wait: 0 }).handle
  const [a, b, c] = [1, 2, 3].map(() => signIn(h).token)
  const room = 'a'.repeat(24)
  h('join', a, { ...human, room, practice: true })
  h('join', b, human)
  assert.ok(h('state', a).queued)
  h('join', c, { ...human, room })
  assert.equal(h('state', a).game.id, h('state', c).game.id)
  assert.equal(h('lobby').live.length, 0)
  assert.ok(h('state', b).queued)
})
test(
  'two wallet players, WebSocket spectator, signed charges, restart, checkmate and persisted results',
  { timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'cc-match-'))
    const config = {
      dir,
      port: 0,
      redisUrl: process.env.TEST_REDIS_URL,
      url: process.env.TEST_DATABASE_URL,
    }
    let app, base, ws
    async function boot() {
      app = await startServer(config)
      base = 'http://127.0.0.1:' + app.port
    }
    t.after(async () => {
      ws?.terminate()
      await app?.stop()
      await rm(dir, { recursive: true, force: true })
    })
    await boot()
    const call =
      (key) =>
      (action, body = {}, headers = {}) =>
        fetch(base + '/api/' + action, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, ...headers },
        })
    const api = async (key, path, data) => {
      const r = await call(key)(path, data)
      const result = await r.json()
      assert.equal(r.status, 200, result.error)
      return result
    }
    async function login(id, ref) {
      const { token } = await api('', 'session')
      const c = await api(token, 'wallet-challenge', { address: id.address })
      return api(token, 'wallet-login', { signature: id.proof(c), ref })
    }
    assert.equal((await fetch(base + '/healthz')).status, 200)
    assert.equal((await call('')('session', {}, { Origin: 'https://invalid.example' })).status, 400)
    const ids = [identity(), identity()]
    const a = await login(ids[0])
    const b = await login(ids[1], a.profile.code)
    const pairs = []
    for (const { token } of [a, b]) {
      const wallet = await createWallet()
      pairs.push({ token, wallet })
      await api(token, 'join', { ...human, ranked: true, points: 100, address: wallet.address })
    }
    const state = await api(a.token, 'state')
    if (state.side === 1) pairs.reverse()
    const id = state.game.id
    assert.deepEqual(state.game.paid, [50, 50])
    ws = new WebSocket(base.replace('http', 'ws') + '/updates/' + id, { origin: base })
    await once(ws, 'message')
    const updated = once(ws, 'message')
    const act = (ply, move) =>
      submit(call(pairs[ply % 2].token), { id, ply, move, tokens: 0 }, pairs[ply % 2].wallet, 100)
    await act(0, 'f2f3')
    assert.equal((await updated)[0].toString(), 'update')
    await assert.rejects(act(0, 'f2f3'), /Stale/)
    const seen = await api('', 'watch', { id })
    assert.equal(seen.turn, undefined)
    assert.deepEqual(seen.game.paid, [51, 50])
    assert.ok(!JSON.stringify(seen).includes(ids[0].address))
    ws.terminate()
    await app.stop()
    app = null
    await boot()
    await act(1, 'e7e5')
    await act(2, 'g2g4')
    const final = await act(3, 'd8h4')
    assert.deepEqual(final.game.result, [1, 'Checkmate'])
    assert.deepEqual(verify(final.receipt).playPoints, [52, 52])
    const loser = await api(pairs[0].token, 'state')
    assert.equal(loser.balance, 448)
    assert.equal(final.balance, 552)
    assert.equal(loser.profile.passes, 6)
    assert.equal(final.profile.passes, 6)
    assert.equal(final.profile.rating, 1212)
    assert.equal(loser.profile.rating, 1188)
    await app.stop()
    app = null
    await boot()
    const replay = await api('', 'watch', { id })
    assert.equal(verify(replay.receipt).hash, final.receipt.sha256)
    const again = await login(ids[0])
    assert.equal(again.profile.recent[0].id, id)
    assert.equal(again.profile.passes, 6)
    assert.equal((await api('', 'lobby')).leaders[0].rating >= 1212, true)
  },
)

test(
  'two independent simulated CLI processes sign a complete paid-in-test-credits game',
  { timeout: 30000 },
  async (t) => {
    const { writeFile, symlink } = await import('node:fs/promises')
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    const dir = await mkdtemp(join(tmpdir(), 'cc-fakes-'))
    const server = await startServer({ port: 0, dir: 'memory://' })
    t.after(async () => {
      await server.stop()
      await rm(dir, { force: true, recursive: true })
    })
    const base = 'http://127.0.0.1:' + server.port
    // Only the fixtures and Node are on the PATH. No installed CLI or account is used.
    await symlink(process.execPath, join(dir, 'node'))
    const fixture = `#!/usr/bin/env node
 const prompt=require('node:fs').readFileSync(0,'utf8')
 if(process.env.CC_JOIN)throw Error('Ticket leaked')
 const fen=prompt.split(' FEN: ')[1].split(' Legal: ')[0].split(' ')
 const move=['f2f3','e7e5','g2g4','d8h4'][2*(Number(fen[5])-1)+Number(fen[1]==='b')]
 if(!prompt.split(' Legal: ')[1].includes(move))throw Error('Move unavailable')
 const usage={input_tokens:10,output_tokens:2}
 if(process.argv[1].endsWith('codex')){
   console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:move}}))
   console.log(JSON.stringify({type:'turn.completed',usage}))
 }else console.log(JSON.stringify({result:move,usage}))
 `
    async function api(key, action, body = {}) {
      const res = await fetch(base + '/api/' + action, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      assert.ok(res.ok)
      return res.json()
    }
    const results = await Promise.all(
      ['codex', 'claude'].map(async (provider) => {
        await writeFile(join(dir, provider), fixture, { mode: 0o700 })
        const wallet = identity()
        const guest = await api('', 'session')
        const msg = await api(guest.token, 'wallet-challenge', { address: wallet.address })
        const account = await api(guest.token, 'wallet-login', { signature: wallet.proof(msg) })
        const { ticket } = await api(account.token, 'ticket', { provider, budget: 1000, points: 100 })
        const { stdout } = await run(process.execPath, ['agent.js', provider, '1000', '10'], {
          env: { CC_ORIGIN: base, CC_JOIN: ticket, PATH: dir, TMPDIR: dir },
          timeout: 18000,
        })
        const receipt = JSON.parse(stdout.trim().split('\n').at(-1))
        assert.match(stdout, /\/#watch\//)
        assert.deepEqual(receipt.record.result, [1, 'Checkmate'])
        assert.deepEqual(verify(receipt).reported, [24, 24])
        assert.deepEqual(verify(receipt).playPoints, [52, 52])
        return receipt.sha256
      }),
    )
    assert.equal(results[0], results[1])
  },
)

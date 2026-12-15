import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import { connect, endpoint } from './vercel-arena.js'
import { createWallet, submit } from './public/wallet.js'
import { verify } from './verify.js'

// Each call starts a new worker. Reads return copies, as they do over the network.
function memory() {
  const row = { version: 0, body: '{}' }
  const store = {
    state: {
      async findOne() {
        return { ...row }
      },
      async updateOne(filter, update) {
        if (filter.version !== row.version) return { matchedCount: 0 }
        row.body = update.$set.body
        row.version++
        return { matchedCount: 1 }
      },
    },
    limits: {
      async findOneAndUpdate() {
        return { requests: 1, sessions: 1 }
      },
    },
    history: {
      async findOne() {
        return null
      },
    },
  }
  return async () => store
}

const origin = process.env.CC_TEST_ORIGIN ?? 'https://cuckchess.example'
const storage = process.env.CC_TEST_LOCAL_MONGO === '1' ? connect : memory()
if (storage === connect) {
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017'
  after(async () => (await connect()).close())
}
const call =
  (key) =>
  (path, data = {}, extra = {}) => {
    const req = new Request(origin + '/api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, authorization: 'Bearer ' + key, ...extra },
      body: JSON.stringify(data),
    })
    return process.env.CC_TEST_ORIGIN ? fetch(req) : endpoint(storage)(req)
  }
async function api(key, action, body) {
  const res = await call(key)(action, body)
  const data = await res.json()
  assert.equal(res.status, 200, action + ': ' + data.error)
  assert.equal(res.headers.get('x-arena-updates'), 'poll')
  return data
}
async function login() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32))
  const { token } = await api('', 'session')
  const { message } = await api(token, 'wallet-challenge', { address })
  assert.ok(message.startsWith(origin + ' '))
  const signature = sign(null, Buffer.from(message), privateKey).toString('base64')
  const account = await api(token, 'wallet-login', { signature })
  assert.equal(account.profile.passes, 5)
  assert.equal(account.profile.address, address)
  return { ...account, wallet: await createWallet() }
}
test('serverless referee persists signed play and commits only one copy of a racing move', async () => {
  const players = await Promise.all([login(), login()])
  const room = randomBytes(12).toString('hex')
  await Promise.all(
    players.map((p) =>
      api(p.token, 'join', {
        bot: 0,
        order: 0,
        manual: true,
        room,
        points: 100,
        address: p.wallet.address,
      }),
    ),
  )
  const first = await api(players[0].token, 'state')
  if (first.side === 1) players.reverse()
  const id = first.game.id
  const play = (ply, move) => {
    const player = players[ply % 2]
    return submit(call(player.token), { id, ply, move, tokens: 0 }, player.wallet, 100)
  }
  const attempts = await Promise.allSettled([play(0, 'f2f3'), play(0, 'f2f3')])
  assert.equal(
    attempts.filter((r) => r.status === 'fulfilled').length,
    1,
    attempts.map((r) => r.reason?.message).join(','),
  )
  await play(1, 'e7e5')
  await play(2, 'g2g4')
  const final = await play(3, 'd8h4')
  assert.deepEqual(final.game.result, [1, 'Checkmate'])
  assert.deepEqual(final.game.paid, [52, 52])
  assert.equal(verify(final.receipt).plies, 4)
  assert.equal((await api('', 'watch', { id })).receipt.sha256, final.receipt.sha256)
  for (const [side, p] of players.entries()) {
    const account = await api(p.token, 'profile')
    assert.equal(account.balance, side === 0 ? 448 : 552)
    await api(p.token, 'logout')
  }
})
test('wallet gate, origin and one-time agent permissions survive worker changes', async () => {
  const guest = await api('', 'session')
  assert.equal((await call(guest.token)('join')).status, 400)
  assert.equal((await call(guest.token)('state', {}, { origin: 'https://wrong.example' })).status, 403)
  const owner = await login()
  const { ticket } = await api(owner.token, 'ticket', { points: 0, budget: 9000, provider: 'codex' })
  const agent = await api('', 'session', { ticket, agent: true })
  assert.ok(agent.claim)
  assert.equal((await call('')('session', { ticket, agent: true })).status, 400)
  await api(agent.token, 'logout')
  await api(owner.token, 'logout')
  await api(guest.token, 'logout')
})

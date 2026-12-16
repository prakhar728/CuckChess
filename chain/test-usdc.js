import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { randomBytes, createPrivateKey, sign } from 'node:crypto'
import { Connection, Keypair, Transaction, SystemProgram } from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  createTransferCheckedInstruction,
  getAccount,
} from '@solana/spl-token'
import { setTimeout as wait } from 'node:timers/promises'
import { act } from '../devnet/referee.js'
import { newSession, transaction, playMove, replay } from '../devnet/client.js'
import {
  MINT,
  PROGRAM,
  CAP,
  GENESIS,
  RPC,
  ata,
  publicTerms,
  receiptFor,
  parseMatch,
} from '../devnet/wire.js'
import { encodeBatchVoucherMessage, deriveBatchChannelId } from '@x402/svm'
import { voucherFor, voucherMessage, envelope } from '../devnet/wire.js'

const local = process.argv[2] === 'local'
const dry = process.argv[2] === 'preflight'
assert(local || dry || process.argv[2] === 'devnet')
const file = (n) =>
  Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync('target/deploy/' + n + '.json'))))
const conn = new Connection(local ? 'http://127.0.0.1:16899' : RPC, 'confirmed')
if (!local) assert.equal(await conn.getGenesisHash(), GENESIS)
assert((await conn.getAccountInfo(PROGRAM))?.executable)
const payer = file('test-payer')
const players = [0, 1].map((i) => {
  if (local) return Keypair.generate()
  const name = 'usdc-seat-' + i
  const path = 'target/deploy/' + name + '.json'
  if (!existsSync(path))
    writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), {
      mode: 0o600,
      flag: 'wx',
    })
  return file(name)
})
const ids = players.map((p) => p.publicKey.toBase58())
const sessions = await Promise.all([newSession(), newSession()])
const auth = randomBytes(32).toString('hex')
let row
const rooms = {
  async findOne() {
    return structuredClone(row)
  },
  async insertOne(d) {
    row = structuredClone(d)
  },
  async replaceOne(q, d) {
    if (row.version !== q.version) return { matchedCount: 0 }
    row = structuredClone(d)
    return { matchedCount: 1 }
  },
}
const origin = 'https://cuckchess.vercel.app'
async function post(path, token, data = {}, headers = {}) {
  return fetch(origin + '/api/' + path, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'content-type': 'application/json',
      origin,
      authorization: 'Bearer ' + token,
      ...headers,
    },
    body: JSON.stringify(data),
  })
}
async function json(res, action) {
  if (!res.headers.get('content-type')?.includes('application/json'))
    throw Error(action + ' HTTP ' + res.status)
  const data = await res.json()
  if (!res.ok) throw Error(action + ' ' + res.status + ' ' + data.error)
  return data
}
async function login(p) {
  const address = p.publicKey.toBase58()
  const { token } = await json(await post('session', ''), 'session')
  const { message } = await json(await post('wallet-challenge', token, { address }), 'challenge')
  assert(
    message.startsWith(
      origin +
        ' wants you to sign in to CuckChess.\n' +
        address +
        '\nAuthentication only. No spending permission.\nNonce: ',
    ),
  )
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      d: Buffer.from(p.secretKey.slice(0, 32)).toString('base64url'),
      x: p.publicKey.toBuffer().toString('base64url'),
    },
  })
  const signature = sign(null, Buffer.from(message), key).toString('base64')
  const logged = await json(await post('wallet-login', token, { signature }), 'login')
  assert.equal(logged.profile.address, address)
  return logged.token
}
const tokens = local ? [] : await Promise.all(players.map(login))
let room
async function api(i, action, extra = {}, headers = {}) {
  if (!local) {
    const out = await json(await post('usdc', tokens[i], { room, action, ...extra }, headers), action)
    if (action === 'open') room = out.room
    return out
  }
  return act(rooms, ids[i], { action, room: row?._id, ...extra }, new Headers(headers), conn, auth)
}
const send = (i) => async (body, headers) => {
  if (!local) return post('usdc', tokens[i], body, headers)
  const r = await api(i, body.action, body, headers)
  return Response.json(r, {
    status: r.challenge ? 402 : 200,
    headers: r.challenge
      ? { 'payment-required': r.challenge }
      : r.payment
        ? { 'payment-response': r.payment }
        : {},
  })
}
async function confirm(tx, who, ...more) {
  if (!tx.recentBlockhash) tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash
  if (!tx.feePayer) tx.feePayer = who.publicKey
  tx.partialSign(who, ...more)
  const sig = await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' })
  for (let t = 0; t < 50; t++) {
    await wait(local ? 400 : 1200)
    const r = (await conn.getSignatureStatuses([sig])).value[0]
    if (r?.err) throw Error(JSON.stringify(r.err))
    if (['confirmed', 'finalized'].includes(r?.confirmationStatus)) {
      console.log('confirmed', sig)
      return sig
    }
  }
  throw Error('Confirmation timeout')
}
const prep = new Transaction()
const source = local ? payer : file('usdc-test')
const balance = async (key) => (await getAccount(conn, key, 'confirmed')).amount
if (!local) {
  const avail = await balance(ata(source.publicKey)).catch((e) => {
    if (e.name === 'TokenAccountNotFoundError') return 0n
    throw e
  })
  console.log('Test USDC available', Number(avail) / 1e6)
  const seated = await Promise.all(players.map((_, i) => api(i, 'balance')))
  console.log('Test seats', seated)
  if (dry) {
    assert.equal((await post('usdc', '', { action: 'balance' })).status, 400)
    const table = await setup()
    assert.deepEqual(table.players, ids)
    assert.equal((await api(0, 'read')).state, -1)
    const packet = await api(0, 'prepare', { kind: 'fund' })
    assert(transaction('fund', table, packet, ids[0]).instructions.length > 0)
    await assert.rejects(api(1, 'prepare', { kind: 'fund' }), /Refresh the table/)
    console.log('Hosted Devnet preflight passed. No transactions submitted.')
    process.exit(0)
  }
  assert(
    seated.every((x) => x.amount === 10) || (avail >= 2n * CAP && seated.every((x) => x.amount === 0)),
    'Need two funded test seats or 20 fresh Devnet USDC',
  )
  if (seated.every((x) => x.amount === 10)) prep.funded = true
}
if (!prep.funded)
  for (const p of players) {
    prep.add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: p.publicKey,
        lamports: local ? 50000000 : 15000000,
      }),
      createAssociatedTokenAccountIdempotentInstruction(
        payer.publicKey,
        ata(p.publicKey),
        p.publicKey,
        MINT,
      ),
    )
    prep.add(
      local
        ? createMintToInstruction(MINT, ata(p.publicKey), payer.publicKey, 50000000n)
        : createTransferCheckedInstruction(
            ata(source.publicKey),
            MINT,
            ata(p.publicKey),
            source.publicKey,
            CAP,
            6,
          ),
    )
  }
if (!prep.funded) await confirm(prep, payer, ...(local ? [] : [source]))
async function setup() {
  await api(0, 'open', { session: sessions[0].address })
  return api(1, 'accept', { session: sessions[1].address })
}
async function run(table, side, kind) {
  const packet = await api(side, 'prepare', { kind })
  const tx = transaction(kind, table, packet, ids[side])
  await confirm(tx, players[side])
  for (let attempt = 0; attempt < 10; attempt++) {
    const next = await api(side, 'sync')
    if (next.state > table.state) return next
    await wait(1200)
  }
  throw Error('RPC has not caught up to ' + kind)
}
let table = await setup()
table = await run(table, 0, 'fund')
assert.equal(table.state, 0)
assert.equal(await balance(publicTerms(table).vault), CAP)
await assert.rejects(api(1, 'prepare', { kind: 'cancel' }))
table = await run(table, 0, 'cancel')
assert.equal(table.state, 4)
assert.equal(await balance(publicTerms(table).vault), 0n)
console.log('cancellation and exact refund passed')
table = await setup()
table = await run(table, 0, 'fund')
table = await run(table, 1, 'join')
const m = publicTerms(table)
assert.equal(table.state, 2)
assert.equal(await balance(m.vault), 2n * CAP)
const v = voucherFor(m, 0)
assert.deepEqual(Buffer.from(encodeBatchVoucherMessage(v)), voucherMessage(v))
assert.equal(
  await deriveBatchChannelId(
    envelope(m, 0, 'f2f3', v).payload.channelConfig,
    m.game.toBase58(),
    PROGRAM.toBase58(),
  ),
  v.channelId,
)
await assert.rejects(playMove(send(0), table, sessions[0], 'f2f6'))
await assert.rejects(playMove(send(1), table, sessions[0], 'f2f3'))
for (const [i, move] of ['f2f3', 'e7e5', 'g2g4', 'd8h4'].entries()) {
  const last = table
  table = await playMove(send(i % 2), last, sessions[i % 2], move)
  await assert.rejects(playMove(send(i % 2), last, sessions[i % 2], move))
}
assert.deepEqual(table.result, [1, 'Checkmate'])
table = await run(table, 0, 'settle')
assert.equal(table.state, 3)
const g = replay(table)
const final = parseMatch(m.game, await conn.getAccountInfo(m.game))
assert.equal(final.receipt, receiptFor(g).sha256)
await assert.rejects(api(0, 'prepare', { kind: 'settle' }))
const balances = await Promise.all([...players.map((p) => ata(p.publicKey)), m.vault].map(balance))
const init = local ? 50000000n : CAP
assert.deepEqual(balances, [init - 5200000n, init + 5200000n, 0n])
console.log('Verified', local ? 'local' : 'Devnet', m.game.toBase58(), final.receipt, balances)

// The loopback validator uses synthetic tokens, so exercise more payout branches there.
if (local) {
  const { uci } = await import('../public/game.js')
  const openGame = async () => run(await run(await setup(), 0, 'fund'), 1, 'join')
  const balances = async (d) =>
    Promise.all([...players.map((p) => ata(p.publicKey)), publicTerms(d).vault].map(balance))
  const draw = ['g1f3', 'g8f6', 'f3g1', 'f6g8']
  let d = await openGame()
  const before = await balances(d)
  await assert.rejects(api(1, 'prepare', { kind: 'refund' }))
  await assert.rejects(
    playMove(send(0), d, { ...sessions[0], privateKey: sessions[1].privateKey }, draw[0]),
    /Invalid session signature/,
  )
  for (let i = 0; i < 8; i++) d = await playMove(send(i % 2), d, sessions[i % 2], draw[i % 4])
  assert.deepEqual(d.result, [-1, 'Threefold repetition'])
  d = await run(d, 1, 'settle')
  assert.deepEqual(await balances(d), [before[0] + CAP, before[1] + CAP, 0n])
  console.log('Verified threefold draw and full refunds')
  d = await openGame()
  let rng = 17
  for (let i = 0; i < 102; i++) {
    const g = row.board
    assert(!g.result)
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    const code = uci(g.ms[rng % g.ms.length])
    d = await playMove(send(i % 2), d, sessions[i % 2], code)
  }
  assert.deepEqual(row.board.paid, [100, 100])
  d = await api(1, 'resign')
  assert.deepEqual(d.result, [0, 'Resignation'])
  d = await run(d, 1, 'settle')
  assert.deepEqual(await balances(d), [before[0] + 2n * CAP, before[1], 0n])
  console.log('Verified 102 plies, capped vouchers, resignation and settlement by Black')
}

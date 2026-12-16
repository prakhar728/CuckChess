import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Keypair, Ed25519Program } from '@solana/web3.js'
import { encodeBatchVoucherMessage } from '@x402/svm'
import { signBatchVoucher } from '@x402/svm/batch-settlement/client'
import { decodePaymentSignatureHeader, encodePaymentSignatureHeader } from '@x402/core/http'
import { fixture } from './fixture.js'
import { referee, authorize, play } from './vouchers.js'
import {
  settle,
  settlement,
  cancelMatch,
  startMatch,
  createMatch,
  joinMatch,
  refund,
  UNIT,
  decodeSignature,
  ata,
} from './client.js'
const mate = ['f2f3', 'e7e5', 'g2g4', 'd8h4']
async function moves(f, line) {
  const m = f.read(),
    server = referee(m)
  for (const [ply, move] of line.entries())
    await play(server.handle, m, f.agents[ply % 2], { ply, move })
  return server
}
test('second player must sign the same terms, only the first can cancel, no repeated refunds', async () => {
  const { m, run, white, black, judge, balances } = await fixture(0)
  assert.deepEqual(balances(), [40, 50, 10])
  assert.throws(() => run(black, joinMatch({ ...m, cap: 9n * UNIT })), /Terms/)
  assert.throws(
    () => run(black, joinMatch({ ...m, sessions: [m.sessions[0], m.sessions[0]] })),
    /Terms/,
  )
  assert.throws(() => run(judge, startMatch(m)), /State/)
  assert.throws(
    () => run(black, cancelMatch({ ...m, players: [black.publicKey] })),
    /ConstraintAddress/,
  )
  run(white, cancelMatch(m))
  assert.deepEqual(balances(), [50, 50, 0])
  assert.throws(() => run(white, cancelMatch(m)), /State/)
  assert.throws(() => run(black, joinMatch(m)), /State/)
  assert.throws(() => run(white, createMatch(m)))
})
test('timeout safely returns funds before joining, before starting and during play', async () => {
  for (const stage of [0, 1, 2]) {
    const { run, black, m, balances, expire, read } = await fixture(stage)
    assert.throws(() => run(black, refund(m)), /Clock/)
    expire(stage === 2 ? 3600 : 180)
    run(black, refund(m))
    assert.deepEqual(balances(), [50, 50, 0])
    assert.equal(read().state, 4)
    assert.throws(() => run(black, refund(m)), /State/)
  }
})
test('settlement verifies signers, amounts, native Ed25519 instructions and immutable payout recipients', async () => {
  const f = await fixture(),
    m = f.read(),
    game = await moves(f, mate)
  const receipt = game.receipt(),
    vouchers = game.latest()
  const build = () => settlement(m, receipt, vouchers)
  const send = (ixs) => f.run(f.judge, ...ixs)
  const [a, b, finish] = build()
  assert.throws(() => send([finish]))
  assert.throws(() => send([b, a, finish]), /Voucher/)
  assert.throws(() => send([a, b, settle(m, 1, 5, receipt.sha256)]), /Voucher/)
  const fake = build()
  fake[2].keys[4].pubkey = ata(m.players[0])
  assert.throws(() => send(fake), /ConstraintRaw/)
  const impersonated = build()
  impersonated[2].keys[0].pubkey = f.white.publicKey
  assert.throws(() => f.run(f.white, ...impersonated), /ConstraintHasOne/)
  const broken = build()
  broken[0].data[48] ^= 1
  assert.throws(() => send(broken))
  for (const overrides of [
    { channelId: Keypair.generate().publicKey.toBase58() },
    { expiresAt: m.deadline + 1 },
    { maxClaimableAmount: 300000n },
  ]) {
    const voucher = await signBatchVoucher(f.agents[0], {
      ...vouchers[0],
      maxClaimableAmount: 200000n,
      ...overrides,
    })
    const wrong = Ed25519Program.createInstructionWithPublicKey({
      publicKey: m.sessions[0].toBytes(),
      signature: decodeSignature(voucher.signature),
      message: encodeBatchVoucherMessage(voucher),
    })
    assert.throws(() => send([wrong, b, finish]), /Voucher/)
  }
  assert.deepEqual(f.balances(), [40, 40, 20])
  send(build())
  assert.equal(f.read().receipt, receipt.sha256)
  assert.deepEqual(f.balances(), [44.8, 55.2, 0])
  assert.throws(() => send(build()), /State/)
  assert.throws(() => f.run(f.black, refund(m)), /State/)
})
test('signed threefold draw returns two whole deposits', async () => {
  const f = await fixture()
  const line = ['g1f3', 'g8f6', 'f3g1', 'f6g8']
  const game = await moves(f, [...line, ...line])
  assert.deepEqual(game.receipt().record.result, [-1, 'Threefold repetition'])
  f.run(f.judge, ...settlement(f.read(), game.receipt(), game.latest()))
  assert.deepEqual(f.balances(), [50, 50, 0])
})
test('at the cap further legal moves require only the seat signature', async () => {
  const f = await fixture(-1)
  f.m.cap = 6n * UNIT
  f.run(f.white, createMatch(f.m))
  f.run(f.black, joinMatch(f.m))
  f.run(f.judge, startMatch(f.m))
  const m = f.read(),
    server = referee(m)
  const before = [
    'a2a3',
    'a7a6',
    'b2b3',
    'b7b6',
    'c2c3',
    'c7c6',
    'd2d3',
    'd7d6',
    'e2e3',
    'e7e6',
    'f2f3',
    'f7f6',
    'g2g3',
    'g7g6',
    'h2h3',
    'h7h6',
    'b1d2',
    'b8d7',
    'g1e2',
    'g8e7',
  ]
  const cycle = ['d2b1', 'd7b8', 'b1d2', 'b8d7']
  let atCap
  for (const [ply, move] of [...before, ...cycle, ...cycle].entries()) {
    await play(server.handle, m, f.agents[ply % 2], { ply, move })
    if (ply === 19) atCap = server.latest()
  }
  assert.deepEqual(server.latest(), atCap)
  assert.equal(atCap[0].maxClaimableAmount, '1000000')
  f.run(f.judge, ...settlement(m, server.receipt(), server.latest()))
  assert.deepEqual(f.balances(), [50, 50, 0])
})
test('actual HTTP 402 round trip rejects tampering and concurrent replay before completing a game', async (t) => {
  const f = await fixture(),
    m = f.read(),
    game = referee(m)
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const result = await game.handle(
      new Request('http://localhost' + req.url, {
        method: 'POST',
        body: Buffer.concat(chunks),
        headers: req.headers,
      }),
    )
    res.writeHead(result.status, Object.fromEntries(result.headers))
    res.end(await result.text())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const post = (turn, headers = {}) =>
    fetch(url, { method: 'POST', body: JSON.stringify(turn), headers })
  const turn = { ply: 0, move: mate[0] }
  assert.equal((await post({ ...turn, move: 'a1a7' })).status, 400)
  const challenge = await post(turn)
  assert.equal(challenge.status, 402)
  const quoteHeader = challenge.headers.get('payment-required')
  const headers = await authorize(f.agents[0], m, turn, quoteHeader)
  await assert.rejects(authorize(f.agents[1], m, turn, quoteHeader), /Wrong session/)
  await assert.rejects(
    authorize(f.agents[0], m, { ...turn, move: 'e2e4' }, quoteHeader),
    /Quote mismatch/,
  )
  const fake = decodePaymentSignatureHeader(headers['payment-signature'])
  fake.payload.voucher.maxClaimableAmount = '200000'
  assert.equal(
    (await post(turn, { ...headers, 'payment-signature': encodePaymentSignatureHeader(fake) })).status,
    400,
  )
  assert.equal((await post({ ...turn, move: 'e2e4' }, headers)).status, 400)
  const responses = await Promise.all([post(turn, headers), post(turn, headers)])
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 400])
  for (let ply = 1; ply < mate.length; ply++)
    await play(async (request) => post(await request.json(), request.headers), m, f.agents[ply % 2], {
      ply,
      move: mate[ply],
    })
  f.run(f.judge, ...settlement(m, game.receipt(), game.latest()))
  assert.deepEqual(f.balances(), [44.8, 55.2, 0])
})

test('odd plies charge white once more, and expired vouchers cannot race a timeout', async () => {
  const f = await fixture()
  const m = f.read()
  // Scholar's mate. White commits 5.40 and Black commits 5.30.
  const game = await moves(f, ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'])
  assert.deepEqual(game.receipt().record.result, [0, 'Checkmate'])
  assert.deepEqual(
    game.latest().map((v) => v.maxClaimableAmount),
    ['400000', '300000'],
  )
  f.run(f.judge, ...settlement(m, game.receipt(), game.latest()))
  assert.deepEqual(f.balances(), [55.3, 44.7, 0])
  const stale = await fixture(),
    g = await moves(stale, mate)
  const pending = settlement(stale.read(), g.receipt(), g.latest())
  stale.expire(3600)
  assert.throws(() => stale.run(stale.judge, ...pending), /Clock/)
  stale.run(stale.white, refund(stale.m))
  assert.deepEqual(stale.balances(), [50, 50, 0])
})

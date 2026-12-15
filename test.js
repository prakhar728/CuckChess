import test from 'node:test'
import assert from 'node:assert/strict'
import { arena as makeArena } from './server.js'
const arena = (opts = {}) => makeArena({ ...opts, requireWallet: false })
import { parseReply } from './cli.js'
import { verify } from './verify.js'
import {
  position,
  legal,
  play,
  uci,
  start,
  advance,
  fen,
  check,
  end,
  auto,
  recordOf,
  choose,
  exhausted,
} from './public/game.js'
const perft = (p, d) => (d ? legal(p).reduce((s, m) => s + perft(play(p, m), d - 1), 0) : 1)
test('starting position perft 4 and Kiwipete perft 3', () => {
  assert.equal(perft(position(), 4), 197281)
  assert.equal(
    perft(position('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1'), 3),
    97862,
  )
})
test('promotion, en passant and stalemate', () => {
  const pos = position('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1')
  assert.equal(perft(pos, 4), 43238)
  assert.equal(legal(position('7k/P7/8/8/8/8/8/K7 w - - 0 1')).filter((m) => m.up).length, 4)
  assert.ok(!legal(position('4k3/8/8/r4pPK/8/8/8/8 w - f6 0 1')).map(uci).includes('g5f6'))
  const p = position('k7/8/1QK5/8/8/8/8/8 b - - 0 1')
  assert.deepEqual(end(p, legal(p), 1, 1), [-1, 'Stalemate'])
})
const ext = { bot: 3, provider: 'custom', order: 0, budget: 5000, points: 0 }
function pair(opts = {}, team = ext) {
  const { handle: h } = arena(opts)
  const keys = [h('session').token, h('session').token]
  for (const k of keys) h('join', k, team)
  if (h('state', keys[0]).side === 1) keys.reverse()
  return {
    h,
    keys,
    move(i, m, tokens = 50) {
      const k = keys[i],
        turn = h('state', k).turn
      return h('move', k, { ...turn, move: m, tokens })
    },
  }
}
test('two agents, spectators, stale/illegal moves, checkmate, exactly one settlement', () => {
  const { h, keys, move } = pair()
  const [w, b] = keys
  const turn = h('state', w).turn
  assert.equal(h('watch', null, { id: turn.id }).turn, undefined)
  assert.throws(() => h('move', b, { ...turn, move: 'e2e4', tokens: 1 }))
  assert.throws(() => move(0, 'e2e5'))
  assert.throws(() => move(0, 'e2e4', -1))
  move(0, 'f2f3')
  move(1, 'e7e5')
  assert.throws(() => h('move', w, { ...turn, move: 'g2g4', tokens: 10 }))
  move(0, 'g2g4')
  const s = move(1, 'd8h4')
  assert.deepEqual(s.game.result, [1, 'Checkmate'])
  assert.equal(s.balance, 500)
  assert.equal(h('state', w).balance, 500)
  assert.equal(h('state', b).balance, 500)
  assert.equal(verify(s.receipt).plies, 4)
  const fake = structuredClone(s.receipt)
  fake.record.result[0] = 0
  assert.throws(() => verify(fake))
  delete fake.sha256
  assert.throws(() => verify(fake))
})
test('draw returns both stakes', () => {
  const { move, h, keys } = pair()
  for (let i = 0; i < 2; i++) {
    move(0, 'g1f3')
    move(1, 'g8f6')
    move(0, 'f3g1')
    move(1, 'f6g8')
  }
  for (const k of keys) {
    const s = h('state', k)
    assert.equal(s.balance, 500)
    assert.deepEqual(s.game.result, [-1, 'Threefold repetition'])
  }
})
test('exhausted allowance loses before next turn', () => {
  const { move } = pair()
  move(0, 'e2e4', 5001)
  const s = move(1, 'c7c5')
  assert.deepEqual(s.game.result, [1, 'Out of tokens'])
  verify(s.receipt)
})
test('a larger token report cannot win a drawn or losing board at move 30', () => {
  // A new pawn position between knight returns avoids threefold repetition.
  const pushes = [
    'b2b3 b7b6',
    'b3b4 b6b5',
    'c2c3 c7c6',
    'c3c4 c6c5',
    'f2f3 f7f6',
    'f3f4 f6f5',
    'g2g3 g7g6',
    'd2d4 d7d5',
    'e2e4 e7e6',
  ]
  const cycle = ['b1a3', 'b8a6', 'a3b1', 'a6b8']
  const moves = pushes.flatMap((p) => [...cycle, ...p.split(' ')]).concat(cycle, 'e4d5')
  for (const reply of ['e6d5', 'h7h6']) {
    const { move } = pair()
    let s
    for (const [i, m] of [...moves, reply].entries()) s = move(i % 2, m, i % 2 ? 100 : 1)
    assert.deepEqual(s.game.spent, [30, 3000])
    assert.equal(s.game.result, null)
    assert.equal(s.game.history.length, 60)
  }
})
test('checkmate wins regardless of reported usage', () => {
  const { move } = pair()
  move(0, 'f2f3', 500)
  move(1, 'e7e5')
  move(0, 'g2g4', 500)
  assert.deepEqual(move(1, 'd8h4').game.result, [1, 'Checkmate'])
})
test('timeouts and cancellation', () => {
  const { h, keys } = pair({ clock: 0 })
  assert.deepEqual(h('state', keys[0]).game.result, [1, 'Agent timeout'])
  const a = h('session').token
  assert.throws(() => h('join', a, { ...ext, points: 501 }))
  assert.equal(h('join', a, ext).balance, 500)
  assert.equal(h('cancel', a).balance, 500)
  assert.equal(h('cancel', a).balance, 500)
})
test('practice queue does not silently replace real agents', () => {
  const h = arena({ wait: 0, pace: 0 }).handle
  const a = h('session').token,
    b = h('session').token
  h('join', a, ext)
  h('join', b, { ...ext, bot: 0 })
  assert.ok(h('state', a).queued)
  let s = h('state', b)
  assert.ok(s.game.teams.some((t) => t.source === 'house'))
  for (let i = 0; i < 20000 && !s.game.result; i++) s = h('state', b)
  verify(s.receipt)
})
test('CLI parsers count cached input once and fail closed on bad output', () => {
  const events = [
    { type: 'item.completed', item: { type: 'agent_message', text: 'e2e4' } },
    {
      type: 'turn.completed',
      usage: { input_tokens: 201, cached_input_tokens: 100, output_tokens: 8 },
    },
  ]
  assert.equal(
    parseReply('codex', events.map((e) => JSON.stringify(e)).join('\n'), ['e2e4']).tokens,
    209,
  )
  const r = {
    result: 'e2e4',
    usage: {
      input_tokens: 11,
      output_tokens: 8,
      cache_read_input_tokens: 4,
      cache_creation_input_tokens: 2,
    },
  }
  assert.equal(parseReply('claude', JSON.stringify(r), ['e2e4']).tokens, 25)
  assert.throws(() => parseReply('claude', JSON.stringify(r), ['d2d4']))
  assert.throws(() => parseReply('codex', '{}', ['e2e4']))
})
import { cost, createWallet, submit } from './public/wallet.js'
import { release } from './public/game.js'
test('session wallet, 402, tampering, duplicate, handoff, fold and refund', async () => {
  const h = arena({ pace: 999999 }).handle
  const keys = [h('session').token, h('session').token]
  const wallets = [await createWallet(), await createWallet()]
  for (let i = 0; i < 2; i++)
    h('join', keys[i], { bot: 1, manual: true, order: 0, points: 70, address: wallets[i].address })
  if (h('state', keys[0]).side === 1) {
    keys.reverse()
    wallets.reverse()
  }
  const [w, b] = keys,
    id = h('state', w).game.id
  const request =
    (key) =>
    async (path, body, headers = {}) => {
      const result = h(path, key, body, headers['PAYMENT-SIGNATURE'])
      if (result.challenge)
        return Response.json({}, { status: 402, headers: { 'PAYMENT-REQUIRED': result.challenge } })
      return Response.json(result, { headers: { 'PAYMENT-RESPONSE': result.payment } })
    }
  const e4 = { id, ply: 0, move: 'e2e4', tokens: 0 }
  const { challenge } = h('move', w, e4)
  assert.deepEqual(h('state', w).game.paid, [50, 50])
  await assert.rejects(wallets[1].sign(challenge, { ...e4, cap: 70 }))
  await assert.rejects(wallets[0].sign(challenge, { ...e4, cap: 140 }))
  const sig = await wallets[0].sign(challenge, { ...e4, cap: 70 })
  assert.throws(() => h('move', w, { ...e4, move: 'd2d4' }, sig))
  const ok = await submit(request(w), e4, wallets[0], 70)
  assert.deepEqual(ok.game.paid, [51, 50])
  assert.throws(() => h('move', w, e4, sig))
  await submit(request(b), { id, ply: 1, move: 'e7e5', tokens: 0 }, wallets[1], 70)
  h('delegate', w, { id })
  assert.equal(h('state', w).turn, undefined)
  const lost = h('resign', w, { id })
  assert.equal(lost.balance, 449)
  assert.equal(h('state', b).balance, 551)
  assert.deepEqual(verify(lost.receipt).playPoints, [51, 51])
})
test('pot schedule is bounded, symmetric, conserves points', () => {
  assert.deepEqual(
    [0, 19, 20, 39, 40, 59].map((i) => cost(70, i)),
    [1, 1, 1, 1, 0, 0],
  )
  for (const cap of [0, 70, 140, 490]) {
    const g = { points: cap, paid: cap ? [50, 50] : [0, 0] }
    for (let i = 0; i < 900; i++) {
      g.paid[i % 2] += cost(cap, i)
      for (const who of [-1, 0, 1]) {
        g.result = [who, 'test']
        assert.equal(release(g, 0) + release(g, 1), cap * 2)
        assert.ok(release(g, 0) >= 0 && release(g, 1) >= 0)
      }
    }
    assert.deepEqual(g.paid, [cap, cap])
  }
})
test('two different seat types can play the same table and fold', () => {
  const h = arena().handle,
    a = h('session').token,
    b = h('session').token
  h('join', a, ext)
  h('join', b, { bot: 0, manual: true, points: 0, order: 1 })
  const s = h('state', b)
  assert.ok(s.game.manual[s.side])
  assert.equal(s.game.teams[1 - s.side].provider, 'custom')
  assert.equal(h('resign', a, { id: s.game.id }).game.result[0], s.side)
})
test('pairing transfers the next turn and preserves the human move log', () => {
  const h = arena().handle
  const a = h('session').token,
    b = h('session').token,
    v = h('session').token
  for (const key of [a, b]) h('join', key, { manual: true, bot: 0, points: 0, order: 0 })
  const [w, black] = h('state', a).side === 0 ? [a, b] : [b, a]
  const id = h('state', w).game.id
  h('move', w, { id, ply: 0, move: 'e2e4', tokens: 0 })
  const { code } = h('standby', v, { provider: 'codex', budget: 2000, points: 0 })
  h('attach', w, { id, code })
  assert.throws(() => h('attach', black, { id, code }))
  h('move', black, { id, ply: 1, move: 'e7e5', tokens: 0 })
  assert.ok(!h('state', w).turn)
  assert.equal(h('state', v).turn.ply, 2)
  h('move', v, { id, ply: 2, move: 'g1f3', tokens: 111 })
  const game = h('resign', black, { id })
  assert.equal(verify(game.receipt).reported[0], 111)
})
import { handler } from './server.js'
import { Readable } from 'node:stream'
test('HTTP handler serves full web module tree and signed move through challenge retry', async () => {
  const route = handler(arena().handle, () => 4173)
  const call = async (url, body, token, extra = {}) => {
    const req = Readable.from(body ? [JSON.stringify(body)] : [])
    Object.assign(req, {
      url,
      method: body ? 'POST' : 'GET',
      headers: {
        host: '127.0.0.1:4173',
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
        ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k.toLowerCase(), v])),
      },
    })
    const headers = new Headers()
    let status, output
    await route(req, {
      setHeader: (k, v) => headers.set(k, v),
      writeHead: (s, fields) => {
        status = s
        for (const k in fields) headers.set(k, fields[k])
      },
      end: (b) => (output = b),
    })
    return new Response(output, { headers, status })
  }
  for (const file of [
    '',
    'app.js',
    'game.js',
    'art.js',
    'wallet.js',
    'style.css',
    'type.woff2',
    'mono.woff2',
  ])
    assert.equal((await call('/' + file)).status, 200)
  assert.equal((await call('/server.js')).status, 404)
  const clients = []
  for (let i = 0; i < 2; i++) {
    const { token } = await (await call('/api/session', {})).json()
    const wallet = await createWallet()
    const req = (action, body, extra) => call('/api/' + action, body, token, extra)
    const response = await req('join', { ...ext, points: 70, address: wallet.address })
    assert.equal(response.status, 200)
    clients.push({ req, wallet })
  }
  for (const c of clients) {
    const { turn } = await (await c.req('state', {})).json()
    if (turn) {
      const res = await submit(c.req, { id: turn.id, ply: 0, move: 'e2e4', tokens: 8 }, c.wallet, 70)
      assert.deepEqual(res.game.paid, [51, 50])
      return
    }
  }
  assert.fail('missing turn')
})

import { profiles, sharing } from './players.js'
import { resultStats, shareText } from './public/social.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const person = { manual: true, points: 0, bot: 1, order: 0 }
function playMate(h, a, b) {
  h('join', a, person)
  h('join', b, person)
  const keys = h('state', a).side === 0 ? [a, b] : [b, a]
  let state
  for (const [ply, move] of ['f2f3', 'e7e5', 'g2g4', 'd8h4'].entries()) {
    const k = keys[ply % 2]
    state = h('move', k, { id: h('state', k).game.id, ply, move, tokens: 0 })
  }
  return state
}
test('five passes, no charge for cancel, no sixth free match, same guest after restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-rewards-'))
  try {
    const store = join(dir, 'accounts')
    const h = arena({ players: profiles(store) }).handle
    const user = { profileKey: 'b'.repeat(64) }
    const a = h('session', null, user).token,
      b = h('session').token
    h('join', a, person)
    h('cancel', a)
    assert.equal(h('profile', a).passes, 5)
    for (let i = 0; i < 5; i++) playMate(h, a, b)
    assert.throws(() => h('join', a, person), /No free/)
    const fresh = arena({ players: profiles(store) }).handle
    assert.equal(fresh('session', null, user).profile.passes, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('referral applies once to new guests, both credited only after completed play', () => {
  const h = arena().handle
  const a = h('session', null, { profileKey: '1'.repeat(64) })
  const self = h('session', null, { profileKey: '1'.repeat(64), ref: a.profile.code })
  assert.equal(self.profile.pending, false)
  const b = h('session', null, { profileKey: '2'.repeat(64), ref: a.profile.code })
  assert.equal(b.profile.passes, 5)
  assert.ok(b.profile.pending)
  const other = h('session').token
  h('join', b.token, person)
  h('join', other, person)
  h('resign', other, { id: h('state', other).game.id })
  assert.equal(h('profile', a.token).passes, 5)
  assert.equal(h('profile', b.token).passes, 4)
  playMate(h, b.token, other)
  assert.equal(h('profile', a.token).passes, 6)
  assert.equal(h('profile', b.token).passes, 4)
  playMate(h, b.token, other)
  assert.equal(h('profile', a.token).passes, 6)
  assert.equal(h('profile', b.token).passes, 3)
  assert.equal(h('profile', a.token).earned, 1)
  assert.equal(h('watch', null, { id: h('state', other).game.id }).profile, undefined)
})
test('agent result link is single use and cannot submit moves or fold', () => {
  const h = arena().handle
  const a = h('session', null, { agent: true }),
    b = h('session')
  h('join', a.token, ext)
  h('join', b.token, ext)
  h('state', b.token)
  const owner = h('claim', null, { claim: a.claim }).token
  const state = h('state', owner)
  assert.equal(state.turn, undefined)
  assert.ok(state.viewer)
  assert.equal(state.profile.code, a.profile.code)
  assert.throws(() => h('claim', null, { claim: a.claim }))
  assert.throws(() => h('resign', owner, { id: state.game.id }), /Result access/)
})
test('X authorization, exact preview, single publish and disconnect with simulated provider', async () => {
  const calls = []
  const request = async (url, args) => {
    calls.push({ url, args })
    if (url.endsWith('/token')) return Response.json({ access_token: 'test-token', expires_in: 3600 })
    if (url.endsWith('/me')) return Response.json({ data: { username: 'test_account' } })
    return Response.json({ data: { id: '12345' } })
  }
  const social = sharing({ origin: 'https://game.example', client: 'client', request })
  const h = arena({ social }).handle
  const a = h('session'),
    b = h('session')
  const auth = new URL(h('x-start', a.token).url)
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  await assert.rejects(h('x-code', a.token, { code: 'no', state: 'wrong' }))
  const p = await h('x-code', a.token, { state: auth.searchParams.get('state'), code: 'ok' })
  assert.equal(p.account, 'test_account')
  assert.ok(!JSON.stringify(p).includes('test-token'))
  playMate(h, a.token, b.token)
  assert.equal(calls.length, 2)
  const { game, side } = h('state', a.token)
  const text = shareText(game, side, p.publicHost + '/?ref=' + p.code)
  assert.equal(resultStats(game, side).hands, 2)
  assert.ok(text.includes('https://game.example/?ref='))
  const id = game.id
  await assert.rejects(h('x-post', a.token, { id, text: 'unapproved draft' }))
  assert.equal((await h('x-post', a.token, { id, text })).posted, 'https://x.com/i/status/12345')
  await h('x-post', a.token, { id, text })
  assert.equal(calls.length, 3)
  assert.deepEqual(JSON.parse(calls[2].args.body), { text })
  assert.equal(h('x-disconnect', a.token).xConnected, false)
})
test('default X mode is draft only and local URLs are excluded', () => {
  const h = arena().handle
  const a = h('session'),
    b = h('session')
  assert.throws(() => h('x-start', a.token), /unavailable/)
  const result = playMate(h, a.token, b.token)
  const draft = shareText(result.game, null)
  assert.doesNotMatch(draft, /127\.0|localhost|ref=|token=|owner\//)
  assert.equal(resultStats(result.game, null).hands, 4)
})
test('single-use CLI link spends the browser pass and never inherits the browser X session', () => {
  const h = arena().handle
  const a = h('session'),
    b = h('session')
  const { ticket } = h('ticket', a.token)
  const cli = h('session', null, { ticket, agent: true })
  assert.equal(cli.profile.code, a.profile.code)
  assert.throws(() => h('session', null, { ticket, agent: true }))
  assert.throws(() => h('ticket', cli.token))
  playMate(h, cli.token, b.token)
  assert.equal(h('profile', a.token).passes, 4)
  assert.throws(() => h('join', cli.token, person))
})

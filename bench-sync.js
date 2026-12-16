// Deterministic clock, isolated data, real wallet login, HTTP endpoint and chess.
// Measures steady-state traffic only. No network, external databases or model calls.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import bs58 from 'bs58'
import { memory } from './test-store.js'
import { endpoint } from './vercel-arena.js'
import { nextCheck } from './public/sync.js'
const origin = 'https://bench.example'
const storage = memory(),
  handle = endpoint(storage)
const { counts } = await storage()
const legacy = process.argv.includes('--legacy')
let time = 1800000000000,
  requests = 0,
  reads = 0,
  bytes = 0
const real = Date.now
Date.now = () => time
async function call(token, action, data = {}) {
  const r = await handle(
    new Request(origin + '/api/' + action, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(data),
    }),
  )
  const str = await r.text()
  assert.equal(r.status, 200, str.slice(0, 160))
  bytes += Buffer.byteLength(str)
  requests++
  if (action === 'state') reads++
  return JSON.parse(str)
}
async function login() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const address = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
  const { token } = await call('', 'session')
  const { message } = await call(token, 'wallet-challenge', { address })
  const signature = sign(null, Buffer.from(message), privateKey).toString('base64')
  const user = await call(token, 'wallet-login', { signature })
  await call(user.token, 'join', { bot: 0, order: 0, points: 0, manual: true })
  return { key: user.token, misses: 0 }
}
try {
  const users = [await login(), await login()]
  for (const u of users) {
    u.s = await call(u.key, 'state')
    u.at = time + (legacy ? 1050 : nextCheck(u.s, 0))
  }
  if (users[0].s.side === 1) users.reverse()
  for (const k of Object.keys(counts)) counts[k] = 0
  requests = reads = bytes = 0
  const start = time,
    lag = []
  let seed = 17
  for (let ply = 0; ply < 60; ply++) {
    // Vary thinking time, 4–16s, each white/black pair totals 20s.
    const first = 4000 + ((Math.floor(ply / 2) * 7919) % 12001)
    const at = time + (ply % 2 ? 20000 - first : first)
    const previous = time
    for (;;) {
      const u = users[0].at < users[1].at ? users[0] : users[1]
      if (u.at > at) break
      time = u.at
      const after = await call(u.key, 'state', legacy ? {} : { cursor: u.s.cursor })
      if (!after.unchanged) {
        if (after.turn && !u.s.turn) lag.push(time - previous)
        u.s = after
        u.misses = 0
      } else u.misses++
      u.at = time + (legacy ? 1050 : nextCheck(u.s, u.misses))
    }
    time = at
    const u = users[ply % 2],
      turn = u.s.turn
    assert.equal(turn?.ply, ply)
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const move = turn.legal[seed % turn.legal.length]
    u.s = await call(u.key, 'move', { id: turn.id, ply, move, tokens: 0 })
    if (legacy) u.s = await call(u.key, 'state')
    else u.at = time + nextCheck(u.s, 0)
    u.misses = 0
  }
  assert.equal(time - start, 600000)
  assert.equal(lag.length, 59)
  console.log({
    requests,
    reads,
    bytes,
    ...counts,
    meanDetectionMs: Math.round(lag.reduce((a, b) => a + b, 0) / lag.length),
    worstDetectionMs: Math.max(...lag),
  })
  if (!legacy) {
    assert(requests <= 480 && counts.commits <= 90 && counts.snapshots <= 150)
    assert(Math.max(...lag) <= 2000)
  }
} finally {
  Date.now = real
}

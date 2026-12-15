import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { start, advance, exhausted, uci, nudge } from './public/game.js'
import { validCap } from './public/wallet.js'
import { digest } from './server.js'
export function verify({ record: r, sha256 }) {
  assert.equal(r.version, 3)
  assert.equal(r.teams.length, 2)
  const hash = digest(r)
  if (sha256 != null) assert.equal(sha256, hash, 'Digest mismatch')
  assert.ok(validCap(r.points))
  const g = start(r.teams, r.points, r.id)
  for (const [move, boost, tokens, fee, human] of r.moves) {
    assert.ok(!g.result, 'Move after game over')
    const t = g.p.t,
      team = r.teams[t]
    assert.ok(Number.isSafeInteger(tokens) && tokens >= 0 && tokens <= 1e7)
    if (human || team.bot !== 3 || team.provider === 'demo') assert.equal(tokens, 0)
    else assert.ok(tokens > 0)
    assert.equal(typeof human, 'boolean')
    if (human) assert.ok(g.manual[t] && !boost)
    g.manual[t] = human
    if (boost) assert.ok(nudge(g, t))
    const m = g.ms.find((x) => uci(x) === move)
    assert.ok(m, 'Illegal move ' + move)
    g.spent[t] += tokens
    advance(g, m)
    assert.equal(g.history.at(-1).fee, fee)
    exhausted(g)
  }
  const external = !g.result
  if (external) {
    assert.ok(['Agent timeout', 'Resignation', 'Agent error'].includes(r.result[1]))
    assert.ok([0, 1].includes(r.result[0]))
    if (r.result[1] !== 'Resignation') assert.equal(r.result[0], 1 - g.p.t)
  } else assert.deepEqual(g.result, r.result)
  return {
    hash,
    memo: 'cc:v3:' + hash,
    plies: g.history.length,
    playPoints: g.paid,
    reported: g.spent,
    outcome: external
      ? 'External event requires referee trust'
      : 'Consistent with recorded play and reported usage',
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(verify(JSON.parse(readFileSync(process.argv[2], 'utf8'))))

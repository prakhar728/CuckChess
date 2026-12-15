import { start, choose, advance, recordOf } from './public/game.js'
import { verify } from './verify.js'
let seed = 12498
function random() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  return seed / 2 ** 32
}
const totals = {},
  lengths = [],
  pots = [],
  stats = Array.from({ length: 3 }, () => [0, 0, 0])
for (let i = 0; i < 120; i++) {
  const pair = [i % 3, ((i % 3) + 1) % 3]
  if (i % 2) pair.reverse()
  const g = start(
    pair.map((bot) => ({ bot, order: 0 })),
    100,
    'trial-' + i,
  )
  while (!g.result) {
    const t = g.p.t
    advance(g, choose(g.p, g.ms, pair[t], 0, false, random))
  }
  verify({ record: recordOf(g) })
  const [winner, reason] = g.result
  totals[reason] = (totals[reason] || 0) + 1
  lengths.push(g.history.length)
  pots.push((g.paid[0] + g.paid[1]) / 10)
  pair.forEach((b, j) => stats[b][winner === -1 ? 2 : winner === j ? 0 : 1]++)
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length
console.log({ totals, meanPlies: mean(lengths), meanPot: mean(pots), stats })

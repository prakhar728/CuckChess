import { cost, entry } from './wallet.js'
// Squares use a8=0 through h1=63. Side 0 is White.
export const agents = ['Blitz', 'Oracle', 'Glitch', 'Custom']
export const orders = [
  'Trust your instincts',
  'Protect the queen',
  'Attack the king',
  'Trade everything',
]
export const files = 'abcdefgh',
  sq = (i) => files[i % 8] + (8 - (i >> 3))
const idx = (s) => files.indexOf(s[0]) + 8 * (8 - Number(s[1]))
export const val = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 }
const color = (c) => (!c ? -1 : +(c === c.toLowerCase()))
const rays = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, -1],
  [1, -1],
  [-1, 1],
]
const leaps = [
  [1, 2],
  [1, -2],
  [-1, 2],
  [-1, -2],
  [2, 1],
  [2, -1],
  [-2, 1],
  [-2, -1],
]
const step = (i, [x, y]) =>
  (i % 8) + x < 0 || (i % 8) + x > 7 || i + 8 * y + x < 0 || i + 8 * y + x >= 64 ? -1 : i + 8 * y + x
const lines = Array.from({ length: 64 }, (_, i) =>
  rays.map((d) => {
    let a = []
    for (let j = step(i, d); j >= 0; j = step(j, d)) a.push(j)
    return a
  }),
)
const jumps = lines.map((_, i) => leaps.map((d) => step(i, d)).filter((j) => j >= 0))
export function position(f = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') {
  const [rows, t, c, e, h, n] = f.split(' ')
  return {
    b: [...rows.replaceAll('/', '').replace(/\d/g, (x) => ' '.repeat(+x))].map((x) => x.trim()),
    t: +(t === 'b'),
    c: c === '-' ? '' : c,
    e: e === '-' ? -1 : idx(e),
    h: +h,
    n: +n,
  }
}
export function fen(p) {
  let a = []
  for (let r = 0; r < 64; r += 8)
    a.push(
      p.b
        .slice(r, r + 8)
        .map((x) => x || ' ')
        .join('')
        .replace(/ +/g, (s) => s.length),
    )
  return [a.join('/'), p.t ? 'b' : 'w', p.c || '-', p.e < 0 ? '-' : sq(p.e), p.h, p.n].join(' ')
}
function attacked(b, i, t) {
  for (const j of jumps[i]) if (b[j] === (t ? 'N' : 'n')) return true
  for (let d = 0; d < 8; d++)
    for (const j of lines[i][d]) {
      const c = b[j]
      if (!c) continue
      if (color(c) !== t) {
        const k = c.toUpperCase(),
          adj = j === lines[i][d][0]
        if (
          k === 'Q' ||
          k === (d < 4 ? 'R' : 'B') ||
          (adj && (k === 'K' || (k === 'P' && d >= 4 && j > i === !!t)))
        )
          return true
      }
      break
    }
  return false
}
export const check = (p, t = p.t) => attacked(p.b, p.b.indexOf(t ? 'k' : 'K'), t)
const corners = { 0: 'q', 7: 'k', 56: 'Q', 63: 'K' }
export function play(p, m) {
  const { a, z, up } = m,
    b = p.b.slice(),
    v = b[a],
    k = v.toUpperCase()
  let c = p.c.replace(corners[a] || '!', '').replace(corners[z] || '!', '')
  if (k === 'K') {
    c = c.replace(p.t ? /[kq]/g : /[KQ]/g, '')
    if (Math.abs(a - z) === 2) {
      const r = z > a ? a + 3 : a - 4
      b[(a + z) / 2] = b[r]
      b[r] = ''
    }
  }
  if (k === 'P' && z === p.e) b[z + (p.t ? -8 : 8)] = ''
  b[a] = ''
  b[z] = up ? (p.t ? up : up.toUpperCase()) : v
  return {
    b,
    c,
    t: 1 - p.t,
    e: k === 'P' && Math.abs(a - z) === 16 ? (a + z) / 2 : -1,
    h: k === 'P' || p.b[z] ? 0 : p.h + 1,
    n: p.n + p.t,
  }
}
export const uci = (m) => sq(m.a) + sq(m.z) + (m.up || '')
export function legal(p) {
  const { b, t } = p,
    moves = []
  for (let a = 0; a < 64; a++) {
    if (color(b[a]) !== t) continue
    const k = b[a].toUpperCase()
    function add(z, up) {
      if (z < 0 || color(b[z]) === t) return
      if (k === 'P' && (z < 8 || z >= 56) && !up) {
        for (const x of 'qrbn') add(z, x)
        return
      }
      const m = { a, z, up }
      if (!check(play(p, m), t)) moves.push(m)
    }
    if (k === 'P') {
      const s = t ? 8 : -8
      if (!b[a + s]) {
        add(a + s)
        if (a >> 3 === (t ? 1 : 6) && !b[a + 2 * s]) add(a + 2 * s)
      }
      for (const x of [-1, 1]) {
        let z = step(a, [x, s / 8])
        if (z >= 0 && (z === p.e || color(b[z]) === 1 - t)) add(z)
      }
    } else if (k === 'N') {
      for (const j of jumps[a]) add(j)
    } else {
      for (let d = k === 'B' ? 4 : 0; d < (k === 'R' ? 4 : 8); d++)
        for (const z of lines[a][d]) {
          add(z)
          if (b[z] || k === 'K') break
        }
      if (k === 'K' && a === (t ? 4 : 60) && p.c && !check(p)) {
        for (const s of [-1, 1]) {
          const r = a + (s > 0 ? 3 : -4)
          if (
            p.c.includes(corners[r]) &&
            b[r] === (t ? 'r' : 'R') &&
            !b[a + s] &&
            !b[a + 2 * s] &&
            (s > 0 || !b[a + 3 * s]) &&
            !attacked(b, a + s, t)
          )
            add(a + 2 * s)
        }
      }
    }
  }
  return moves
}
export function key(p, moves) {
  const parts = fen(p).split(' ').slice(0, 4)
  if (p.e >= 0 && !moves.some((m) => m.z === p.e && p.b[m.a].toUpperCase() === 'P')) parts[3] = '-'
  return parts.join(' ')
}
export function material(p) {
  return p.b.reduce((sum, c) => sum + (c ? val[c.toUpperCase()] * (color(c) ? -1 : 1) : 0), 0)
}
export function end(p, ms, reps, ply) {
  if (!ms.length) return check(p) ? [1 - p.t, 'Checkmate'] : [-1, 'Stalemate']
  const units = p.b.map((v, i) => [v.toUpperCase(), i]).filter(([k]) => k && k !== 'K')
  if (
    (units.length <= 1 && units.every(([k]) => 'BN'.includes(k))) ||
    (units.every(([k]) => k === 'B') &&
      new Set(units.map(([, i]) => ((i % 8) + (i >> 3)) % 2)).size <= 1)
  )
    return [-1, 'Insufficient material']
  if (reps >= 3) return [-1, 'Threefold repetition']
  if (p.h >= 100) return [-1, 'Fifty-move rule']
}
function gain(p, m) {
  return (
    (val[p.b[m.z]?.toUpperCase()] || 0) +
    (m.up ? val[m.up.toUpperCase()] - 1 : 0) +
    Number(m.z === p.e && p.b[m.a].toUpperCase() === 'P')
  )
}
const center = (i) => 7 - Math.abs((i % 8) - 3.5) - Math.abs((i >> 3) - 3.5)
export function choose(p, ms, agent, order, boost = false, random = Math.random) {
  let best,
    high = -Infinity
  for (const m of ms) {
    const q = play(p, m),
      k = p.b[m.a].toUpperCase(),
      threat = check(q),
      cap = gain(p, m)
    const answers = legal(q)
    if (threat && !answers.length) return m
    let danger = 0
    for (const r of answers) {
      let cost = gain(q, r)
      if (order === 1 && q.b[r.z].toUpperCase() === 'Q') cost += 10
      if (boost && cost > 0) {
        const after = play(q, r)
        if (legal(after).some((s) => s.z === r.z)) cost -= val[after.b[r.z].toUpperCase()] * 0.8
      }
      danger = Math.max(danger, cost)
    }
    let score =
      cap * (order === 3 ? 1.55 : 1) +
      (order === 3 && cap ? 0.65 : 0) -
      danger * (boost ? 1 : agent === 0 ? 0.78 : agent === 1 ? 0.98 : 0.62) +
      (threat ? (agent === 0 ? 0.77 : 0.23) + (order === 2 ? 1.25 : 0) : 0) +
      (center(m.z) - center(m.a)) * (k === 'K' ? -0.07 : 0.075) +
      (k === 'P' ? 0.13 : 0) +
      (k === 'K' && Math.abs(m.z - m.a) === 2 ? 0.65 : 0) -
      (order === 1 && k === 'Q' ? 0.65 : 0) +
      random() * (boost ? 0.08 : agent === 2 ? 1.9 : agent === 0 ? 0.57 : 0.24)
    if (score > high) {
      best = m
      high = score
    }
  }
  return best
}
export function start(teams, points, id) {
  const p = position(),
    ms = legal(p)
  return {
    paid: points ? [entry, entry] : [0, 0],
    manual: teams.map((t) => !!t.manual),
    spent: [0, 0],
    id,
    teams,
    points,
    p,
    ms,
    history: [],
    seen: { [key(p, ms)]: 1 },
    used: [false, false],
    pending: [false, false],
    result: null,
  }
}
export function advance(g, m) {
  const { p, ms } = g,
    q = play(p, m),
    next = legal(q),
    k = key(q, next)
  const reps = (g.seen[k] = (g.seen[k] || 0) + 1)
  const result = end(q, next, reps, g.history.length + 1) || null
  const kind = p.b[m.a].toUpperCase(),
    cap = p.b[m.z].toUpperCase() || (m.z === p.e && kind === 'P' ? 'P' : '')
  const alt = ms.filter((r) => r.z === m.z && r.a !== m.a && p.b[r.a] === p.b[m.a])
  const dis = !alt.length
    ? ''
    : alt.every((r) => r.a % 8 !== m.a % 8)
      ? sq(m.a)[0]
      : alt.every((r) => r.a >> 3 !== m.a >> 3)
        ? sq(m.a)[1]
        : sq(m.a)
  let san =
    kind === 'K' && Math.abs(m.z - m.a) === 2
      ? m.z > m.a
        ? 'O-O'
        : 'O-O-O'
      : (kind === 'P' ? (cap ? sq(m.a)[0] : '') : kind + dis) +
        (cap ? 'x' : '') +
        sq(m.z) +
        (m.up ? '=' + m.up.toUpperCase() : '')
  if (check(q)) san += next.length ? '+' : '#'
  const fee = cost(g.points, g.history.length)
  g.paid[p.t] += fee
  g.history.push({ move: uci(m), san, cap, fee, human: g.manual[p.t], boost: g.pending[p.t] })
  g.pending[p.t] = false
  Object.assign(g, { p: q, ms: next, result })
}
export function auto(g) {
  const t = g.p.t,
    team = g.teams[t]
  advance(g, choose(g.p, g.ms, team.bot, team.order, g.pending[t]))
}
export function nudge(g, side) {
  if (g.result || g.used[side]) return false
  g.used[side] = g.pending[side] = true
  return true
}
export function view(g) {
  const { id, teams, points, p, history, used, pending, result } = g
  return {
    id,
    teams,
    points,
    p,
    history,
    used,
    pending,
    result,
    ranked: !!g.ranked,
    paid: g.paid,
    manual: g.manual,
    spent: g.spent,
  }
}

export function exhausted(g) {
  const t = g.p.t
  if (!g.result && g.teams[t].budget && g.spent[t] >= g.teams[t].budget)
    g.result = [1 - t, 'Out of tokens']
}
// JSONB may reorder keys. Hash a stable encoding so a replay survives storage.
export function stable(_key, value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, value[k]]),
      )
    : value
}
export function recordOf(g) {
  return {
    version: 3,
    id: g.id,
    teams: g.teams,
    points: g.points,
    moves: g.history.map((h) => [h.move, h.boost, h.tokens || 0, h.fee, h.human]),
    result: g.result,
  }
}

export function release(g, i) {
  const winner = g.result[0]
  return g.points - g.paid[i] + (winner === -1 ? g.paid[i] : winner === i ? g.paid[0] + g.paid[1] : 0)
}

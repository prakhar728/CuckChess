import { profiles, sharing } from './players.js'
import http from 'node:http'
import { randomBytes, randomInt, createHash, verify as verifySig, createPublicKey } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import {
  start,
  auto,
  nudge,
  view,
  uci,
  advance,
  fen,
  recordOf,
  stable,
  exhausted,
  release,
} from './public/game.js'

import { authenticate, challenge, publicKey } from './identity.js'
import { cost, validCap } from './public/wallet.js'
const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64')
const token = () => randomBytes(20).toString('hex')
const ensure = (ok, message) => {
  if (!ok) throw Error(message)
}
export const digest = (data) => createHash('sha256').update(JSON.stringify(data, stable)).digest('hex')
export function arena({
  wait = 5500,
  requireWallet = true,
  origin = 'http://127.0.0.1:4173',
  restored,
  pace = 940,
  clock = 90000,
  players = profiles(),
  social = sharing(),
} = {}) {
  const users = new Map(),
    games = new Map(),
    queue = new Set()
  const changed = new Set()
  const notify = (room = 'lobby') => changed.add(room)
  if (restored) {
    const byCode = new Map([...players.rows.values()].map((p) => [p.code, p]))
    for (const [id, data] of restored.sessions) {
      const u = { ...data, player: byCode.get(data.player) ?? data.guest }
      if (u.team?.address) u.wallet = publicKey(Buffer.from(u.team.address, 'base64'))
      users.set(id, u)
    }
    for (const [id, g] of restored.matches)
      games.set(id, { ...g, seats: g.seats.map((id) => users.get(id) ?? null) })
    for (const u of users.values()) {
      u.g = games.get(u.g)
      if (u.queued) queue.add(u)
      delete u.queued
    }
  }
  // Serverless workers also need the short-lived challenge and handoff state.
  // The local runtime deliberately invalidates those on a process restart.
  function snapshot({ transient = false } = {}) {
    const keys = new Map([...users].map(([id, u]) => [u, id]))
    return {
      players: [...players.rows],
      sessions: [...users]
        .filter(([, u]) => transient || u.player.address || u.g || u.code)
        .map(([id, u]) => {
          const { player, g, wallet, login, auth, x, posting, ticket, claim, ...rest } = u
          return [
            id,
            {
              ...rest,
              ...(transient ? { login, ticket, claim } : {}),
              player: player.code,
              guest: player.address ? undefined : player,
              g: g?.id,
              queued: queue.has(u),
            },
          ]
        }),
      matches: [...games].map(([id, g]) => [
        id,
        { ...g, seats: g.seats.map((u) => keys.get(u) ?? null) },
      ]),
    }
  }
  function finish(g) {
    if (g.receipt) return
    g.seats.forEach((u, i) => {
      if (u) u.player.balance += release(g, i)
    })
    notify(g.id)
    players.settle(g)
    players.complete(
      g.seats.filter(Boolean).map((w) => w.player),
      g,
    )
    const record = recordOf(g)
    g.receipt = { record, sha256: digest(record) }
    g.finished = Date.now()
  }
  function step(g, move, tokens = 0) {
    notify(g.id)
    g.spent[g.p.t] += tokens
    if (move) advance(g, move)
    else auto(g)
    g.history.at(-1).tokens = tokens
    exhausted(g)
    if (g.result) finish(g)
    g.at = Date.now()
  }
  function pair(u, v) {
    if (!u.points) players.spend([u, v].filter(Boolean).map((w) => w.player))
    queue.delete(u)
    queue.delete(v)
    const seats = randomInt(2) ? [u, v] : [v, u]
    const teams = seats.map((w) =>
      w ? w.team : { bot: (u.team.bot + 1 + randomInt(2)) % 3, order: randomInt(4), source: 'house' },
    )
    const g = start(teams, u.points, token().slice(0, 16))
    Object.assign(g, { seats, ranked: !!u.ranked, room: !!u.room, at: Date.now() })
    notify()
    games.set(g.id, g)
    seats.forEach((w, i) => {
      if (w) {
        w.g = g
        w.side = i
      }
    })
  }
  function tick() {
    const now = Date.now()
    for (const g of games.values()) {
      if (g.result) {
        if (now - g.finished > 3600000) {
          games.delete(g.id)
          notify()
        }
        continue
      }
      if (g.teams[g.p.t].bot === 3 || g.manual[g.p.t]) {
        if (now - g.at >= clock) {
          g.result = [1 - g.p.t, 'Agent timeout']
          finish(g)
        }
      } else if (now - g.at >= pace) step(g)
    }
    for (const u of [...queue]) {
      if (!queue.has(u)) continue
      if (now - u.last > 10000) {
        queue.delete(u)
        notify()
        u.player.balance += u.points
        continue
      }
      const candidates = [...queue].filter(
        (v) =>
          now - v.last <= 10000 &&
          v !== u &&
          v.player !== u.player &&
          v.points === u.points &&
          v.ranked === u.ranked &&
          v.room === u.room &&
          v.open === u.open &&
          (v.team.provider === 'demo') === (u.team.provider === 'demo'),
      )
      if (candidates.length) pair(u, candidates[randomInt(candidates.length)])
      else if (!u.ranked && !u.room && (!u.open || u.practice) && now - u.at >= wait) pair(u, null)
    }
    for (const [k, u] of users)
      if (now - u.last > 7200000 && !queue.has(u) && (!u.g || u.g.result)) {
        users.delete(k)
        notify()
      }
  }
  function state(u, g = u?.g) {
    const out = {
      deadline: g && !g.result && (g.manual[g.p.t] || g.teams[g.p.t].bot === 3) ? g.at + clock : null,
      profile: social.info(u),
      viewer: !!u?.viewer,
      balance: u?.player.balance,
      queued: queue.has(u),
      side: u?.side,
      game: g ? view(g) : null,
      receipt: g?.receipt,
    }
    if (g && !g.result && u && !u.viewer && (u.team.bot === 3 || g.manual[u.side]) && u.side === g.p.t)
      out.turn = {
        id: g.id,
        ply: g.history.length,
        fen: fen(g.p),
        legal: g.ms.map(uci),
        order: u.team.order,
        reconsider: g.pending[u.side],
        deadline: g.at + clock,
      }
    return out
  }
  function handle(path, key, data = {}, proof, loginOrigin = origin) {
    tick()
    if (path === 'lobby') {
      return {
        ...players.top(),
        live: [...games.values()]
          .filter((g) => !g.result && !g.room)
          .slice(-12)
          .map((g) => ({
            id: g.id,
            ranked: g.ranked,
            ply: g.history.length,
            pot: g.paid[0] + g.paid[1],
          })),
      }
    }
    if (path === 'session') {
      ensure(users.size < 500, 'Session limit reached')
      const id = token()
      let player, scope
      if (data.ticket) {
        const source = [...users.values()].find((w) => w.ticket === data.ticket && w.until > Date.now())
        ensure(source && data.agent === true, 'Copy a new command from the lobby')
        player = source.player
        scope = source.scope
        delete source.ticket
      } else if (requireWallet)
        player = {
          code: token().slice(0, 18),
          balance: 500,
          passes: 5,
          earned: 0,
          bonus: false,
          recent: [],
        }
      else player = players.open(data.profileKey || randomBytes(32).toString('hex'), data.ref)
      const claim = data.agent === true ? token() : undefined
      users.set(digest(id), { player, scope, claim, limited: !!data.ticket, last: Date.now() })
      if (player.address) notify()
      return { token: id, claim, profile: social.info(users.get(digest(id))) }
    }
    if (path === 'claim') {
      const seat = [...users.values()].find(
        (v) => v.claim && v.claim === data.claim && v.g && v.g.seats[v.side] === v,
      )
      ensure(seat, 'This result link expired or was already opened')
      const id = token()
      delete seat.claim
      notify()
      users.set(digest(id), {
        last: Date.now(),
        player: seat.player,
        side: seat.side,
        team: seat.team,
        g: seat.g,
        viewer: true,
      })
      return { token: id }
    }
    if (path === 'watch') {
      ensure(
        typeof data.id === 'string' && /^[a-f0-9]{16}$/.test(data.id),
        'Match unavailable or expired',
      )
      const g = games.get(data.id)
      ensure(g, 'Match unavailable or expired')
      return state(null, g)
    }
    const u = key && users.get(digest(key))
    ensure(u, 'Session expired')
    // Reads only need to renew a session occasionally. The queue and agent
    // handoff have a much shorter presence lease and must always heartbeat.
    if (
      queue.has(u) ||
      u.code ||
      Date.now() - u.last >= 60000 ||
      !['state', 'profile', 'move'].includes(path)
    )
      u.last = Date.now()
    if (path === 'logout') {
      ensure(!queue.has(u) && (!u.g || u.g.result), 'Finish the match before signing out')
      users.delete(digest(key))
      notify()
      return { ok: true }
    }
    if (path === 'wallet-challenge' || path === 'wallet-login') {
      ensure(
        !u.viewer && !u.limited && !u.code && !queue.has(u) && (!u.g || u.g.result),
        'Finish your match first',
      )
      if (path === 'wallet-challenge')
        return challenge(u, data.address, typeof loginOrigin === 'string' ? loginOrigin : origin)
      const player = players.account(authenticate(u, data.signature), data.ref)
      const id = token()
      const previous = [...users].find(
        ([, v]) => v.player === player && v.g && !v.g.result && v.g.seats[v.side] === v && !v.limited,
      )
      const next = previous?.[1] ?? { player, last: Date.now() }
      if (previous) users.delete(previous[0])
      users.delete(digest(key))
      users.set(digest(id), next)
      notify()
      return { token: id, profile: social.info(next) }
    }
    if (path.startsWith('x-'))
      ensure((!requireWallet || u.player.address) && !u.limited, 'Browser session required')
    if (path === 'profile') return social.info(u)
    if (path === 'x-start') return social.startX(u)
    if (path === 'x-code') return social.connect(u, data)
    if (path === 'x-post') return social.post(u, data)
    if (path === 'x-disconnect') {
      delete u.x
      delete u.auth
      return social.info(u)
    }
    ensure(!u.viewer || path === 'state', 'Result access only')
    if (requireWallet && ['join', 'ticket'].includes(path))
      ensure(u.player.address, 'Connect a Solana wallet to play')
    if (path === 'ticket') {
      ensure(!u.limited, 'Browser session required')
      ensure(!data.points || validCap(data.points), 'Check cap')
      u.scope = {
        budget: data.budget,
        points: data.points ?? 0,
        provider: data.provider,
        ranked: !!data.ranked,
        room: data.room,
      }
      u.ticket = token()
      u.until = Date.now() + 300000
      return { ticket: u.ticket }
    }
    if (path === 'rekey') {
      ensure(
        u.g &&
          !u.g.result &&
          u.g.id === data.id &&
          u.g.manual[u.side] &&
          u.points &&
          u.g.seats[u.side] === u,
        'No manual seat',
      )
      ensure(
        typeof data.address === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(data.address),
        'Invalid address',
      )
      u.wallet = publicKey(Buffer.from(data.address, 'base64'))
      u.team.address = data.address
      u.g.teams[u.side].address = data.address
      notify(data.id)
      return state(u)
    }
    if (path === 'standby') {
      ensure(!u.player.address, 'Use a separate agent session')
      ensure(!u.g && !queue.has(u) && !u.code, 'Use a fresh session')
      const { provider, budget, points, address } = data
      ensure(
        ['codex', 'claude'].includes(provider) &&
          Number.isSafeInteger(budget) &&
          budget > 0 &&
          budget <= 1e7,
        'Check provider and budget',
      )
      ensure(Number.isSafeInteger(points) && validCap(points), 'Bad cap')
      if (points) {
        ensure(
          typeof address === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(address),
          'Invalid session wallet',
        )
        u.wallet = createPublicKey({
          key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(address, 'base64').toString('base64url') },
          format: 'jwk',
        })
      }
      ensure(!u.limited, 'Use a pairing session')
      u.code = token().slice(0, 12)
      u.expires = Date.now() + 120000
      u.points = points
      u.team = {
        bot: 3,
        provider,
        budget,
        order: 0,
        source: 'external',
        manual: true,
        ...(points ? { address } : {}),
      }
      return { code: u.code }
    } else if (path === 'attach') {
      ensure(u.g && !u.g.result && u.g.id === data.id && u.g.manual[u.side], 'No active human seat')
      const v = [...users.values()].find(
        (w) => w.code && w.code === data.code && w.expires > Date.now() && Date.now() - w.last < 10000,
      )
      ensure(
        v && v !== u && v.player !== u.player && !v.g && !queue.has(v) && v.points === u.points,
        'Check pairing code and point cap',
      )
      v.code = null
      v.g = u.g
      v.side = u.side
      v.team.order = u.team.order
      v.g.teams[v.side] = v.team
      v.g.manual[v.side] = false
    } else if (path === 'join') {
      ensure(!(u.limited && u.g) && !u.code && !queue.has(u) && (!u.g || u.g.result), 'Already playing')
      const { bot, order, points, provider, budget } = data
      ensure(
        ![...users.values()].some(
          (v) => v !== u && v.player === u.player && (queue.has(v) || (v.g && !v.g.result)),
        ),
        'Already playing in another session',
      )
      ensure(
        points !== 0 || u.player.passes > 0,
        'No free matches left. Invite a friend or use practice points.',
      )
      if (bot === 3)
        ensure(
          ['codex', 'claude', 'demo', 'custom'].includes(provider) &&
            Number.isSafeInteger(budget) &&
            budget > 0 &&
            budget <= 10000000,
          'Check provider and token allowance',
        )
      if (u.limited)
        ensure(
          (!requireWallet || bot === 3) &&
            u.scope.points === points &&
            (!u.scope.budget || u.scope.budget === budget) &&
            (!u.scope.provider || u.scope.provider === provider) &&
            u.scope.ranked === !!data.ranked &&
            u.scope.room === data.room,
          'Outside delegated permission',
        )
      const ranked = data.ranked === true
      ensure(
        !ranked || (u.player.address && provider !== 'demo' && !data.room),
        'Verify your wallet for ranked matchmaking',
      )
      ensure(
        !data.room || (typeof data.room === 'string' && /^[0-9a-f]{24}$/.test(data.room)),
        'Invalid challenge',
      )
      u.ranked = ranked
      u.room = data.room || null
      u.practice = data.practice === true
      u.open = bot === 3 || data.manual === true
      ensure([0, 1, 2, 3].includes(bot) && [0, 1, 2, 3].includes(order), 'Bad agent or order')
      ensure(
        Number.isSafeInteger(points) && points <= u.player.balance && validCap(points),
        'Check points',
      )
      if (points && u.open) {
        ensure(
          typeof data.address === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(data.address),
          'A session wallet is required',
        )
        u.wallet = createPublicKey({
          key: {
            kty: 'OKP',
            crv: 'Ed25519',
            x: Buffer.from(data.address, 'base64').toString('base64url'),
          },
          format: 'jwk',
        })
      }
      Object.assign(u, {
        team: {
          bot,
          order,
          manual: bot !== 3 && u.open,
          ...(u.open && points ? { address: data.address } : {}),
          ...(bot === 3 ? { provider, budget } : {}),
          source: bot === 3 ? 'external' : 'player',
        },

        points,
        at: Date.now(),
        g: null,
        side: null,
      })
      u.player.balance -= points
      queue.add(u)
    } else if (path === 'cancel') {
      if (queue.delete(u)) u.player.balance += u.points
    } else if (path === 'delegate') {
      ensure(u.g && !u.g.result && u.g.id === data.id && u.team.manual, 'No human seat')
      u.g.manual[u.side] = false
    } else if (path === 'nudge') {
      ensure(
        u.g &&
          u.g.teams[u.side].bot !== 3 &&
          !u.g.manual[u.side] &&
          data.id === u.g.id &&
          nudge(u.g, u.side),
        'No nudge available',
      )
    } else if (path === 'resign') {
      ensure(u.g && data.id === u.g.id, 'Bad match')
      if (!u.g.result) {
        u.g.result = [1 - u.side, 'Resignation']
        finish(u.g)
      }
    } else if (path === 'move') {
      const turn = state(u).turn
      ensure(turn && turn.id === data.id && turn.ply === data.ply, 'Stale or out of turn')
      const m = u.g.ms.find((x) => uci(x) === data.move)
      ensure(m, 'Illegal move')
      ensure(
        Number.isSafeInteger(data.tokens) &&
          data.tokens >= 0 &&
          data.tokens <= 10000000 &&
          (u.team.bot !== 3 || u.team.provider === 'demo' ? data.tokens === 0 : data.tokens > 0),
        'Invalid usage',
      )
      if (cost(u.points, turn.ply)) {
        const q = {
          domain: 'cuckchess:play:v1',
          asset: 'PTS',
          id: turn.id,
          ply: turn.ply,
          move: data.move,
          tokens: data.tokens,
          cap: u.points,
          amount: cost(u.points, turn.ply),
          to: 'pot:' + turn.id,
          from: u.team.address,
        }
        const challenge = encode(q)
        if (!proof) return { challenge }
        ensure(
          verifySig(null, Buffer.from(challenge, 'base64'), u.wallet, Buffer.from(proof, 'base64')),
          'Invalid play signature',
        )
        step(u.g, m, data.tokens)
        return { ...state(u), payment: encode({ ...q, proof }) }
      }
      step(u.g, m, data.tokens)
    } else ensure(path === 'state', 'Unknown action')
    if (path !== 'state') notify(u.g?.id)
    return state(u)
  }
  return { handle, tick, snapshot, changed, hasGame: (id) => games.has(id) }
}
export function handler(handle, port, origin = '') {
  return async (req, res) => {
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(obj))
    }
    try {
      ensure(
        ['localhost:' + port(), '127.0.0.1:' + port()].includes(req.headers.host) ||
          (origin && req.headers.host === new URL(origin).host),
        'Local access only',
      )
      if (req.headers.origin)
        ensure(
          (['localhost:' + port(), '127.0.0.1:' + port()].includes(req.headers.host) &&
            req.headers.origin === 'http://' + req.headers.host) ||
            (origin && req.headers.origin === origin && new URL(origin).host === req.headers.host),
          'Wrong origin',
        )
      const path = req.url.slice(1).split('?')[0] || 'index.html'
      if (path.startsWith('api/')) {
        ensure(req.method === 'POST' && req.headers['content-type'] === 'application/json', 'Send JSON')
        const parts = []
        let length = 0
        for await (const chunk of req) {
          parts.push(Buffer.from(chunk))
          length += chunk.length
          ensure(length <= 4096, 'Request too large')
        }
        const body = Buffer.concat(parts).toString()
        const result = await handle(
          path.slice(4),
          req.headers.authorization?.slice(7),
          JSON.parse(body || '{}'),
          req.headers['payment-signature'],
          req,
        )
        if (result.challenge) {
          res.setHeader('PAYMENT-REQUIRED', result.challenge)
          return send(402, { error: 'Play points required' })
        }
        if (result.payment) res.setHeader('PAYMENT-RESPONSE', result.payment)
        return send(200, result)
      }
      if (path === 'healthz') return send(200, { ok: true })
      const type = {
        'devnet.json': 'application/json',
        'usdc-proof.json': 'application/json',
        'sync.js': 'text/javascript',
        'skill.md': 'text/markdown; charset=utf-8',
        'index.html': 'text/html',
        'app.js': 'text/javascript',
        'game.js': 'text/javascript',
        'art.js': 'text/javascript',
        'wallet.js': 'text/javascript',
        'social.js': 'text/javascript',
        'style.css': 'text/css',
        'type.woff2': 'font/woff2',
        'mono.woff2': 'font/woff2',
      }
      if (path === 'preview-version' && !origin && req.socket.remoteAddress === '127.0.0.1') {
        const times = await Promise.all(
          Object.keys(type).map(
            async (name) => (await stat(new URL('./public/' + name, import.meta.url))).mtimeMs,
          ),
        )
        return send(200, { version: digest(times) })
      }
      if (!Object.hasOwn(type, path)) return send(404, { error: 'Missing' })
      const bytes = await readFile(new URL('./public/' + path, import.meta.url))
      res.writeHead(200, {
        'Content-Type': type[path],
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
      })
      res.end(bytes)
    } catch (e) {
      send(e.status || 400, { error: e.message })
    }
  }
}

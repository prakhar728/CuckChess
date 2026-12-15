import { randomBytes, createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { shareText } from './public/social.js'

export function profiles(file, initial = []) {
  const rows = new Map(file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : initial)
  function save() {
    if (!file) return
    writeFileSync(file + '.new', JSON.stringify([...rows]), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  function open(secret, invite) {
    if (!/^[a-f0-9]{64}$/.test(secret)) throw Error('Invalid guest ID')
    const id = createHash('sha256').update(secret).digest('hex')
    if (rows.has(id)) return rows.get(id)
    const inviter =
      typeof invite === 'string' ? [...rows.values()].find((p) => p.code === invite) : null
    const p = {
      code: randomBytes(9).toString('hex'),
      balance: 500,
      rating: 1200,
      ranked: 0,
      wins: 0,
      moves: 0,
      delegated: 0,
      recent: [],
      passes: 5,
      earned: 0,
      completed: 0,
      inviter: inviter?.code || null,
      bonus: false,
    }
    rows.set(id, p)
    save()
    return p
  }
  function spend(players) {
    if (players.some((p) => p.passes <= 0)) throw Error('No free matches left')
    for (const p of players) p.passes--
    save()
  }
  function complete(players, g) {
    if (
      !g.history.length ||
      ['Resignation', 'Agent timeout', 'Agent error', 'Out of tokens'].includes(g.result[1])
    )
      return
    for (const p of players) {
      if (p.completed++ !== 0 || !p.inviter || p.bonus) continue
      const friend = [...rows.values()].find((x) => x.code === p.inviter)
      if (!friend || friend === p) continue
      friend.earned++
      friend.passes++
      p.passes++
      p.bonus = true
    }
    save()
  }
  function account(address, ref) {
    const id = 'wallet:' + address
    if (!rows.has(id)) {
      const secret = randomBytes(32).toString('hex')
      const p = open(secret, ref)
      rows.delete(createHash('sha256').update(secret).digest('hex'))
      p.address = address
      rows.set(id, p)
      save()
    }
    return rows.get(id)
  }
  function settle(g) {
    const [a, b] = g.seats
    const delta = g.ranked
      ? Math.round(
          24 *
            ((g.result[0] === -1 ? 0.5 : Number(g.result[0] === 0)) -
              1 / (1 + 10 ** ((b.player.rating - a.player.rating) / 400))),
        )
      : 0
    g.seats.forEach((u, i) => {
      if (!u) return
      const p = u.player
      p.recent.unshift({
        id: g.id,
        reason: g.result[1],
        result: g.result[0] === -1 ? 'Draw' : g.result[0] === i ? 'Win' : 'Loss',
        ranked: g.ranked,
      })
      p.recent.length = Math.min(10, p.recent.length)
      if (!g.ranked) return
      p.ranked++
      p.rating += i ? -delta : delta
      p.wins += Number(g.result[0] === i)
      for (const h of g.history.filter((_, j) => j % 2 === i)) {
        p.moves++
        if (!h.human) p.delegated++
      }
    })
    save()
  }
  function top() {
    const all = [...rows.values()]
      .filter((p) => p.ranked)
      .map((p) => ({
        name: 'Player ' + p.code.slice(-6),
        rating: p.rating,
        wins: p.wins,
        played: p.ranked,
        index: p.moves ? Math.round((100 * p.delegated) / p.moves) : 0,
      }))
    return {
      leaders: all.sort((a, b) => b.rating - a.rating).slice(0, 10),
      cucks: all.sort((a, b) => b.index - a.index || b.played - a.played).slice(0, 10),
    }
  }
  return { open, spend, complete, save, account, settle, top, rows }
}

const nonce = () => randomBytes(32).toString('base64url')
export function sharing({ client = '', secret = '', origin = '', request = fetch } = {}) {
  const publicHost = origin.startsWith('https://') ? new URL(origin).origin : ''
  const redirect = origin ? new URL('/', origin).href : ''
  const configured = Boolean(client && redirect)
  function info(u) {
    if (!u) return
    const p = u.player
    if (u.x?.until < Date.now()) delete u.x
    return {
      address: p.address,
      balance: p.balance,
      rating: p.rating,
      recent: p.recent,
      passes: p.passes,
      earned: p.earned,
      bonus: p.bonus,
      pending: !!p.inviter && !p.bonus,
      code: p.code,
      publicHost,
      xReady: configured,
      xConnected: !!u.x,
      account: u.x?.account,
      posted: u.g?.id === u.posted?.id ? u.posted?.url : null,
    }
  }
  function startX(u) {
    if (!configured) throw Error('X connection unavailable')
    const verifier = nonce(),
      state = nonce()
    u.auth = { verifier, state, until: Date.now() + 600000 }
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: client,
      redirect_uri: redirect,
      scope: 'tweet.read tweet.write users.read',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    return { url: 'https://x.com/i/oauth2/authorize?' + params }
  }
  async function connect(u, { code, state }) {
    const auth = u.auth
    if (!auth || !code || auth.state !== state || auth.until < Date.now())
      throw Error('Invalid or expired X connection')
    delete u.auth
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
    if (secret) headers.Authorization = 'Basic ' + Buffer.from(client + ':' + secret).toString('base64')
    const resp = await request('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      body: new URLSearchParams({
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirect,
        code_verifier: auth.verifier,
        client_id: client,
      }),
    })
    if (!resp.ok) throw Error('X connection failed. Use the draft instead.')
    const data = await resp.json()
    if (!data.access_token) throw Error('X access unavailable')
    const me = await request('https://api.x.com/2/users/me', {
      headers: { Authorization: 'Bearer ' + data.access_token },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    const account = me.ok && (await me.json()).data?.username
    if (!account) throw Error('Unable to verify X account')
    u.x = { access: data.access_token, account, until: Date.now() + 1000 * (data.expires_in || 7200) }
    return info(u)
  }
  async function post(u, { id, text }) {
    const g = u.g,
      p = info(u)
    if (!p.xConnected || !g?.result || id !== g.id || (!u.viewer && g.seats[u.side] !== u))
      throw Error('Connect X and finish a match first')
    if (u.posted?.id === id) return p
    if (u.posting || u.uncertain === id) throw Error('Check X before trying again')
    const expected = shareText(g, u.side, p.publicHost ? p.publicHost + '/?ref=' + p.code : '')
    if (text !== expected) throw Error('The post preview has changed')
    u.posting = true
    try {
      u.uncertain = id
      const response = await request('https://api.x.com/2/tweets', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + u.x.access, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: expected }),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) {
        if (response.status < 500) delete u.uncertain
        if (response.status === 401) delete u.x
        throw Error('X did not confirm the post. Check X before retrying.')
      }
      const postId = (await response.json()).data?.id
      if (!/^\d+$/.test(postId)) throw Error('Check X for the result')
      u.posted = { id, url: 'https://x.com/i/status/' + postId }
      delete u.uncertain
      return info(u)
    } finally {
      u.posting = false
    }
  }
  return { info, startX, connect, post }
}

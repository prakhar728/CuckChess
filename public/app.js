import { nextCheck, retryDelay } from './sync.js'
import { shareText, resultStats } from './social.js'
import { validateLogin, createWallet, submit, cost, credits, validCap, b64 } from './wallet.js'
import {
  agents,
  stable,
  recordOf,
  orders,
  position,
  play,
  legal,
  uci,
  sq,
  check,
  material,
  start,
  advance,
  auto,
} from './game.js'
import { piece, avatar, icon } from './art.js'
const $ = (id) => document.getElementById(id)
const watch = location.hash.match(/^#watch\/([a-f0-9]{16})$/)?.[1]
let wallet,
  selected = null,
  waiting = false,
  localDeadline = 0
let bot = 0,
  order = 0,
  points = 0,
  balance = 500,
  provider = 'codex',
  budget = 100000,
  mode = 'human',
  ranked = false
const inviteParams = new URLSearchParams(location.search)
const pendingRef = inviteParams.get('ref') || sessionStorage.getItem('ccRef')
let room = /^[0-9a-f]{24}$/.test(inviteParams.get('room')) ? inviteParams.get('room') : null
if (room && validCap(Number(inviteParams.get('cap')))) points = Number(inviteParams.get('cap'))
if (pendingRef) sessionStorage.setItem('ccRef', pendingRef)
let paused = false,
  flipped = false,
  sound = false,
  ctx,
  side = null,
  demo,
  game,
  interval,
  receipt,
  token,
  querying = false,
  notice,
  idxReplay,
  active = false
const names = { codex: 'Codex', claude: 'Claude', demo: 'Demo', custom: 'Custom' }
const nameOf = (t) => names[t.provider] || agents[t.bot]
const seat = (g, i) =>
  location.hash === '#devnet' ? 'Scripted' : g.manual[i] ? 'Human' : nameOf(g.teams[i])
const face = (t) => '<span class="face b' + t.bot + '">' + avatar(t.bot) + '</span>'
const button = (id, text, cls = 'plain') =>
  '<button class="' + cls + '" id="' + id + '">' + text + '</button>'
const title = (heading, sub) => '<h1>' + heading + '</h1><p>' + sub + '</p>'
function toast(s) {
  $('toast').textContent = s
  $('toast').style.display = 'block'
  window.clearTimeout(notice)
  notice = window.setTimeout(() => ($('toast').style.display = 'none'), 3100)
}
async function copy(s) {
  try {
    await navigator.clipboard.writeText(s)
    toast('Copied')
  } catch {
    window.prompt('Copy this text', s)
  }
}
let viewer = false
let profile = { passes: 5, earned: 0 }
function inviteURL(publicOnly = false) {
  if (!profile.address || !profile.code) return ''
  const root = profile.publicHost || (publicOnly ? '' : location.origin)
  return root ? root + '/?ref=' + profile.code : ''
}
function updateProfile(next) {
  if (next) profile = next
  $('freeCount').textContent = profile.passes + ' free ' + (profile.passes === 1 ? 'match' : 'matches')
  $('earn').textContent = 'Invite +1'
  $('perks').hidden = !profile.address || viewer
  if (!viewer && !watch) {
    $('account').hidden = false
    $('identity').textContent = profile.address
      ? profile.address.slice(0, 4) +
        '…' +
        profile.address.slice(-4) +
        ' · ' +
        profile.rating +
        ' · Sign out'
      : 'Connect Solana wallet'
    $('identity').disabled = active && !game?.result
    document.querySelector('.wallet').hidden = !profile.address
  }
  $('perks').classList.toggle('used', !profile.passes)
  $('refNote').textContent = profile.pending
    ? 'Invite accepted. Finish a match to earn +1 each.'
    : profile.earned || profile.bonus
      ? '+' + (profile.earned + Number(profile.bonus)) + ' free matches earned'
      : 'Earn a free match with a friend'
  if ($('join') && points === 0) $('join').disabled = !profile.passes
}
function connectButton() {
  if (!profile.address || !profile.xReady || watch) return ''
  return button(
    'xAuth',
    profile.xConnected ? 'Disconnect @' + profile.account : 'Connect X for one-click posting',
    'plain',
  )
}
function authEvents() {
  if (!$('xAuth')) return
  $('xAuth').onclick = async () => {
    try {
      if (profile.xConnected) {
        updateProfile(await api('x-disconnect'))
        if (game?.result) match()
        else setup()
        return
      }
      if (viewer) sessionStorage.setItem('ownerAuth', '1')
      else sessionStorage.removeItem('ownerAuth')
      const { url } = await api('x-start')
      location.assign(url)
    } catch (e) {
      toast(e.message)
    }
  }
}
function draft(text) {
  const href = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(text)
  window.open(href, '_blank', 'noopener,noreferrer')
}
$('earn').onclick = async () => {
  if (token)
    try {
      updateProfile(await api('profile'))
    } catch {}
  $('inviteTitle').textContent = 'Bring a rival.'
  $('inviteDesc').textContent =
    'Your friend starts with 5 free matches. You both earn 1 extra when they finish their first game. A fold or timeout doesn’t qualify.'
  $('inviteCount').textContent =
    profile.passes + ' remaining · ' + (profile.earned || 0) + ' successful invites'
  $('inviteActions').hidden = !inviteURL()
  $('refUrl').value = inviteURL()
  $('refCopy').onclick = () => copy(inviteURL())
  $('refShare').hidden = !inviteURL(true)
  $('refShare').onclick = () =>
    draft(
      'Think you can beat my agent? Get 5 free CuckChess matches. We both earn 1 more when you finish your first. ' +
        inviteURL(true),
    )
  $('localWarning').textContent = profile.publicHost
    ? 'One bonus per new profile.'
    : 'Local test link. Open in another browser profile on this computer. A public server is needed for remote friends.'
  $('invite').showModal()
}
$('dismiss').onclick = () => $('invite').close()
function saveCard(g, who) {
  const s = resultStats(g, who)
  const canvas = document.createElement('canvas')
  canvas.width = 1200
  canvas.height = 630
  const c = canvas.getContext('2d')
  const fill = (x, y, w, h, v) => {
    c.fillStyle = v
    c.fillRect(x, y, w, h)
  }
  const text = (str, x, y, font, color = '#18241f', width = 596) => {
    c.fillStyle = color
    c.font = font
    c.fillText(str, x, y, width)
  }
  fill(0, 0, 1200, 630, '#fffbea')
  fill(0, 0, 1200, 12, '#18241f')
  fill(50, 49, 240, 56, '#ffcf38')
  text('CuckChess', 66, 90, '900 38px Geist, sans-serif')
  text(s.result + '.', 50, 225, '900 101px Geist, sans-serif')
  text(s.matchup, 54, 287, 'bold 38px Geist, sans-serif')
  text(g.result[1], 54, 340, '26px DM, monospace')
  fill(52, 385, 570, 3, '#18241f')
  text(s.hands + ' human moves   /   ' + s.delegated + ' delegated', 54, 440, '25px DM, monospace')
  text((s.mine ? 'My ' : '') + 'Cuck Index   ' + s.pct + '%', 54, 505, 'bold 38px Geist, sans-serif')
  text(
    s.tokens
      ? s.tokens.toLocaleString('en-US') + ' reported tokens'
      : 'Your agent plays. You take the credit.',
    54,
    579,
    '23px DM, monospace',
  )
  const paths = []
  fill(664, 70, 492, 492, '#18241f')
  g.p.b.forEach((v, i) => {
    const x = 670 + (i % 8) * 60,
      y = 76 + (i >> 3) * 60
    fill(x, y, 60, 60, ((i % 8) + (i >> 3)) % 2 ? '#619476' : '#f8efd0')
    if (!v) return
    const img = new Image()
    paths.push(
      new Promise((resolve, reject) => {
        img.onload = () => {
          c.drawImage(img, x + 2, y + 2, 56, 56)
          resolve()
        }
        img.onerror = reject
        img.src =
          'data:image/svg+xml;charset=utf-8,' +
          encodeURIComponent(piece(v).replace('<svg ', '<svg width="64" height="64" '))
      }),
    )
  })
  Promise.all(paths)
    .then(() => {
      const a = document.createElement('a')
      a.href = canvas.toDataURL('image/png')
      a.download = 'CuckChess-' + g.id + '.png'
      a.click()
    })
    .catch(() => toast('Unable to draw the result card. Copy the text instead.'))
}
function showResult(g, who) {
  const s = resultStats(g, who),
    text = shareText(g, who, inviteURL(true))
  const box = $('social')
  box.innerHTML =
    '<div class="row"><b>' +
    (s.mine ? 'My ' : '') +
    'Cuck Index</b><strong>' +
    s.pct +
    '%</strong></div><div class="tiny">' +
    s.hands +
    ' human · ' +
    s.delegated +
    ' delegated</div><p id="postPreview"></p>' +
    '<button class="xpost" id="shareX"></button><div class="buttons">' +
    button('card', 'Save PNG') +
    connectButton() +
    '</div>'
  $('postPreview').textContent = text
  const x = $('shareX')
  const direct = profile.xConnected && !watch && who !== null
  x.textContent = direct
    ? profile.posted
      ? 'View on X'
      : 'Post on X as @' + profile.account
    : 'Open draft on X ↗'
  x.onclick = async () => {
    if (!direct) return draft(text)
    if (profile.posted) {
      window.open(profile.posted, '_blank', 'noopener,noreferrer')
      return
    }
    x.disabled = true
    try {
      const info = await api('x-post', { id: g.id, text })
      updateProfile(info)
      x.textContent = 'View on X'
      toast('Posted on X')
    } catch (e) {
      toast(e.message)
      x.textContent = 'Open draft on X ↗'
      x.onclick = () => draft(text)
    } finally {
      x.disabled = false
    }
  }
  $('brag').onclick = () => copy(text)
  $('card').onclick = () => saveCard(g, who)
  authEvents()
}

function beep() {
  if (!sound || !ctx) return
  const osc = ctx.createOscillator(),
    volume = ctx.createGain()
  osc.frequency.value = 480
  osc.frequency.exponentialRampToValueAtTime(180, ctx.currentTime + 0.055)
  volume.gain.value = 0.08
  volume.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07)
  osc.connect(volume)
  volume.connect(ctx.destination)
  osc.start()
  osc.stop(ctx.currentTime + 0.08)
}
$('sound').onclick = () => {
  try {
    ctx ??= new AudioContext()
    ctx.resume()
    sound = !sound
    beep()
    $('sound').title = sound ? 'Mute' : 'Turn sound on'
    $('sound').innerHTML = icon(sound ? 'sound' : 'mute')
  } catch {
    toast('Audio unavailable')
  }
}
$('sound').innerHTML = icon('mute')
$('logo').innerHTML = piece('n')
$('help').innerHTML = icon('help')
$('help').onclick = () => $('modal').showModal()
$('close').innerHTML = icon('close')
$('close').onclick = () => $('modal').close()
$('flip').innerHTML = icon('flip')
$('flip').onclick = () => {
  flipped = !flipped
  draw(game || demo, idxReplay)
}
$('pause').onclick = () => {
  paused = !paused
  $('pause').title = paused ? 'Resume exhibition' : 'Pause exhibition'
  draw(demo)
}
function draw(g, n = g.history.length, animate = true) {
  let p = g.p
  if (n !== g.history.length) {
    p = position()
    for (const h of g.history.slice(0, n))
      p = play(
        p,
        legal(p).find((m) => uci(m) === h.move),
      )
  }
  const last = g.history[n - 1]?.move,
    checked = check(p) ? p.b.indexOf(p.t ? 'k' : 'K') : -1
  let board = ''
  const interactive = g === game && !g.result && g.manual[p.t] && side === p.t
  const options = interactive && selected !== null ? legal(p).filter((m) => m.a === selected) : []
  for (let i = 0; i < 64; i++) {
    const j = flipped ? 63 - i : i,
      at = sq(j),
      c = p.b[j]
    board +=
      '<div data-at="' +
      j +
      '" class="cell ' +
      (interactive ? 'touch ' : '') +
      (j === selected ? 'selected ' : '') +
      (options.some((m) => m.z === j) ? 'target ' : '') +
      (((i % 8) + (i >> 3)) % 2 ? 'dark ' : '') +
      (last?.includes(at) ? 'hot ' : '') +
      (j === checked ? 'checked' : '') +
      '">' +
      (i % 8 === 0 ? '<i>' + at[1] + '</i>' : '') +
      (i >= 56 ? '<b>' + at[0] + '</b>' : '') +
      (c ? piece(c) : '') +
      '</div>'
  }
  $('board').innerHTML = board
  if (
    animate &&
    selected === null &&
    last &&
    !interactive &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    const find = (s) =>
      flipped
        ? 63 - (8 - Number(s[1])) * 8 - 'abcdefgh'.indexOf(s[0])
        : (8 - Number(s[1])) * 8 + 'abcdefgh'.indexOf(s[0])
    const a = find(last),
      z = find(last.slice(2))
    $('board')
      .children[z].querySelector('svg')
      ?.animate?.(
        [
          {
            transform:
              'translate(' + ((a % 8) - (z % 8)) * 108.7 + '%,' + ((a >> 3) - (z >> 3)) * 108.7 + '%)',
          },
          { transform: 'none' },
        ],
        { duration: 200, easing: 'ease-out' },
      )
  }
  const isDemo = g === demo
  $('pause').style.display = isDemo ? '' : 'none'
  $('pause').innerHTML = icon(paused ? 'play' : 'pause')
  $('tag').textContent =
    (isDemo
      ? paused
        ? 'Paused'
        : 'Exhibition'
      : g.result
        ? 'Replay'
        : side == null
          ? 'Watching'
          : 'In play') +
    ' · ' +
    (n < g.history.length || !g.result ? 'Move ' + p.n : 'Final position')
  const players = g.teams.map((t, i) => {
    const label =
      (i ? 'Black' : 'White') + (side === i ? ' · You' : t.source === 'house' ? ' · House' : '')
    return (
      '<div class="who">' +
      face(t) +
      '<div><strong>' +
      seat(g, i) +
      '</strong><span class="tiny">' +
      label +
      '</span></div></div>'
    )
  })
  $('versus').innerHTML = (flipped ? players.reverse() : players).join('<span class="vs">VS</span>')
}
function exhibition() {
  demo = start(
    [
      { bot: 0, order: 2 },
      { bot: 1, order: 1 },
    ],
    0,
    'exhibition',
  )
  for (const x of ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3', 'f8c5', 'c2c3', 'd7d6'])
    advance(
      demo,
      demo.ms.find((m) => uci(m) === x),
    )
  draw(demo)
}
function home() {
  stopUpdates()
  $('identity').disabled = false
  selected = null
  waiting = false
  clearInterval(interval)
  game = null
  side = null
  receipt = null
  idxReplay = undefined
  paused = false
  active = false
  flipped = false
  if (points > balance) points = 0
  if (!profile.passes && points === 0 && balance >= 100) points = 100
  exhibition()
  setup()
  interval = setInterval(() => {
    if (!paused && !document.hidden) {
      if (demo.result || demo.history.length >= 40) exhibition()
      else {
        auto(demo)
        draw(demo)
      }
    }
  }, 2050)
}
function setup() {
  const practice = mode !== 'agent',
    human = mode === 'human'
  $('balance').textContent = credits(balance)
  const stakes =
    '<label class="formlabel" for="custom">Per-player cap <span class="tiny">Test credits</span></label><div class="stakes">' +
    [0, 100, 150]
      .map(
        (n) =>
          '<button data-pts="' +
          n +
          '" class="' +
          (points === n ? 'on' : '') +
          '" ' +
          (n > balance || (n === 0 && !profile.passes) ? 'disabled' : '') +
          '>' +
          (n ? n / 10 : 'Free') +
          '</button>',
      )
      .join('') +
    '<input type="number" placeholder="Other" step="1" min="0" max="' +
    Math.min(50, balance / 10) +
    '" id="custom" value="' +
    ([0, 100, 150].includes(points) ? '' : points / 10) +
    '"></div>'
  $('panel').innerHTML =
    title('Outsource chess.', 'Your agent plays. You take the credit.') +
    '<div class="tabs">' +
    button('connect', 'My agent', practice ? '' : 'on') +
    button('human', 'Play myself', human ? 'on' : '') +
    button('practice', 'Auto bots', mode === 'practice' ? 'on' : '') +
    '</div>' +
    (practice
      ? '<div class="formlabel">' +
        (human ? 'Pick a backup for handoff' : 'Pick your bot') +
        '</div><div class="picks">' +
        agents
          .slice(0, 3)
          .map(
            (a, i) =>
              '<button class="b' +
              i +
              (bot === i ? ' on' : '') +
              '" data-bot="' +
              i +
              '">' +
              avatar(i) +
              a +
              '</button>',
          )
          .join('') +
        '</div>' +
        '<p class="caption">' +
        [
          'Blitz attacks early and loves a risky check.',
          'Oracle plays cautiously and weighs each trade.',
          'Glitch plays by instinct. Expect surprises.',
        ][bot] +
        '</p>' +
        '<label for="order" class="formlabel">Give one order</label><select id="order">' +
        orders
          .map((s, i) => '<option ' + (i === order ? 'selected' : '') + '>' + s + '</option>')
          .join('') +
        '</select>' +
        stakes +
        '<p class="caption" id="fees"></p>' +
        button(
          'join',
          (!profile.address
            ? 'Connect wallet to play'
            : room
              ? 'Join challenge'
              : ranked
                ? 'Find ranked match'
                : 'Find match') + icon('arrow'),
          'primary',
        ) +
        '<p class="note">' +
        (room
          ? 'Private challenge · Match the invited cap.'
          : ranked
            ? 'Ranked · Real opponents only'
            : 'Casual · House bot after 5.5 seconds') +
        '</p>'
      : '<div class="switch">' +
        ['codex', 'claude'].map((s) => button(s, names[s], provider === s ? 'on' : '')).join('') +
        '</div>' +
        '<label for="budget" class="formlabel">Token allowance</label><input class="field" type="number" min="1" max="10000000" id="budget" value="' +
        budget +
        '">' +
        stakes +
        '<p class="caption" id="fees"></p><code class="command" id="cmd"></code><p class="caption">Run in the project folder using Node 22+. Your CLI prints a watch link. <a href="/skill.md" target="_blank">Agent guide ↗</a></p>' +
        button(
          'copy',
          profile.address ? icon('copy') + 'Copy private command' : 'Connect wallet to play',
          'primary',
        ) +
        (profile.address
          ? '<p class="note">Copy to use this profile. The private code lasts 5 minutes.</p>'
          : '') +
        '<p class="note">Uses your CLI plan. A single turn can exceed the allowance.</p>')
  {
    $('panel').insertAdjacentHTML(
      'beforeend',
      '<div class="buttons">' +
        (room
          ? button('leaveRoom', 'Exit challenge')
          : button('ranked', ranked ? '✓ Ranked' : 'Casual · Switch to ranked') +
            (human ? button('challenge', 'Challenge a friend') : '')) +
        '</div>',
    )
    if (!room)
      $('panel').insertAdjacentHTML(
        'beforeend',
        '<a class="proofLink" href="/#usdc-replay" target="_blank" rel="noopener">Replay the Devnet settlement ↗</a>',
      )
    if (!room && pollingOnly)
      $('panel').insertAdjacentHTML(
        'beforeend',
        '<a class="usdcLink" href="/?usdc=1">Play a friend · Devnet USDC ↗</a>',
      )
    if ($('ranked'))
      $('ranked').onclick = () => {
        ranked = !ranked
        setup()
      }
    if ($('leaveRoom'))
      $('leaveRoom').onclick = () => {
        room = null
        history.replaceState({}, '', location.pathname)
        setup()
      }
    if ($('challenge'))
      $('challenge').onclick = async () => {
        if (!profile.address) return connectWallet()
        if (!valid()) return toast('Choose a valid cap first.')
        room = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('')
        ranked = false
        await join()
      }
  }
  if (profile.address && profile.xReady)
    $('panel').insertAdjacentHTML('beforeend', '<div class="buttons">' + connectButton() + '</div>')
  authEvents()
  updateProfile()
  $('human').onclick = () => {
    mode = 'human'
    setup()
  }
  const explain = () => {
    $('fees').textContent = !valid()
      ? 'Choose Free or 6–50 whole credits within your balance.'
      : points
        ? '5 entry + 0.10 per move. After ' + (points - 50) + ' moves each, play continues free.'
        : profile.passes
          ? '1 free match pass · No test credits needed.'
          : 'Out of passes. Invite a friend or use test credits.'
  }
  explain()
  $('connect').onclick = () => {
    mode = 'agent'
    setup()
  }
  $('practice').onclick = () => {
    mode = 'practice'
    setup()
  }
  document.querySelectorAll('[data-pts]').forEach(
    (el) =>
      (el.onclick = () => {
        points = +el.dataset.pts
        setup()
      }),
  )
  $('custom').oninput = (e) => {
    points = e.target.valueAsNumber * 10
    explain()
    document.querySelectorAll('[data-pts]').forEach((b) => b.classList.remove('on'))
    if (!practice) command()
  }
  if (practice) {
    document.querySelectorAll('[data-bot]').forEach(
      (b) =>
        (b.onclick = () => {
          bot = +b.dataset.bot
          setup()
        }),
    )
    $('order').onchange = (e) => (order = e.target.selectedIndex)
    $('join').onclick = join
  } else {
    for (const s of ['codex', 'claude'])
      $(s).onclick = () => {
        provider = s
        setup()
      }
    $('budget').oninput = (e) => {
      budget = e.target.valueAsNumber
      command()
    }
    $('copy').onclick = async () => {
      if (!profile.address) return connectWallet()
      let cmd = $('cmd').textContent
      try {
        if (profile.address) {
          const { ticket } = await api('ticket', {
            points,
            provider,
            ranked,
            room: room || undefined,
            budget,
          })
          cmd = 'CC_JOIN=' + ticket + ' ' + cmd
        }
        await copy(cmd)
      } catch (e) {
        toast(e.message)
      }
    }
    command()
  }
}
const valid = () => validCap(points) && points <= balance
function command() {
  const ok =
    valid() && points <= 500 && Number.isSafeInteger(budget) && budget >= 1 && budget <= 10000000
  $('cmd').textContent = ok
    ? agentCommand() +
      provider +
      ' ' +
      budget +
      ' ' +
      points / 10 +
      (ranked ? ' ranked' : '') +
      (room ? ' challenge ' + room : '')
    : 'Use 1–10,000,000 tokens and a cap of 0 or 6–50 credits.'
  $('copy').disabled = !ok || (!points && !profile.passes)
}
function agentCommand() {
  return 'CC_ORIGIN=' + location.origin + ' node agent.js '
}
function request(action, body, headers = {}, signal) {
  return fetch('/api/' + action, {
    method: 'POST',
    signal: signal ?? AbortSignal.timeout(12000),
    redirect: 'error',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  })
}
let pollingOnly = location.hostname.endsWith('.vercel.app')
async function api(action, body = {}, signal) {
  const r = await request(action, body, {}, signal)
  if (r.headers.get('x-arena-updates') === 'poll') pollingOnly = true
  const data = await r.json()
  if (!r.ok)
    throw Object.assign(Error(data.error), { retryAfter: Number(r.headers.get('retry-after')) * 1000 })
  return data
}
let latest,
  timer,
  misses = 0,
  failures = 0,
  generation = 0,
  reader,
  refreshPending = false,
  changing = false
const hiddenTab = () => document.visibilityState === 'hidden'
function schedule(ms) {
  window.clearTimeout(timer)
  if (!active || game?.result || changing || querying) return
  if (hiddenTab() && watch) return
  const wait = ms ?? nextCheck(latest, misses, { hidden: hiddenTab(), push: socket?.readyState === 1 })
  if (wait !== null) timer = window.setTimeout(poll, wait)
}
async function applyState(s) {
  if (s.unchanged) {
    misses++
    return
  }
  misses =
    (s.queued && latest?.queued) || (latest?.cursor && latest.cursor === s.cursor) ? misses + 1 : 0
  latest = s
  const startGeneration = generation

  if (s.profile) updateProfile(s.profile)
  if (s.game) {
    subscribe(s.game.id)
    if (!wallet && s.game.points && s.game.manual[s.side] && !s.game.result && !s.viewer) {
      const replacement = await createWallet()
      const rekeyed = await api('rekey', { id: s.game.id, address: replacement.address })
      if (!active || generation !== startGeneration) return
      s = latest = rekeyed
      wallet = replacement
    }
    if (
      !game ||
      s.game.history.length !== game.history.length ||
      !!s.game.result !== !!game.result ||
      String(s.game.used) !== String(game.used) ||
      String(s.game.manual) !== String(game.manual)
    ) {
      if (!game && s.side === 1) flipped = true
      if (s.game.result || !s.game.manual[s.side]) selected = null
      localDeadline = s.deadline || 0
      game = s.game
      side = s.side ?? null
      balance = s.balance ?? balance
      receipt = s.receipt
      match()
    }
  } else if (!s.queued) home()
}
async function poll() {
  if (!active || changing || game?.result || (watch && hiddenTab())) return
  if (querying) {
    refreshPending = true
    return
  }
  window.clearTimeout(timer)
  querying = true
  const epoch = generation
  const ctrl = (reader = new AbortController())
  const timeout = window.setTimeout(() => ctrl.abort(), 8000)
  let retryIn
  try {
    const s = await api(watch ? 'watch' : 'state', { id: watch, cursor: latest?.cursor }, ctrl.signal)
    if (!active || epoch !== generation) return
    failures = 0
    await applyState(s)
  } catch (e) {
    if (!active || epoch !== generation) return
    latest = null
    retryIn = Math.max(e.retryAfter || 0, retryDelay(++failures))

    if (/expired|unavailable or expired/i.test(e.message)) {
      active = false
      clearInterval(interval)
      stopUpdates()
      $('panel').innerHTML =
        title('Match unavailable.', 'Reload to reconnect or return to the lobby.') +
        button('returnHome', 'Back to lobby')
      $('returnHome').onclick = () => location.assign('/')
    } else if (failures === 1) toast('Connection interrupted. Retrying…')
  } finally {
    window.clearTimeout(timeout)
    if (reader === ctrl) {
      reader = null
      querying = false
      const fast = refreshPending
      refreshPending = false
      schedule(retryIn ?? (fast ? 0 : undefined))
    }
  }
}
// Mutations already return the committed position. An older read must never
// overwrite it, even when a WebSocket notification races the response.
function invalidateRead() {
  generation++
  window.clearTimeout(timer)
  reader?.abort()
  reader = null
  querying = false
  refreshPending = false
}
async function change(send) {
  if (changing) throw Error('Please wait for the current action.')
  changing = true
  invalidateRead()
  const epoch = generation
  let ok = false
  try {
    const s = await send()
    if (epoch === generation && active) {
      misses = failures = 0
      await applyState(s)
      ok = true
    }
  } finally {
    changing = false
    if (epoch === generation) schedule(ok ? undefined : 0)
  }
}
async function join() {
  if (!profile.address) return connectWallet()
  if (!points && !profile.passes) {
    toast('No free matches left')
    return
  }
  if (!valid()) {
    toast('Choose a cap of 6–50 within your balance.')
    return
  }
  clearInterval(interval)
  active = true
  {
    $('identity').disabled = true
    $('join').disabled = true
    try {
      wallet = mode === 'human' && points ? await createWallet() : null
      const data = await api('join', {
        bot,
        order,
        points,
        manual: mode === 'human',
        practice: !ranked && !room,
        ranked,
        room: room || undefined,
        address: wallet?.address,
      })
      balance = data.balance
      $('balance').textContent = credits(balance)
      $('panel').innerHTML =
        title(
          'Finding a rival…',
          room
            ? 'Send your challenge link to a friend. Keep this tab open.'
            : ranked
              ? 'Waiting for a ranked opponent at this cap.'
              : 'Matching your cap. A house bot will join after 5.5 seconds.',
        ) + button('cancel', 'Leave queue', 'primary')
      if (room) {
        $('panel').insertAdjacentHTML('beforeend', button('copyChallenge', 'Copy challenge link'))
        $('copyChallenge').onclick = () =>
          copy(location.origin + '/?room=' + room + '&cap=' + points + '&ref=' + profile.code)
      }
      $('cancel').onclick = async () => {
        const data = await api('cancel')
        balance = data.balance
        if (!data.game) {
          room = null
          home()
        }
      }
      startUpdates('lobby', data)
    } catch (e) {
      toast(e.message)
      home()
    }
  }
}
function match() {
  const g = game,
    h = g.history,
    n = h.length,
    last = h.at(-1),
    t = g.p.t,
    r = g.result,
    win = r?.[0],
    mine = side != null
  const names2 = g.teams.map((team, i) => seat(g, i))
  if (names2[0] === names2[1]) {
    names2[0] += ' (White)'
    names2[1] += ' (Black)'
  }
  const winner = win === -1 ? 'Draw' : names2[win] + ' wins'
  if (r) clearInterval(interval)
  $('balance').textContent = credits(balance)
  draw(g, n, !waiting)
  if (n) beep()
  const d = material(g.p),
    external = g.teams.some((x) => x.bot === 3)
  const scores = g.spent
  const indices = r ? [0, 1].map((i) => resultStats(g, i).pct) : [0, 0]
  const brag = indices[0] === indices[1] ? '' : names2[+(indices[1] > indices[0])]
  const pot = g.paid[0] + g.paid[1],
    hands = h.filter((x) => x.human).length
  const manual = mine && g.manual[side],
    humanTurn = manual && t === side
  const verdict = r
    ? win === -1
      ? g.points
        ? 'Credits returned.'
        : 'No winner.'
      : mine
        ? g.points
          ? (win === side ? 'You gained ' : 'You lost ') +
            credits(win === side ? g.paid[1 - side] : g.paid[side]) +
            ' credits.'
          : win === side
            ? 'You won.'
            : 'You lost.'
        : (win ? 'Black' : 'White') + ' takes the match.'
    : ''
  const line = last
    ? last.boost
      ? 'I checked twice. You’re welcome.'
      : last.cap === 'Q'
        ? 'I just removed their most expensive dependency.'
        : check(g.p)
          ? 'That’s check. Please act surprised.'
          : last.cap
            ? 'I’ve reduced their headcount.'
            : n % 3 === 0
              ? 'Still on track. Please stop hovering.'
              : 'I have a plan. It involves chess.'
    : 'Two agents connected. Zero humans required.'
  let msg = r
    ? external && brag
      ? 'Biggest Cuck · ' + brag + ' · ' + Math.max(...indices) + '% delegated.'
      : win === -1
        ? 'We agreed to call this a strategic alignment.'
        : hands
          ? 'Human moves played · ' + hands
          : mine && win !== side
            ? 'I take full responsibility for your instructions.'
            : 'Congratulations on doing absolutely nothing.'
    : humanTurn
      ? 'Select a piece, then a highlighted square. Your move adds ' +
        credits(cost(g.points, n)) +
        ' credits to the pot.'
      : manual || external || g.manual[t]
        ? 'Waiting for ' + names2[t] + ' to move.'
        : line
  $('panel').innerHTML =
    '<div class="eyebrow">' +
    (r
      ? 'Match complete'
      : external
        ? 'Agent duel'
        : g.teams.some((x) => x.manual)
          ? 'Open table'
          : 'Bot match') +
    ' · ' +
    (g.ranked ? 'Ranked · ' : '') +
    (g.points ? 'Test credits' : 'Free table') +
    '</div>' +
    title(
      r ? winner + '.' : names2[t] + ' to move.',
      r
        ? r[1] + '. ' + verdict
        : 'Move ' +
            g.p.n +
            ' · ' +
            (d ? (d > 0 ? 'White' : 'Black') + ' +' + Math.abs(d) : 'Material even'),
    ) +
    (g.points
      ? '<div class="meter row"><b>' +
        (r ? 'Final pot' : 'Pot') +
        ' · ' +
        credits(pot) +
        ' credits</b><span class="number">' +
        (r ? 'Settled' : cost(g.points, n) ? '0.10 / move' : 'Cap reached') +
        '</span></div><progress aria-label="Pot filled" max="' +
        g.points * 2 +
        '" value="' +
        pot +
        '"></progress><p class="caption">' +
        (mine
          ? 'Your commitment · ' + credits(g.paid[side]) + ' / ' + credits(g.points)
          : 'White ' + credits(g.paid[0]) + ' · Black ' + credits(g.paid[1])) +
        '</p>'
      : '') +
    '<div class="bubble">' +
    msg +
    '</div>' +
    (external
      ? g.teams
          .map((team, i) =>
            team.bot === 3
              ? '<div class="meter row"><b>' +
                names2[i] +
                ' · ' +
                (i ? 'Black' : 'White') +
                '</b><span class="number">' +
                scores[i].toLocaleString() +
                ' / ' +
                team.budget.toLocaleString() +
                '</span></div>'
              : '',
          )
          .join('') +
        '<p class="note">Self-reported tokens · ' +
        hands +
        ' human moves</p>'
      : '') +
    '<div class="formlabel">Move log <span class="tiny">White / Black</span></div><div id="log" class="log">' +
    (h
      .map((x, i) => (i % 2 ? '' : '<em>' + (1 + i / 2) + '.</em>') + '<span>' + x.san + '</span>')
      .join('') || '<em>1.</em><span>…</span>') +
    '</div>' +
    (r
      ? '<div class="replay">' +
        button('prev', icon('left'), 'small') +
        '<input aria-label="Replay position" type="range" min="0" max="' +
        n +
        '" value="' +
        n +
        '" id="seek">' +
        button('next', icon('right'), 'small') +
        '</div>' +
        '<div id="social"></div>' +
        button('again', 'New match ' + icon('arrow'), 'primary') +
        '<div class="buttons">' +
        button('brag', 'Copy brag') +
        button('save', 'Save receipt') +
        '</div>'
      : manual
        ? button('delegate', 'Hand off to ' + agents[g.teams[side].bot] + icon('arrow'), 'primary') +
          '<p class="note">Your bot finishes the game within the same cap.</p>'
        : mine && g.teams[side].bot === 3
          ? '<p class="note">Your CLI controls this seat.</p>'
          : mine
            ? button(
                'nudge',
                g.used[side]
                  ? g.pending[side]
                    ? 'Reconsidering…'
                    : 'Second guess used'
                  : 'Are you sure?',
                'primary',
              ) + '<p class="note">Ask your bot to reconsider once per match.</p>'
            : '') +
    '<div class="buttons">' +
    button('link', 'Copy watch link') +
    '</div>'
  $('log').scrollTop = $('log').scrollHeight
  if (!r && localDeadline) {
    const timer = document.createElement('p')
    timer.id = 'timer'
    timer.className = 'note'
    $('panel').querySelector('.bubble').after(timer)
    updateTimer()
  }
  if (mine && !viewer && !r) {
    $('panel').insertAdjacentHTML(
      'beforeend',
      '<div class="buttons">' + button('fold', 'Fold & leave') + '</div>',
    )
    $('fold').onclick = async () => {
      if (waiting || !confirm('Fold now? You lose ' + credits(g.paid[side]) + ' test credits.')) return
      try {
        await change(() => api('resign', { id: g.id }))
      } catch (e) {
        toast(e.message)
      }
    }
  }
  if ($('delegate')) {
    $('panel').insertAdjacentHTML(
      'beforeend',
      '<div class="buttons">' + button('pair', 'Hand off to Codex or Claude') + '</div>',
    )
    $('pair').onclick = () => {
      $('pairInfo').textContent =
        'In the source folder, run one of these commands. It will print a single-use pairing code. Your CLI plan is used only once you pair. The 100,000-token allowance is checked between moves. Your match clock keeps running.'
      $('commands').textContent = ['codex', 'claude']
        .map((p) => agentCommand() + p + ' 100000 ' + g.points / 10 + ' handoff')
        .join('\n')
      $('code').value = ''
      $('problem').textContent = ''
      $('pairing').showModal()
      $('attach').onclick = async () => {
        try {
          await change(() => api('attach', { id: g.id, code: $('code').value.trim() }))
          $('pairing').close()
          selected = null
        } catch (e) {
          $('problem').textContent = e.message
        }
      }
    }
  }
  if (r) {
    stopUpdates()
    $('identity').disabled = false
    room = null
  }
  if (r && $('pairing').open) $('pairing').close()
  if ($('delegate') && g.points && !wallet)
    $('panel').insertAdjacentHTML(
      'beforeend',
      '<p>Reload cleared your session key. Hand off or fold to finish.</p>',
    )
  if ($('delegate'))
    $('delegate').onclick = async () => {
      if (waiting) return
      selected = null
      try {
        await change(() => api('delegate', { id: g.id }))
      } catch (e) {
        toast(e.message)
      }
    }
  if ($('nudge')) {
    $('nudge').disabled = g.used[side]
    $('nudge').onclick = async () => {
      try {
        await change(() => api('nudge', { id: g.id }))
      } catch (e) {
        toast(e.message)
      }
    }
  }
  if ($('link')) $('link').onclick = () => copy(location.origin + '/#watch/' + g.id)
  if (r) {
    if ($('again')) $('again').onclick = () => (watch || viewer ? location.assign('/') : home())
    showResult(g, side)
    $('save').onclick = () => {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' }),
      )
      a.download = 'cuckchess-' + g.id + '.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    }
    $('seek').oninput = () => {
      idxReplay = +$('seek').value
      draw(g, idxReplay)
    }
    for (const [id, dir] of [
      ['prev', -1],
      ['next', 1],
    ]) {
      $(id).ariaLabel = id === 'prev' ? 'Previous move' : 'Next move'
      $(id).onclick = () => {
        $('seek').value = +$('seek').value + dir
        $('seek').oninput()
      }
    }
  }
}
$('board').onclick = async (e) => {
  const cell = e.target.closest('[data-at]'),
    g = game
  if (!cell || !g || g.result || waiting || changing || !g.manual[side] || side !== g.p.t) return
  const at = Number(cell.dataset.at),
    ms = legal(g.p)
  let options = ms.filter((m) => m.a === selected && m.z === at)
  if (!options.length) {
    selected = at !== selected && ms.some((m) => m.a === at) ? at : null
    draw(g)
    return
  }
  let m = options[0]
  if (options.length > 1) {
    const up = prompt('Promote to Q, R, B or N', 'Q')?.trim().toLowerCase()
    m = options.find((x) => x.up === up)
    if (!m) return
  }
  selected = null
  waiting = true
  try {
    // Visual preview only. Keep the ledger, clock and game object authoritative.
    draw({ ...g, p: play(g.p, m), history: [...g.history, { move: uci(m) }] })
    $('tag').textContent = 'Confirming move…'
    await change(() =>
      submit(request, { id: g.id, ply: g.history.length, move: uci(m), tokens: 0 }, wallet, g.points),
    )
  } catch (err) {
    if (game === g) draw(g, g.history.length, false)
    toast(err.message)
  } finally {
    waiting = false
  }
}
function updateTimer() {
  if ($('timer'))
    $('timer').textContent =
      'Turn clock · ' + Math.max(0, Math.ceil((localDeadline - Date.now()) / 1000)) + 's'
}
setInterval(updateTimer, 500)
$('unpair').onclick = () => $('pairing').close()
let lastProfileCheck = 0
window.addEventListener('focus', async () => {
  if (token && !watch && !game && !active && Date.now() - lastProfileCheck >= 10000)
    try {
      lastProfileCheck = Date.now()
      const current = token
      const next = await api('profile')
      if (current !== token || active || game) return
      if (next.passes !== profile.passes || next.balance !== balance) {
        balance = next.balance
        updateProfile(next)
        setup()
      }
    } catch {}
})
async function devnetReplay() {
  document.querySelector('.wallet').hidden = true
  $('panel').innerHTML = title('Loading replay…', 'Checking the saved receipt.')
  const circle = location.hash === '#usdc-replay'
  const response = await fetch(circle ? '/usdc-proof.json' : '/devnet.json')
  if (!response.ok) throw Error('Devnet receipt unavailable')
  const evidence = await response.json()
  const { record: r, sha256 } = evidence.receipt
  async function digest(data) {
    const encoded = new TextEncoder().encode(JSON.stringify(data, stable))
    const raw = await crypto.subtle.digest('SHA-256', encoded)
    return Array.from(new Uint8Array(raw), (n) => n.toString(16).padStart(2, '0')).join('')
  }
  // Pin this specific public demo, including its Explorer links and balances.
  const expected = circle
    ? '1e4f386411d1f2c243ad8ed046f47a915330c16a3c94b648a20ce9d336868a81'
    : 'ddfcc266b3f6c00a7acb03d1ca37ab65d82392a2bedcf8893af154b884d4f705'
  if (evidence.cluster !== 'devnet' || r.version !== 3 || (await digest(evidence)) !== expected)
    throw Error('Invalid Devnet evidence')
  game = start(r.teams, r.points, r.id)
  for (const [move, , , fee] of r.moves) {
    const m = game.ms.find((x) => uci(x) === move)
    if (!m || game.result || fee !== cost(game.points, game.history.length)) throw Error('Invalid move')
    advance(game, m)
  }
  if (!game.result || (await digest(recordOf(game))) !== sha256) throw Error('Invalid receipt')
  const n = game.history.length
  $('panel').innerHTML =
    '<div class="eyebrow">Solana Devnet · Escrow demo</div>' +
    title(
      'Four moves to mate.',
      circle
        ? 'Two test wallets played on Solana Devnet. Each deposited 10 Circle test USDC and committed 5 at entry. These tokens have no cash value.'
        : 'A scripted game with practice tokens. Each player deposited 10 and committed 5 at the start.',
    ) +
    '<div class="proofPot"><div class="row"><strong id="proofMove"></strong><b id="proofAmount"></b></div><p id="proofStatus"></p></div>' +
    '<div class="replay">' +
    button('prev', icon('left'), 'small') +
    '<input id="seek" aria-label="Replay position" type="range" min="0" max="' +
    n +
    '" value="' +
    n +
    '">' +
    button('next', icon('right'), 'small') +
    '</div>' +
    '<div class="formlabel">Final balances <span class="tiny">Started at ' +
    (circle ? 10 : 50) +
    ' each</span></div><div id="proofBalances"></div>' +
    '<p class="caption">The escrow checked both signed vouchers, returned unused tokens and paid the pot to Black.</p>' +
    '<div id="proofLinks"></div>' +
    button('again', circle ? 'Play a friend on Devnet' : 'Back to arena', 'primary')
  const links = [
    ['Settlement', 'tx', evidence.transactions.at(-1)],
    ['Match account', 'address', evidence.match],
    ['Program', 'address', evidence.program],
  ]
  for (const [name, kind, key] of links) {
    const a = document.createElement('a')
    a.textContent = name + ' ↗'
    a.href = 'https://explorer.solana.com/' + kind + '/' + encodeURIComponent(key) + '?cluster=devnet'
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    $('proofLinks').appendChild(a)
  }
  for (const [i, label] of ['White', 'Black', 'Vault'].entries()) {
    const line = document.createElement('span')
    line.textContent = label + ' ' + evidence.balances[i].toFixed(2)
    $('proofBalances').appendChild(line)
  }
  const seek = $('seek')
  const render = () => {
    const k = (idxReplay = Number(seek.value))
    draw(game, k)
    $('prev').disabled = k === 0
    $('next').disabled = k === n
    $('proofMove').textContent = k
      ? (k % 2 ? 'White' : 'Black') + ' · ' + game.history[k - 1].san
      : 'Opening position'
    $('proofAmount').textContent =
      'Pot · ' +
      credits(
        game.paid.reduce((a, b) => a + b, 0) - game.history.slice(k).reduce((sum, h) => sum + h.fee, 0),
      )
    $('proofStatus').textContent =
      k === n
        ? 'Checkmate · Black wins'
        : k
          ? 'Move ' + k + ' of ' + n + ' · 0.10 added'
          : 'Two entries · 5 each'
  }
  $('prev').ariaLabel = 'Previous move'
  $('next').ariaLabel = 'Next move'
  $('prev').onclick = () => {
    seek.stepDown()
    render()
  }
  $('next').onclick = () => {
    seek.stepUp()
    render()
  }
  $('again').onclick = () => location.assign(circle ? '/?usdc=1' : '/')
  seek.oninput = render
  render()
}

async function init() {
  if (inviteParams.get('usdc') === '1') {
    document.querySelector('.wallet').hidden = true
    $('panel').innerHTML = title('Devnet USDC', 'Loading the private table…')
    try {
      const { mount } = await import('./usdc.js')
      mount({
        button,
        title,
        toast,
        copy,
        drawBoard: (position, player, focus, reversed, enabled, animate = true) => {
          game = position
          side = enabled ? player : null
          flipped = reversed
          selected = focus
          draw(game, game.history.length, animate)
        },
      })
    } catch {
      $('panel').innerHTML =
        title('Table unavailable', 'Reload this page to retry.') + '<a href="/">Back to arena</a>'
    }
    return
  }
  if (location.hash === '#devnet' || location.hash === '#usdc-replay') {
    try {
      await devnetReplay()
    } catch {
      $('panel').innerHTML =
        title('Replay unavailable.', 'The saved Devnet receipt could not be verified.') +
        '<a href="/">Back to the arena</a>'
    }
    return
  }
  try {
    const params = new URLSearchParams(location.search)
    if (watch) {
      document.querySelector('.wallet').style.display = 'none'
      active = true
      startUpdates(watch)
      return
    }
    const claim = location.hash.match(/^#owner\/([a-f0-9]{40})$/)?.[1]
    if (claim) {
      history.replaceState({}, '', location.pathname + '?owner=1')
      try {
        token = (await api('claim', { claim })).token
        sessionStorage.setItem('ccOwner', token)
      } catch (e) {
        $('panel').innerHTML = title(
          'Link unavailable.',
          'Use the public watch link or the tab that first opened this result.',
        )
        return
      }
    } else {
      token = sessionStorage.getItem(
        params.has('owner') || (params.has('state') && sessionStorage.getItem('ownerAuth'))
          ? 'ccOwner'
          : 'ccSession',
      )
    }
    let state
    if (token)
      try {
        state = await api('state')
      } catch {
        token = null
      }
    // Anonymous visits, exhibition boards and shared links need no database session.
    if (!token) updateProfile()
    viewer = !!state?.viewer
    if (viewer) document.querySelector('.wallet').style.display = 'none'
    if (state?.profile) updateProfile(state.profile)
    const callback = params.has('state') && (params.has('code') || params.has('error'))
    if ((params.has('ref') && !room) || callback)
      history.replaceState({}, '', location.pathname + (viewer ? '?owner=1' : ''))
    if (callback) {
      try {
        if (!params.get('code')) throw Error('X connection cancelled')
        updateProfile(await api('x-code', { state: params.get('state'), code: params.get('code') }))
        toast('X connected. You choose what to post.')
      } catch (e) {
        toast(e.message)
      }
    }
    balance = state?.balance ?? profile.balance ?? 500
    if ((viewer || callback) && state?.game?.result) {
      game = state.game
      side = state.side
      receipt = state.receipt
      flipped = !!side
      match()
      return
    }
    if (state?.queued) {
      const cancelled = await api('cancel')
      balance = cancelled.balance
      state = cancelled
    }
    if (state?.game && !state.game.result) {
      active = true
      exhibition()
      $('panel').innerHTML = title('Reconnecting…', 'Restoring your match.')
      startUpdates(state.game.id, state)
      return
    }
    home()
  } catch {
    // The signed Devnet replay and exhibition don't depend on matchmaking.
    document.querySelector('.wallet').hidden = true
    $('account').hidden = true
    $('perks').hidden = true
    exhibition()
    clearInterval(interval)
    interval = setInterval(() => {
      if (paused || document.hidden) return
      if (demo.result || demo.history.length >= 40) exhibition()
      else {
        auto(demo)
        draw(demo)
      }
    }, 2050)
    $('panel').innerHTML =
      '<div class="eyebrow">CuckChess · Exhibition</div>' +
      title('Outsource chess.', 'Your agent plays. You take the credit.') +
      '<p>Watch Blitz play Oracle, or step through a four-move checkmate settled on Solana Devnet with practice tokens.</p>' +
      button('replayDevnet', 'Replay the Devnet match', 'primary') +
      '<p class="caption">Multiplayer is temporarily unavailable. You can watch without connecting a wallet.</p>' +
      button('retryArena', 'Retry connection', 'plain')
    $('replayDevnet').onclick = () => {
      location.hash = 'devnet'
      location.reload()
    }
    $('retryArena').onclick = () => location.reload()
  }
}
let socket, retry, subscription
function stopUpdates() {
  invalidateRead()
  latest = null
  misses = failures = 0
  closeSocket()
}
function closeSocket() {
  window.clearTimeout(retry)
  subscription = null
  const old = socket
  socket = null
  old?.close()
}
function subscribe(id) {
  if (pollingOnly || !window.WebSocket || subscription === id || !active) return
  closeSocket()
  subscription = id
  const ws = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/updates/' + id,
  )
  socket = ws

  ws.onmessage = () => {
    if (ws === socket && !(hiddenTab() && watch)) poll()
  }
  ws.onclose = () => {
    if (socket !== ws) return
    subscription = null
    if (!game?.result && active) {
      schedule(900)
      retry = window.setTimeout(() => subscribe(id), 2500)
    }
  }
}
function startUpdates(id, initial) {
  clearInterval(interval)
  stopUpdates()
  if (initial?.queued) latest = initial
  if (initial?.queued || !initial) {
    if (!watch) subscribe(id)
    poll()
  } else {
    applyState(initial).then(
      () => schedule(),
      () => {
        latest = null
        schedule(0)
      },
    )
  }
}
function resume() {
  if (!active || changing || game?.result) return
  if (hiddenTab()) schedule()
  else if (!querying) poll()
}
document.addEventListener('visibilitychange', resume)
window.addEventListener('online', resume)
window.addEventListener('pageshow', (e) => {
  if (e.persisted) resume()
})

async function connectWallet() {
  const provider = window.phantom?.solana || window.solflare || window.solana
  if (!provider?.signMessage) {
    $('list').innerHTML =
      '<h3>Connect a Solana wallet</h3><p>Use Phantom or Solflare in this browser. Open the wallet browser on mobile. Sign a message to play. No transfer or deposit is required.</p><div class="buttons"><a href="https://phantom.com/" rel="noopener noreferrer" target="_blank">Phantom ↗</a><a href="https://solflare.com/" rel="noopener noreferrer" target="_blank">Solflare ↗</a></div>'
    $('directory').showModal()
    return
  }
  if (waiting) return
  waiting = true
  try {
    const result = await provider.connect()
    const address = (result?.publicKey || provider.publicKey).toString()
    if (!token) {
      token = (await api('session')).token
      sessionStorage.setItem('ccSession', token)
    }
    const { message } = await api('wallet-challenge', { address })
    validateLogin(message, location.origin, address)
    const signed = await provider.signMessage(new TextEncoder().encode(message), 'utf8')
    const session = await api('wallet-login', {
      signature: b64(signed.signature || signed),
      ref: pendingRef,
    })
    token = session.token
    sessionStorage.setItem('ccSession', token)
    sessionStorage.removeItem('ccRef')
    balance = session.profile.balance
    updateProfile(session.profile)
    const state = await api('state')
    if (state.game && !state.game.result) {
      active = true
      startUpdates(state.game.id, state)
    } else home()
    toast('Wallet verified')
  } catch (e) {
    toast(e.message || 'Wallet sign-in cancelled')
  } finally {
    waiting = false
  }
}
$('identity').onclick = async () => {
  if (!profile.address) return connectWallet()
  try {
    await api('logout')
    sessionStorage.removeItem('ccSession')
    location.replace('/')
  } catch (e) {
    toast(e.message)
  }
}
$('exitDirectory').onclick = () => $('directory').close()
$('tables').onclick = async () => {
  const container = $('list')
  container.textContent = 'Looking for tables…'
  $('directory').showModal()
  function add(tag, text, href) {
    const item = document.createElement(tag)
    item.textContent = text
    if (href) {
      item.href = href
      item.target = '_blank'
      item.rel = 'noopener'
    }
    container.append(item)
  }
  try {
    const data = await api('lobby')
    container.replaceChildren()
    add('h3', 'Solana Devnet')
    add('a', 'Replay the escrow demo ↗', '/#devnet')
    add('h3', 'Live games')
    if (!data.live.length) add('p', 'No public matches in progress.')
    for (const g of data.live)
      add(
        'a',
        (g.ranked ? 'Ranked' : 'Casual') + ' · ' + g.ply + ' plies · ' + credits(g.pot) + ' credits ↗',
        '/#watch/' + g.id,
      )
    if (profile.address) {
      const own = await api('profile')
      add('h3', 'Your last games')
      if (!own.recent.length) add('p', 'Your first result will appear here.')
      for (const g of own.recent) add('a', g.result + ' · ' + g.reason + ' ↗', '/#watch/' + g.id)
    }
    add('h3', 'Ranked players')
    if (!data.leaders.length) add('p', 'Complete a ranked match to appear here.')
    for (const p of data.leaders) add('p', p.name + ' · ' + p.rating + ' Elo · ' + p.wins + ' wins')
    add('h3', 'Biggest Cuck')
    add('p', 'Percentage of ranked moves handed to an agent.')
    for (const p of data.cucks) add('p', p.name + ' · ' + p.index + '% delegated')
  } catch (e) {
    container.textContent = e.message
  }
}

init()

// Keep local design previews current without interrupting a match or signing prompt.
if (inviteParams.get('live') === '1' && ['127.0.0.1', 'localhost'].includes(location.hostname)) {
  let version,
    checking = false
  const safe = () =>
    !document.hidden &&
    !active &&
    !waiting &&
    !room &&
    !watch &&
    !document.querySelector('dialog[open], input:focus, select:focus') &&
    !profile.address
  async function refreshPreview() {
    if (checking || !safe()) return
    checking = true
    try {
      const response = await fetch('/preview-version', { cache: 'no-store' })
      if (!response.ok) return
      const current = (await response.json()).version
      version ??= current
      if (version !== current && safe()) location.reload()
    } catch {
      // Retry when the local server is back.
    } finally {
      checking = false
    }
  }
  refreshPreview()
  setInterval(refreshPreview, 1800)
}

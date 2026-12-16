import { validateLogin } from '../public/wallet.js'
import { retryDelay, waitDelay } from '../public/sync.js'
import { Connection } from '@solana/web3.js'
import { Buffer } from 'buffer'
import { PROGRAM, RPC, GENESIS, publicTerms, receiptFor } from './wire.js'
import { newSession, replay, transaction, broadcast, playMove } from './client.js'
import { start, auto, uci, play } from '../public/game.js'
const $ = (id) => document.getElementById(id)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const short = (s) => s.slice(0, 4) + '…' + s.slice(-4)
const explorer = (value, kind = 'address') =>
  'https://explorer.solana.com/' + kind + '/' + encodeURIComponent(value) + '?cluster=devnet'
const link = (url, label) =>
  '<a target="_blank" rel="noopener noreferrer" href="' + url + '">' + label + ' ↗</a>'
const facts = (rows) =>
  '<div class="usdcFacts">' +
  rows
    .map(
      ([name, val]) => '<div class="row"><span>' + name + '</span><strong>' + val + '</strong></div>',
    )
    .join('') +
  '</div>'
const blank = () =>
  start(
    [
      { manual: true, bot: 0, order: 0 },
      { manual: true, bot: 1, order: 0 },
    ],
    100,
    'intro',
  )

// Only non-exportable move keys go into IndexedDB. Wallet keys never reach the app.
async function keys(id, value) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('cc-devnet-v1', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('seats')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('seats', value ? 'readwrite' : 'readonly')
      const store = tx.objectStore('seats')
      const r = value ? store.put(value, id) : store.get(id)
      tx.oncomplete = () => resolve(r.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
export function mount({ button, toast, copy, drawBoard }) {
  const conn = new Connection(RPC, 'confirmed')
  let room = location.hash.slice(1),
    wallet,
    owner,
    token,
    table,
    session,
    balance,
    side = -1,
    busy = false,
    focus = null,
    flipped = false,
    bot = false,
    notice = '',
    lastExpired = false,
    polling = false
  if (room && !/^[a-f0-9]{32}$/.test(room)) room = ''
  const raw = (action, data = {}, headers = {}) =>
    fetch('/api/' + action, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + (token || ''),
        ...headers,
      },
      body: JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
  const send = (data, headers) => raw('usdc', data, headers)
  const json = async (response) => {
    const obj = await response.json()
    if (!response.ok)
      throw Object.assign(Error(obj.error || 'Request failed'), {
        status: response.status,
        retryAfter: Number(response.headers.get('retry-after')) * 1000,
      })
    return obj
  }
  const request = async (action, extra = {}) => json(await send({ room, action, ...extra }))
  const confirmWallet = () => {
    if (wallet?.publicKey?.toString() !== owner)
      throw Error('Wallet changed. Reload the table to reconnect.')
  }
  async function login() {
    wallet = window.phantom?.solana || window.solflare || window.solana
    if (!wallet?.signMessage || !wallet?.signTransaction)
      throw Error('Open in Phantom or Solflare with Devnet enabled.')
    const connected = await wallet.connect()
    owner = (connected?.publicKey || wallet.publicKey).toString()
    token = (await json(await raw('session'))).token
    const { message } = await json(await raw('wallet-challenge', { address: owner }))
    validateLogin(message, location.origin, owner)
    const signed = await wallet.signMessage(new TextEncoder().encode(message), 'utf8')
    token = (
      await json(
        await raw('wallet-login', {
          signature: Buffer.from(signed.signature || signed).toString('base64'),
        }),
      )
    ).token
    balance = await request('balance')
    if (room) {
      table = await request('read')
      session = await keys(room + owner)
      side = table.players.indexOf(owner)
      flipped = side === 1
    }
  }
  async function enter(action) {
    confirmWallet()
    const fresh = await newSession()
    await keys(owner + '-pending', fresh)
    const next = await request(action, { session: fresh.address })
    await keys(next.room + owner, fresh)
    session = fresh
    table = next
    room = next.room
    side = next.players.indexOf(owner)
    flipped = side === 1
    history.replaceState(null, '', '/?usdc=1#' + room)
  }
  async function pay(kind) {
    confirmWallet()
    if (['fund', 'join'].includes(kind) && session?.address !== table.sessions[side])
      throw Error('Open this invite on the device that created your move key.')
    if ((await conn.getGenesisHash()) !== GENESIS) throw Error('Solana Devnet unavailable')
    const packet = await request('prepare', { kind })
    const tx = transaction(kind, table, packet, owner)
    const signature = await broadcast(conn, wallet, tx)
    toast('Submitted on Devnet')
    for (let i = 0; i < 35; i++) {
      await sleep(1100)
      const status = (await conn.getSignatureStatuses([signature])).value[0]
      if (status?.err) throw Error('Transaction failed. Refresh your balance and retry.')
      if (['confirmed', 'finalized'].includes(status?.confirmationStatus)) {
        table = await request('sync')
        balance = await request('balance')
        return
      }
    }
    throw Error('Waiting for confirmation. Refresh before retrying.')
  }
  const canMove = () =>
    table?.state === 2 &&
    !table.result &&
    table.moves.length % 2 === side &&
    session?.address === table.sessions[side] &&
    table.deadline > Date.now() / 1000
  let wake,
    errors = 0,
    empty = 0,
    lastSync = 0,
    readEpoch = 0,
    blocked = false
  const inviteExpired = () => table?.state === -2 && Date.now() / 1000 >= table.created + 1800
  const hidden = () => document.visibilityState === 'hidden'
  function schedule(ms) {
    window.clearTimeout(wake)
    if (!table || side < 0 || busy || polling || blocked || table.state >= 3 || (hidden() && !bot))
      return
    if (inviteExpired() && ms === undefined) {
      render()
      return
    }
    const mine = canMove()
    const pending = table.state < 2 || table.result || lastExpired
    const delay =
      ms ??
      (errors
        ? retryDelay(errors)
        : mine
          ? bot
            ? 650
            : 12000
          : pending
            ? Math.min(6000, 1300 + empty * 600)
            : waitDelay(empty))
    const deadline = table.state === -2 ? table.created + 1800 : table.deadline
    const due = deadline * 1000 - Date.now()
    wake = window.setTimeout(refresh, due > 0 && !errors ? Math.min(delay, due + 80) : delay)
  }
  let preview = null,
    justConfirmed = false
  const run = async (fn, optimistic = null) => {
    if (busy) return
    busy = true
    preview = optimistic
    readEpoch++
    window.clearTimeout(wake)
    empty = errors = 0
    notice = ''
    focus = null
    render()
    try {
      await fn()
    } catch (e) {
      bot = false
      notice = e.message || 'Request failed. Please retry.'
      if (!balance) {
        owner = null
        token = null
      }
    } finally {
      busy = false
      justConfirmed = Boolean(preview)
      preview = null
      render()
      justConfirmed = false
      schedule()
    }
  }
  async function move(code) {
    confirmWallet()
    if (!canMove()) throw Error('Wait for your turn')
    table = await playMove(send, table, session, code)
  }
  function board() {
    const g = table ? replay(table) : blank()
    drawBoard(preview ?? g, side, focus, flipped, canMove() && !busy && !bot, !justConfirmed)
    $('tag').textContent =
      'Solana Devnet · ' +
      (table?.result ? 'Final position' : table?.state === 2 ? 'Move ' + g.p.n : 'Private match')
    $('versus').innerHTML = ['White', 'Black']
      .map((c, i) => {
        const n = flipped ? 1 - i : i
        const label = table?.players[n] ? short(table.players[n]) : 'Open seat'
        return (
          '<div class="who"><div><strong>' +
          label +
          '</strong><span class="tiny">' +
          (n ? 'Black' : 'White') +
          (side === n ? ' · You' : '') +
          '</span></div></div>'
        )
      })
      .join('<span class="vs">VS</span>')
  }
  $('board').onclick = (e) => {
    if (busy || bot || !canMove()) return
    const cell = e.target.closest('[data-at]')
    if (!cell) return
    const sq = Number(cell.dataset.at),
      g = replay(table)
    const legal = g.ms.filter((m) => m.a === focus && m.z === sq)
    if (legal.length) {
      let m = legal[0]
      if (legal.length > 1) {
        const piece = window.prompt('Promote to Q, R, B or N', 'Q')?.toLowerCase()
        m = legal.find((x) => x.up === piece)
      }
      if (m)
        run(() => move(uci(m)), { ...g, p: play(g.p, m), history: [...g.history, { move: uci(m) }] })
    } else {
      focus = focus !== sq && g.ms.some((m) => m.a === sq) ? sq : null
      board()
    }
  }
  $('flip').onclick = () => {
    flipped = !flipped
    board()
  }
  $('help').onclick = () =>
    window.alert(
      'Only free Solana Devnet test tokens work here. Each side locks 10. The entry is 5 and each move adds 0.10 until the cap. The referee verifies chess. Either player can submit the final payout before one hour, or claim a full refund after expiry.',
    )
  function render() {
    lastExpired = Boolean(table?.deadline && table.deadline <= Date.now() / 1000)
    board()
    const controls = []
    const add = (label, fn, primary = true) => {
      const id = 'cmd' + controls.length
      controls.push([id, fn])
      return button(id, label, primary ? 'primary' : 'plain')
    }
    const heading = (s) => '<h1 id="usdcTitle">' + s + '</h1>'
    const text = (s) => '<p>' + s + '</p>'
    const rules = facts([
      ['Deposit per seat', '10 test USDC'],
      ['Entry per player', '5.00'],
      ['Per move', '0.10 · capped at 10 total'],
    ])
    const footer = [link(explorer(PROGRAM.toBase58()), 'Program'), '<a href="/">Back to arena</a>']
    let out = '<div class="eyebrow">Devnet USDC · No cash value</div>'
    const faucets =
      '<p class="caption">' +
      link('https://faucet.circle.com/', 'Free test USDC') +
      ' · ' +
      link('https://faucet.solana.com/', 'Free test SOL') +
      '</p>'
    const ready = balance && balance.amount >= 10 && balance.sol >= 0.006
    if (!balance) {
      out +=
        heading(room ? 'You’re invited.' : 'Play for test USDC.') +
        text(
          'Switch Phantom or Solflare to Solana Devnet. Use a separate test wallet. Sign in first, then approve the deposit separately.',
        ) +
        rules +
        text(
          'These test tokens have no cash value. The winner gets the pot. Unused tokens go back to each player. A draw refunds both deposits.',
        ) +
        add('Connect test wallet', login) +
        faucets +
        '<p class="caption"><a href="/#usdc-replay">Watch a settled game without a wallet ↗</a></p>'
    } else {
      const funds = text(
        short(owner) +
          ' · ' +
          balance.amount.toFixed(2) +
          ' test USDC · ' +
          balance.sol.toFixed(4) +
          ' Devnet SOL',
      )
      if (!table || side < 0) {
        out +=
          heading(room ? 'Take the black pieces.' : 'Invite a friend.') +
          funds +
          rules +
          text(
            'Each move uses a temporary signing key in this browser. Keep this tab available. Devnet SOL covers fees and account rent.',
          )
        if (ready)
          out += add(room ? 'Accept invite' : 'Create invite', () => enter(room ? 'accept' : 'open'))
        else out += text('Get 10 test USDC and 0.006 Devnet SOL to begin.') + faucets
        out +=
          '<div class="buttons">' +
          add('Copy address', () => copy(owner), false) +
          add(
            'Refresh balance',
            async () => {
              balance = await request('balance')
            },
            false,
          ) +
          '</div>'
      } else {
        const state = table.state,
          expired = table.deadline && table.deadline <= Date.now() / 1000
        if (table.players.length === 2)
          footer.unshift(link(explorer(publicTerms(table).game.toBase58()), 'Match'))
        if (inviteExpired()) {
          out +=
            heading('Invite expired.') +
            text('No deposits were made.') +
            add('Create a new table', () => location.assign('/?usdc=1'))
        } else if (state === -2) {
          out +=
            heading('Waiting for Black.') +
            text(
              'Send this private invite to one friend. The link expires in 30 minutes. Neither wallet has deposited yet.',
            ) +
            rules +
            add('Copy invite link', () => copy(location.href))
        } else if (state === -1 || state === 0) {
          out += heading(state === -1 ? 'White deposits first.' : 'White deposited 10.') + funds + rules
          out += text(
            'White can cancel until Black joins. Black has three minutes to fund. Joining starts the one-hour game clock. The referee decides the result.',
          )
          if (side === 0 && state === -1) out += add('Deposit 10 test USDC', () => pay('fund'))
          if (side === 1 && state === 0 && !expired) out += add('Deposit 10 & start', () => pay('join'))
          if (side === 0 && state === 0) out += add('Cancel & reclaim 10', () => pay('cancel'))
          if (side === 1 && state === 0 && expired)
            out += text('Funding expired. White can now cancel.')
        } else if (state === 4) out += heading('Deposit refunded.') + funds
        else {
          const g = replay(table),
            pot = (g.paid[0] + g.paid[1]) / 10
          const winner = table.result?.[0]
          const label = winner === -1 ? 'Draw' : winner === 0 ? 'White wins' : 'Black wins'
          out += heading(
            state === 3
              ? 'Settled on Devnet.'
              : expired
                ? 'Time expired.'
                : table.result
                  ? label + '.'
                  : canMove()
                    ? 'Your move.'
                    : 'Waiting for ' + (g.p.t ? 'Black' : 'White') + '.',
          )
          out +=
            '<div class="proofPot"><div class="row"><strong>Pot</strong><b>' +
            pot.toFixed(2) +
            ' test USDC</b></div><p>' +
            (g.history.length ? 'Last move · ' + g.history.at(-1).san : 'Two entries · 5 each') +
            '</p></div>'
          out += facts([
            ['White committed', (g.paid[0] / 10).toFixed(2)],
            ['Black committed', (g.paid[1] / 10).toFixed(2)],
          ])
          if (state === 3) {
            out += text(label + ' · ' + table.result[1]) + funds
            if (table.tx) footer.unshift(link(explorer(table.tx, 'tx'), 'Settlement'))
            out += add('Copy receipt hash', () => copy(receiptFor(g).sha256), false)
          } else if (expired)
            out +=
              text('Either player can return both deposits.') +
              add('Refund both seats', () => pay('refund'))
          else {
            out += text(
              'Settle before ' +
                new Date(table.deadline * 1000).toLocaleTimeString() +
                '. After that, both players can reclaim their deposits.',
            )
            if (table.result)
              out +=
                text('Either player can submit the result. The wallet pays the Devnet fee.') +
                add('Settle result', () => pay('settle'))
            else {
              if (session?.address !== table.sessions[side])
                out += text('Move key unavailable. Return to your original browser to play.')
              else
                out += add(bot ? 'Take control' : 'Let Blitz play my moves', async () => {
                  bot = !bot
                })
              out +=
                '<div class="buttons">' +
                add(
                  'Resign',
                  async () => {
                    if (confirm('Resign this test match?')) table = await request('resign')
                  },
                  false,
                ) +
                '</div>'
            }
          }
        }
        if (state >= 3) out += add('Start another game', () => location.assign('/?usdc=1'))
        else if (state !== -2)
          out +=
            '<div class="buttons">' +
            add(
              'Refresh table',
              async () => {
                table = await request('sync')
              },
              false,
            ) +
            '</div>'
      }
    }
    if (busy) out += text(preview ? 'Confirming move…' : 'Working… Check your wallet for approval.')
    out += '<p id="usdcNotice" role="status"></p><div class="usdcFoot">' + footer.join('') + '</div>'
    $('panel').innerHTML = out
    $('usdcNotice').textContent = notice
    for (const [id, fn] of controls) {
      $(id).disabled = busy
      $(id).onclick = () => run(fn)
    }
  }
  render()
  async function refresh() {
    if (!table || side < 0 || busy || polling || table.state >= 3 || blocked) return
    const epoch = readEpoch
    const current = table
    polling = true
    let retry
    try {
      // The signing client syncs immediately. Periodically reconcile if that client disconnected.
      const needsChain =
        current.state !== -2 &&
        (current.state < 2 || current.result || current.deadline <= Date.now() / 1000)
      const sync = needsChain && Date.now() - lastSync >= 20000
      const next = await request(sync ? 'sync' : 'read', sync ? {} : { version: current.version })
      if (epoch !== readEpoch || busy || table !== current) return
      if (sync) lastSync = Date.now()
      if (errors) $('usdcNotice').textContent = notice
      errors = 0
      const changed = !next.unchanged && next.version > current.version
      if (changed) {
        table = next
        focus = null
        notice = ''
        empty = 0
        render()
        if (next.state >= 3) {
          balance = await request('balance')
          render()
        }
      } else {
        empty++
        if (!lastExpired && current.deadline <= Date.now() / 1000) render()
      }
      if (bot && canMove() && !busy) {
        const g = replay(table)
        auto(g)
        await run(() => move(g.history.at(-1).move))
      }
    } catch (e) {
      if (epoch !== readEpoch) return
      if (/Sign in again|Invite unavailable|table is full/i.test(e.message)) blocked = true
      retry = Math.max(e.retryAfter || 0, retryDelay(++errors))
      $('usdcNotice').textContent = e.message
    } finally {
      polling = false
      schedule(epoch === readEpoch ? retry : undefined)
    }
  }
  document.addEventListener('visibilitychange', () => schedule(0))
  window.addEventListener('online', () => schedule(0))
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) schedule(0)
  })
}

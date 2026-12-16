import { randomBytes, createHmac, verify } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Connection, PublicKey, Keypair, Transaction } from '@solana/web3.js'
import bs58 from 'bs58'
import {
  encodePaymentRequiredHeader,
  decodePaymentSignatureHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http'
import {
  GENESIS,
  RPC,
  MINT,
  CAP,
  PROGRAM,
  ata,
  parseMatch,
  publicTerms,
  instructions,
  voucherFor,
  voucherMessage,
  moveMessage,
  quote,
  envelope,
  receiptFor,
} from './wire.js'
import { publicKey } from '../identity.js'
import { start, advance, uci } from '../public/game.js'
import { digest } from '../arena.js'

const must = (ok, message) => {
  if (!ok) throw Object.assign(Error(message), { status: 400 })
}
const now = () => Math.floor(Date.now() / 1000)
const dev = new Connection(RPC, 'confirmed')
let ready
async function network() {
  ready ??= dev.getGenesisHash().catch((e) => {
    ready = null
    throw e
  })
  must((await ready) === GENESIS, 'Invalid Solana cluster')
  return dev
}
const check = (key, data, signature) => {
  must(
    typeof signature === 'string' &&
      /^[1-9A-HJ-NP-Za-km-z]{85,89}$/.test(signature) &&
      verify(null, data, publicKey(key.toBytes()), bs58.decode(signature)),
    'Invalid session signature',
  )
}
export async function identify(store, key) {
  must(key, 'Sign in with your wallet')
  const hash = digest(key)
  const row = await store.state.findOne(
    { _id: 'beta-v1' },
    { projection: { version: 1, indexVersion: 1, ['wallets.' + hash]: 1 } },
  )
  if (Number.isSafeInteger(row?.version) && row.indexVersion === row.version) {
    const wallet = row.wallets?.[hash]
    must(wallet?.address && Date.now() - wallet.last < 7200000, 'Sign in again with your wallet')
    return wallet.address
  }
  // During deployment a worker from the previous build may still commit a snapshot.
  const { sessions, players } = JSON.parse((await store.state.findOne({ _id: 'beta-v1' })).body)
  const session = sessions?.find(([id]) => id === hash)?.[1]
  const owner = players?.find(([, p]) => p.code === session?.player)?.[1]?.address
  must(
    owner && !session.viewer && !session.limited && Date.now() - session.last < 7200000,
    'Sign in again with your wallet',
  )
  return owner
}

export async function usdc(store, key, data, request) {
  const owner = await identify(store, key)
  const conn = await network()
  return act(store.rooms, owner, data, request.headers, conn, process.env.CC_DEVNET_REFEREE)
}
export async function act(rooms, owner, data, headers, conn, seed) {
  must(/^[0-9a-f]{64}$/.test(seed), 'Devnet referee unavailable')
  const { action, room, session, kind, move, ply } = data
  const judge = (id) =>
    Keypair.fromSeed(
      createHmac('sha256', Buffer.from(seed, 'hex'))
        .update('cc-devnet:' + id)
        .digest(),
    )
  if (action === 'balance') {
    const p = new PublicKey(owner)
    const [sol, tokens, program] = await conn.getMultipleAccountsInfo([p, ata(p), PROGRAM])
    must(program?.executable, 'Escrow unavailable')
    const amount =
      tokens?.owner.equals(new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')) &&
      tokens.data.subarray(0, 32).equals(MINT.toBuffer())
        ? Number(tokens.data.readBigUInt64LE(64)) / 1e6
        : 0
    return { sol: (sol?.lamports ?? 0) / 1e9, amount }
  }
  if (action === 'open' || action === 'accept') {
    must(
      typeof session === 'string' &&
        /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(session) &&
        PublicKey.isOnCurve(session) &&
        owner !== session,
      'Invalid session key',
    )
  }
  if (action === 'open') {
    const id = randomBytes(8).toString('hex'),
      secret = randomBytes(16).toString('hex')
    const state = {
      _id: secret,
      id,
      referee: judge(id).publicKey.toBase58(),
      players: [owner],
      sessions: [session],
      state: -2,
      created: now(),
      version: 0,
      vouchers: [null, null],
      inviteExpiry: new Date(Date.now() + 1800000),
      board: start(
        [0, 1].map(() => ({ manual: true, bot: 0, order: 0, source: 'player' })),
        100,
        id,
      ),
    }
    await rooms.insertOne(state)
    return snapshot(state)
  }
  must(typeof room === 'string' && /^[0-9a-f]{32}$/.test(room), 'Invalid invite')
  // The owner constraint is part of the query. A version is never a credential.
  if (action === 'read' && Number.isSafeInteger(data.version) && data.version >= 0) {
    const same = await rooms.findOne(
      { _id: room, players: owner, version: data.version },
      { projection: { _id: 1 } },
    )
    if (same) return { unchanged: true }
  }
  const d = await rooms.findOne({ _id: room })
  must(d, 'Invite unavailable')
  const side = d.players.indexOf(owner)
  if (action === 'accept') {
    must(
      side === -1 &&
        d.state === -2 &&
        d.created + 1800 > now() &&
        ![...d.sessions, ...d.players, d.referee].includes(session) &&
        !d.sessions.includes(owner),
      'Seat no longer available',
    )
    delete d.inviteExpiry
    d.players.push(owner)
    d.sessions.push(session)
    d.state = -1
    return save(rooms, d)
  }
  if (side === -1 && d.state === -2 && action === 'read') return snapshot(d)
  must(side >= 0, 'This table is full')
  if (d.players.length < 2) {
    must(action === 'read', 'Waiting for the other player')
    return snapshot(d)
  }
  const m = publicTerms(d)
  const g = d.board
  if (action === 'read' || action === 'sync' || action === 'prepare') {
    if (
      d.state < 3 &&
      (action !== 'read' ||
        ((d.state < 2 || g.result || d.deadline <= now()) && now() - (d.checked || 0) >= 4))
    ) {
      const previous = d.state
      const acc = await conn.getAccountInfo(m.game)
      d.checked = now()
      if (acc) {
        const observed = parseMatch(m.game, acc)
        must(
          observed.cap === CAP &&
            observed.referee.equals(m.referee) &&
            observed.players.every((p, i) => p.equals(m.players[i])) &&
            observed.sessions[0].equals(m.sessions[0]) &&
            (observed.state === 0 ||
              observed.state === 4 ||
              observed.sessions[1].equals(m.sessions[1])),
          'On-chain match terms differ',
        )
        must(observed.state >= d.state, 'Waiting for RPC confirmation')
        if (observed.state === 3)
          must(g.result && observed.receipt === receiptFor(g).sha256, 'Settlement receipt mismatch')
        d.state = observed.state
        d.deadline = observed.deadline
        d.slot = observed.slot.toString()
        if (d.state >= 3) {
          const entries = await conn.getSignaturesForAddress(m.game, { limit: 6 }, 'confirmed')
          d.tx = entries.find((t) => !t.err)?.signature
        }
      }
      // A check with no change must not compete with a signed move or increment the version.
      if (d.state !== previous) await save(rooms, d)
      else if (rooms.updateOne && action === 'read')
        await rooms.updateOne({ _id: room, version: d.version }, { $max: { checked: d.checked } })
    }
    if (action !== 'prepare') return snapshot(d)
    const allowed =
      (kind === 'fund' && side === 0 && d.state === -1) ||
      (kind === 'join' && side === 1 && d.state === 0 && d.deadline > now()) ||
      (kind === 'cancel' && side === 0 && d.state === 0) ||
      (kind === 'refund' && d.state >= 0 && d.state < 3 && d.deadline <= now()) ||
      (kind === 'settle' && d.state === 2 && g.result && d.deadline > now())
    must(allowed, 'Refresh the table before signing')
    const { blockhash } = await conn.getLatestBlockhash('confirmed')
    const tx = new Transaction({ feePayer: m.players[side], recentBlockhash: blockhash }).add(
      ...instructions(kind, d, g),
    )
    if (kind === 'join' || kind === 'settle') {
      must(d.referee === judge(d.id).publicKey.toBase58(), 'Referee changed')
      tx.partialSign(judge(d.id))
    }
    return {
      table: snapshot(d),
      blockhash,
      signature: tx.signatures[1]?.signature?.toString('base64') ?? null,
    }
  }
  must(d.state === 2 && now() < d.deadline && !g.result, 'Game is not in play')
  if (action === 'resign') {
    g.result = [1 - side, 'Resignation']
    return save(rooms, d)
  }
  must(action === 'move' && side === g.p.t && ply === g.history.length, 'Stale or out-of-turn move')
  const legal = g.ms.find((x) => uci(x) === move)
  must(legal, 'Illegal move')
  const v = voucherFor(m, ply),
    sig = headers.get('payment-signature')
  if (v && !sig) return { challenge: encodePaymentRequiredHeader(quote(m, ply, move)) }
  check(m.sessions[side], moveMessage(m, ply, move), headers.get('cc-move-signature'))
  let payment
  if (v) {
    let p
    try {
      p = decodePaymentSignatureHeader(sig)
    } catch {
      must(false, 'Malformed voucher')
    }
    const signed = { ...v, signature: p?.payload?.voucher?.signature }
    must(isDeepStrictEqual(p, envelope(m, ply, move, signed)), 'Wrong voucher terms')
    check(m.sessions[side], voucherMessage(v), signed.signature)
    d.vouchers[side] = signed
    payment = encodePaymentResponseHeader({
      success: true,
      network: p.accepted.network,
      payer: owner,
      transaction: '',
      amount: p.accepted.amount,
      extra: { status: 'committed', match: d.id },
    })
  } else must(!sig, 'Cap reached')
  advance(g, legal)
  const out = await save(rooms, d)
  return { ...out, payment }
}
function snapshot(d) {
  const {
    _id,
    id,
    players,
    sessions,
    state,
    referee,
    deadline,
    slot,
    tx,
    vouchers,
    board,
    version,
    created,
  } = d
  return {
    room: _id,
    created,
    id,
    players,
    sessions,
    state,
    referee,
    deadline,
    slot,
    tx,
    version,
    moves: board.history.map((h) => h.move),
    result: board.result,
    vouchers: board.result ? vouchers : undefined,
  }
}
async function save(rooms, d) {
  const version = d.version++
  const result = await rooms.replaceOne({ _id: d._id, version }, d)
  must(result.matchedCount, 'Table changed. Refresh and retry.')
  return snapshot(d)
}

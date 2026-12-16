import { Transaction, PublicKey } from '@solana/web3.js'
import bs58 from 'bs58'
import { Buffer } from 'buffer'
import { start, uci, advance } from '../public/game.js'
import {
  publicTerms,
  quote,
  envelope,
  moveMessage,
  voucherFor,
  voucherMessage,
  hexHash,
  instructions,
  GENESIS,
} from './wire.js'
const verify = (ok, msg) => {
  if (!ok) throw Error(msg)
}
export function replay(table) {
  const g = start(
    [0, 1].map(() => ({ manual: true, bot: 0, order: 0, source: 'player' })),
    100,
    table.id,
  )
  for (const move of table.moves) {
    const m = g.ms.find((x) => uci(x) === move)
    verify(m && !g.result, 'Invalid move record')
    advance(g, m)
  }
  if (!g.result && table.result?.[1] === 'Resignation' && [0, 1].includes(table.result[0]))
    g.result = table.result
  verify(JSON.stringify(g.result ?? null) === JSON.stringify(table.result ?? null), 'Unexpected result')
  return g
}
export async function newSession() {
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
  const address = bs58.encode(new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)))
  return { privateKey: keys.privateKey, address }
}
export async function playMove(send, table, session, move) {
  const m = publicTerms(table),
    ply = table.moves.length
  verify(
    m.sessions[ply % 2].toBase58() === session.address && table.state === 2,
    'Wrong session or match',
  )
  const turn = { room: table.room, action: 'move', move, ply }
  const v = voucherFor(m, ply)
  const sign = async (bytes) =>
    bs58.encode(new Uint8Array(await crypto.subtle.sign('Ed25519', session.privateKey, bytes)))
  const headers = { 'cc-move-signature': await sign(moveMessage(m, ply, move)) }
  if (v) {
    const res = await send(turn)
    const required = res.headers.get('payment-required')
    if (res.status !== 402 || !required)
      throw Error((await res.json()).error || 'Expected payment challenge')
    const content = JSON.parse(Buffer.from(required, 'base64').toString())
    verify(hexHash(content) === hexHash(quote(m, ply, move)), 'Payment terms changed')
    const voucher = { ...v, signature: await sign(voucherMessage(v)) }
    headers['payment-signature'] = Buffer.from(
      JSON.stringify(envelope(m, ply, move, voucher)),
    ).toString('base64')
  }
  const response = await send(turn, headers)
  const next = await response.json()
  verify(response.ok, next.error || 'Move rejected')
  verify(next.moves[ply] === move && next.moves.length === ply + 1, 'Move confirmation mismatch')
  if (v) verify(response.headers.has('payment-response'), 'Missing payment acknowledgement')
  return next
}
// Construct locally. The server only returns a blockhash and a scoped referee signature.
export function transaction(kind, previous, packet, address) {
  const { blockhash, signature, table } = packet
  for (const field of ['players', 'sessions', 'id', 'referee', 'room', 'moves', 'result']) {
    verify(
      JSON.stringify(table[field]) === JSON.stringify(previous[field]),
      'Table changed. Refresh before signing.',
    )
  }
  const payer = new PublicKey(address),
    side = table.players.indexOf(address)
  verify(
    side !== -1 &&
      (kind !== 'join' || side === 1) &&
      (!['fund', 'cancel'].includes(kind) || side === 0),
    'Wrong wallet',
  )
  const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
    ...instructions(kind, table, replay(table)),
  )
  if (kind === 'join' || kind === 'settle') {
    tx.addSignature(new PublicKey(table.referee), Buffer.from(signature, 'base64'))
    verify(tx.verifySignatures(false), 'Referee signature rejected')
  }
  return tx
}
export async function broadcast(conn, wallet, tx) {
  verify((await conn.getGenesisHash()) === GENESIS, 'Switch to Solana Devnet')
  const bytes = tx.serializeMessage()
  const signed = await wallet.signTransaction(tx)
  verify(
    signed.serializeMessage().equals(bytes),
    'Transaction changed. Retry without wallet modifications.',
  )
  return conn.sendRawTransaction(signed.serialize(), {
    preflightCommitment: 'confirmed',
    maxRetries: 3,
  })
}

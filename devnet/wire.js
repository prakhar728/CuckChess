import {
  PublicKey,
  TransactionInstruction,
  Ed25519Program,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from '@solana/web3.js'
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { sha256 } from '@noble/hashes/sha256'
import bs58 from 'bs58'
import { Buffer } from 'buffer'
import { stable, recordOf } from '../public/game.js'

export const PROGRAM = new PublicKey('85PBmtYCPXipYqycvw1vU8qeeM7rCk4vK65h6xFsDyky')
const pda = (...seeds) =>
  PublicKey.findProgramAddressSync(
    seeds.map((s) => Buffer.from(s)),
    PROGRAM,
  )[0]
export const MINT = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU')
export const ata = (owner) => getAssociatedTokenAddressSync(MINT, owner)
export const UNIT = 1_000_000n,
  FEE = UNIT / 10n,
  ENTRY = 5n * UNIT
const u64 = (n) => {
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64LE(BigInt(n))
  return buf
}
const discriminator = (label) => Buffer.from(sha256(Buffer.from(label))).subarray(0, 8)
const key = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner })
const write = (p) => key(p, true)
const signer = (p) => key(p, false, true)
const token = key(TOKEN_PROGRAM_ID),
  system = key(SystemProgram.programId)
const ix = (name, keys, ...payload) =>
  new TransactionInstruction({
    keys,
    programId: PROGRAM,
    data: Buffer.concat([discriminator('global:' + name), ...payload]),
  })

export function addresses(white, id) {
  if (!/^[0-9a-f]{16}$/.test(id)) throw Error('Invalid match id')
  const game = pda('match', white.toBuffer(), Buffer.from(id, 'hex'))
  return { game, vault: pda('vault', game.toBuffer()) }
}
export function parseMatch(game, account) {
  if (!account?.owner.equals(PROGRAM)) throw Error('Unexpected match owner')
  const b = Buffer.from(account.data)
  if (b.length !== 271 || !b.subarray(0, 8).equals(discriminator('account:Match')))
    throw Error('Invalid match account')
  const keyAt = (i) => new PublicKey(b.subarray(i, i + 32))
  const players = [keyAt(8), keyAt(40)],
    id = b.subarray(200, 208).toString('hex')
  const expected = addresses(players[0], id)
  if (!expected.game.equals(game) || !keyAt(168).equals(MINT)) throw Error('Invalid vault or mint')
  return {
    ...expected,
    id,
    players,
    sessions: [keyAt(72), keyAt(104)],
    referee: keyAt(136),
    cap: b.readBigUInt64LE(208),
    deadline: Number(b.readBigInt64LE(216)),
    slot: Number(b.readBigUInt64LE(224)),
    receipt: b.subarray(232, 264).toString('hex'),
    plies: b.readUInt32LE(264),
    result: b[268],
    state: b[270],
  }
}
export function createMatch({ id, players, sessions, referee, cap }) {
  const [a, b] = players,
    { game, vault } = addresses(a, id)
  return ix(
    'create_match',
    [key(a, true, true), key(MINT), write(game), write(vault), write(ata(a)), token, system],
    Buffer.from(id, 'hex'),
    b.toBuffer(),
    referee.toBuffer(),
    sessions[0].toBuffer(),
    u64(cap),
  )
}
export function joinMatch({ game, vault, players, sessions, referee, cap }) {
  return ix(
    'join_match',
    [signer(players[1]), write(game), write(vault), write(ata(players[1])), token],
    sessions[1].toBuffer(),
    u64(cap),
    referee.toBuffer(),
  )
}
export const startMatch = (m) => ix('start_match', [signer(m.referee), write(m.game)])
export const cancelMatch = (m) =>
  ix('cancel_match', [
    signer(m.players[0]),
    write(m.game),
    write(m.vault),
    write(ata(m.players[0])),
    token,
  ])
const returns = (m) => [write(m.game), write(m.vault), ...m.players.map((p) => write(ata(p)))]
export const refund = (m) => ix('claim_timeout', [...returns(m), token])
export function settle(m, result, plies, hash) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid match digest')
  const n = Buffer.alloc(4)
  n.writeUInt32LE(plies)
  return ix(
    'settle_match',
    [signer(m.referee), ...returns(m), key(SYSVAR_INSTRUCTIONS_PUBKEY), token],
    Buffer.from([result]),
    n,
    Buffer.from(hash, 'hex'),
  )
}
export const RPC = 'https://api.devnet.solana.com'
export const GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
export const CAP = 10n * UNIT
export const hexHash = (data) =>
  Buffer.from(sha256(Buffer.from(JSON.stringify(data, stable)))).toString('hex')
export const publicTerms = (d) => {
  const players = d.players.map((p) => new PublicKey(p))
  return {
    ...addresses(players[0], d.id),
    id: d.id,
    players,
    sessions: d.sessions.map((p) => new PublicKey(p)),
    referee: new PublicKey(d.referee),
    cap: CAP,
    slot: BigInt(d.slot || 0),
    deadline: d.deadline,
  }
}
export const receiptFor = (g) => {
  const record = recordOf(g)
  return { record, sha256: hexHash(record) }
}
export function moveMessage(m, ply, move) {
  return Buffer.from(['CuckChess/move/v1', m.game.toBase58(), m.deadline, ply, move].join('|'))
}
export function voucherFor(m, ply) {
  const i = ply % 2
  const amount = BigInt(Math.floor(ply / 2) + 1) * FEE
  if (amount > CAP - ENTRY) return null
  const channelId = pda(
    'channel',
    m.players[i].toBuffer(),
    m.game.toBuffer(),
    MINT.toBuffer(),
    m.sessions[i].toBuffer(),
    Buffer.from(m.id, 'hex'),
    u64(m.slot),
  )
  return { channelId: channelId.toBase58(), expiresAt: m.deadline, maxClaimableAmount: String(amount) }
}
export const voucherMessage = (v) =>
  Buffer.concat([
    Buffer.from([86, 1]),
    new PublicKey(v.channelId).toBuffer(),
    u64(v.maxClaimableAmount),
    u64(v.expiresAt),
  ])
export function quote(m, ply, move) {
  const v = voucherFor(m, ply)
  const i = ply % 2
  return {
    x402Version: 2,
    resource: {
      url: 'https://cuckchess.vercel.app/api/usdc?match=' + m.id + '&ply=' + ply + '&move=' + move,
    },
    accepts: [
      {
        scheme: 'batch-settlement',
        network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
        amount: v ? String(FEE) : '0',
        asset: MINT.toBase58(),
        payTo: m.game.toBase58(),
        maxTimeoutSeconds: 90,
        extra: {
          escrowProgram: PROGRAM.toBase58(),
          receiverAuthorizer: m.referee.toBase58(),
          payerAuthorizer: m.sessions[i].toBase58(),
          voucherSigner: 'client',
          tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
          withdrawDelay: 0,
          channel: v,
        },
      },
    ],
  }
}
export function envelope(m, ply, move, voucher) {
  const q = quote(m, ply, move),
    i = ply % 2
  return {
    x402Version: 2,
    resource: q.resource,
    accepted: q.accepts[0],
    payload: {
      type: 'voucher',
      voucher,
      channelConfig: {
        payer: m.players[i].toBase58(),
        payerAuthorizer: m.sessions[i].toBase58(),
        receiver: m.game.toBase58(),
        receiverAuthorizer: m.referee.toBase58(),
        token: MINT.toBase58(),
        withdrawDelay: 0,
        salt: Buffer.from(m.id, 'hex').readBigUInt64LE().toString(),
        openSlot: m.slot.toString(),
        voucherSigner: 'client',
      },
    },
  }
}
export function settlement(m, g, vouchers) {
  if (!g.result || g.id !== m.id || g.points !== 100) throw Error('Game not finished')
  const checks = []
  for (let i = 0; i < 2; i++) {
    const count = Math.min(50, Math.floor((g.history.length + 1 - i) / 2))
    if (!count) continue
    const v = vouchers[i],
      expected = voucherFor(m, (count - 1) * 2 + i)
    if (
      !v ||
      v.channelId !== expected.channelId ||
      v.expiresAt !== expected.expiresAt ||
      v.maxClaimableAmount !== expected.maxClaimableAmount
    )
      throw Error('Invalid voucher')
    checks.push(
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: m.sessions[i].toBytes(),
        message: voucherMessage(v),
        signature: bs58.decode(v.signature),
      }),
    )
  }
  return [
    ...checks,
    settle(m, g.result[0] === -1 ? 2 : g.result[0], g.history.length, receiptFor(g).sha256),
  ]
}
export function instructions(kind, d, g) {
  const terms = publicTerms(d)
  switch (kind) {
    case 'fund':
      return [createMatch(terms)]
    case 'join':
      return [joinMatch(terms), startMatch(terms)]
    case 'cancel':
      return [cancelMatch(terms)]
    case 'refund':
      return [refund(terms)]
    case 'settle':
      return settlement(terms, g, d.vouchers)
    default:
      throw Error('Unexpected wallet request')
  }
}

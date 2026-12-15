import { getBase58Encoder } from '@solana/kit'
import { createHash } from 'node:crypto'
import {
  PublicKey,
  TransactionInstruction,
  Ed25519Program,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
} from '@solana/web3.js'
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { encodeBatchVoucherMessage } from '@x402/svm'
import { verify } from '../verify.js'

export const PROGRAM = new PublicKey('HAhDniNzfPwKsHfFE9Rp4A8BaA59azopDEDPq9rWMEh3')
const pda = (...seeds) =>
  PublicKey.findProgramAddressSync(
    seeds.map((s) => Buffer.from(s)),
    PROGRAM,
  )[0]
export const MINT = pda('practice')
export const ata = (owner) => getAssociatedTokenAddressSync(MINT, owner)
export const UNIT = 1_000_000n,
  FEE = UNIT / 10n,
  ENTRY = 5n * UNIT
const u64 = (n) => {
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64LE(BigInt(n))
  return buf
}
const discriminator = (label) => createHash('sha256').update(label).digest().subarray(0, 8)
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

export const initMint = (payer) =>
  ix('init_test_mint', [key(payer, true, true), write(MINT), token, system])
export const faucet = (owner) => ix('faucet', [write(MINT), write(ata(owner)), token])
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
export function settlement(m, receipt, vouchers) {
  const { hash, plies } = verify(receipt)
  const r = receipt.record
  if (m.state !== 2 || r.id !== m.id || BigInt(r.points) * FEE !== m.cap)
    throw Error('Receipt terms changed')
  const checks = []
  for (let i = 0; i < 2; i++) {
    const count = BigInt(Math.floor((plies + 1 - i) / 2))
    if (!count) continue
    const expected = count * FEE > m.cap - ENTRY ? m.cap - ENTRY : count * FEE
    const v = vouchers[i]
    if (v?.maxClaimableAmount !== String(expected) || v.expiresAt !== m.deadline)
      throw Error('Invalid final voucher')
    checks.push(
      Ed25519Program.createInstructionWithPublicKey({
        publicKey: m.sessions[i].toBytes(),
        message: encodeBatchVoucherMessage(v),
        signature: decodeSignature(v.signature),
      }),
    )
  }
  return [...checks, settle(m, r.result[0] === -1 ? 2 : r.result[0], plies, hash)]
}
export const decodeSignature = (s) => Uint8Array.from(getBase58Encoder().encode(s))

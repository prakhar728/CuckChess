// x402 v2 wire format and SVM vouchers. The CuckChess escrow, rather than
// a merchant payment-channel deposit, supplies the backing for each side.
import { createPublicKey, verify as verifySig, createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { createSignableMessage, getBase58Decoder } from '@solana/kit'
import { TOKEN_PROGRAM_ID } from '@solana/spl-token'
import {
  SOLANA_DEVNET_CAIP2 as network,
  deriveBatchChannelId,
  encodeBatchVoucherMessage,
  isBatchPaymentRequired,
  isBatchPaymentPayloadEnvelope,
} from '@x402/svm'
import { signBatchVoucher } from '@x402/svm/batch-settlement/client'
import {
  encodePaymentRequiredHeader,
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
  decodePaymentSignatureHeader,
  encodePaymentResponseHeader,
  decodePaymentResponseHeader,
} from '@x402/core/http'
import { ENTRY, FEE, MINT, PROGRAM, decodeSignature } from './client.js'
import { advance, start, recordOf, uci } from '../public/game.js'
import { digest } from '../arena.js'

const ensure = (ok, reason) => {
  if (!ok) throw Error(reason)
}
const now = () => Math.floor(Date.now() / 1000)
function checkSignature(pub, bytes, sig) {
  const key = createPublicKey({
    format: 'jwk',
    key: { kty: 'OKP', crv: 'Ed25519', x: pub.toBuffer().toString('base64url') },
  })
  ensure(
    typeof sig === 'string' && sig.length <= 90 && verifySig(null, bytes, key, decodeSignature(sig)),
    'Signature rejected',
  )
}
const binding = (m, { ply, move }) =>
  Buffer.from(['CuckChess/move/v1', m.game.toBase58(), m.deadline, ply, move].join('|'))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
export async function quote(m, turn) {
  const { ply, move } = turn
  ensure(
    m.state === 2 &&
      m.deadline > now() &&
      Number.isSafeInteger(ply) &&
      ply >= 0 &&
      /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move),
    'Invalid turn or deadline',
  )
  const side = ply % 2
  const channelConfig = {
    payer: m.players[side].toBase58(),
    payerAuthorizer: m.sessions[side].toBase58(),
    receiver: m.game.toBase58(),
    receiverAuthorizer: m.referee.toBase58(),
    token: MINT.toBase58(),
    withdrawDelay: 0,
    salt: Buffer.from(m.id, 'hex').readBigUInt64LE().toString(),
    openSlot: m.slot,
    voucherSigner: 'client',
  }
  const charge = (BigInt(Math.floor(ply / 2)) + 1n) * FEE
  const channelId = await deriveBatchChannelId(channelConfig, m.game.toBase58(), PROGRAM.toBase58())
  const resource = {
    url:
      'https://cuckchess.invalid/matches/' + m.id + '/moves/' + ply + '?hash=' + hash(binding(m, turn)),
    description: 'CuckChess practice move',
    mimeType: 'application/json',
  }
  const accepted = {
    scheme: 'batch-settlement',
    network,
    amount: String(FEE),
    asset: MINT.toBase58(),
    payTo: m.game.toBase58(),
    maxTimeoutSeconds: 90,
    extra: {
      feePayer: m.game.toBase58(),
      receiverAuthorizer: m.referee.toBase58(),
      withdrawDelay: 0,
      tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
      voucherSigner: 'client',
      escrowProgram: PROGRAM.toBase58(),
    },
  }
  return {
    required: { x402Version: 2, resource, accepts: [accepted] },
    channelConfig,
    channelId,
    charge,
    free: charge > m.cap - ENTRY,
  }
}
// A cumulative voucher covers an amount. Sign the specific move separately
// so that somebody holding a voucher cannot substitute a different move.
export async function authorize(signer, m, turn, requiredHeader) {
  const q = await quote(m, turn)
  ensure(signer.address === q.channelConfig.payerAuthorizer, 'Wrong session')
  const message = createSignableMessage(binding(m, turn))
  const [signed] = await signer.signMessages([message])
  const headers = { 'cc-move-signature': getBase58Decoder().decode(signed[signer.address]) }
  if (!q.free) {
    const required = decodePaymentRequiredHeader(requiredHeader)
    ensure(
      isBatchPaymentRequired(required) && isDeepStrictEqual(required, q.required),
      'Quote mismatch',
    )
    const voucher = await signBatchVoucher(signer, {
      channelId: q.channelId,
      maxClaimableAmount: q.charge,
      expiresAt: m.deadline,
    })
    headers['payment-signature'] = encodePaymentSignatureHeader({
      x402Version: 2,
      resource: required.resource,
      accepted: required.accepts[0],
      payload: { type: 'voucher', channelConfig: q.channelConfig, voucher },
    })
  }
  return headers
}

export function referee(m) {
  const g = start(
    [0, 1].map(() => ({ manual: true, bot: 0, order: 0, source: 'player' })),
    Number(m.cap / FEE),
    m.id,
  )
  const vouchers = [null, null]
  const latest = () => structuredClone(vouchers)
  function receipt() {
    ensure(g.result, 'Match still active')
    const record = recordOf(g)
    return { record, sha256: digest(record) }
  }
  async function handle(request) {
    try {
      ensure(request.method === 'POST', 'POST required')
      const turn = await request.json()
      const { ply, move } = turn
      const q = await quote(m, turn)
      // No await between checking the current ply and advancing the board.
      ensure(!g.result && g.history.length === ply, 'Stale turn')
      const legal = g.ms.find((candidate) => uci(candidate) === move)
      ensure(legal, 'Illegal move')
      const sig = request.headers.get('payment-signature')
      if (!q.free && !sig)
        return Response.json(
          { error: 'Voucher required' },
          { status: 402, headers: { 'payment-required': encodePaymentRequiredHeader(q.required) } },
        )
      const side = ply % 2
      checkSignature(m.sessions[side], binding(m, turn), request.headers.get('cc-move-signature'))
      const headers = {}
      if (!q.free) {
        const p = decodePaymentSignatureHeader(sig)
        ensure(
          isBatchPaymentPayloadEnvelope(p) &&
            p.payload.type === 'voucher' &&
            isDeepStrictEqual(p.resource, q.required.resource) &&
            isDeepStrictEqual(p.accepted, q.required.accepts[0]) &&
            isDeepStrictEqual(p.payload.channelConfig, q.channelConfig),
          'Wrong channel terms',
        )
        const v = p.payload.voucher
        ensure(
          v.channelId === q.channelId &&
            v.expiresAt === m.deadline &&
            v.maxClaimableAmount === String(q.charge),
          'Wrong cumulative charge',
        )
        checkSignature(m.sessions[side], encodeBatchVoucherMessage(v), v.signature)
        headers['payment-response'] = encodePaymentResponseHeader({
          success: true,
          network,
          payer: q.channelConfig.payer,
          transaction: '',
          amount: String(FEE),
          extra: { chargedAmount: String(FEE), commitmentId: hash(encodeBatchVoucherMessage(v)) },
        })
        vouchers[side] = v
      } else ensure(!sig, 'Cap reached')
      advance(g, legal)
      return Response.json({ ply: g.history.length, paid: g.paid, result: g.result }, { headers })
    } catch (e) {
      return Response.json({ error: e.message }, { status: 400 })
    }
  }
  return { handle, latest, receipt }
}

export async function play(send, m, signer, turn) {
  const q = await quote(m, turn)
  const call = (headers) =>
    send(
      new Request(q.required.resource.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(turn),
      }),
    )
  let required
  if (!q.free) {
    const challenge = await call({})
    ensure(challenge.status === 402, 'Expected payment challenge')
    required = challenge.headers.get('payment-required')
  }
  const r = await call(await authorize(signer, m, turn, required))
  const data = await r.json()
  ensure(r.ok, data.error)
  if (!q.free) {
    const response = decodePaymentResponseHeader(r.headers.get('payment-response'))
    ensure(
      response.success && response.amount === String(FEE) && response.network === network,
      'Missing commitment',
    )
  }
  return data
}

// Isolated SVM test harness. No wallet configuration, network or balance needed.
import { LiteSVM, FailedTransactionMetadata } from 'litesvm'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { Keypair, Transaction, PublicKey } from '@solana/web3.js'
import { createAssociatedTokenAccountIdempotentInstruction, unpackAccount } from '@solana/spl-token'
import { generateKeyPairSigner } from '@solana/kit'
import {
  PROGRAM,
  MINT,
  UNIT,
  ata,
  addresses,
  parseMatch,
  initMint,
  faucet,
  createMatch,
  joinMatch,
  startMatch,
} from './client.js'

export function localVM() {
  const svm = new LiteSVM()
  const clock = svm.getClock()
  clock.slot = 42n
  clock.unixTimestamp = BigInt(Math.floor(Date.now() / 1000))
  svm.setClock(clock)
  svm.addProgramFromFile(
    PROGRAM,
    fileURLToPath(new URL('../target/deploy/cuckchess.so', import.meta.url)),
  )
  const run = (payer, ...instructions) => {
    svm.expireBlockhash()
    const tx = new Transaction({
      feePayer: payer.publicKey,
      recentBlockhash: svm.latestBlockhash(),
    }).add(...instructions)
    tx.sign(payer)
    const r = svm.sendTransaction(tx)
    if (r instanceof FailedTransactionMetadata)
      throw Error(String(r.err()) + '\n' + r.meta().logs().join('\n'))
    return r
  }
  const account = (key) => svm.getAccount(key)
  const amount = (key) => unpackAccount(key, account(key)).amount
  const expire = (seconds) => {
    const now = svm.getClock()
    now.unixTimestamp += BigInt(seconds)
    svm.setClock(now)
  }
  return { svm, run, account, amount, expire }
}
export async function participants() {
  const wallets = [Keypair.generate(), Keypair.generate()]
  const judge = Keypair.generate()
  const agents = await Promise.all([generateKeyPairSigner(), generateKeyPairSigner()])
  const terms = {
    id: randomBytes(8).toString('hex'),
    players: wallets.map((p) => p.publicKey),
    sessions: agents.map((a) => new PublicKey(a.address)),
    referee: judge.publicKey,
    cap: 10n * UNIT,
  }
  Object.assign(terms, addresses(terms.players[0], terms.id))
  return { wallets, judge, agents, terms }
}
export const setupPlayer = (payer, owner) => [
  createAssociatedTokenAccountIdempotentInstruction(payer, ata(owner), owner, MINT),
  faucet(owner),
]
export async function fixture(stage = 2) {
  const vm = localVM()
  const { run, account, amount } = vm
  const {
    wallets: [white, black],
    judge,
    agents,
    terms: m,
  } = await participants()
  for (const p of [white, black, judge]) vm.svm.airdrop(p.publicKey, 2_000_000_000n)
  run(white, initMint(white.publicKey))
  for (const w of [white, black]) run(w, ...setupPlayer(w.publicKey, w.publicKey))
  const read = () => parseMatch(m.game, account(m.game))
  const balances = () => [...m.players.map(ata), m.vault].map((k) => Number(amount(k)) / 1e6)
  if (stage >= 0) run(white, createMatch(m))
  if (stage >= 1) run(black, joinMatch(m))
  if (stage >= 2) run(judge, startMatch(m))
  return { ...vm, white, black, judge, agents, m, read, balances }
}

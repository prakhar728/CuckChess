// Independent read-only verification. No local key files or verifier server required.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { Connection, PublicKey } from '@solana/web3.js'
import { replay as replayTable } from '../devnet/client.js'
import { verify } from '../verify.js'

const local = process.argv[2] === '--local'
const circle = process.argv[2] === '--usdc'
const { PROGRAM, MINT, FEE, ata, parseMatch, settlement } = circle
  ? await import('../devnet/wire.js')
  : await import('./client.js')
const document = JSON.parse(
  readFileSync(
    local
      ? new URL('../target/local-receipt.json', import.meta.url)
      : circle
        ? new URL('../public/usdc-proof.json', import.meta.url)
        : (process.argv[2] ?? new URL('../public/devnet.json', import.meta.url)),
  ),
)
assert.equal(document.cluster, local ? 'local' : 'devnet')
assert.equal(document.program, PROGRAM.toBase58())
assert.equal(document.mint, MINT.toBase58())
const conn = new Connection(
  local ? 'http://127.0.0.1:16899' : 'https://api.devnet.solana.com',
  'finalized',
)
if (!local) assert.equal(await conn.getGenesisHash(), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG')
const address = new PublicKey(document.match)
const sig = document.transactions.at(-1)
if (local) {
  for (let i = 0; i < 60; i++) {
    const status = (await conn.getSignatureStatuses([sig])).value[0]
    if (status?.confirmationStatus === 'finalized') break
    await wait(750)
  }
}
const match = parseMatch(address, await conn.getAccountInfo(address))
const replay = verify(document.receipt)
assert.equal(match.state, 3)
assert.equal(match.plies, replay.plies)
assert.equal(match.receipt, replay.hash)
assert.equal(
  match.result,
  document.receipt.record.result[0] === -1 ? 2 : document.receipt.record.result[0],
)
assert.equal(match.vault.toBase58(), document.vault)
const tx = await conn.getTransaction(sig, {
  commitment: 'finalized',
  maxSupportedTransactionVersion: 0,
})
assert.ok(tx, 'No finalized settlement transaction')
assert.equal(tx.meta.err, null)
const message = tx.transaction.message
const keys = message.staticAccountKeys
const signed = message.compiledInstructions
const game = document.receipt.record
assert.equal(match.id, game.id)
const expected = circle
  ? settlement(
      match,
      replayTable({ id: game.id, result: game.result, moves: game.moves.map(([move]) => move) }),
      document.vouchers,
    )
  : settlement({ ...match, state: 2 }, document.receipt, document.vouchers)
assert.equal(signed.length, expected.length)
for (const [i, ix] of expected.entries()) {
  const observed = signed[i]
  assert.equal(keys[observed.programIdIndex].toBase58(), ix.programId.toBase58())
  assert.deepEqual(Buffer.from(observed.data), ix.data)
  assert.deepEqual(
    Array.from(observed.accountKeyIndexes, (j) => keys[j].toBase58()),
    ix.keys.map((k) => k.pubkey.toBase58()),
  )
}
// Check the SPL token transfers in the settlement slot, even if the
// faucet or another player changes an account balance after this game.
const accounts = [...match.players.map(ata), match.vault]
const amounts = (lines) =>
  accounts.map((key) => {
    const line = lines.find((b) => keys[b.accountIndex].equals(key) && b.mint === document.mint)
    assert.ok(line)
    assert.equal(line.uiTokenAmount.decimals, 6)
    return BigInt(line.uiTokenAmount.amount)
  })
const before = amounts(tx.meta.preTokenBalances)
const after = amounts(tx.meta.postTokenBalances)
assert.equal(before[2], 2n * match.cap)
assert.equal(after[2], 0n)
const paid = replay.playPoints.map((n) => BigInt(n) * FEE)
for (let i = 0; i < 2; i++) {
  const potShare = match.result === 2 ? paid[i] : match.result === i ? paid[0] + paid[1] : 0n
  assert.equal(after[i] - before[i], match.cap - paid[i] + potShare)
}
const balances = after.map((n) => Number(n) / 1e6)
assert.deepEqual(balances, document.balances)
console.log(
  'Verified finalized ' + document.cluster + ' settlement',
  sig,
  '\nResult',
  document.receipt.record.result,
  '\nToken balances',
  balances,
)

// Resume the dedicated Devnet loader buffer. Never take an arbitrary RPC, mint or payer.
import { readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js'
import assert from 'node:assert/strict'
import { PROGRAM } from './client.js'
const file = (n) => readFileSync(new URL('../target/deploy/' + n, import.meta.url))
const signer = (n) => Keypair.fromSecretKey(Buffer.from(JSON.parse(file(n + '.json'))))
const payer = signer('test-payer'),
  buffer = signer('devnet-buffer').publicKey
const binary = file('cuckchess.so')
const loader = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111')
const connection = new Connection('https://api.devnet.solana.com', {
  commitment: 'confirmed',
  disableRetryOnRateLimit: true,
})
async function retry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      if (attempt >= 4 || !/429|503|502|fetch failed|time.?out|reset by peer/i.test(e.message)) throw e
      await wait(1500 * 2 ** attempt + Math.random() * 900)
    }
  }
}
assert.equal(
  await retry(() => connection.getGenesisHash()),
  'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
)
assert.ok(PROGRAM.equals(signer('cuckchess-keypair').publicKey))
async function missing() {
  const [a, program] = await retry(() => connection.getMultipleAccountsInfo([buffer, PROGRAM]))
  assert.ok(!program, 'Program is already deployed')
  assert.ok(a?.owner.equals(loader), 'No Devnet loader buffer')
  assert.equal(a.data.length, binary.length + 37)
  assert.equal(a.data.readUInt32LE(), 1)
  assert.equal(a.data[4], 1)
  assert.ok(a.data.subarray(5, 37).equals(payer.publicKey.toBuffer()), 'Incorrect buffer authority')
  const todo = []
  for (let offset = 0; offset < binary.length; offset += 1000) {
    const bytes = binary.subarray(offset, offset + 1000)
    if (!a.data.subarray(37 + offset, 37 + offset + bytes.length).equals(bytes))
      todo.push({ bytes, offset })
  }
  return todo
}
async function upload({ bytes, offset }, blockhash) {
  const header = Buffer.alloc(16)
  header.writeUInt32LE(1)
  header.writeUInt32LE(offset, 4)
  header.writeBigUInt64LE(BigInt(bytes.length), 8)
  const tx = new Transaction({ feePayer: payer.publicKey, recentBlockhash: blockhash })
  tx.add(
    new TransactionInstruction({
      programId: loader,
      keys: [
        { pubkey: buffer, isSigner: false, isWritable: true },
        { pubkey: payer.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([header, bytes]),
    }),
  )
  tx.sign(payer)
  const wire = tx.serialize()
  return retry(() =>
    connection.sendRawTransaction(wire, {
      skipPreflight: false,
      maxRetries: 2,
      preflightCommitment: 'confirmed',
    }),
  )
}
let pending = await missing()
console.log('Missing blocks', pending.length)
if (process.argv.includes('--probe') && pending.length) {
  const { blockhash } = await retry(() => connection.getLatestBlockhash())
  console.log('First block', await upload(pending[0], blockhash))
} else {
  for (let pass = 0; pending.length && pass < 4; pass++) {
    const start = pending.length
    while (pending.length) {
      const { blockhash } = await retry(() => connection.getLatestBlockhash())
      const batch = pending.splice(0, 45)
      const running = new Set()
      const sent = []
      for (const part of batch) {
        if (running.size >= 10) await Promise.race(running)
        const task = upload(part, blockhash)
          .then(
            (sig) => sent.push(sig),
            (e) => console.warn('Retry later', part.offset, e.message.slice(0, 120)),
          )
          .finally(() => running.delete(task))
        running.add(task)
        await wait(390)
      }
      await Promise.all(running)
      console.log('Submitted', sent.length, 'of', batch.length, 'remaining', pending.length)
      if (!sent.length) throw Error('No blocks accepted')
    }
    await wait(3000)
    pending = await missing()
    console.log('Remaining after readback', pending.length)
    if (pending.length >= start) throw Error('No buffer progress')
  }
  assert.equal(pending.length, 0)
  console.log('Verified every program byte on Devnet')
}

// Uses only a dedicated test payer and freshly generated match participants.
// Does not use a configured Solana CLI wallet, endpoint or environment key.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { Connection, Keypair, Transaction, SystemProgram } from '@solana/web3.js'
import { getAccount } from '@solana/spl-token'
import {
  PROGRAM,
  MINT,
  ata,
  createMatch,
  joinMatch,
  startMatch,
  settlement,
  initMint,
  parseMatch,
} from './client.js'
import { setupPlayer, participants } from './fixture.js'
import { play, referee } from './vouchers.js'
import assert from 'node:assert/strict'

const cluster = process.argv[2]
assert.ok(['local', 'devnet'].includes(cluster), 'Specify local or devnet')
const conn = new Connection(
  cluster === 'local' ? 'http://127.0.0.1:16899' : 'https://api.devnet.solana.com',
  'confirmed',
)
const genesis = await conn.getGenesisHash()
if (cluster === 'devnet') assert.equal(genesis, 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG')
else assert.notEqual(genesis, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2d')
const payer = Keypair.fromSecretKey(
  Uint8Array.from(
    JSON.parse(readFileSync(new URL('../target/deploy/test-payer.json', import.meta.url))),
  ),
)
const contract = await conn.getAccountInfo(PROGRAM)
assert.ok(contract?.executable, 'Deploy the compiled test program first')
const { wallets, judge, agents, terms } = await participants()
const txs = []
async function send(who, ...ixs) {
  const tx = new Transaction({ feePayer: payer.publicKey }).add(...ixs)
  const { blockhash } = await conn.getLatestBlockhash('confirmed')
  tx.recentBlockhash = blockhash
  tx.sign(...(who ? [payer, who] : [payer]))
  const signature = await conn.sendRawTransaction(tx.serialize(), {
    preflightCommitment: 'confirmed',
    maxRetries: 4,
  })
  console.log(cluster, signature)
  txs.push(signature)
  for (let attempt = 0; attempt < 45; attempt++) {
    await wait(cluster === 'local' ? 450 : 950)
    const status = (await conn.getSignatureStatuses([signature])).value[0]
    if (status?.err) throw Error(JSON.stringify(status.err))
    if (['confirmed', 'finalized'].includes(status?.confirmationStatus)) return
  }
  throw Error('Unconfirmed transaction ' + signature)
}
const read = async () => parseMatch(terms.game, await conn.getAccountInfo(terms.game))
if (!(await conn.getAccountInfo(MINT))) await send(null, initMint(payer.publicKey))
const rent =
  (await conn.getMinimumBalanceForRentExemption(271)) +
  (await conn.getMinimumBalanceForRentExemption(165))
await send(
  null,
  SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: terms.players[0], lamports: rent }),
  ...terms.players.flatMap((p) => setupPlayer(payer.publicKey, p)),
)
await send(wallets[0], createMatch(terms))
await send(wallets[1], joinMatch(terms))
await send(judge, startMatch(terms))
const m = await read()
assert.equal(m.state, 2)
const game = referee(m)
// Exercise the HTTP challenge and retry boundary on loopback. The only
// requests sent to the public RPC are the setup, start and settlement calls.
const http = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const out = await game.handle(
      new Request('http://127.0.0.1' + req.url, {
        method: 'POST',
        headers: req.headers,
        body: Buffer.concat(chunks),
      }),
    )
    res.writeHead(out.status, Object.fromEntries(out.headers))
    res.end(await out.text())
  } catch {
    res.writeHead(400)
    res.end()
  }
})
http.listen(0, '127.0.0.1')
await once(http, 'listening')
try {
  const post = async (request) => {
    const resource = new URL(request.url)
    const url = 'http://127.0.0.1:' + http.address().port + resource.pathname + resource.search
    return fetch(url, { method: 'POST', headers: request.headers, body: await request.text() })
  }
  for (const [ply, move] of ['f2f3', 'e7e5', 'g2g4', 'd8h4'].entries()) {
    const { paid } = await play(post, m, agents[ply % 2], { ply, move })
    console.log(move, 'pot', (paid[0] + paid[1]) / 10)
  }
} finally {
  http.close()
}
await send(judge, ...settlement(m, game.receipt(), game.latest()))
const balances = await Promise.all(
  [...m.players.map(ata), m.vault].map(
    async (key) => Number((await getAccount(conn, key, 'confirmed')).amount) / 1e6,
  ),
)
assert.deepEqual(balances, [44.8, 55.2, 0])
const result = await read()
assert.equal(result.receipt, game.receipt().sha256)
assert.equal(result.state, 3)
console.log('Settled', m.game.toBase58(), result.receipt, balances)

const evidence = {
  cluster,
  program: PROGRAM.toBase58(),
  mint: MINT.toBase58(),
  match: m.game.toBase58(),
  vault: m.vault.toBase58(),
  transactions: txs,
  balances,
  receipt: game.receipt(),
  vouchers: game.latest(),
}
writeFileSync(
  new URL('../target/' + cluster + '-receipt.json', import.meta.url),
  JSON.stringify(evidence, null, 2) + '\n',
)

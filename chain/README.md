# CuckChess escrow and x402 experiment

The ordinary queues use practice credits. Two separate Solana builds exercise settlement with valueless tokens. The default build uses its own faucet mint. The private table uses Circle’s Solana Devnet test mint. Neither deployment handles mainnet assets.

## Private Devnet table

The [Devnet program](https://explorer.solana.com/address/85PBmtYCPXipYqycvw1vU8qeeM7rCk4vK65h6xFsDyky?cluster=devnet) uses the `devnet-usdc` feature, disables both faucet instructions and pins mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` with six decimals. The server and client check the Solana Devnet genesis hash. Use only disposable test wallets.

The app builds wallet instructions locally. Its custom x402 flow uses an HTTP 402 challenge and cumulative batch vouchers up to 5 extra test USDC per side. The move signature binds the room, deadline, move number and UCI move. The referee checks legality and signs the result. The contract verifies the final cumulative authorizations, enforces the cap and pays only the two wallet owners. The referee can misreport the chess outcome or withhold service. There is no independent on-chain chess engine or external x402 facilitator. The program is upgradeable and unaudited. Settlement and timeout refunds require a submitted transaction. Solana transaction fees and rent do not count toward the pot or get reimbursed.

Run the commands below from the repository root after installing both sets of Node dependencies. Use a dedicated test payer at `target/deploy/test-payer.json`. The GitHub workflow shows the complete loopback validator setup, including the synthetic mint. Never use a real wallet.

- `cargo build-sbf --arch v3 --sbf-out-dir target/usdc -- --features devnet-usdc --locked` builds the program.
- `node chain/test-usdc.js local` checks deposits, cancellation, moves, settlement, the receipt and balances on the local validator.
- `node chain/test-usdc.js preflight` uses the hosted site, two disposable wallets and a disposable Devnet faucet recipient at `target/deploy/usdc-test.json`. It creates profiles and a private invite and prepares a transaction without submitting it.
- `node chain/test-usdc.js devnet` requires 20 free Circle Devnet USDC in the faucet recipient and Devnet SOL in the test payer. It uses two test seats persisted under the ignored `target/deploy` directory. It submits real Devnet transactions through the same program as the browser, with Vercel refereeing. It checks a cancellation, then a four-ply checkmate, the receipt and exact final balances.

The rest of this document describes the separate practice mint.

## Verify the public match

The [program](https://explorer.solana.com/address/HAhDniNzfPwKsHfFE9Rp4A8BaA59azopDEDPq9rWMEh3?cluster=devnet) was [deployed on Devnet](https://explorer.solana.com/tx/2jr5w4qy1V6JX5gCPL71cYqGEpy48GhHR1n47mfs6iEa3FssAERiNSMw158HtbAp9u1oexernDidQfy1gTdNjn2Y?cluster=devnet). Two disposable test players signed the same 10-token cap. Each started with 50 and committed 5 at entry. The moves 1. f3 e5 2. g4 Qh4# added 0.40. The [settlement](https://explorer.solana.com/tx/3jkqQ1ioURZS6F5eRuCh7z6cFXcaSM6Dds6rREGW8MJcjNYc8niv3sM2JwvMXT5jeooqcNxm8EaGA4sY1ypg1PYU?cluster=devnet) paid Black the 10.40 pot and returned each side’s unused 4.80. The final balances were White 44.80, Black 55.20 and vault 0.00.

The [match account](https://explorer.solana.com/address/C5AaQPWymREYNHLiJtCdfcxjco1VwJTW5newsmPjA4ng?cluster=devnet) stores the SHA-256 digest of the game record. The [saved evidence](../public/devnet.json) also includes the transaction signatures and two cumulative vouchers. To verify against finalized Devnet data, run these commands from the repository root with Node 24.

```sh
npm ci --ignore-scripts
npm ci --prefix chain --ignore-scripts
node chain/verify-devnet.js
```

This read-only check replays the moves, compares the program-owned account with the receipt, reconstructs both Ed25519 instructions and the settlement, and verifies each token account’s change in the settlement transaction. It needs no keys. Devnet history may expire or reset. The browser replay checks the pinned evidence and recomputes the game record locally, without querying a live RPC.

## Run the local proof

Use Node 24, Rust, and the Solana CLI with cargo-build-sbf (tested with Agave 4.3.2, platform tools 1.57). From the repository root run

```sh
npm ci --ignore-scripts
npm ci --prefix chain --ignore-scripts
cargo test --locked
cargo build-sbf --arch v0 -- --locked
npm --prefix chain test
npm --prefix chain run demo
```

LiteSVM executes the compiled program with real SPL Token instructions, transaction signatures, Clock sysvar and native Ed25519 signature checks. The tests create ephemeral accounts and do not access your Solana CLI wallet or the network. A separate integration test routes x402 headers through a loopback HTTP server.

## How a match works

1. The first player chooses the opponent, match ID, referee, cap and a dedicated session public key, signs and deposits the cap. The second player signs the same cap and referee and supplies a different session key. The program derives a separate vault for each match. Only a call by the agreed referee starts a fully funded game.
2. Entry commits 5 tokens from each deposit. There is no second deposit. At each legal ply the referee requests a voucher for 0.10. A client verifies the quote against its local terms. The latest signed cumulative amount for each seat covers that seat's moves. A separate signature over game address, deadline, ply and UCI move prevents move substitution. No further voucher is required at the cap. The move signature remains mandatory.
3. The referee replays the chess receipt and signs settlement. Native Ed25519 instructions verify the final vouchers. The program checks the exact public keys, amount for each side, channel addresses, expiry, action order and payout accounts. The winning player receives the pot plus their remaining deposit. Draws return both deposits. The account records the receipt digest and becomes terminal.
4. A creator can cancel a waiting match before the opponent joins. Anyone can submit a refund after the 180-second funding window or one-hour play window. The refund goes to the players. A lost referee or lost voucher can therefore delay recovery until expiry. Time runs independently of the browser game clock.

## Integration boundary

The example uses @x402/core v2 header codecs and @x402/svm batch-settlement voucher signing, encoding, validation and channel derivation. It uses a **custom settlement program**. The match PDA occupies the payee field in channel derivation. The practice escrow supplies backing directly and the referee pays transaction fees. There is no second merchant channel, third-party facilitator, or general-purpose x402 settlement API. The demo resource URL is a logical identifier. The HTTP test transports the same headers over localhost.

The referee is trusted for the result, termination reason and final ply count. A dishonest referee could submit an earlier valid voucher or falsely adjudicate a resignation. The program does not verify chess or prove the supplied hash represents the true game. The example referee keeps its latest vouchers in memory. A production integration needs durable voucher retention, a per-game session rotation policy, independent adjudication or a dispute mechanism and security review. Settled game and vault accounts remain allocated as replay protection. The mint is freely issued and has no cash value.

## Validator and Devnet checks

The SDK in client.js builds the Anchor instructions and verifies the match account discriminator, owner, mint and PDA. The payer file below must be a dedicated disposable test key. It is ignored by Git. Keep all keys private.

```sh
# Build for current validators. The LiteSVM tests above use the older v0 format.
cargo build-sbf --arch v3 --sbf-out-dir target/v3 -- --locked
# On a fresh checkout only, skip this step if the dedicated payer already exists.
solana-keygen new --silent --no-bip39-passphrase -o target/deploy/test-payer.json
solana-test-validator --ledger target/test-ledger --bind-address 127.0.0.1 --rpc-port 16899 --faucet-port 16901 --mint "$(solana-keygen pubkey target/deploy/test-payer.json)" --bpf-program HAhDniNzfPwKsHfFE9Rp4A8BaA59azopDEDPq9rWMEh3 target/v3/cuckchess.so
# In a second terminal, from the same checkout
npm --prefix chain run demo:local
node chain/verify-devnet.js --local
```

For an already deployed Devnet program, fund the dedicated test payer with Devnet SOL and run `npm --prefix chain run demo:devnet`. The script pins the RPC and checks the genesis hash. It creates disposable participants and a match, sponsors account rent and fees, verifies both SPL balances and the receipt hash, and writes public evidence to target/devnet-receipt.json. This is an explicit test transaction run. CI never deploys or uses these keys.

upload.js is a recovery utility for the original uploader. It only writes missing bytes to the matching loader buffer on Devnet, checks authority and reads the whole binary back. It cannot finalize deployment. The generated local program key on a fresh checkout is not the original program authority.

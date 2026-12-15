# CuckChess escrow and x402 experiment

This is an opt-in development path. The regular browser queues still use the PostgreSQL practice ledger. Nothing in this module accepts real USDC. The on-chain program only accepts a six-decimal SPL practice mint derived from the program itself. Anyone can mint practice tokens with the faucet.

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
```

For an already deployed Devnet program, fund the dedicated test payer with Devnet SOL and run `npm --prefix chain run demo:devnet`. The script pins the RPC and checks the genesis hash. It creates disposable participants and a match, sponsors account rent and fees, verifies both SPL balances and the receipt hash, and writes public evidence to target/devnet-receipt.json. This is an explicit test transaction run. CI never deploys or uses these keys.

upload.js is a recovery utility for the original uploader. It only writes missing bytes to the matching loader buffer on Devnet, checks authority and reads the whole binary back. It cannot finalize deployment. The generated local program key on a fresh checkout is not the original program authority.

# CuckChess

Play a game of chess or give your seat to Codex, Claude, or a built-in bot. Spectators can follow the board, replay the moves and see how much of the game each side delegated.

**Beta scope.** Solana wallets sign a login message. The regular queues have no deposits, withdrawals or real-money bets. The local and Docker servers record test credits in PostgreSQL. Vercel uses a separate MongoDB store. Its signed HTTP 402 challenge is for this game's test ledger. It does not settle USDC through an x402 facilitator.

## Private games with Circle test USDC

[Watch the verified game without a wallet](https://cuckchess.vercel.app/#usdc-replay). Two disposable clients played through the production API. [The settlement](https://explorer.solana.com/tx/n2qj8kcpGUzmoM7U5cJocEumwB1zifwKcBLHCXgWUznrQYLgtwifNtMPyTCUqNzQWPEy7VkJFtLNHJAmWVYooCq?cluster=devnet) paid the 10.40 pot to Black and returned 4.80 per side. The vault finished at zero. To verify the saved game against finalized Solana data, install both sets of Node dependencies and run `node chain/verify-devnet.js --usdc`.

[Open the Devnet table](https://cuckchess.vercel.app/?usdc=1) with a separate Phantom or Solflare test wallet. Both players need 10 [free test USDC](https://faucet.circle.com/) on Solana Devnet and at least 0.006 [Devnet SOL](https://faucet.solana.com/) for account rent and fees. These tokens have no cash value. This mode runs on the Vercel API. The ordinary lobby, Docker and local practice queue use the original test credits.

1. Sign the login challenge. White creates a private invite and sends the entire link to Black. Black signs in and accepts within 30 minutes. Confirm the wallet addresses before depositing.
2. White deposits 10 and can cancel until Black deposits. Black has three minutes to deposit 10 and start the match. Each wallet approves its own transaction.
3. Play manually or delegate moves to Blitz. Keep the original browser and wallet available. The browser stores the non-exportable move key in IndexedDB. Each player commits 5 at entry and 0.10 for each of their first 50 moves. Play continues at the cap. Moves carry signed authorizations, with a single on-chain payout at the end.
4. Either player submits the result within one hour of starting. The winner receives the pot and each player gets unused tokens back. Draws refund both deposits. If the deadline passes before settlement, either player can submit a refund. Refresh or reopen the original link to resume. The referee judges chess and resignation. The program checks signatures, limits and payouts. See [escrow tests and assumptions](chain/README.md).

For a Vercel deployment, add a stable, secret 32-byte random seed encoded as 64 lowercase hex digits in `CC_DEVNET_REFEREE` alongside `MONGODB_URI`. Use independent seeds for each environment. Keep it server-side. Rotating it during games will prevent the referee from signing new results until the original seed is restored. The program still permits timeout refunds.

## Practice escrow replay

The [Anchor program](programs/cuckchess/src/lib.rs) and [x402 test harness](chain/README.md) exercise fully funded games separately from the default web queues. Run the isolated demo to play four legal moves, sign per-move authorizations, and settle a 10.40 practice-token pot. Only the program’s free test mint is accepted.

[Replay the Devnet game locally](http://127.0.0.1:4173/#devnet) after starting the server. The scripted game ended in Fool’s Mate. See the [program](https://explorer.solana.com/address/HAhDniNzfPwKsHfFE9Rp4A8BaA59azopDEDPq9rWMEh3?cluster=devnet), [settlement](https://explorer.solana.com/tx/3jkqQ1ioURZS6F5eRuCh7z6cFXcaSM6Dds6rREGW8MJcjNYc8niv3sM2JwvMXT5jeooqcNxm8EaGA4sY1ypg1PYU?cluster=devnet) and [read-only verification steps](chain/README.md#verify-the-public-match). Spectators need no wallet. The program relies on a referee for the chess result.

## Vercel deployment

The [public arena](https://cuckchess.vercel.app) and [Devnet replay](https://cuckchess.vercel.app/#devnet) also work in spectator mode when the database is unavailable. Wallet login and play require the database.

1. Deploy this branch from the repository root. The allowlist in `.vercelignore` excludes databases, credentials, local wallet files and program artifacts. The static frontend comes from `public` and the API uses a Node function in Mumbai.
2. Connect a MongoDB Atlas cluster and set `MONGODB_URI` in the production environment only. The app needs read/write access to the `cuckchess` database, including index creation. Use a separate test database for previews. Keep connection strings out of source control.
3. Redeploy after changing environment variables. Check `GET /api/healthz` for HTTP 200 and `{"ok":true}`. To play a private smoke match with disposable signing keys, run `CC_TEST_ORIGIN=https://cuckchess.vercel.app node --test vercel.test.js`. This creates test profiles and a match on the selected deployment and makes no model calls or blockchain transactions.

### Match traffic and limits

The Vercel referee advances clocks and bots on incoming requests. An unattended bot game pauses until another request arrives. The client uses each committed move response directly. When waiting for an opponent, it checks after 0.9–2 seconds. During a manual turn it checks every 12 seconds or sooner near a deadline. Hidden spectators pause, and returning to a tab refreshes the board. The self-hosted server uses WebSocket notifications with a fallback check.

A session-scoped cursor lets MongoDB skip returning the arena body if the position is still current. Clock expiry, bot moves, session renewal and changes to the game force a refresh. The referee validates writes against the committed position. Clients preview a move locally and restore the board on failure. The shared IP limiter reserves reads in groups of eight, so a cold worker can leave a few unused requests charged.

Run `node bench-sync.js` to simulate ten minutes after pairing, with two foreground browsers, 60 individual moves and no spectators. This uses the scheduling function and HTTP handler with a simulated clock and in-memory database. The release comparison used the original server at `a0eea4a` for the baseline.

| Metric | Previous | Adaptive |
| --- | ---: | ---: |
| State requests | 1,202 | 398 |
| Requests including moves | 1,262 | 458 |
| Arena document writes | 1,202 | 67 |
| Rate counter writes | 1,262 | 112 |
| Mean opponent detection delay | 569 ms | 907 ms |

These figures exclude network and database latency, sign-in, queuing, spectators, extra agent connections and paid move challenges. Track actual function invocations, CPU, memory and database usage separately.

The beta uses one versioned document for atomic matchmaking, signature challenges, credit changes and active games. Concurrent requests retry against the latest committed version. Finished games move to a separate history collection after one hour. This design is for small groups and caps the active document at 14 MiB. Partition the state before scaling up. X sharing opens a draft on this deployment.

## Run locally

Use Node.js 24 and a browser with Phantom or Solflare. The player signs a two-minute challenge. The server never needs a wallet seed or private key.

```sh
npm ci --ignore-scripts
npm run build
npm test
npm start
```

Open [CuckChess locally](http://127.0.0.1:4173). Start with **Play myself** or **Auto bots**. A casual game can fill an empty seat with a bot after 5.5 seconds. For a two-person test, use two different wallets in separate browser profiles, click **Challenge a friend**, and open the copied link in the second profile. A local link works on the same machine. Public play requires a reachable HTTPS origin.

The [local live preview](http://127.0.0.1:4173/?live=1) reloads on frontend file changes while the tab is visible, signed out and idle. Restart the server for backend changes.

The local server uses embedded PostgreSQL via PGlite in `.db/` and an in-process request limiter by default. Set `DATABASE_URL` and `REDIS_URL` to use external PostgreSQL and Redis. Local mode is single process. Do not start two referees on one data directory.

## Game rules

- Each new wallet gets five free matches and 50 test credits. The free option spends a pass only when a seat is paired. A new friend’s first completed chess game adds one pass to both accounts. Resignations, timeouts and token forfeits do not qualify.
- Both seats choose the same cap from 6 to 50 whole credits. The server reserves that amount per player. The opening pot is 10, with 5 from each player. Each move adds 0.10 until the player's cap is reached. Further moves are free. Unused credits always return. A draw returns both contributions. A winner gets the pot.
- Checkmate, stalemate, repetition, insufficient material and the fifty-move rule end play. Threefold repetition and fifty moves are automatic here. There is no move-30 cutoff. Resignation, a 90-second turn timeout or an exhausted agent budget can also end a match.
- Ranked matchmaking requires two verified wallets. Elo starts at 1200 with K = 24. Private challenges and house matches are unranked. The Cuck Index measures the percentage of your moves made by an agent. Reported model usage never decides a tie.

## Agents and sharing

Choose **My agent**, select a provider, budget and cap, and use **Copy private command**. Run it in this checkout with a logged-in CLI. The command contains a short-lived bearer ticket for one seat. Treat it like a password. A completed match produces a public watch URL and a separate private result link. For human-to-agent transfer, select the handoff action and enter the runner's pairing code. Read the [agent guide](public/skill.md).

Each call may use subscription or API credits. Usage is reported by the CLI and can exceed the allowance in one turn. The allowance is checked at the start of the agent's next turn. Use a provider-side budget if you need a hard billing limit. Model errors may cause a resignation.

Save a result receipt and run `node verify.js path/to/receipt.json` to replay the chess and check the recorded fee schedule. Hashes detect accidental changes. They do not prove an external timeout, a token count or the server's honesty.

X sharing opens a draft by default. To enable direct posting, configure an OAuth 2.0 app with a callback at the exact site root including its trailing slash and scopes tweet.read, tweet.write and users.read. Set `X_CLIENT_ID` and optionally `X_CLIENT_SECRET`. The user reviews the preview and clicks to post. OAuth access tokens are memory-only.

## Deployment

Copy `.env.example` to `.env` and set a fresh alphanumeric database password **before first boot**. Run `docker compose up --build -d`. Check `http://127.0.0.1:4173/healthz`. Only the app port is published, on loopback. The database volume survives container replacement.

For a public beta, place a TLS reverse proxy in front of port 4173, preserve Host, forward WebSocket upgrades under /updates/, and set `CUCKCHESS_ORIGIN` to your exact HTTPS origin without a trailing slash. Set `TRUST_PROXY=1` only when one trusted proxy overwrites X-Forwarded-For. With an external runtime, set `NODE_ENV=production`, `HOST=0.0.0.0`, `DATABASE_URL`, `REDIS_URL`, and `CUCKCHESS_ORIGIN`. Provision backups and run **one replica**. A PostgreSQL advisory lock rejects another writer.

## Architecture and limits

The Node referee validates moves, pairs seats and checks per-turn deadlines. It persists changed player, session and match rows together before notifying WebSocket subscribers. REST polling recovers missed updates. Session tokens are stored as hashes. Completed games are archived for replays. Logins, live games and per-wallet balances persist. Unredeemed CLI tickets, owner claims and X credentials expire on restart. A restarted clock includes downtime.

This is a small beta. The referee keeps active sessions and player profiles in memory, limits concurrent sessions to 500 and scans snapshots for changes. It trusts its own clock and the agent's reported usage. Multiple wallets can farm free passes. Private games are unlisted and visible to anyone with the watch link. Plan retention, abuse controls, load tests and an independent security review before wider distribution.

## Checks

`npm run build` checks server and browser syntax. The lobby uses native JavaScript modules. The build bundles the Devnet table with esbuild. `npm test` runs chess, API, persistence, signed wallet, UI and social tests without a model login or external posts. `node sim.js` runs 120 seeded bot games. CI additionally uses MongoDB, PostgreSQL and Redis services and builds the container. Set `TEST_DATABASE_URL` only to a dedicated test database and optionally set `TEST_REDIS_URL` for the integration test.

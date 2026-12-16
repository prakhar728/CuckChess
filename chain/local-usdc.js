// Seed the canonical Devnet address on a private loopback validator only.
// The local mint authority is the disposable validator payer.
import { MintLayout } from '@solana/spl-token'
import { PublicKey } from '@solana/web3.js'
import { writeFileSync } from 'node:fs'
const data = Buffer.alloc(MintLayout.span)
MintLayout.encode(
  {
    mintAuthorityOption: 1,
    mintAuthority: new PublicKey(process.argv[2]),
    supply: 0n,
    decimals: 6,
    isInitialized: true,
    freezeAuthorityOption: 0,
    freezeAuthority: PublicKey.default,
  },
  data,
)
writeFileSync(
  'target/local-usdc.json',
  JSON.stringify({
    pubkey: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    account: {
      lamports: 2000000,
      data: [data.toString('base64'), 'base64'],
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      executable: false,
      rentEpoch: 0,
      space: 82,
    },
  }),
)

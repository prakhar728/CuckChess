import { build } from 'esbuild'
await build({
  entryPoints: ['devnet/table.js'],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  outfile: 'public/usdc.js',
  minify: true,
  legalComments: 'inline',
  inject: ['devnet/buffer.js'],
  define: { 'process.env.NODE_ENV': '"production"' },
})

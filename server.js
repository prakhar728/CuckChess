import { pathToFileURL } from 'node:url'
export { arena, handler, digest } from './arena.js'
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { boot } = await import('./runtime.js')
  await boot()
}

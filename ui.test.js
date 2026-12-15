import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { generateKeyPairSync, sign, webcrypto } from 'node:crypto'
import { JSDOM } from 'jsdom'
import bs58 from 'bs58'
import { startServer } from './runtime.js'
import { setTimeout as wait } from 'node:timers/promises'

test(
  'wallet sign-in, matchmaking, signed manual play, delegation and replay from the browser UI',
  { timeout: 25000 },
  async (t) => {
    const server = await startServer({ dir: 'memory://', port: 0, options: { wait: 200, pace: 400 } })
    t.after(() => server.stop())
    const url = 'http://127.0.0.1:' + server.port
    const { window: w } = new JSDOM(readFileSync('public/index.html', 'utf8'), {
      url,
      runScripts: 'outside-only',
    })
    t.after(() => w.close())
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const publicAddress = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32))
    Object.defineProperty(w, 'crypto', { value: webcrypto })
    const send = globalThis.fetch
    Object.assign(w, {
      TextEncoder,
      matchMedia: () => ({ matches: true }),
      confirm: () => true,
      fetch: (path, opts) => send(url + path, opts),
      solana: {
        connect: async () => ({ publicKey: publicAddress }),
        signMessage: async (bytes) => ({ signature: sign(null, bytes, privateKey) }),
      },
    })
    const $ = (selector) => w.document.querySelector(selector)
    async function until(fn) {
      for (let i = 0; i < 130; i++) {
        if (fn()) return
        await wait(40)
      }
      throw Error($('#panel').textContent + ' / ' + $('#toast').textContent)
    }
    // Use real browser modules so a missing import fails the test.
    for (const name of [
      'window',
      'document',
      'location',
      'history',
      'sessionStorage',
      'localStorage',
      'matchMedia',
      'fetch',
      'confirm',
      'navigator',
      'Image',
      'WebSocket',
    ]) {
      const old = Object.getOwnPropertyDescriptor(globalThis, name)
      Object.defineProperty(globalThis, name, { value: w[name], configurable: true, writable: true })
      t.after(() => {
        if (old) Object.defineProperty(globalThis, name, old)
        else delete globalThis[name]
      })
    }
    const schedule = globalThis.setInterval,
      timers = []
    globalThis.setInterval = (...args) => {
      const id = schedule(...args)
      timers.push(id)
      return id
    }
    t.after(() => {
      timers.forEach(clearInterval)
      globalThis.setInterval = schedule
    })
    await import('./public/app.js')
    await until(() => $('#join'))
    assert.match($('#join').textContent, /Connect wallet/)
    $('#join').click()
    await until(() => $('#identity').textContent.includes('Sign out'))
    $('[data-pts="100"]').click()
    $('#join').click()
    await until(
      () =>
        $('#delegate') &&
        $('#timer') &&
        [...w.document.querySelectorAll('[data-at]')].some((e) => e.dataset.at === '52'),
    )
    await until(() => $('#panel').textContent.includes('Select a piece'))
    const white = $('#panel h1').textContent.includes('Human') && $('#log').textContent.includes('…')
    const [a, b] = white ? [52, 36] : [12, 28]
    $('[data-at="' + a + '"]').click()
    assert.ok($('[data-at="' + b + '"]').classList.contains('target'))
    $('[data-at="' + b + '"]').click()
    await until(() => $('#panel').textContent.includes('5.10 / 10.00'))
    $('#delegate').click()
    await until(() => $('#nudge'))
    $('#fold').click()
    await until(() => $('#again'))
    assert.ok($('#seek'))
    assert.ok($('#shareX'))
    $('#again').click()
    assert.ok($('#join'))
  },
)

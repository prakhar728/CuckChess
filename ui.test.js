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
    const requests = []
    let refuseFirstMove = true
    Object.assign(w, {
      TextEncoder,
      matchMedia: () => ({ matches: true }),
      confirm: () => true,
      fetch: (path, opts) => {
        requests.push(path)
        if (refuseFirstMove && path === '/api/move') {
          refuseFirstMove = false
          return Promise.resolve(Response.json({ error: 'Retry this move' }, { status: 400 }))
        }
        return send(url + path, opts)
      },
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
    bindBrowser(t, w)
    await import('./public/app.js')
    await until(() => $('#join'))
    assert.match($('#join').textContent, /Connect wallet/)
    assert.deepEqual(requests, [])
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
    assert.match($('#tag').textContent, /Confirming move/)
    await until(() => $('#toast').textContent.includes('Retry this move'))
    assert.match($('#tag').textContent, /In play/)
    assert.ok(!$('#panel').textContent.includes('5.10 / 10.00'))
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

function bindBrowser(t, w) {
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
}

for (const circle of [false, true])
  for (const altered of [false, true]) {
    test(
      (circle ? 'Circle USDC · ' : 'Practice · ') +
        (altered
          ? 'Devnet replay rejects altered moves'
          : 'Devnet spectator sees the settlement and can replay every charge without a wallet'),
      async (t) => {
        const { window: w } = new JSDOM(readFileSync('public/index.html', 'utf8'), {
          url: 'http://127.0.0.1/' + (circle ? '#usdc-replay' : '#devnet'),
          runScripts: 'outside-only',
        })
        t.after(() => w.close())
        const path = circle ? '/usdc-proof.json' : '/devnet.json'
        const data = JSON.parse(readFileSync('public' + path, 'utf8'))
        if (altered) data.receipt.record.moves[0][3] = 20
        const requests = []
        w.fetch = async (path) => {
          requests.push(path)
          return Response.json(data)
        }
        w.matchMedia = () => ({ matches: true })
        bindBrowser(t, w)
        await import('./public/app.js?replay=' + altered + circle)
        const $ = (selector) => w.document.querySelector(selector)
        for (
          let i = 0;
          i < 100 && !$('#proofAmount') && !$('#panel').textContent.includes('unavailable');
          i++
        )
          await wait(15)
        assert.deepEqual(requests, [path])
        if (altered) {
          assert.match($('#panel').textContent, /Replay unavailable/)
          assert.equal($('#proofLinks'), null)
          return
        }
        assert.equal($('#proofStatus')?.textContent, 'Checkmate · Black wins', $('#panel').textContent)
        assert.equal(
          $('#proofLinks a').href,
          'https://explorer.solana.com/tx/' + data.transactions.at(-1) + '?cluster=devnet',
        )
        assert.deepEqual(
          [...w.document.querySelectorAll('#proofBalances span')].map((x) => x.textContent),
          circle
            ? ['White 4.80', 'Black 15.20', 'Vault 0.00']
            : ['White 44.80', 'Black 55.20', 'Vault 0.00'],
        )
        assert.equal($('#next').disabled, true)
        assert.ok($('.cell.checked'))
        for (const n of [4, 3, 2, 1, 0]) {
          assert.equal($('#proofAmount').textContent, 'Pot · 10.' + n + '0')
          $('#prev').click()
        }
        assert.equal($('#prev').disabled, true)
        assert.equal($('.cell.checked'), null)
        $('#next').click()
        assert.equal($('#proofAmount').textContent, 'Pot · 10.10')
      },
    )
  }

test('Devnet invite shows a board, test-only terms and a hard wallet gate', async (t) => {
  await import('./devnet/build.js')
  const { window: w } = new JSDOM(readFileSync('public/index.html', 'utf8'), {
    url: 'https://cuckchess.vercel.app/?usdc=1#' + 'f'.repeat(32),
    runScripts: 'outside-only',
  })
  t.after(() => w.close())
  w.matchMedia = () => ({ matches: true })
  let count = 0
  w.fetch = async () => {
    count++
    throw Error('No wallet')
  }
  bindBrowser(t, w)
  await import('./public/app.js?test=table')
  const get = (id) => w.document.getElementById(id)
  for (let i = 0; i < 100 && !get('usdcTitle'); i++) await wait(15)
  assert.match(get('panel').textContent, /You’re invited/, get('panel').textContent)
  assert.match(get('panel').textContent, /no cash value/)
  assert.equal(get('board').querySelectorAll('[data-at]').length, 64)
  get('cmd0').click()
  await wait(5)
  assert.match(get('usdcNotice').textContent, /Phantom or Solflare/)
  assert.equal(count, 0)
})

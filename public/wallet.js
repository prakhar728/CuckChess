// Closed local play economy. These signatures cannot authorize Solana transfers.
// One unit is 0.10 test credits. Nothing leaves this application.
export const entry = 50
export const validCap = (n) =>
  Number.isSafeInteger(n) && (n === 0 || (n >= 60 && n <= 500 && n % 10 === 0))
export const cost = (cap, ply) => (entry + Math.floor(ply / 2) < cap ? 1 : 0)
export const credits = (units) => (units / 10).toFixed(2)
export const units = (s) => Uint8Array.from(atob(s), (v) => v.charCodeAt(0))
export const b64 = (arr) => btoa(String.fromCharCode(...new Uint8Array(arr)))
export async function createWallet() {
  const keys = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
  return {
    address: b64(await crypto.subtle.exportKey('raw', keys.publicKey)),
    async sign(challenge, expected) {
      const q = JSON.parse(atob(challenge))
      for (const k of ['id', 'ply', 'move', 'tokens'])
        if (q[k] !== expected[k]) throw Error('Move quote mismatch')
      if (
        q.domain !== 'cuckchess:play:v1' ||
        q.asset !== 'PTS' ||
        q.amount !== cost(expected.cap, expected.ply) ||
        q.cap !== expected.cap ||
        !validCap(q.cap) ||
        q.amount <= 0 ||
        q.to !== 'pot:' + q.id ||
        q.from !== this.address
      )
        throw Error('Invalid point charge')
      return b64(await crypto.subtle.sign('Ed25519', keys.privateKey, units(challenge)))
    },
  }
}
export async function submit(request, body, wallet, cap) {
  let res = await request('move', body)
  if (res.status === 402) {
    const required = res.headers.get('payment-required')
    const proof = await wallet.sign(required, { ...body, cap })
    res = await request('move', body, { 'PAYMENT-SIGNATURE': proof })
    if (res.ok && !res.headers.has('payment-response')) throw Error('Missing play receipt')
  }
  const payload = await res.json()
  if (!res.ok) throw Error(payload.error)
  return payload
}

// Compare the whole login statement before passing any bytes to the provider.
export function validateLogin(message, origin, address) {
  const head =
    origin +
    ' wants you to sign in to CuckChess.\n' +
    address +
    '\nAuthentication only. No spending permission.\nNonce: '
  if (
    typeof message !== 'string' ||
    !message.startsWith(head) ||
    !/^[a-f0-9]{48}\nExpires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(
      message.slice(head.length),
    )
  )
    throw Error('Unexpected sign-in message')
}

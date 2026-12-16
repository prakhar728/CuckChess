import { randomBytes, createPublicKey, verify } from 'node:crypto'
import bs58 from 'bs58'
export function publicKey(bytes) {
  if (bytes.length !== 32) throw Error('Invalid wallet')
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(bytes).toString('base64url') },
    format: 'jwk',
  })
}
export function challenge(u, address, origin) {
  if (
    typeof address !== 'string' ||
    !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ||
    bs58.decode(address).length !== 32
  )
    throw Error('Invalid Solana address')
  const expires = Date.now() + 120000
  const message = [
    origin + ' wants you to sign in to CuckChess.',
    address,
    'Authentication only. No spending permission.',
    'Nonce: ' + randomBytes(24).toString('hex'),
    'Expires: ' + new Date(expires).toISOString(),
  ].join('\n')
  u.login = { message, expires, address }
  return { message, expires }
}
export function authenticate(u, signature) {
  const login = u.login
  delete u.login
  if (
    !login ||
    login.expires < Date.now() ||
    typeof signature !== 'string' ||
    !verify(
      null,
      Buffer.from(login.message),
      publicKey(bs58.decode(login.address)),
      Buffer.from(signature, 'base64'),
    )
  )
    throw Error('Sign-in failed. Request a new challenge.')
  return login.address
}

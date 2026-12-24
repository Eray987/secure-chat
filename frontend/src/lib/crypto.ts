/**
 * All cryptography runs in the browser via the Web Crypto API.
 *
 * Password  --PBKDF2(600k, SHA-256)-->  512 bits
 *   first 256 bits  -> "auth key", sent to the server (which Argon2-hashes it)
 *   last 256 bits   -> "wrap key", never leaves the browser; encrypts our private key
 *
 * Identity: one ECDH P-256 key pair per user. The private key is stored on the
 * server only in wrapped (AES-GCM encrypted) form, so the user can log in from
 * any browser while the server still cannot read it.
 *
 * Conversation: ECDH(my private, peer public) -> HKDF-SHA256 ->
 *   AES-GCM-256 key for messages, and an HMAC key for spam "repeat tags".
 */

export type PublicJwk = { kty: 'EC'; crv: 'P-256'; x: string; y: string }
export type WrappedKey = { iv: string; ct: string }
export type ConversationKeys = { aes: CryptoKey; hmac: CryptoKey }

const subtle = globalThis.crypto.subtle
const enc = new TextEncoder()
const dec = new TextDecoder()
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const
const PBKDF2_ITERATIONS = 600_000
const WRAP_AAD = enc.encode('securechat-v2/private-key')

export function toB64(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const sha256 = async (data: Uint8Array<ArrayBuffer>) => new Uint8Array(await subtle.digest('SHA-256', data))

export async function deriveFromPassword(username: string, password: string) {
  // A per-user deterministic salt lets any browser re-derive the same keys from the password.
  const salt = await sha256(enc.encode(`securechat-v2|${username.trim().toLowerCase()}`))
  const base = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = new Uint8Array(
    await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, base, 512),
  )
  const authKey = toB64(bits.slice(0, 32))
  const wrapKey = await subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt'])
  bits.fill(0)
  return { authKey, wrapKey }
}

export async function createIdentity(wrapKey: CryptoKey) {
  const pair = await subtle.generateKey(ECDH, true, ['deriveBits'])
  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey)
  const iv = randomBytes(12)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: WRAP_AAD }, wrapKey, pkcs8)
  const jwk = await subtle.exportKey('jwk', pair.publicKey)
  const publicKey: PublicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! }
  // Re-import as non-extractable: from here on, page scripts cannot read the raw private key.
  const privateKey = await subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveBits'])
  return { publicKey, privateKey, wrapped: { iv: toB64(iv), ct: toB64(ct) } satisfies WrappedKey }
}

export async function unwrapIdentity(wrapKey: CryptoKey, wrapped: WrappedKey): Promise<CryptoKey> {
  const pkcs8 = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(wrapped.iv), additionalData: WRAP_AAD },
    wrapKey,
    fromB64(wrapped.ct),
  )
  return subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveBits'])
}

/**
 * Password change: open the wrapped private key with the old password's wrap key and lock it
 * again with the new one. The key pair itself doesn't change, so old messages stay readable and
 * contacts' safety codes stay the same. Throws if the old password is wrong.
 */
export async function rewrapIdentity(oldWrapKey: CryptoKey, newWrapKey: CryptoKey, wrapped: WrappedKey): Promise<WrappedKey> {
  const pkcs8 = new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(wrapped.iv), additionalData: WRAP_AAD }, oldWrapKey, fromB64(wrapped.ct)),
  )
  const iv = randomBytes(12)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: WRAP_AAD }, newWrapKey, pkcs8)
  pkcs8.fill(0)
  return { iv: toB64(iv), ct: toB64(ct) }
}

export async function conversationKeys(
  myPrivate: CryptoKey,
  myId: string,
  peerId: string,
  peerPublic: PublicJwk,
): Promise<ConversationKeys> {
  const pub = await subtle.importKey('jwk', { ...peerPublic, ext: true }, ECDH, true, [])
  const shared = await subtle.deriveBits({ name: 'ECDH', public: pub }, myPrivate, 256)
  const hkdf = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  const salt = enc.encode([myId, peerId].sort().join('|'))
  const info = (label: string) => ({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(label) })
  const aes = await subtle.deriveKey(info('securechat-v2/messages'), hkdf, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const hmac = await subtle.deriveKey(info('securechat-v2/repeat-tag'), hkdf, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, [
    'sign',
  ])
  return { aes, hmac }
}

// The sender->recipient direction is bound as associated data, so a ciphertext
// cannot be replayed as if it had been sent the other way.
const aadFor = (senderId: string, recipientId: string) => enc.encode(`${senderId}>${recipientId}`)

export async function encryptMessage(keys: ConversationKeys, senderId: string, recipientId: string, text: string) {
  const iv = randomBytes(12)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadFor(senderId, recipientId) }, keys.aes, enc.encode(text))
  // Lets the server spot "same message again" without learning what it says:
  // only the two participants hold the HMAC key, so the tag cannot be dictionary-attacked.
  const tag = await subtle.sign('HMAC', keys.hmac, enc.encode(text.trim().toLowerCase()))
  return { iv: toB64(iv), ciphertext: toB64(ct), repeatTag: toB64(tag) }
}

export async function decryptMessage(
  keys: ConversationKeys,
  m: { sender_id: string; recipient_id: string; iv: string; ciphertext: string },
): Promise<string> {
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(m.iv), additionalData: aadFor(m.sender_id, m.recipient_id) },
    keys.aes,
    fromB64(m.ciphertext),
  )
  return dec.decode(pt)
}

/** Short fingerprint of a public key, used to notice if a contact's key ever changes. */
export async function keyFingerprint(jwk: PublicJwk): Promise<string> {
  return toB64(await sha256(enc.encode(`${jwk.x}.${jwk.y}`)))
}

/**
 * Safety code: both people see the same 30 digits only if each has the other's real key.
 * Comparing it in person or on a call rules out a server swapping keys (a man-in-the-middle).
 */
export async function safetyCode(aId: string, aKey: PublicJwk, bId: string, bKey: PublicJwk): Promise<string[]> {
  const parts = [`${aId}:${aKey.x}.${aKey.y}`, `${bId}:${bKey.x}.${bKey.y}`].sort()
  const digest = await sha256(enc.encode(`securechat-v2/safety|${parts.join('|')}`))
  const groups: string[] = []
  for (let i = 0; i < 6; i++) {
    let n = 0
    for (let j = 0; j < 5; j++) n = n * 256 + digest[i * 5 + j]
    groups.push(String(n % 100000).padStart(5, '0'))
  }
  return groups
}

/**
 * Files get their own random AES-256-GCM key. The encrypted bytes are uploaded on their own;
 * the key and IV travel inside the end-to-end encrypted message that points to the upload.
 */
export async function encryptFile(data: ArrayBuffer) {
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt'])
  const iv = randomBytes(12)
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv }, key, data)
  return { ciphertext, key: toB64(await subtle.exportKey('raw', key)), iv: toB64(iv) }
}

export async function decryptFile(ciphertext: ArrayBuffer, keyB64: string, ivB64: string): Promise<ArrayBuffer> {
  const key = await subtle.importKey('raw', fromB64(keyB64), 'AES-GCM', false, ['decrypt'])
  return subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, key, ciphertext)
}

/** Reactions are encrypted too: the server learns that someone reacted, not with which emoji. */
const reactionAad = (messageId: number, reactorId: string) => enc.encode(`react|${messageId}|${reactorId}`)

export async function encryptReaction(keys: ConversationKeys, messageId: number, reactorId: string, emoji: string) {
  const iv = randomBytes(12)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: reactionAad(messageId, reactorId) }, keys.aes, enc.encode(emoji))
  return { iv: toB64(iv), ciphertext: toB64(ct) }
}

export async function decryptReaction(keys: ConversationKeys, messageId: number, reactorId: string, iv: string, ciphertext: string) {
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(iv), additionalData: reactionAad(messageId, reactorId) },
    keys.aes,
    fromB64(ciphertext),
  )
  return dec.decode(pt)
}

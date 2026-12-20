/**
 * The session (token + non-extractable private CryptoKey) is kept in IndexedDB so a
 * page refresh doesn't force a new login. IndexedDB can store a CryptoKey object
 * without ever exposing its raw bytes. Logging out deletes it.
 *
 * Key pins (what each contact's key looked like the first time) live in localStorage.
 */
import type { PublicJwk } from './crypto'
import type { User } from './api'

export type Session = { token: string; user: User; publicKey: PublicJwk; privateKey: CryptoKey }

const DB = 'securechat'
const STORE = 'session'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).finally(() => db.close())
}

export const saveSession = (s: Session) => tx('readwrite', (st) => st.put(s, 'current'))
export const clearSession = () => tx('readwrite', (st) => st.delete('current'))
export async function loadSession(): Promise<Session | null> {
  try {
    return ((await tx('readonly', (st) => st.get('current'))) as Session | undefined) ?? null
  } catch {
    return null
  }
}

export type Pin = { fingerprint: string; verified: boolean }
const pinKey = (me: string) => `securechat:pins:${me}`

function readPins(me: string): Record<string, Pin> {
  try {
    return JSON.parse(localStorage.getItem(pinKey(me)) || '{}')
  } catch {
    return {}
  }
}

export const getPin = (me: string, peer: string): Pin | undefined => readPins(me)[peer]
export function setPin(me: string, peer: string, pin: Pin) {
  const pins = readPins(me)
  pins[peer] = pin
  try {
    localStorage.setItem(pinKey(me), JSON.stringify(pins))
  } catch {
    /* storage full or blocked: pinning just won't persist */
  }
}

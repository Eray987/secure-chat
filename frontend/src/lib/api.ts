import type { PublicJwk, WrappedKey } from './crypto'

export type User = { id: string; username: string }
export type Peer = User & { public_key: PublicJwk; online: boolean }
export type WireMessage = {
  id: number
  sender_id: string
  recipient_id: string
  iv: string
  ciphertext: string
  created_at: string
  read_at: string | null
}
export type Conversation = { peer: Peer; last_message: WireMessage; unread: number }
export type AuthResponse = { token: string; user: User; public_key: PublicJwk; wrapped_private_key: WrappedKey }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

let token: string | null = null
let onUnauthorized: (() => void) | null = null

export function setToken(t: string | null) {
  token = t
}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`

  let res: Response
  try {
    res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new ApiError(0, 'Can’t reach the server. Check your connection and try again.')
  }
  if (res.status === 204) return undefined as T

  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized?.()
    const detail = data?.detail
    const message = Array.isArray(detail) ? 'Some fields are not valid.' : typeof detail === 'string' ? detail : `Request failed (${res.status})`
    throw new ApiError(res.status, message)
  }
  return data as T
}

export const api = {
  register: (body: { username: string; auth_key: string; public_key: PublicJwk; wrapped_private_key: WrappedKey }) =>
    request<AuthResponse>('POST', '/api/auth/register', body),
  login: (username: string, auth_key: string) => request<AuthResponse>('POST', '/api/auth/login', { username, auth_key }),
  me: () => request<User>('GET', '/api/auth/me'),
  search: (q: string) => request<User[]>('GET', `/api/users/search?q=${encodeURIComponent(q)}`),
  user: (id: string) => request<Peer>('GET', `/api/users/${encodeURIComponent(id)}`),
  conversations: () => request<Conversation[]>('GET', '/api/conversations'),
  history: (peerId: string, beforeId?: number) =>
    request<WireMessage[]>('GET', `/api/messages/${encodeURIComponent(peerId)}${beforeId ? `?before_id=${beforeId}` : ''}`),
  markRead: (peerId: string) => request<void>('POST', `/api/messages/${encodeURIComponent(peerId)}/read`),
}

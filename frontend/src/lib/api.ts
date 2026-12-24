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
  deleted?: boolean
  edited_at?: string | null
  reactions?: { user_id: string; iv: string; ciphertext: string }[]
}
export type Conversation = { peer: Peer; last_message: WireMessage; unread: number }
export type Me = User & { is_admin: boolean }
export type SecurityEvent = {
  id: number
  kind: 'flood' | 'repeat' | 'brute_force' | 'login_failed' | string
  user_id: string | null
  username: string | null
  ip: string | null
  detail: string
  created_at: string
}
export type AdminOverview = {
  users: number
  messages: number
  online: number
  events_24h: Record<string, number>
  active_blocks: { user_id: string; username: string | null; kind: string; reason: string; blocked_until: number; level: number }[]
  login_locks: { target: string; type: 'username' | 'ip'; locked_until: number }[]
}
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

async function request<T>(method: string, path: string, body?: unknown, opts: { keepSessionOn401?: boolean } = {}): Promise<T> {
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
    if (res.status === 401 && token && !opts.keepSessionOn401) onUnauthorized?.()
    const detail = data?.detail
    const message = Array.isArray(detail) ? 'Some fields are not valid.' : typeof detail === 'string' ? detail : `Request failed (${res.status})`
    throw new ApiError(res.status, message)
  }
  return data as T
}

async function binary(method: 'GET' | 'POST', path: string, body?: ArrayBuffer): Promise<Response> {
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body) headers['Content-Type'] = 'application/octet-stream'
  let res: Response
  try {
    res = await fetch(path, { method, headers, body })
  } catch {
    throw new ApiError(0, 'Can’t reach the server. Check your connection and try again.')
  }
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized?.()
    const data = await res.json().catch(() => ({}))
    throw new ApiError(res.status, typeof data?.detail === 'string' ? data.detail : `Request failed (${res.status})`)
  }
  return res
}

export const api = {
  register: (body: { username: string; auth_key: string; public_key: PublicJwk; wrapped_private_key: WrappedKey }) =>
    request<AuthResponse>('POST', '/api/auth/register', body),
  login: (username: string, auth_key: string) => request<AuthResponse>('POST', '/api/auth/login', { username, auth_key }),
  me: () => request<Me>('GET', '/api/auth/me'),
  wrappedKey: () => request<{ wrapped_private_key: WrappedKey }>('GET', '/api/auth/key'),
  // A wrong password here answers 401 too; that must not sign the user out.
  changePassword: (body: { current_auth_key: string; new_auth_key: string; wrapped_private_key: WrappedKey }) =>
    request<AuthResponse>('POST', '/api/auth/password', body, { keepSessionOn401: true }),
  deleteAccount: (auth_key: string) => request<void>('POST', '/api/auth/delete', { auth_key }, { keepSessionOn401: true }),
  search: (q: string) => request<User[]>('GET', `/api/users/search?q=${encodeURIComponent(q)}`),
  user: (id: string) => request<Peer>('GET', `/api/users/${encodeURIComponent(id)}`),
  conversations: () => request<Conversation[]>('GET', '/api/conversations'),
  history: (peerId: string, beforeId?: number) =>
    request<WireMessage[]>('GET', `/api/messages/${encodeURIComponent(peerId)}${beforeId ? `?before_id=${beforeId}` : ''}`),
  adminOverview: () => request<AdminOverview>('GET', '/api/admin/overview'),
  adminEvents: (kind?: string) =>
    request<SecurityEvent[]>('GET', `/api/admin/events${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`),
  uploadAttachment: async (to: string, data: ArrayBuffer) =>
    (await (await binary('POST', `/api/attachments?to=${encodeURIComponent(to)}`, data)).json()) as { id: string; size: number },
  downloadAttachment: async (id: string) => (await binary('GET', `/api/attachments/${encodeURIComponent(id)}`)).arrayBuffer(),
  hideMessage: (id: number) => request<void>('POST', `/api/messages/${id}/hide`),
  markRead: (peerId: string) => request<void>('POST', `/api/messages/${encodeURIComponent(peerId)}/read`),
}

import type { WireMessage } from './api'

export type ServerEvent =
  | { type: 'ready'; user_id: string; blocked_until: number }
  | { type: 'message'; message: WireMessage; client_id?: string }
  | { type: 'blocked'; client_id: string; kind: string; reason: string; blocked_until: number }
  | { type: 'error'; client_id: string; error: string }
  | { type: 'read'; by: string; at: string }
  | { type: 'presence'; user_id: string; online: boolean }
  | { type: 'typing'; from: string }
  | { type: 'edited'; message: WireMessage }
  | { type: 'reaction'; message_id: number; user_id: string; iv: string | null; ciphertext: string | null }
  | { type: 'account_deleted'; user_id: string }
  | { type: 'deleted'; message_id: number; sender_id: string; recipient_id: string }
  | { type: 'pong' }

export type ConnectionState = 'connecting' | 'online' | 'offline'

/** WebSocket with auth-first handshake, keep-alive pings and automatic reconnect. */
export class Realtime {
  private ws: WebSocket | null = null
  private closed = false
  private retry = 0
  private pingTimer: number | undefined
  private reconnectTimer: number | undefined
  private token: string
  private onEvent: (e: ServerEvent) => void
  private onState: (s: ConnectionState) => void
  private onAuthFail: () => void

  constructor(token: string, onEvent: (e: ServerEvent) => void, onState: (s: ConnectionState) => void, onAuthFail: () => void = () => {}) {
    this.token = token
    this.onEvent = onEvent
    this.onState = onState
    this.onAuthFail = onAuthFail
    this.connect()
  }

  private connect() {
    this.onState('connecting')
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${location.host}/ws`)
    this.ws = ws
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: this.token }))
    ws.onmessage = (ev) => {
      let data: ServerEvent
      try {
        data = JSON.parse(ev.data)
      } catch {
        return
      }
      if (data.type === 'ready') {
        this.retry = 0
        this.onState('online')
        window.clearInterval(this.pingTimer)
        this.pingTimer = window.setInterval(() => this.send({ type: 'ping' }), 25_000)
      }
      this.onEvent(data)
    }
    ws.onclose = (ev) => {
      window.clearInterval(this.pingTimer)
      this.onState('offline')
      if (this.closed) return
      // 4401: the session was ended on the server, e.g. the password was changed on another device.
      if (ev.code === 4401) return this.onAuthFail()
      const delay = Math.min(1000 * 2 ** this.retry++, 15_000)
      this.reconnectTimer = window.setTimeout(() => this.connect(), delay)
    }
  }

  send(frame: object): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(frame))
    return true
  }

  close() {
    this.closed = true
    window.clearInterval(this.pingTimer)
    window.clearTimeout(this.reconnectTimer)
    this.ws?.close()
  }
}

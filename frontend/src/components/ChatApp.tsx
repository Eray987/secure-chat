import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type Peer, type WireMessage } from '../lib/api'
import {
  conversationKeys,
  decryptMessage,
  decryptReaction,
  encryptFile,
  encryptMessage,
  encryptReaction,
  keyFingerprint,
  type ConversationKeys,
} from '../lib/crypto'
import { encodeFileMessage, MAX_FILE_BYTES, prepareFile } from '../lib/files'
import { encodeContent, parseContent, type ReplyRef } from '../lib/content'
import { Realtime, type ConnectionState, type ServerEvent } from '../lib/realtime'
import { getPin, setPin, type Session } from '../lib/session'
import { ChatPane } from './ChatPane'
import { SecurityPane } from './SecurityPane'
import { SettingsPane } from './SettingsPane'
import { Sidebar } from './Sidebar'

export type ChatMessage = WireMessage & {
  text: string | null // null = could not decrypt
  rx?: Record<string, string> // user id -> emoji, decrypted
  pending?: boolean
  clientId?: string
  failed?: string
}

export type ConversationState = { last?: ChatMessage; unread: number; updatedAt: number }

const TYPING_MS = 3500

type AppProps = {
  session: Session
  onLogout: () => void
  onTokenChange: (token: string) => Promise<void>
  onAccountDeleted: () => Promise<void>
}

export function ChatApp({ session, onLogout, onTokenChange, onAccountDeleted }: AppProps) {
  const me = session.user
  const [peers, setPeers] = useState<Record<string, Peer>>({})
  const [convs, setConvs] = useState<Record<string, ConversationState>>({})
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>({})
  const [activeId, setActiveId] = useState<string | null>(null)
  const [conn, setConn] = useState<ConnectionState>('connecting')
  const [blockedUntil, setBlockedUntil] = useState(0) // unix seconds
  const [blockReason, setBlockReason] = useState('')
  const [typing, setTyping] = useState<Record<string, boolean>>({})
  const [keyChanged, setKeyChanged] = useState<Record<string, boolean>>({})
  const [verified, setVerified] = useState<Record<string, boolean>>({})
  const [loadError, setLoadError] = useState('')
  const [isAdmin, setIsAdmin] = useState(false)
  const [view, setView] = useState<'chat' | 'security' | 'settings'>('chat')
  const [rtEpoch, setRtEpoch] = useState(0)

  const keysRef = useRef(new Map<string, { fp: string; keys: ConversationKeys }>())
  const peersRef = useRef(peers)
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const activeRef = useRef(activeId)
  const rtRef = useRef<Realtime | null>(null)
  const typingTimers = useRef(new Map<string, number>())
  peersRef.current = peers
  activeRef.current = activeId

  const rememberPeer = useCallback((p: Peer) => {
    peersRef.current = { ...peersRef.current, [p.id]: p }
    setPeers((prev) => ({ ...prev, [p.id]: p }))
  }, [])

  /** Derive (and cache) the shared keys for a contact, checking their key against the pinned one. */
  const keysFor = useCallback(
    async (peer: Peer) => {
      const fp = await keyFingerprint(peer.public_key)
      const cached = keysRef.current.get(peer.id)
      if (cached?.fp === fp) return cached.keys

      const pin = getPin(me.id, peer.id)
      if (!pin) setPin(me.id, peer.id, { fingerprint: fp, verified: false })
      const changed = !!pin && pin.fingerprint !== fp
      setKeyChanged((k) => ({ ...k, [peer.id]: changed }))
      setVerified((v) => ({ ...v, [peer.id]: !changed && !!pin?.verified }))

      const keys = await conversationKeys(session.privateKey, me.id, peer.id, peer.public_key)
      keysRef.current.set(peer.id, { fp, keys })
      return keys
    },
    [me.id, session.privateKey],
  )

  const decrypt = useCallback(
    async (peer: Peer, m: WireMessage): Promise<ChatMessage> => {
      if (m.deleted) return { ...m, text: null }
      const keys = await keysFor(peer)
      const rx: Record<string, string> = {}
      for (const r of m.reactions ?? []) {
        try {
          rx[r.user_id] = await decryptReaction(keys, m.id, r.user_id, r.iv, r.ciphertext)
        } catch {
          /* unreadable reaction: skip it */
        }
      }
      try {
        return { ...m, text: await decryptMessage(keys, m), rx }
      } catch {
        return { ...m, text: null, rx }
      }
    },
    [keysFor],
  )

  const peerById = useCallback(
    async (id: string) => {
      const known = peersRef.current[id]
      if (known) return known
      const p = await api.user(id)
      rememberPeer(p)
      return p
    },
    [rememberPeer],
  )

  // ---- initial load ----
  useEffect(() => {
    api
      .me()
      .then((m) => setIsAdmin(m.is_admin))
      .catch(() => {})
  }, [])

  useEffect(() => {
    let cancelled = false
    api
      .conversations()
      .then(async (list) => {
        const next: Record<string, ConversationState> = {}
        for (const c of list) {
          rememberPeer(c.peer)
          const last = await decrypt(c.peer, c.last_message)
          next[c.peer.id] = { last, unread: c.unread, updatedAt: Date.parse(last.created_at) }
        }
        if (!cancelled) setConvs((prev) => ({ ...next, ...prev }))
      })
      .catch((e) => !cancelled && setLoadError(e.message))
    return () => {
      cancelled = true
    }
  }, [decrypt, rememberPeer])

  // ---- realtime ----
  const handleEvent = useCallback(
    async (e: ServerEvent) => {
      switch (e.type) {
        case 'ready':
          setBlockedUntil(e.blocked_until)
          break
        case 'message': {
          const m = e.message
          const otherId = m.sender_id === me.id ? m.recipient_id : m.sender_id
          const peer = await peerById(otherId)
          const cm = await decrypt(peer, m)
          const incoming = m.sender_id !== me.id
          const viewing = activeRef.current === otherId && document.visibilityState === 'visible'

          setMessages((prev) => {
            const list = prev[otherId]
            if (!list) return prev // history not loaded yet; it will include this message
            const rest = e.client_id ? list.filter((x) => x.clientId !== e.client_id) : list
            if (rest.some((x) => x.id === m.id)) return prev
            return { ...prev, [otherId]: [...rest, cm] }
          })
          setConvs((c) => ({
            ...c,
            [otherId]: {
              last: cm,
              unread: (c[otherId]?.unread ?? 0) + (incoming && !viewing ? 1 : 0),
              updatedAt: Date.parse(cm.created_at),
            },
          }))
          if (incoming) {
            setTyping((t) => ({ ...t, [otherId]: false }))
            if (viewing) api.markRead(otherId).catch(() => {})
          }
          break
        }
        case 'blocked':
        case 'error': {
          const note = e.type === 'blocked' ? e.reason : e.error
          if (e.type === 'blocked') {
            setBlockedUntil(e.blocked_until)
            setBlockReason(e.reason)
          }
          setMessages((prev) => {
            const out: typeof prev = {}
            for (const [k, list] of Object.entries(prev))
              out[k] = list.map((x) => (x.clientId === e.client_id ? { ...x, pending: false, failed: note } : x))
            return out
          })
          break
        }
        case 'read':
          setMessages((prev) => {
            const list = prev[e.by]
            if (!list) return prev
            return { ...prev, [e.by]: list.map((x) => (x.sender_id === me.id && !x.read_at ? { ...x, read_at: e.at } : x)) }
          })
          break
        case 'edited': {
          const m = e.message
          const peerId = m.sender_id === me.id ? m.recipient_id : m.sender_id
          const peer = await peerById(peerId)
          const fresh = await decrypt(peer, m)
          const merge = (x: ChatMessage): ChatMessage => (x.id === m.id ? { ...fresh, rx: x.rx } : x)
          setMessages((prev) => (prev[peerId] ? { ...prev, [peerId]: prev[peerId].map(merge) } : prev))
          setConvs((c) => {
            const conv = c[peerId]
            return conv?.last?.id === m.id ? { ...c, [peerId]: { ...conv, last: merge(conv.last) } } : c
          })
          break
        }
        case 'reaction': {
          let emoji: string | null = null
          let peerId: string | null = null
          for (const [pid, list] of Object.entries(messagesRef.current)) {
            if (list.some((x) => x.id === e.message_id)) peerId = pid
          }
          if (!peerId) break // conversation not open; it loads with history later
          if (e.iv && e.ciphertext) {
            try {
              emoji = await decryptReaction(await keysFor(await peerById(peerId)), e.message_id, e.user_id, e.iv, e.ciphertext)
            } catch {
              break
            }
          }
          const pid = peerId
          setMessages((prev) => ({
            ...prev,
            [pid]: prev[pid].map((x) => {
              if (x.id !== e.message_id) return x
              const rx = { ...(x.rx ?? {}) }
              if (emoji) rx[e.user_id] = emoji
              else delete rx[e.user_id]
              return { ...x, rx }
            }),
          }))
          break
        }
        case 'account_deleted': {
          // Someone we talked to deleted their account; their conversation is gone on the server too.
          const gone = e.user_id
          setConvs((c) => {
            const { [gone]: _, ...rest } = c
            return rest
          })
          setMessages((m) => {
            const { [gone]: _, ...rest } = m
            return rest
          })
          if (activeRef.current === gone) setActiveId(null)
          break
        }
        case 'deleted': {
          const peerId = e.sender_id === me.id ? e.recipient_id : e.sender_id
          const wipe = (x: ChatMessage): ChatMessage =>
            x.id === e.message_id ? { ...x, deleted: true, text: null, iv: '', ciphertext: '', rx: {} } : x
          setMessages((prev) => (prev[peerId] ? { ...prev, [peerId]: prev[peerId].map(wipe) } : prev))
          setConvs((c) => {
            const conv = c[peerId]
            return conv?.last?.id === e.message_id ? { ...c, [peerId]: { ...conv, last: wipe(conv.last) } } : c
          })
          break
        }
        case 'presence':
          if (peersRef.current[e.user_id]) rememberPeer({ ...peersRef.current[e.user_id], online: e.online })
          break
        case 'typing': {
          setTyping((t) => ({ ...t, [e.from]: true }))
          window.clearTimeout(typingTimers.current.get(e.from))
          typingTimers.current.set(
            e.from,
            window.setTimeout(() => setTyping((t) => ({ ...t, [e.from]: false })), TYPING_MS),
          )
          break
        }
      }
    },
    [decrypt, me.id, peerById, rememberPeer],
  )

  const handleRef = useRef(handleEvent)
  handleRef.current = handleEvent

  useEffect(() => {
    const rt = new Realtime(session.token, (e) => void handleRef.current(e), setConn, onLogout)
    rtRef.current = rt
    return () => rt.close()
  }, [session.token, rtEpoch, onLogout])

  // ---- actions ----
  const openChat = useCallback(
    async (peerId: string) => {
      setView('chat')
      setActiveId(peerId)
      const peer = await peerById(peerId)
      setConvs((c) => (c[peerId] ? { ...c, [peerId]: { ...c[peerId], unread: 0 } } : { ...c, [peerId]: { unread: 0, updatedAt: Date.now() } }))
      if (!messages[peerId]) {
        const history = await api.history(peerId)
        const decrypted = await Promise.all(history.map((m) => decrypt(peer, m)))
        setMessages((prev) => ({ ...prev, [peerId]: prev[peerId] ?? decrypted }))
      } else {
        await keysFor(peer)
      }
      api.markRead(peerId).catch(() => {})
    },
    [decrypt, keysFor, messages, peerById],
  )

  const send = useCallback(
    async (body: string, toPeerId?: string, reply?: ReplyRef) => {
      const peerId = toPeerId ?? activeRef.current
      if (!peerId) return
      const text = encodeContent(body, reply)
      const peer = await peerById(peerId)
      const keys = await keysFor(peer)
      const { iv, ciphertext, repeatTag } = await encryptMessage(keys, me.id, peer.id, text)
      const clientId = crypto.randomUUID()
      const draft: ChatMessage = {
        id: -Date.now(),
        sender_id: me.id,
        recipient_id: peer.id,
        iv,
        ciphertext,
        created_at: new Date().toISOString(),
        read_at: null,
        text,
        pending: true,
        clientId,
      }
      setMessages((prev) => ({ ...prev, [peerId]: [...(prev[peerId] ?? []), draft] }))
      const ok = rtRef.current?.send({ type: 'send', to: peer.id, iv, ciphertext, repeat_tag: repeatTag, client_id: clientId })
      if (!ok)
        setMessages((prev) => ({
          ...prev,
          [peerId]: prev[peerId].map((x) => (x.clientId === clientId ? { ...x, pending: false, failed: 'You’re offline' } : x)),
        }))
    },
    [keysFor, me.id, peerById],
  )

  /** Encrypt a file in the browser, upload the ciphertext, then send its key in an encrypted message. */
  const sendFile = useCallback(
    async (file: File, reply?: ReplyRef) => {
      const peerId = activeRef.current
      if (!peerId) return
      const prepared = await prepareFile(file)
      if (prepared.data.byteLength > MAX_FILE_BYTES)
        throw new Error(`That file is ${Math.ceil(prepared.data.byteLength / 1024 / 1024)} MB. Files can be up to 8 MB.`)
      const { ciphertext, key, iv } = await encryptFile(prepared.data)
      const { id } = await api.uploadAttachment(peerId, ciphertext)
      await send(
        encodeFileMessage({ id, name: prepared.name, mime: prepared.mime, size: prepared.data.byteLength, key, iv, w: prepared.w, h: prepared.h }),
        peerId,
        reply,
      )
    },
    [send],
  )

  const editMessage = useCallback(
    async (m: ChatMessage, newBody: string) => {
      const peerId = m.recipient_id
      const peer = await peerById(peerId)
      const text = encodeContent(newBody, parseContent(m.text).reply)
      const { iv, ciphertext } = await encryptMessage(await keysFor(peer), me.id, peerId, text)
      setMessages((prev) => ({
        ...prev,
        [peerId]: (prev[peerId] ?? []).map((x) => (x.id === m.id ? { ...x, text, iv, ciphertext, edited_at: new Date().toISOString() } : x)),
      }))
      rtRef.current?.send({ type: 'edit', id: m.id, iv, ciphertext })
    },
    [keysFor, me.id, peerById],
  )

  const react = useCallback(
    async (m: ChatMessage, emoji: string) => {
      const peerId = m.sender_id === me.id ? m.recipient_id : m.sender_id
      const removing = m.rx?.[me.id] === emoji
      setMessages((prev) => ({
        ...prev,
        [peerId]: (prev[peerId] ?? []).map((x) => {
          if (x.id !== m.id) return x
          const rx = { ...(x.rx ?? {}) }
          if (removing) delete rx[me.id]
          else rx[me.id] = emoji
          return { ...x, rx }
        }),
      }))
      if (removing) {
        rtRef.current?.send({ type: 'react', message_id: m.id, remove: true })
        return
      }
      const keys = await keysFor(await peerById(peerId))
      const { iv, ciphertext } = await encryptReaction(keys, m.id, me.id, emoji)
      rtRef.current?.send({ type: 'react', message_id: m.id, iv, ciphertext })
    },
    [keysFor, me.id, peerById],
  )

  const deleteMessage = useCallback(
    async (m: ChatMessage, mode: 'everyone' | 'me') => {
      const peerId = m.sender_id === me.id ? m.recipient_id : m.sender_id
      if (mode === 'everyone') {
        const file = parseContent(m.text).file
        rtRef.current?.send({ type: 'delete', id: m.id, attachment_id: file?.id })
        return
      }
      await api.hideMessage(m.id)
      setMessages((prev) => {
        const rest = (prev[peerId] ?? []).filter((x) => x.id !== m.id)
        setConvs((c) => (c[peerId]?.last?.id === m.id ? { ...c, [peerId]: { ...c[peerId], last: rest[rest.length - 1] } } : c))
        return { ...prev, [peerId]: rest }
      })
    },
    [me.id],
  )

  const lastTypingSent = useRef(0)
  const notifyTyping = useCallback(() => {
    const now = Date.now()
    if (!activeRef.current || now - lastTypingSent.current < 2000) return
    lastTypingSent.current = now
    rtRef.current?.send({ type: 'typing', to: activeRef.current })
  }, [])

  const acceptNewKey = useCallback(
    async (peerId: string) => {
      const peer = peersRef.current[peerId]
      if (!peer) return
      setPin(me.id, peerId, { fingerprint: await keyFingerprint(peer.public_key), verified: false })
      setKeyChanged((k) => ({ ...k, [peerId]: false }))
      setVerified((v) => ({ ...v, [peerId]: false }))
    },
    [me.id],
  )

  const setPeerVerified = useCallback(
    async (peerId: string, value: boolean) => {
      const peer = peersRef.current[peerId]
      if (!peer) return
      setPin(me.id, peerId, { fingerprint: await keyFingerprint(peer.public_key), verified: value })
      setVerified((v) => ({ ...v, [peerId]: value }))
      setKeyChanged((k) => ({ ...k, [peerId]: false }))
    },
    [me.id],
  )

  const sortedConvs = useMemo(
    () =>
      Object.entries(convs)
        .filter(([id]) => peers[id])
        .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
        .map(([id, c]) => ({ peer: peers[id], ...c })),
    [convs, peers],
  )

  const activePeer = activeId ? peers[activeId] : undefined

  return (
    <div className={`app ${activeId || view !== 'chat' ? 'has-active' : ''}`}>
      <Sidebar
        me={me}
        conn={conn}
        conversations={sortedConvs}
        activeId={activeId}
        typing={typing}
        loadError={loadError}
        onOpen={openChat}
        onLogout={onLogout}
        isAdmin={isAdmin}
        securityActive={view === 'security'}
        onOpenSecurity={() => {
          setActiveId(null)
          setView('security')
        }}
        settingsActive={view === 'settings'}
        onOpenSettings={() => {
          setActiveId(null)
          setView('settings')
        }}
      />
      {view === 'security' ? (
        <SecurityPane onBack={() => setView('chat')} />
      ) : view === 'settings' ? (
        <SettingsPane
          session={session}
          onBack={() => setView('chat')}
          pauseRealtime={() => rtRef.current?.close()}
          resumeRealtime={() => setRtEpoch((n) => n + 1)}
          onTokenChange={onTokenChange}
          onAccountDeleted={onAccountDeleted}
        />
      ) : (
      <ChatPane
        me={session}
        peer={activePeer}
        messages={activeId ? messages[activeId] : undefined}
        typing={!!(activeId && typing[activeId])}
        conn={conn}
        blockedUntil={blockedUntil}
        blockReason={blockReason}
        keyChanged={!!(activeId && keyChanged[activeId])}
        verified={!!(activeId && verified[activeId])}
        onSend={(t, reply) => send(t, undefined, reply)}
        onSendFile={sendFile}
        onDelete={deleteMessage}
        onEdit={editMessage}
        onReact={react}
        onTyping={notifyTyping}
        onBack={() => setActiveId(null)}
        onAcceptKey={acceptNewKey}
        onSetVerified={setPeerVerified}
      />
      )}
    </div>
  )
}

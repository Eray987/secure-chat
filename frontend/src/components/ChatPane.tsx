import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Peer } from '../lib/api'
import type { ConnectionState } from '../lib/realtime'
import type { Session } from '../lib/session'
import type { ChatMessage } from './ChatApp'
import { BackIcon, CheckIcon, CloseIcon, LockIcon, PaperclipIcon, PencilIcon, ReplyIcon, SendIcon, ShieldCheck } from './Icons'
import { Attachment } from './Attachment'
import { parseContent, snippetOf, type ReplyRef } from '../lib/content'
import { MessageActions } from './MessageActions'
import { DeleteDialog } from './DeleteDialog'
import { SafetyDialog } from './SafetyDialog'
import { Avatar, clockTime, dayLabel } from './ui'

const MAX_LEN = 4000

type Props = {
  me: Session
  peer?: Peer
  messages?: ChatMessage[]
  typing: boolean
  conn: ConnectionState
  blockedUntil: number
  blockReason: string
  keyChanged: boolean
  verified: boolean
  onSend: (text: string, reply?: ReplyRef) => Promise<void>
  onSendFile: (file: File, reply?: ReplyRef) => Promise<void>
  onDelete: (m: ChatMessage, mode: 'everyone' | 'me') => Promise<void>
  onEdit: (m: ChatMessage, text: string) => Promise<void>
  onReact: (m: ChatMessage, emoji: string) => Promise<void>
  onTyping: () => void
  onBack: () => void
  onAcceptKey: (peerId: string) => void
  onSetVerified: (peerId: string, v: boolean) => void
}

export function ChatPane(props: Props) {
  const { me, peer, messages, typing, conn, blockedUntil, blockReason, keyChanged, verified } = props
  const [draft, setDraft] = useState('')
  const [serverView, setServerView] = useState(false)
  const [safetyOpen, setSafetyOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now() / 1000)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [upload, setUpload] = useState<{ busy: boolean; error: string }>({ busy: false, error: '' })
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null)
  const [deleting, setDeleting] = useState<ChatMessage | null>(null)
  const [editing, setEditing] = useState<ChatMessage | null>(null)

  function startEdit(m: ChatMessage) {
    setReplyTo(null)
    setEditing(m)
    setDraft(parseContent(m.text).text ?? '')
    inputRef.current?.focus()
  }

  function cancelEdit() {
    setEditing(null)
    setDraft('')
  }

  function startReply(m: ChatMessage) {
    if (editing) cancelEdit()
    setReplyTo(m)
    inputRef.current?.focus()
  }

  function replyRef(): ReplyRef | undefined {
    return replyTo ? { id: replyTo.id, from: replyTo.sender_id, snippet: snippetOf(replyTo.text) } : undefined
  }

  // Jump to the quoted message and flash it.
  function jumpTo(id: number) {
    const el = document.getElementById(`msg-${id}`)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.remove('flash')
    void el.offsetWidth
    el.classList.add('flash')
  }

  // When a photo finishes loading, stay pinned to the bottom if we already were.
  function keepPinned() {
    const el = listRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 400) el.scrollTop = el.scrollHeight
  }

  const blockedFor = Math.max(0, Math.ceil(blockedUntil - now))
  useEffect(() => {
    if (blockedUntil * 1000 <= Date.now()) return
    setNow(Date.now() / 1000)
    const t = window.setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => window.clearInterval(t)
  }, [blockedUntil])

  useLayoutEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages?.length, peer?.id, serverView])

  useEffect(() => {
    setDraft('')
    setUpload({ busy: false, error: '' })
    setReplyTo(null)
    setEditing(null)
    setServerView(false)
    inputRef.current?.focus()
  }, [peer?.id])

  if (!peer) {
    return (
      <section className="pane empty-pane">
        <div className="explainer">
          <h2>How your messages stay private</h2>
          <ol>
            <li>When you sign up, your browser creates a key pair. The private half never leaves it unencrypted.</li>
            <li>For each conversation, both browsers derive the same secret key from each other’s public keys.</li>
            <li>Messages are encrypted with that key before sending. The server stores only the scrambled result.</li>
          </ol>
          <p>Open a conversation and switch to “Server view” to see exactly what is stored.</p>
        </div>
      </section>
    )
  }

  const canSend = !keyChanged && blockedFor === 0 && conn === 'online'
  const placeholder = keyChanged
    ? 'Review the key change above before sending'
    : blockedFor
      ? `Sending paused for ${blockedFor}s`
      : conn !== 'online'
        ? 'Waiting for connection…'
        : `Message ${peer.username}`

  async function submit() {
    const text = draft.trim()
    if (!text || !canSend || text.length > MAX_LEN) return
    if (editing) {
      const m = editing
      setEditing(null)
      setDraft('')
      if (text !== (parseContent(m.text).text ?? '')) await props.onEdit(m, text)
      return
    }
    setDraft('')
    const reply = replyRef()
    setReplyTo(null)
    await props.onSend(text, reply)
  }

  async function pickFile(file: File | undefined) {
    if (!file || !canSend) return
    setUpload({ busy: true, error: '' })
    try {
      const reply = replyRef()
      await props.onSendFile(file, reply)
      setReplyTo(null)
      setUpload({ busy: false, error: '' })
    } catch (e) {
      setUpload({ busy: false, error: e instanceof Error ? e.message : 'The file couldn’t be sent.' })
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape' && (replyTo || editing)) {
      setReplyTo(null)
      if (editing) cancelEdit()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    }
  }

  return (
    <section className={`pane ${serverView ? 'server-view' : ''}`} aria-label={`Conversation with ${peer.username}`}>
      <header className="pane-head">
        <button className="icon-btn back" onClick={props.onBack} aria-label="Back to conversations">
          <BackIcon />
        </button>
        <Avatar name={peer.username} online={peer.online} />
        <div className="pane-title">
          <h2>{peer.username}</h2>
          <span className="pane-status">{typing ? 'typing…' : peer.online ? 'online' : 'offline'}</span>
        </div>
        <div className="pane-actions">
          <button className={`chip ${verified ? 'verified' : ''}`} onClick={() => setSafetyOpen(true)}>
            {verified ? <ShieldCheck /> : <LockIcon />}
            {verified ? 'Verified' : 'Verify'}
          </button>
          <div className="segmented" role="group" aria-label="Display">
            <button aria-pressed={!serverView} onClick={() => setServerView(false)}>
              Messages
            </button>
            <button aria-pressed={serverView} onClick={() => setServerView(true)}>
              Server view
            </button>
          </div>
        </div>
      </header>

      {keyChanged && (
        <div className="banner warn" role="alert">
          <p>
            <strong>{peer.username}’s security key has changed.</strong> This happens if they created a new account
            key, but it can also mean someone is intercepting the conversation. Compare safety codes before you
            continue.
          </p>
          <div className="banner-actions">
            <button onClick={() => setSafetyOpen(true)}>Compare safety code</button>
            <button className="ghost" onClick={() => props.onAcceptKey(peer.id)}>
              Accept new key
            </button>
          </div>
        </div>
      )}
      {blockedFor > 0 && (
        <div className="banner danger" role="status">
          <p>
            <strong>Sending paused for {blockedFor}s.</strong> {blockReason || 'Too many messages in a short time'}. Our
            spam protection lifts the pause automatically.
          </p>
        </div>
      )}
      {serverView && (
        <div className="banner info">
          <p>
            This is what the server stores for each message: a random IV and AES-256-GCM ciphertext. Without the key
            that only you and {peer.username} can derive, it’s unreadable.
          </p>
        </div>
      )}

      <div className="messages" ref={listRef} aria-live="polite" aria-relevant="additions">
        {!messages && <p className="center-note">Loading messages…</p>}
        {messages?.length === 0 && (
          <p className="center-note">
            <LockIcon /> Messages to {peer.username} are end-to-end encrypted. Say hello.
          </p>
        )}
        {messages?.map((m, i) => {
          const mine = m.sender_id === me.user.id
          const showDay = i === 0 || dayLabel(messages[i - 1].created_at) !== dayLabel(m.created_at)
          const content = m.deleted ? null : parseContent(m.text)
          const quoted = content?.reply
          const original = quoted ? messages.find((x) => x.id === quoted.id) : undefined
          const canAct = m.id > 0 && !m.deleted && !serverView
          return (
            <Fragment key={m.clientId ?? m.id}>
              {showDay && <div className="day">{dayLabel(m.created_at)}</div>}
              <div id={`msg-${m.id}`} className={`msg ${mine ? 'mine' : 'theirs'} ${m.failed ? 'failed' : ''} ${m.deleted ? 'deleted' : ''}`}>
                <div className="bubble">
                  {canAct && (
                    <MessageActions
                      myReaction={m.rx?.[me.user.id]}
                      canEdit={mine && !content?.file && m.text !== null}
                      onReact={(e) => void props.onReact(m, e)}
                      onReply={() => startReply(m)}
                      onEdit={() => startEdit(m)}
                      onDelete={() => setDeleting(m)}
                    />
                  )}
                  {serverView ? (
                    m.deleted ? (
                      <em className="undecryptable">Deleted: the server no longer stores anything for this message.</em>
                    ) : (
                      <code className="cipher">
                        <span className="cipher-label">iv</span> {m.iv}
                        {'\n'}
                        <span className="cipher-label">ct</span> {m.ciphertext}
                      </code>
                    )
                  ) : m.deleted ? (
                    <em className="deleted-note">{mine ? 'You deleted this message' : 'This message was deleted'}</em>
                  ) : m.text === null ? (
                    <em className="undecryptable">This message can’t be decrypted with the current keys.</em>
                  ) : (
                    <>
                      {quoted && (
                        <button type="button" className="quote" onClick={() => jumpTo(quoted.id)}>
                          <span className="quote-from">{quoted.from === me.user.id ? 'You' : peer.username}</span>
                          <span className="quote-text">{original?.deleted ? 'Deleted message' : quoted.snippet}</span>
                        </button>
                      )}
                      {content?.file ? (
                        <Attachment meta={content.file} onLoad={keepPinned} />
                      ) : (
                        <span className="text">{content?.text}</span>
                      )}
                    </>
                  )}
                  <span className="meta">
                    {m.edited_at && !m.deleted && <span className="edited">edited</span>}
                    {clockTime(m.created_at)}
                    {mine && !m.failed && !m.deleted && (m.pending ? <span className="sending">sending</span> : <span className={m.read_at ? 'ticks read' : 'ticks'} aria-label={m.read_at ? 'Read' : 'Delivered'}><CheckIcon double={!!m.read_at} /></span>)}
                  </span>
                </div>
                {!serverView && m.rx && Object.keys(m.rx).length > 0 && (
                  <div className="reactions">
                    {Object.entries(
                      Object.entries(m.rx).reduce<Record<string, string[]>>((acc, [uid, emoji]) => {
                        ;(acc[emoji] ??= []).push(uid)
                        return acc
                      }, {}),
                    ).map(([emoji, users]) => {
                      const minePick = users.includes(me.user.id)
                      const who = users.map((u) => (u === me.user.id ? 'You' : peer.username)).join(' and ')
                      return (
                        <button
                          key={emoji}
                          type="button"
                          className={`reaction ${minePick ? 'mine' : ''}`}
                          aria-label={`${emoji} by ${who}${minePick ? ', tap to remove' : ''}`}
                          title={who}
                          onClick={() => minePick && void props.onReact(m, emoji)}
                        >
                          {emoji}
                          {users.length > 1 && <span className="reaction-count">{users.length}</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
                {m.failed && <div className="failed-note">Not sent: {m.failed}</div>}
              </div>
            </Fragment>
          )
        })}
      </div>

      {(upload.busy || upload.error) && (
        <div className={`upload-status ${upload.error ? 'error' : ''}`} role="status">
          {upload.error || 'Encrypting and uploading…'}
        </div>
      )}
      {editing && (
        <div className="reply-bar editing">
          <PencilIcon />
          <div className="reply-bar-body">
            <span className="quote-from">Editing message</span>
            <span className="quote-text">{snippetOf(editing.text)}</span>
          </div>
          <button className="icon-btn close" aria-label="Cancel editing" onClick={cancelEdit}>
            <CloseIcon />
          </button>
        </div>
      )}
      {replyTo && (
        <div className="reply-bar">
          <ReplyIcon />
          <div className="reply-bar-body">
            <span className="quote-from">Replying to {replyTo.sender_id === me.user.id ? 'yourself' : peer.username}</span>
            <span className="quote-text">{snippetOf(replyTo.text)}</span>
          </div>
          <button className="icon-btn close" aria-label="Cancel reply" onClick={() => setReplyTo(null)}>
            <CloseIcon />
          </button>
        </div>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <input
          ref={fileRef}
          type="file"
          hidden
          onChange={(e) => void pickFile(e.target.files?.[0])}
        />
        <button
          type="button"
          className="icon-btn attach"
          aria-label="Attach a photo or file"
          disabled={!canSend || upload.busy}
          onClick={() => fileRef.current?.click()}
        >
          <PaperclipIcon />
        </button>
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          maxLength={MAX_LEN}
          placeholder={placeholder}
          aria-label={`Message ${peer.username}`}
          disabled={keyChanged}
          onChange={(e) => {
            setDraft(e.target.value)
            props.onTyping()
          }}
          onKeyDown={onKey}
        />
        <button className="send" type="submit" aria-label={editing ? 'Save edit' : 'Send'} disabled={!draft.trim() || !canSend}>
          {editing ? <CheckIcon size={18} /> : <SendIcon />}
        </button>
      </form>

      {deleting && (
        <DeleteDialog
          mine={deleting.sender_id === me.user.id}
          onChoose={(mode) => void props.onDelete(deleting, mode)}
          onClose={() => setDeleting(null)}
        />
      )}
      {safetyOpen && (
        <SafetyDialog
          me={me}
          peer={peer}
          verified={verified}
          onClose={() => setSafetyOpen(false)}
          onSetVerified={(v) => {
            props.onSetVerified(peer.id, v)
            setSafetyOpen(false)
          }}
        />
      )}
    </section>
  )
}

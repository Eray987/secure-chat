import { useEffect, useState } from 'react'
import { api, type Peer, type User } from '../lib/api'
import type { ConnectionState } from '../lib/realtime'
import type { ConversationState } from './ChatApp'
import { GearIcon, LockMark, SearchIcon, ShieldCheck } from './Icons'
import { Avatar, shortTime } from './ui'
import { InstallHint } from './InstallHint'
import { snippetOf } from '../lib/content'

type Props = {
  me: User
  conn: ConnectionState
  conversations: (ConversationState & { peer: Peer })[]
  activeId: string | null
  typing: Record<string, boolean>
  loadError: string
  onOpen: (peerId: string) => void
  onLogout: () => void
  isAdmin: boolean
  securityActive: boolean
  onOpenSecurity: () => void
  settingsActive: boolean
  onOpenSettings: () => void
}

const CONN_LABEL: Record<ConnectionState, string> = {
  online: 'Connected',
  connecting: 'Connecting…',
  offline: 'Offline, reconnecting…',
}

export function Sidebar(props: Props) {
  const { me, conn, conversations, activeId, typing, loadError, onOpen, onLogout } = props
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<User[] | null>(null)
  const [searchError, setSearchError] = useState('')

  useEffect(() => {
    const q = query.trim().toLowerCase()
    if (q.length < 2) {
      setResults(null)
      setSearchError('')
      return
    }
    const t = window.setTimeout(() => {
      api
        .search(q)
        .then((r) => {
          setResults(r)
          setSearchError('')
        })
        .catch((e) => setSearchError(e.message))
    }, 250)
    return () => window.clearTimeout(t)
  }, [query])

  function pick(id: string) {
    setQuery('')
    setResults(null)
    onOpen(id)
  }

  return (
    <aside className="sidebar" aria-label="Conversations">
      <header className="sidebar-head">
        <div className="brand">
          <LockMark size={24} />
          <span>Secure Chat</span>
        </div>
        <div className="head-actions">
          <button
            className={`icon-btn settings-btn ${props.settingsActive ? 'active' : ''}`}
            onClick={props.onOpenSettings}
            aria-label="Settings"
            aria-current={props.settingsActive}
            title="Settings"
          >
            <GearIcon />
          </button>
          <button className="ghost small" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </header>

      <div className="me-row">
        <Avatar name={me.username} />
        <div>
          <div className="me-name">{me.username}</div>
          <div className={`conn conn-${conn}`}>{CONN_LABEL[conn]}</div>
        </div>
      </div>

      {props.isAdmin && (
        <button
          className={`security-link ${props.securityActive ? 'active' : ''}`}
          onClick={props.onOpenSecurity}
          aria-current={props.securityActive}
        >
          <ShieldCheck />
          Security dashboard
        </button>
      )}

      <div className="search">
        <SearchIcon />
        <input
          type="search"
          placeholder="Find people by username"
          aria-label="Find people by username"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      {results !== null ? (
        <ul className="list" aria-label="Search results">
          {searchError && <li className="list-note">{searchError}</li>}
          {!searchError && results.length === 0 && <li className="list-note">No one with a username starting “{query.trim()}”.</li>}
          {results.map((u) => (
            <li key={u.id}>
              <button className="row" onClick={() => pick(u.id)}>
                <Avatar name={u.username} />
                <span className="row-main">
                  <span className="row-name">{u.username}</span>
                  <span className="row-sub">Start a conversation</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <ul className="list">
          {loadError && <li className="list-note error">{loadError}</li>}
          {!loadError && conversations.length === 0 && (
            <li className="list-note">No conversations yet. Search for someone by username to send your first message.</li>
          )}
          {conversations.map(({ peer, last, unread }) => (
            <li key={peer.id}>
              <button className={`row ${peer.id === activeId ? 'active' : ''}`} onClick={() => onOpen(peer.id)} aria-current={peer.id === activeId}>
                <Avatar name={peer.username} online={peer.online} />
                <span className="row-main">
                  <span className="row-top">
                    <span className="row-name">{peer.username}</span>
                    {last && <time className="row-time">{shortTime(last.created_at)}</time>}
                  </span>
                  <span className="row-bottom">
                    <span className={`row-sub ${typing[peer.id] ? 'typing' : ''}`}>
                      {typing[peer.id]
                        ? 'typing…'
                        : !last
                          ? 'No messages yet'
                          : last.deleted
                            ? 'Message deleted'
                            : last.text === null
                              ? 'Message can’t be decrypted'
                              : `${last.sender_id === me.id ? 'You: ' : ''}${snippetOf(last.text)}`}
                    </span>
                    {unread > 0 && (
                      <span className="badge" aria-label={`${unread} unread`}>
                        {unread}
                      </span>
                    )}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <InstallHint />
    </aside>
  )
}

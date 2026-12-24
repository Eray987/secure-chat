import { useCallback, useEffect, useState } from 'react'
import { api, type AdminOverview, type SecurityEvent } from '../lib/api'
import { BackIcon, ShieldCheck } from './Icons'
import { clockTime, dayLabel } from './ui'

const REFRESH_MS = 5000

const KIND_LABEL: Record<string, string> = {
  repeat: 'Repeated message',
  flood: 'Flooding',
  brute_force: 'Login locked',
  login_failed: 'Failed login',
  upload_flood: 'Too many uploads',
}

const FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'repeat', label: 'Repeated' },
  { value: 'flood', label: 'Flooding' },
  { value: 'brute_force', label: 'Locked' },
  { value: 'login_failed', label: 'Failed logins' },
]

function secondsLeft(until: number, now: number) {
  const s = Math.max(0, Math.ceil(until - now))
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`
}

export function SecurityPane({ onBack }: { onBack: () => void }) {
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [events, setEvents] = useState<SecurityEvent[] | null>(null)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now() / 1000)

  const load = useCallback(async () => {
    try {
      const [ov, ev] = await Promise.all([api.adminOverview(), api.adminEvents(filter || undefined)])
      setOverview(ov)
      setEvents(ev)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load security data.')
    }
  }, [filter])

  useEffect(() => {
    void load()
    const t = window.setInterval(() => void load(), REFRESH_MS)
    return () => window.clearInterval(t)
  }, [load])

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now() / 1000), 1000)
    return () => window.clearInterval(t)
  }, [])

  const ev24 = overview?.events_24h ?? {}
  const spam24 = (ev24.repeat ?? 0) + (ev24.flood ?? 0)
  const activeNow = (overview?.active_blocks ?? []).filter((b) => b.blocked_until > now)
  const locksNow = (overview?.login_locks ?? []).filter((l) => l.locked_until > now)

  return (
    <section className="pane security" aria-label="Security dashboard">
      <header className="pane-head">
        <button className="icon-btn back" onClick={onBack} aria-label="Back to conversations">
          <BackIcon />
        </button>
        <ShieldCheck size={22} />
        <div className="pane-title">
          <h2>Security</h2>
          <span className="pane-status">Intrusion detection, refreshed every 5 seconds</span>
        </div>
      </header>

      <div className="security-body">
        {error && <p className="banner danger">{error}</p>}

        <div className="stats">
          <div className="stat">
            <span className="stat-label">Accounts</span>
            <span className="stat-value">{overview?.users ?? '–'}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Online now</span>
            <span className="stat-value">{overview?.online ?? '–'}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Spam blocks, 24h</span>
            <span className="stat-value">{overview ? spam24 : '–'}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Failed logins, 24h</span>
            <span className="stat-value">{overview ? (ev24.login_failed ?? 0) : '–'}</span>
          </div>
        </div>

        <h3>Blocked right now</h3>
        {activeNow.length === 0 && locksNow.length === 0 ? (
          <p className="quiet">No one is blocked. Send the same message five times in a row to see a block appear here.</p>
        ) : (
          <ul className="blocks">
            {activeNow.map((b) => (
              <li key={b.user_id}>
                <span className={`kind kind-${b.kind}`}>{KIND_LABEL[b.kind] ?? b.kind}</span>
                <span className="who">{b.username ?? b.user_id.slice(0, 8)}</span>
                <span className="why">{b.reason}{b.level > 1 ? `, block #${b.level} today` : ''}</span>
                <span className="left">{secondsLeft(b.blocked_until, now)} left</span>
              </li>
            ))}
            {locksNow.map((l) => (
              <li key={`${l.type}:${l.target}`}>
                <span className="kind kind-brute_force">Login locked</span>
                <span className="who">{l.type === 'ip' ? `IP ${l.target}` : l.target}</span>
                <span className="why">Too many failed logins</span>
                <span className="left">{secondsLeft(l.locked_until, now)} left</span>
              </li>
            ))}
          </ul>
        )}

        <div className="events-head">
          <h3>Event log</h3>
          <div className="segmented" role="group" aria-label="Filter events">
            {FILTERS.map((f) => (
              <button key={f.value} aria-pressed={filter === f.value} onClick={() => setFilter(f.value)}>
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {events === null ? (
          <p className="quiet">Loading events…</p>
        ) : events.length === 0 ? (
          <p className="quiet">No events of this type yet.</p>
        ) : (
          <ol className="events">
            {events.map((e) => (
              <li key={e.id}>
                <time dateTime={e.created_at}>
                  {dayLabel(e.created_at) === 'Today' ? '' : `${dayLabel(e.created_at)}, `}
                  {clockTime(e.created_at)}
                </time>
                <span className={`kind kind-${e.kind}`}>{KIND_LABEL[e.kind] ?? e.kind}</span>
                <span className="who">{e.username ?? '—'}</span>
                <span className="why">{e.detail}</span>
                <span className="ip">{e.ip ?? ''}</span>
              </li>
            ))}
          </ol>
        )}

        <p className="quiet footnote">
          Message contents never appear here: the server only holds ciphertext. Detection works on timing and on
          HMAC tags that reveal whether a message repeats, not what it says.
        </p>
      </div>
    </section>
  )
}

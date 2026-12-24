import { useEffect, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { deriveFromPassword, rewrapIdentity, unwrapIdentity } from '../lib/crypto'
import type { Session } from '../lib/session'
import { BackIcon, GearIcon } from './Icons'
import { Avatar } from './ui'

type Props = {
  session: Session
  onBack: () => void
  pauseRealtime: () => void
  resumeRealtime: () => void
  onTokenChange: (token: string) => Promise<void>
  onAccountDeleted: () => Promise<void>
}

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

export function SettingsPane({ session, onBack, pauseRealtime, resumeRealtime, onTokenChange, onAccountDeleted }: Props) {
  const name = session.user.username
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [status, setStatus] = useState<{ busy?: string; error?: string; done?: string }>({})
  const [deleteOpen, setDeleteOpen] = useState(false)

  async function changePassword(e: FormEvent) {
    e.preventDefault()
    if (next.length < 8) return setStatus({ error: 'Use at least 8 characters for the new password.' })
    if (next !== confirm) return setStatus({ error: 'The new passwords don’t match.' })
    if (next === current) return setStatus({ error: 'The new password is the same as the current one.' })

    try {
      setStatus({ busy: 'Checking your current password…' })
      const [oldKeys, newKeys, { wrapped_private_key }] = await Promise.all([
        deriveFromPassword(name, current),
        deriveFromPassword(name, next),
        api.wrappedKey(),
      ])
      let rewrapped
      try {
        // Opening the key with the old password also proves the password is right.
        rewrapped = await rewrapIdentity(oldKeys.wrapKey, newKeys.wrapKey, wrapped_private_key)
      } catch {
        return setStatus({ error: 'Current password is incorrect.' })
      }
      setStatus({ busy: 'Re-locking your encryption key…' })
      pauseRealtime() // the server ends this session's socket too; reconnect with the new token
      try {
        const res = await api.changePassword({
          current_auth_key: oldKeys.authKey,
          new_auth_key: newKeys.authKey,
          wrapped_private_key: rewrapped,
        })
        await onTokenChange(res.token)
      } catch (err) {
        resumeRealtime()
        throw err
      }
      setCurrent('')
      setNext('')
      setConfirm('')
      setStatus({ done: 'Password changed. Your other devices were signed out.' })
    } catch (err) {
      setStatus({ error: errorText(err, 'The password couldn’t be changed. Try again.') })
    }
  }

  return (
    <section className="pane settings" aria-label="Settings">
      <header className="pane-head">
        <button className="icon-btn back" onClick={onBack} aria-label="Back to conversations">
          <BackIcon />
        </button>
        <GearIcon size={22} />
        <div className="pane-title">
          <h2>Settings</h2>
          <span className="pane-status">Account and security</span>
        </div>
      </header>

      <div className="settings-body">
        <div className="card account-card">
          <Avatar name={name} size={48} />
          <div>
            <div className="account-name">{name}</div>
            <div className="quiet">Your username is how people find you. It can’t be changed.</div>
          </div>
        </div>

        <form className="card" onSubmit={changePassword} noValidate>
          <h3>Change password</h3>
          <p className="quiet">
            Your password also locks your encryption key. Changing it re-locks the same key in your browser, so your
            messages stay readable and your safety codes don’t change. Other devices are signed out.
          </p>
          <label>
            Current password
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label>
            New password
            <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          <label>
            Confirm new password
            <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          <div className="form-status" aria-live="polite" aria-atomic="true">
            {status.error && <p className="error">{status.error}</p>}
            {status.busy && <p className="busy">{status.busy}</p>}
            {status.done && <p className="success">{status.done}</p>}
          </div>
          <button className="primary" type="submit" disabled={!!status.busy || !current || !next || !confirm}>
            Change password
          </button>
        </form>

        <div className="card danger-zone">
          <h3>Delete account</h3>
          <p className="quiet">
            Permanently deletes your account, every message you sent or received, your photos and files, and your
            reactions. The people you talked to lose these conversations too. This can’t be undone.
          </p>
          <button className="danger-outline" onClick={() => setDeleteOpen(true)}>
            Delete account…
          </button>
        </div>
      </div>

      {deleteOpen && <DeleteAccountDialog session={session} onClose={() => setDeleteOpen(false)} onDeleted={onAccountDeleted} />}
    </section>
  )
}

function DeleteAccountDialog({ session, onClose, onDeleted }: { session: Session; onClose: () => void; onDeleted: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [password, setPassword] = useState('')
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({})

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  async function confirmDelete(e: FormEvent) {
    e.preventDefault()
    if (!password) return setState({ error: 'Enter your password to confirm.' })
    setState({ busy: true })
    try {
      const { authKey, wrapKey } = await deriveFromPassword(session.user.username, password)
      const { wrapped_private_key } = await api.wrappedKey()
      try {
        await unwrapIdentity(wrapKey, wrapped_private_key)
      } catch {
        return setState({ error: 'That password is incorrect.' })
      }
      await api.deleteAccount(authKey)
      await onDeleted()
    } catch (err) {
      setState({ error: errorText(err, 'The account couldn’t be deleted. Try again.') })
    }
  }

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="del-acc-title">
      <form onSubmit={confirmDelete} noValidate>
        <h2 id="del-acc-title">Delete your account?</h2>
        <p>
          Your account <strong>{session.user.username}</strong>, all its conversations, photos and files will be
          deleted from the server for good.
        </p>
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        </label>
        <div className="form-status" aria-live="polite">
          {state.error && <p className="error">{state.error}</p>}
          {state.busy && !state.error && <p className="busy">Deleting…</p>}
        </div>
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="danger-solid" disabled={state.busy && !state.error}>
            Delete my account
          </button>
        </div>
      </form>
    </dialog>
  )
}

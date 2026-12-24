import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { createIdentity, deriveFromPassword, unwrapIdentity } from '../lib/crypto'
import type { Session } from '../lib/session'
import { LockMark } from './Icons'

type Mode = 'login' | 'register'
const USERNAME_RE = /^[a-z0-9_]{3,20}$/

export function AuthScreen({ onAuthenticated, notice }: { onAuthenticated: (s: Session) => Promise<void>; notice?: string }) {
  const [mode, setMode] = useState<Mode>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  function switchMode(m: Mode) {
    setMode(m)
    setError('')
    setConfirm('')
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const name = username.trim().toLowerCase()

    if (mode === 'register') {
      if (!USERNAME_RE.test(name)) return setError('Use 3–20 letters, numbers or underscores for your username.')
      if (password.length < 8) return setError('Use at least 8 characters for your password.')
      if (password !== confirm) return setError('The two passwords don’t match.')
    } else if (!name || !password) {
      return setError('Enter your username and password.')
    }

    try {
      setBusy('Deriving keys from your password…')
      const { authKey, wrapKey } = await deriveFromPassword(name, password)

      if (mode === 'register') {
        setBusy('Generating your encryption key…')
        const id = await createIdentity(wrapKey)
        setBusy('Creating your account…')
        const res = await api.register({ username: name, auth_key: authKey, public_key: id.publicKey, wrapped_private_key: id.wrapped })
        await onAuthenticated({ token: res.token, user: res.user, publicKey: id.publicKey, privateKey: id.privateKey })
      } else {
        setBusy('Signing in…')
        const res = await api.login(name, authKey)
        setBusy('Unlocking your encryption key…')
        const privateKey = await unwrapIdentity(wrapKey, res.wrapped_private_key)
        await onAuthenticated({ token: res.token, user: res.user, publicKey: res.public_key, privateKey })
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Your encryption key couldn’t be unlocked. Try signing in again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="auth">
      <section className="auth-intro">
        <div className="brand">
          <LockMark />
          <span>Secure Chat</span>
        </div>
        <h1>Private messages, sealed on your device.</h1>
        <p>
          Every message is encrypted in your browser before it is sent. The server stores and forwards
          ciphertext it has no key for.
        </p>
        <pre className="auth-cipher" aria-hidden="true">
          {'k3QX9vLm0pRt+YwB2aZcE7uJ\nq/8HdN1fGs5oKiVe4TxUb6Wr\nM0yPnAh=  ← what the server sees'}
        </pre>
      </section>

      <section className="auth-panel">
        {notice && <p className="notice">{notice}</p>}
        <div className="tabs" role="tablist" aria-label="Account">
          <button role="tab" aria-selected={mode === 'login'} onClick={() => switchMode('login')}>
            Sign in
          </button>
          <button role="tab" aria-selected={mode === 'register'} onClick={() => switchMode('register')}>
            Create account
          </button>
        </div>

        <form onSubmit={submit} noValidate>
          <label>
            Username
            <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {mode === 'register' && (
            <>
              <label>
                Confirm password
                <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </label>
              <p className="hint">
                Your password also unlocks your encryption key and is never sent to the server. If you forget it,
                your messages can’t be recovered.
              </p>
            </>
          )}

          <div className="form-status" aria-live="polite" aria-atomic="true">
            {error && <p className="error">{error}</p>}
            {busy && <p className="busy">{busy}</p>}
          </div>

          <button className="primary" type="submit" disabled={!!busy}>
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
      </section>
    </main>
  )
}

import { useCallback, useEffect, useState } from 'react'
import { setToken, setUnauthorizedHandler } from './lib/api'
import { clearFileCache } from './lib/files'
import { clearSession, loadSession, saveSession, type Session } from './lib/session'
import { AuthScreen } from './components/AuthScreen'
import { ChatApp } from './components/ChatApp'

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)

  const logout = useCallback(async () => {
    setToken(null)
    setSession(null)
    clearFileCache()
    await clearSession()
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => void logout())
    loadSession().then((s) => {
      if (s) {
        setToken(s.token)
        setSession(s)
      }
      setLoading(false)
    })
  }, [logout])

  const login = useCallback(async (s: Session) => {
    setToken(s.token)
    await saveSession(s)
    setSession(s)
  }, [])

  if (loading) return null
  return session ? <ChatApp key={session.user.id} session={session} onLogout={logout} /> : <AuthScreen onAuthenticated={login} />
}

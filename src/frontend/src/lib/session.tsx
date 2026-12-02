// Authenticated session (SAD §4.1 SessionStore, DECISIONS.md ADR-01).
// Keeps the opaque bearer token strictly in browser memory (never URLs or localStorage).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getSessionApi, logoutApi } from '../api/auth'
import { setAccessTokenProvider } from '../api/client'
import type { Session } from '../types/api'

interface SessionValue {
  session: Session | null
  signIn: (session: Session) => void
  signOut: () => Promise<void>
  refreshSession: () => Promise<void>
}

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const tokenRef = useRef<string | null>(null)

  useEffect(() => {
    setAccessTokenProvider(() => tokenRef.current)
    return () => setAccessTokenProvider(() => null)
  }, [])

  const signIn = useCallback((next: Session) => {
    tokenRef.current = next.accessToken
    setSession(next)
  }, [])

  const signOut = useCallback(async () => {
    const activeToken = tokenRef.current
    tokenRef.current = null
    setSession(null)
    if (activeToken && !activeToken.startsWith('mock-')) {
      try {
        await logoutApi()
      } catch {
        /* Session is already cleared locally; ignore network/already-revoked errors. */
      }
    }
  }, [])

  const refreshSession = useCallback(async () => {
    const activeToken = tokenRef.current
    if (!activeToken || activeToken.startsWith('mock-')) return
    try {
      const info = await getSessionApi(activeToken)
      setSession((prev) => (prev ? { ...prev, expiresAt: info.expiresAt, user: info.user } : null))
    } catch {
      tokenRef.current = null
      setSession(null)
    }
  }, [])

  // Auto-clear local state once absolute expiry passes (server remains authoritative).
  useEffect(() => {
    if (!session) return
    const msLeft = Date.parse(session.expiresAt) - Date.now()
    const delay = Math.max(0, Math.min(msLeft, 2_147_483_647))
    const timer = window.setTimeout(() => {
      tokenRef.current = null
      setSession(null)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [session])

  const value = useMemo(
    () => ({ session, signIn, signOut, refreshSession }),
    [session, signIn, signOut, refreshSession],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

// oxlint-disable-next-line react/only-export-components -- hook lives next to its provider
export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside <SessionProvider>')
  return value
}

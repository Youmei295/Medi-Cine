// Authenticated session (SAD §4.1 SessionStore, DECISIONS.md ADR-01).
//
// Token storage (NFR 2.1): the short-lived opaque access token (15m default) lives
// strictly in JS memory — NEVER in sessionStorage, localStorage, a URL, or logs.
// Persistence across page reloads relies solely on the server-managed HttpOnly,
// SameSite=Strict refresh cookie rotated via `POST /api/v1/auth/sessions/refresh`.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getSessionApi, logoutApi, refreshSessionApi } from '../api/auth'
import { ApiHttpError, setAccessTokenProvider, setUnauthorizedRefreshHandler } from '../api/client'
import type { Session } from '../types/api'

export type SessionStatus = 'checking' | 'authenticated' | 'unauthenticated' | 'error'

interface SessionValue {
  session: Session | null
  /** `checking` while an existing refresh cookie or token is verified; `error` when the server could not be reached. */
  status: SessionStatus
  signIn: (session: Session) => void
  signOut: () => Promise<void>
  /**
   * Asks the server who the token belongs to (`getSession`). Skipped when the
   * session was verified moments ago unless `force` is set. A 401/403 clears
   * the session; a network or 5xx failure sets status `error` (fail closed).
   */
  verifySession: (force?: boolean) => Promise<void>
  /** Verifies again after status `error`, showing the checking state meanwhile. */
  retrySession: () => Promise<void>
  /**
   * Forgets the session locally without calling logout: for when the server has already
   * revoked every token of the account (password changed, updateCredentials 204).
   */
  forgetRevokedSession: () => void
}

/** A verification younger than this is reused when entering a guarded area. */
const FRESH_MS = 60_000
/** Refresh proactively this many ms before the short-lived access token expires. */
const REFRESH_SKEW_MS = 60_000

// Strictly in-memory access token: gone on tab reload until silent refresh rotates it.
let accessToken: string | null = null
setAccessTokenProvider(() => accessToken)

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [status, setStatus] = useState<SessionStatus>('checking')
  const verifiedAt = useRef<number | null>(null)
  const inflight = useRef<Promise<void> | null>(null)
  const inflightRefresh = useRef<Promise<string | null> | null>(null)
  // Bumped whenever the session changes, so a late answer for an older epoch is ignored.
  const epoch = useRef(0)

  const clearSession = useCallback(() => {
    epoch.current += 1
    accessToken = null
    verifiedAt.current = null
    setSession(null)
    setStatus('unauthenticated')
  }, [])

  const signIn = useCallback((next: Session) => {
    epoch.current += 1
    accessToken = next.accessToken
    verifiedAt.current = Date.now() // login just came from the server
    setSession(next)
    setStatus('authenticated')
  }, [])

  const refreshAccessToken = useCallback(async (): Promise<string | null> => {
    if (inflightRefresh.current) return inflightRefresh.current

    const myEpoch = epoch.current
    const run = (async () => {
      try {
        const next = await refreshSessionApi()
        if (epoch.current !== myEpoch) return null
        accessToken = next.accessToken
        verifiedAt.current = Date.now()
        setSession(next)
        setStatus('authenticated')
        return next.accessToken
      } catch (error) {
        if (epoch.current !== myEpoch) return null
        if (error instanceof ApiHttpError && (error.status === 401 || error.status === 403)) {
          clearSession()
        } else {
          verifiedAt.current = null
          setSession(null)
          setStatus('error')
        }
        return null
      } finally {
        inflightRefresh.current = null
      }
    })()

    inflightRefresh.current = run
    return run
  }, [clearSession])

  useEffect(() => {
    setUnauthorizedRefreshHandler(refreshAccessToken)
    return () => setUnauthorizedRefreshHandler(null)
  }, [refreshAccessToken])

  const signOut = useCallback(async () => {
    const token = accessToken
    try {
      if (token) {
        await logoutApi(token)
      }
    } catch {
      /* Clear local state even when the token was already revoked or the server is unreachable. */
    } finally {
      clearSession()
    }
  }, [clearSession])

  const verifySession = useCallback(
    async (force = false) => {
      const token = accessToken
      if (!token) {
        await refreshAccessToken()
        return
      }
      if (!force && verifiedAt.current !== null && Date.now() - verifiedAt.current < FRESH_MS) return
      if (inflight.current) return inflight.current

      const myEpoch = epoch.current
      const run = (async () => {
        try {
          const info = await getSessionApi(token)
          if (epoch.current !== myEpoch) return
          verifiedAt.current = Date.now()
          setSession({ accessToken: token, tokenType: 'Bearer', expiresAt: info.expiresAt, user: info.user })
          setStatus('authenticated')
        } catch (error) {
          if (epoch.current !== myEpoch) return
          if (error instanceof ApiHttpError && (error.status === 401 || error.status === 403)) {
            clearSession()
          } else {
            verifiedAt.current = null
            setSession(null)
            setStatus('error')
          }
        } finally {
          inflight.current = null
        }
      })()
      inflight.current = run
      return run
    },
    [clearSession, refreshAccessToken],
  )

  const retrySession = useCallback(() => {
    setStatus('checking')
    return verifySession(true)
  }, [verifySession])

  // On mount, silently bootstrap the in-memory access token using the HttpOnly refresh cookie.
  useEffect(() => {
    void refreshAccessToken()
  }, [refreshAccessToken])

  // Proactively rotate the access token shortly before expiry to avoid interrupting active flows.
  useEffect(() => {
    if (!session) return
    const msLeft = Date.parse(session.expiresAt) - Date.now()
    if (msLeft <= 0) {
      void refreshAccessToken()
      return
    }
    const refreshDelay = Math.max(10_000, Math.min(msLeft - REFRESH_SKEW_MS, 2_147_483_647))
    const timer = window.setTimeout(() => {
      void refreshAccessToken()
    }, refreshDelay)
    return () => window.clearTimeout(timer)
  }, [session, refreshAccessToken])

  const value = useMemo(
    () => ({ session, status, signIn, signOut, verifySession, retrySession, forgetRevokedSession: clearSession }),
    [session, status, signIn, signOut, verifySession, retrySession, clearSession],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

// oxlint-disable-next-line react/only-export-components -- hook lives next to its provider
export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside <SessionProvider>')
  return value
}

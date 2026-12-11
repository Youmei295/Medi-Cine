// Authenticated session (SAD §4.1 SessionStore, DECISIONS.md ADR-01).
//
// Token storage (FE-03, option A): only the opaque bearer token is kept, in
// sessionStorage (per tab, gone when the tab closes). Never in a URL, in
// localStorage or in a log. The user and role are NOT stored: after a reload
// the role is unknown until `getSession` answers, so a tampered storage value
// can never open a Staff/Admin screen (the server stays authoritative).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getSessionApi, logoutApi } from '../api/auth'
import { ApiHttpError, setAccessTokenProvider } from '../api/client'
import type { Session } from '../types/api'

export type SessionStatus = 'checking' | 'authenticated' | 'unauthenticated' | 'error'

interface SessionValue {
  session: Session | null
  /** `checking` while a stored token is verified with the server; `error` when the server could not be reached. */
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

const STORAGE_KEY = 'medi-cine.access-token'
const MOCK_TOKEN_PREFIX = 'mock-'
/** A verification younger than this is reused when entering a guarded area. */
const FRESH_MS = 60_000

function readStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function writeStoredToken(token: string | null) {
  try {
    if (token) window.sessionStorage.setItem(STORAGE_KEY, token)
    else window.sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    /* Storage blocked: the session just lasts until reload. */
  }
}

const isMockToken = (token: string) => token.startsWith(MOCK_TOKEN_PREFIX)

// One session per page: the API client reads the token from here, so it is
// already available to children that fire requests before the provider's effects run.
let accessToken: string | null = readStoredToken()
setAccessTokenProvider(() => accessToken)

const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [status, setStatus] = useState<SessionStatus>(accessToken ? 'checking' : 'unauthenticated')
  const verifiedAt = useRef<number | null>(null)
  const inflight = useRef<Promise<void> | null>(null)
  // Bumped whenever the token changes, so a late `getSession` answer for an old token is ignored.
  const epoch = useRef(0)

  const clearSession = useCallback(() => {
    epoch.current += 1
    accessToken = null
    verifiedAt.current = null
    writeStoredToken(null)
    setSession(null)
    setStatus('unauthenticated')
  }, [])

  const signIn = useCallback((next: Session) => {
    epoch.current += 1
    accessToken = next.accessToken
    // Mock sessions (VITE_USE_MOCK_AUTH) are local only and never stored.
    writeStoredToken(isMockToken(next.accessToken) ? null : next.accessToken)
    verifiedAt.current = Date.now() // login just came from the server
    setSession(next)
    setStatus('authenticated')
  }, [])

  const signOut = useCallback(async () => {
    const token = accessToken
    try {
      if (token && !isMockToken(token)) {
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
      // No token: already `unauthenticated`. Mock token: `signIn` already set `authenticated`.
      if (!token || isMockToken(token)) return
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
    [clearSession],
  )

  const retrySession = useCallback(() => {
    setStatus('checking') // show the placeholder again while the server is asked
    return verifySession(true)
  }, [verifySession])

  // After a reload the token may still be in storage: find out who it belongs to.
  useEffect(() => {
    if (accessToken) void verifySession()
  }, [verifySession])

  // Drop the session once its absolute expiry passes (the server stays authoritative).
  useEffect(() => {
    if (!session) return
    const msLeft = Date.parse(session.expiresAt) - Date.now()
    const timer = window.setTimeout(clearSession, Math.max(0, Math.min(msLeft, 2_147_483_647)))
    return () => window.clearTimeout(timer)
  }, [session, clearSession])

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

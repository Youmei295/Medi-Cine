import { useEffect, useRef, useState } from 'react'

/**
 * Seconds left until `expiresAt`, calibrated to `serverTime` so client/server
 * clock skew does not shift the countdown. `onExpire` is called once when the
 * remaining time reaches 0. The clock is read only inside effect callbacks, never
 * during render. The server's expiresAt is the source of truth (D4).
 */
export function useCountdown(expiresAt: string | null, serverTime: string | null, onExpire?: () => void): number {
  const [tickState, setTickState] = useState<{ key: string; remaining: number } | null>(null)
  const onExpireRef = useRef(onExpire)

  useEffect(() => {
    onExpireRef.current = onExpire
  }, [onExpire])

  const deadline = expiresAt ? Date.parse(expiresAt) : Number.NaN
  const parsedServer = serverTime ? Date.parse(serverTime) : Number.NaN
  const key = expiresAt && !Number.isNaN(deadline) ? `${expiresAt}|${serverTime ?? ''}` : null

  useEffect(() => {
    if (!expiresAt || !key) return
    const dl = Date.parse(expiresAt)
    if (Number.isNaN(dl)) return
    const srv = serverTime ? Date.parse(serverTime) : Number.NaN
    const offsetMs = Number.isNaN(srv) ? 0 : srv - Date.now()
    const calcRemaining = () => Math.max(0, Math.ceil((dl - (Date.now() + offsetMs)) / 1000))

    if (calcRemaining() <= 0) {
      const timeout = window.setTimeout(() => {
        setTickState({ key, remaining: 0 })
        onExpireRef.current?.()
      }, 0)
      return () => window.clearTimeout(timeout)
    }

    const timer = window.setInterval(() => {
      const left = calcRemaining()
      setTickState({ key, remaining: left })
      if (left <= 0) {
        window.clearInterval(timer)
        onExpireRef.current?.()
      }
    }, 1000)

    return () => window.clearInterval(timer)
  }, [expiresAt, serverTime, key])

  if (!expiresAt || !key || Number.isNaN(deadline)) return 0
  if (tickState?.key === key) return tickState.remaining
  if (!Number.isNaN(parsedServer)) return Math.max(0, Math.ceil((deadline - parsedServer) / 1000))
  return 0
}

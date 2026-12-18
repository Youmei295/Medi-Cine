import { useEffect, useRef, useState } from 'react'

export type CheckoutData = {
  session: Record<string, string>
  mobile: boolean
  mobileUrl: string
  qr: { width: number; path: string } | null
  returnOrigins: string[]
  expiresAt: string
  serverTime: string
  amount: number
  providerRef: string
}

type CheckoutStatus = {
  statusCode: '00' | '01' | '02'
  serverTime: string
  submitted: boolean
  acknowledged: boolean
}

export function useCheckout(data: CheckoutData) {
  const [state, setState] = useState<CheckoutStatus>({
    statusCode: '01', serverTime: data.serverTime, submitted: false, acknowledged: false,
  })
  const [clock, setClock] = useState(() => {
    const now = Date.now()
    return { now, offset: Date.parse(data.serverTime) - now }
  })
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const submitting = useRef(false)
  const [confirmed, setConfirmed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const remaining = Math.max(0, Math.ceil((Date.parse(data.expiresAt) - clock.now - clock.offset) / 1000))
  const submitted = confirmed || state.submitted || state.statusCode !== '01'

  useEffect(() => {
    const timer = window.setInterval(() => setClock(current => ({ ...current, now: Date.now() })), 1000)
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', onShow)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pageshow', onShow)
    }
  }, [])

  useEffect(() => {
    const stop = new AbortController()
    let timer: number
    const statusUrl = '/checkout/status?' + new URLSearchParams(data.session)

    async function poll() {
      try {
        const response = await fetch(statusUrl, {
          cache: 'no-store',
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]),
        })
        if (!response.ok) throw new Error('Checkout status is unavailable')
        const result: CheckoutStatus = await response.json()
        if (stop.signal.aborted) return
        const now = Date.now()
        setClock({ now, offset: Date.parse(result.serverTime) - now })
        setState(result)
        setError('')
        if (result.acknowledged && result.statusCode !== '01') return
      } catch {
        if (stop.signal.aborted) return
        setError('Chưa tải được trạng thái. Hệ thống sẽ thử lại.')
      }
      timer = window.setTimeout(() => void poll(), 3000)
    }

    void poll()
    return () => {
      stop.abort()
      window.clearTimeout(timer)
    }
  }, [data.session, refresh])

  async function confirm(scenario: string, delay: number) {
    if (submitted || submitting.current || Date.now() + clock.offset >= Date.parse(data.expiresAt)) return
    submitting.current = true
    setConfirming(true)
    setError('')
    try {
      const query = new URLSearchParams({ scenario, delaySeconds: String(delay) })
      const response = await fetch('/checkout/confirm?' + query, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data.session),
        signal: AbortSignal.timeout(15000),
      })
      if (response.status === 410) return
      if (!response.ok) throw new Error('Checkout confirmation is unavailable')
      setConfirmed(true)
    } catch {
      setError('Chưa xác định được kết quả gửi. Hãy kiểm tra lại trạng thái. Thử lại vẫn dùng cùng giao dịch.')
    } finally {
      submitting.current = false
      setConfirming(false)
      setRefresh(value => value + 1)
    }
  }

  const countdown = [Math.floor(remaining / 60), remaining % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  return { state, remaining, countdown, submitted, confirming, error, confirm }
}

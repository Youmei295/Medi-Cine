import { useEffect, useRef, useState } from 'react'

function allowedReturn(value: unknown, origins: string[], sourceOrigin?: string): URL | undefined {
  if (typeof value !== 'string') return
  try {
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (!['http:', 'https:'].includes(url.protocol) || (!local && !origins.includes(url.origin))
      || url.username || url.password || url.search || url.hash
      || !/^\/bookings\/[A-Za-z0-9_-]+$/.test(url.pathname)
      || (sourceOrigin && url.origin !== sourceOrigin)) return
    return url
  } catch {
    return
  }
}

export function useCheckoutReturn(origins: string[], mobile: boolean) {
  const [target, setTarget] = useState(() => allowedReturn(
    new URLSearchParams(window.location.hash.slice(1)).get('mediCineReturn'), origins,
  ))
  const bridge = useRef<{ source: Window; nonce: string } | undefined>(undefined)
  const timer = useRef<number | undefined>(undefined)
  const requested = useRef(false)
  const [returning, setReturning] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const message = event.data
      if (message?.type === 'MEDI_CINE_CHECKOUT_CONTEXT') {
        const url = allowedReturn(message.returnUrl, origins, event.origin)
        if (!url || !event.source || !('focus' in event.source) || typeof message.nonce !== 'string'
          || message.nonce.length < 16 || message.nonce.length > 128
          || (target && url.href !== target.href)
          || (bridge.current && event.source !== bridge.current.source)) return
        bridge.current = { source: event.source, nonce: message.nonce }
        if (!target) setTarget(url)
      } else if (message?.type === 'MEDI_CINE_CHECKOUT_RETURN_ACK' && requested.current && target
        && bridge.current && event.source === bridge.current.source
        && event.origin === target.origin && message.nonce === bridge.current.nonce) {
        window.clearTimeout(timer.current)
        window.close()
        timer.current = window.setTimeout(() => window.location.replace(target.href), 400)
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [origins, target])

  useEffect(() => () => window.clearTimeout(timer.current), [])

  function returnToBooking() {
    if (requested.current) return
    requested.current = true
    setReturning(true)
    const parent = bridge.current
    if (target && parent) {
      try {
        parent.source.focus()
        parent.source.postMessage({ type: 'MEDI_CINE_CHECKOUT_RETURN', nonce: parent.nonce }, target.origin)
        timer.current = window.setTimeout(() => window.location.replace(target.href), 1500)
      } catch {
        window.location.replace(target.href)
      }
    } else if (target) {
      window.location.replace(target.href)
    } else {
      window.close()
      timer.current = window.setTimeout(() => {
        setNotice('Bạn có thể đóng tab này và quay lại tab Medi-Cine ban đầu để xem trạng thái đơn và vé.')
        requested.current = false
        setReturning(false)
      }, 400)
    }
  }

  const label = target ? 'Quay lại Medi-Cine để xem vé'
    : mobile ? 'Hoàn tất và đóng trang' : 'Quay lại tab Medi-Cine'
  return { returnToBooking, returning, notice, label }
}

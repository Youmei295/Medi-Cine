const CONTEXT = 'MEDI_CINE_CHECKOUT_CONTEXT'
const RETURN = 'MEDI_CINE_CHECKOUT_RETURN'
const ACK = 'MEDI_CINE_CHECKOUT_RETURN_ACK'

function isAllowedCheckoutUrl(address: string): URL {
  const url = new URL(address)
  const isLocalHttp =
    url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('Unsupported checkout URL protocol')
  }
  if (url.username || url.password) {
    throw new Error('Checkout URL must not contain credentials')
  }
  return url
}

function bookingAddress(bookingId: string): string {
  return new URL(`/bookings/${encodeURIComponent(bookingId)}`, window.location.origin).href
}

export function checkoutWithReturn(address: string, bookingId: string): string {
  const url = isAllowedCheckoutUrl(address)
  // A fragment does not change the provider's signed query. The gateway validates
  // its destination against allowed frontend origins before using it as a fallback.
  url.hash = new URLSearchParams({ mediCineReturn: bookingAddress(bookingId) }).toString()
  return url.href
}

export function connectCheckoutReturn(tab: Window, address: string, bookingId: string): void {
  const origin = isAllowedCheckoutUrl(address).origin
  const returnUrl = bookingAddress(bookingId)
  const nonce = crypto.randomUUID()
  const deadline = Date.now() + 30 * 60 * 1000
  const cleanup = () => {
    window.clearInterval(timer)
    window.removeEventListener('message', onMessage)
    window.removeEventListener('pagehide', cleanup)
  }
  function onMessage(event: MessageEvent) {
    if (event.source !== tab || event.origin !== origin || event.data?.type !== RETURN || event.data.nonce !== nonce) return
    // Navigation is decided by this tab's own booking, never by a URL from checkout.
    tab.postMessage({ type: ACK, nonce }, origin)
    window.focus()
    if (window.location.pathname !== new URL(returnUrl).pathname) window.location.assign(returnUrl)
    else window.dispatchEvent(new Event('medi-cine-payment-return'))
    cleanup()
  }
  const timer = window.setInterval(() => {
    if (tab.closed || Date.now() >= deadline) { cleanup(); return }
    tab.postMessage({ type: CONTEXT, nonce, returnUrl }, origin)
  }, 500)
  window.addEventListener('message', onMessage)
  window.addEventListener('pagehide', cleanup)
}

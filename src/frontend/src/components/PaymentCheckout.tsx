import { useEffect, useRef, useState } from 'react'
import { ApiHttpError, generateIdempotencyKey } from '../api/client'
import { getPayment, initiatePayment } from '../api/reservations'
import { useSession } from '../lib/session'
import type { Booking, Payment } from '../types/api'
import { checkoutWithReturn, connectCheckoutReturn } from '../lib/paymentCheckoutWindow'

function checkoutAddress(payment: Payment | null): string | null {
  if (payment?.status !== 'PENDING' || payment.sessionStatus !== 'READY' || !payment.checkoutUrl) return null
  if (Date.parse(payment.expiresAt) <= Date.parse(payment.serverTime)) return null
  try {
    const url = new URL(payment.checkoutUrl)
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !local) || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

// Server codes that prove the payment gateway itself is down (payment.rs, openapi initiatePayment 503).
const GATEWAY_DOWN = new Set(['PAYMENT_SANDBOX_UNAVAILABLE', 'PROVIDER_UNAVAILABLE'])

// The same request is still being processed: keep its key (backend reservations/mod.rs).
const IN_PROGRESS = 'IDEMPOTENCY_IN_PROGRESS'

export default function PaymentCheckout({ booking, serverOffsetMs, expired, onRefresh }: {
  booking: Booking
  /** Server clock minus local clock, measured from when the booking read was sent (an upper bound). */
  serverOffsetMs: number
  expired: boolean
  onRefresh: () => void
}) {
  const { verifySession } = useSession()
  const [payment, setPayment] = useState<Payment | null>(null)
  const [creating, setCreating] = useState(false)
  const [loadingExisting, setLoadingExisting] = useState(Boolean(booking.paymentId))
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  // Set once the deadline is known to have passed here: no checkout link is shown again, even
  // while the booking read that confirms the expiry is still on its way (D26).
  const [lateLatched, setLateLatched] = useState(false)
  const [readError, setReadError] = useState('')
  const retryKey = useRef<string | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const busy = useRef(false)
  const checkoutWindow = useRef<Window | null>(null)
  const expiredRef = useRef(expired)
  // Server clock minus local clock, upper bound; lets us check the deadline at any moment.
  const clockOffset = useRef(serverOffsetMs)
  // Bumped by "Cập nhật trạng thái" so a payment read that stopped (403/404) runs again.
  const [readAttempt, setReadAttempt] = useState(0)
  const paymentId = payment?.id ?? booking.paymentId

  useEffect(() => () => {
    requestRef.current?.abort()
    // Close only the loading placeholder; an already-open checkout belongs to the customer.
    if (busy.current) checkoutWindow.current?.close()
  }, [])

  // The hold ran out while the session was being prepared (D26, UCS 4.2.2.5): drop the
  // late answer so the customer is never sent to checkout after the deadline.
  useEffect(() => {
    expiredRef.current = expired
    if (expired && busy.current) {
      requestRef.current?.abort()
      checkoutWindow.current?.close()
    }
  }, [expired])

  useEffect(() => {
    clockOffset.current = Number.isNaN(serverOffsetMs) ? 0 : serverOffsetMs
  }, [serverOffsetMs])

  // The rendered countdown ticks once a second, so a late answer can land between ticks.
  // Read the clock itself (calibrated to the server) before sending the customer anywhere.
  // `answer`: a response stamped by the server and the local time its request was sent; it
  // tightens the estimate when the booking read is old or arrived slowly.
  function pastDeadline(answer?: { serverTime: string; sentAt: number }): boolean {
    const deadline = Date.parse(booking.expiresAt)
    if (Number.isNaN(deadline)) return expiredRef.current
    let offset = clockOffset.current
    const stamped = answer ? Date.parse(answer.serverTime) : Number.NaN
    if (answer && !Number.isNaN(stamped)) offset = Math.max(offset, stamped - answer.sentAt)
    return expiredRef.current || Date.now() + offset >= deadline
  }

  useEffect(() => {
    if (!paymentId) return
    const controller = new AbortController()
    let timer: number | undefined
    async function check() {
      try {
        const current = await getPayment(paymentId!, controller.signal)
        if (controller.signal.aborted) return
        setPayment(current)
        setReadError('')
        if (current.status !== 'PENDING') onRefresh()
        if (current.status === 'PENDING' && !expired) timer = window.setTimeout(() => void check(), 3000)
      } catch (e) {
        if (controller.signal.aborted) return
        if (e instanceof ApiHttpError && e.status === 401) {
          void verifySession(true)
        } else if (e instanceof ApiHttpError && e.status === 403) {
          setReadError('Tài khoản hiện tại không có quyền xem giao dịch thanh toán của đơn này.')
        } else if (e instanceof ApiHttpError && e.status === 404) {
          setReadError('Chưa tìm thấy giao dịch thanh toán của đơn này. Bấm "Cập nhật trạng thái" để kiểm tra lại.')
        } else {
          setReadError('Chưa tải được kết quả thanh toán. Bạn có thể cập nhật trạng thái; đơn vẫn được kiểm tra từ máy chủ.')
          if (!expired) timer = window.setTimeout(() => void check(), 5000)
        }
      } finally {
        if (!controller.signal.aborted) setLoadingExisting(false)
      }
    }
    void check()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [paymentId, expired, onRefresh, verifySession, readAttempt])

  async function startPayment() {
    if (busy.current || expired) return
    busy.current = true
    setCreating(true)
    setError('')
    setNotice('')
    // Open during the click so browsers do not block navigation after the API awaits.
    const tab = window.open('about:blank', '_blank')
    checkoutWindow.current = tab
    if (tab) {
      tab.opener = null
      tab.document.title = 'Đang chuẩn bị thanh toán'
      tab.document.body.textContent = 'Đang chuẩn bị trang thanh toán. Vui lòng chờ…'
    }
    const controller = new AbortController()
    requestRef.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 20000)
    retryKey.current ??= generateIdempotencyKey('payment')
    // Runs in the click handler, not during render.
    // oxlint-disable-next-line react/purity
    const sentAt = Date.now()
    try {
      const current = await initiatePayment(booking.id, retryKey.current, controller.signal)
      // A 202 response is a completed attempt. Use a new request key to retry session
      // preparation; the backend reuses the same durable logical payment/reference.
      retryKey.current = null
      if (controller.signal.aborted) {
        if (pastDeadline()) lateAnswer(tab)
        return
      }
      // A READY that arrives after the deadline is dropped, never stored: its checkout URL must
      // not reach the page, not even as a link for a moment.
      if (pastDeadline({ serverTime: current.serverTime, sentAt })) {
        lateAnswer(tab)
        return
      }
      setPayment(current)
      const address = checkoutAddress(current)
      if (address) {
        if (tab && !tab.closed) {
          connectCheckoutReturn(tab, address, booking.id)
          tab.location.replace(checkoutWithReturn(address, booking.id))
        }
        setNotice(tab && !tab.closed
          ? 'Trang thanh toán mở ở tab mới. Sau khi chọn kết quả, quay lại đây để xem trạng thái đơn và nhận vé.'
          : 'Trang thanh toán đã sẵn sàng. Bấm “Mở trang thanh toán giả lập” để tiếp tục ở tab mới.')
      } else {
        tab?.close()
        setNotice(current.status === 'PENDING'
          ? 'Cổng thanh toán chưa sẵn sàng. Bạn có thể thử lại trên cùng đơn; chưa có kết quả thanh toán được xác nhận.'
          : 'Đang cập nhật kết quả thanh toán từ máy chủ…')
      }
      onRefresh()
    } catch (e) {
      tab?.close()
      const err = e instanceof ApiHttpError ? e : null
      // Only a definite rejection settles this attempt (the next click is a new request). No
      // answer, a gateway/proxy error or "still in progress" keeps the key, so a retry asks
      // about the same attempt and never starts a second one.
      const settled = err !== null && !err.network && err.body.code !== IN_PROGRESS
        && (err.status < 500 || GATEWAY_DOWN.has(err.body.code))
      if (settled) retryKey.current = null
      if (pastDeadline()) lateAnswer(tab)
      else if (err && !err.network && err.body.code === IN_PROGRESS) {
        const wait = Math.min(60, Math.max(1, err.retryAfterSeconds ?? 3))
        setError(`Yêu cầu mở thanh toán trước đó vẫn đang được xử lý. Trang sẽ tự cập nhật sau ${wait} giây; nếu bấm thử lại, hệ thống vẫn dùng đúng yêu cầu cũ.`)
        window.setTimeout(refreshAll, wait * 1000)
      } else if (err?.network)
        setError('Chưa xác định được kết quả mở thanh toán vì mất kết nối trước khi máy chủ trả lời. Hãy cập nhật trạng thái hoặc thử lại trên cùng đơn; đừng tạo đơn khác chỉ vì lỗi kết nối.')
      else if (e instanceof ApiHttpError && e.status === 401) void verifySession(true)
      else if (e instanceof ApiHttpError && (e.status === 403 || e.status === 404))
        setError('Không thể thanh toán đơn này bằng tài khoản hiện tại. Vui lòng kiểm tra lại đơn đặt vé.')
      else if (e instanceof ApiHttpError && (e.body.code === 'HOLD_EXPIRED' || e.body.code === 'BOOKING_NOT_PENDING'))
        setError('Đơn không còn ở trạng thái có thể thanh toán. Đang cập nhật trạng thái mới nhất…')
      else if (e instanceof ApiHttpError && e.status === 503 && GATEWAY_DOWN.has(e.body.code))
        setError('Cổng thanh toán đang tạm ngưng. Thử lại sau ít phút trên cùng đơn; ghế vẫn được giữ đến hết thời hạn thanh toán.')
      else
        setError('Chưa xác định được kết quả mở thanh toán. Hãy cập nhật trạng thái hoặc thử lại trên cùng đơn; đừng tạo đơn khác chỉ vì lỗi kết nối.')
      onRefresh()
    } finally {
      window.clearTimeout(timeout)
      busy.current = false
      checkoutWindow.current = null
      setCreating(false)
    }
  }

  function lateAnswer(tab: Window | null) {
    tab?.close()
    setLateLatched(true)
    setNotice('')
    setError('Đã hết thời hạn thanh toán nên trang thanh toán không được mở. Đang cập nhật trạng thái đơn…')
    onRefresh()
  }

  function refreshAll() {
    setReadAttempt((n) => n + 1)
    onRefresh()
  }

  const address = checkoutAddress(payment)
  const disabled = expired || lateLatched || creating || loadingExisting || Boolean(payment && payment.status !== 'PENDING')
  return (
    <section aria-label="Thanh toán đơn đặt vé" className="mt-8">
      <div className="flex flex-wrap items-center gap-4">
        {address && !expired && !lateLatched ? (
          <a id="booking-open-payment" href={checkoutWithReturn(address, booking.id)} target="_blank" rel="noopener noreferrer" aria-describedby="pay-note"
            onClick={event => {
              if (pastDeadline()) {
                event.preventDefault()
                lateAnswer(null)
                return
              }
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return
              const tab = window.open('about:blank', '_blank')
              if (!tab) return
              event.preventDefault()
              tab.opener = null
              connectCheckoutReturn(tab, address, booking.id)
              tab.location.replace(checkoutWithReturn(address, booking.id))
            }}
            className="rounded-control bg-lamp px-5 py-3 font-semibold text-house">
            Mở trang thanh toán giả lập <span aria-hidden="true">↗</span>
          </a>
        ) : (
          <button id="booking-pay" type="button" onClick={() => void startPayment()} disabled={disabled}
            aria-busy={creating || loadingExisting || undefined} aria-describedby="pay-note"
            className="rounded-control bg-lamp px-5 py-3 font-semibold text-house disabled:cursor-not-allowed disabled:opacity-60">
            {creating ? 'Đang mở thanh toán…' : loadingExisting ? 'Đang kiểm tra thanh toán…'
              : expired || lateLatched ? 'Đã hết thời hạn thanh toán' : 'Thanh toán giả lập'}
          </button>
        )}
        <button id="booking-refresh-payment" type="button" onClick={refreshAll} className="text-screen underline decoration-seat-line underline-offset-4 hover:decoration-lamp">
          Cập nhật trạng thái
        </button>
      </div>
      <p id="pay-note" className="mt-3 max-w-prose text-pretty text-caption text-dust">
        Đây là thanh toán giả lập, không thu tiền thật. Trang thanh toán mở ở tab mới; quay lại trang này sau khi chọn kết quả.
        Vé chỉ được cấp khi máy chủ xác nhận thanh toán.
      </p>
      {notice && <p role="status" className="mt-3 max-w-prose text-caption text-dust">{notice}</p>}
      {(error || readError) && <p role="alert" className="mt-3 max-w-prose text-caption text-velvet">{error || readError}</p>}
    </section>
  )
}

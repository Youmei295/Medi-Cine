import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getAdminPayment, type AdminPayment } from '../../api/adminReports'
import { ApiHttpError } from '../../api/client'
import { Button, Field, Input, Notice, Panel } from '../../components/ui'
import { formatVnd } from '../../lib/format'

const status = { PENDING: 'Đang chờ', SUCCESS: 'Thành công', FAILED: 'Thất bại', EXPIRED: 'Hết hạn' }
const verification = { UNVERIFIED: 'Chưa xác minh', VERIFIED: 'Đã xác minh', CONFLICT: 'Có sai lệch' }
const reconciliation = { NONE: 'Không yêu cầu', REQUIRED: 'Cần đối soát', IN_PROGRESS: 'Đang đối soát', RESOLVED: 'Đã xử lý' }
const refund = { NONE: 'Chưa hoàn', AWAITING_APPROVAL: 'Chờ duyệt', PENDING: 'Chờ hoàn', REFUNDED: 'Đã hoàn', FAILED: 'Hoàn tiền thất bại' }

export default function PaymentLookup() {
  const [id, setId] = useState('')
  const [payment, setPayment] = useState<AdminPayment | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  async function lookup(event: FormEvent) {
    event.preventDefault()
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setPayment(null)
    setError('')
    try {
      const result = await getAdminPayment(id.trim(), controller.signal)
      if (!controller.signal.aborted) setPayment(result)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiHttpError && err.status === 404
        ? 'Không tìm thấy giao dịch với mã này.' : 'Chưa tra cứu được giao dịch. Kiểm tra kết nối rồi bấm "Tra cứu" lần nữa.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <Panel>
    <h2 className="display-wide text-step-2 font-bold">Tra cứu giao dịch</h2>
    <form onSubmit={lookup} className="my-4 flex flex-wrap items-end gap-3">
      <Field id="payment-id" label="Mã thanh toán"><Input name="paymentId" value={id} onChange={(e) => {
        request.current?.abort()
        setBusy(false)
        setPayment(null)
        setError('')
        setId(e.target.value)
      }} required /></Field>
      <Button id="payment-lookup-submit" type="submit" busy={busy} disabled={!id.trim()}>Tra cứu</Button>
    </form>
    {error && <Notice title={error} />}
    {payment && <dl aria-live="polite" className="grid gap-4 sm:grid-cols-3">
      {Object.entries({ 'Mã đơn': payment.bookingId, 'Số tiền': formatVnd(payment.amount), 'Thanh toán': status[payment.status],
        'Xác minh': verification[payment.verificationStatus], 'Đối soát': reconciliation[payment.reconciliationStatus],
        'Hoàn tiền': payment.refundStatus ? refund[payment.refundStatus] : 'Chưa có thông tin',
        ...(payment.refundedAmount !== undefined && { 'Số tiền đã hoàn': formatVnd(payment.refundedAmount) }),
        ...(payment.resolutionReason && { 'Lý do xử lý đối soát': payment.resolutionReason }),
      }).map(([label, value]) => <div key={label}><dt className="text-dust">{label}</dt><dd className="break-all font-semibold">{value}</dd></div>)}
    </dl>}
  </Panel>
}

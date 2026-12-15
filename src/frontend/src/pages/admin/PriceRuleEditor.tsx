import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPriceRule, getAdminPriceRule, listAdminPriceRules, updatePriceRule } from '../../api/adminPricing'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { SEAT_TYPE_LABEL } from '../../components/seat-map/seatVisual'
import { Button, ConfirmDialog, Field, Input, Notice } from '../../components/ui'
import { formatVnd } from '../../lib/format'
import type { PriceRule, PricingCategory, SeatType } from '../../types/api'

export interface PricingCell {
  seatType: SeatType
  category: PricingCategory
  categoryLabel: string
  rule?: PriceRule
}

interface Props {
  cell: PricingCell
  onClose: () => void
  onSaved: (rule: PriceRule) => void
  onRefresh: (rule: PriceRule) => void
}

const maxAmount = 9_000_000_000_000
const amountHint = `Nhập số nguyên từ 1 đến ${formatVnd(maxAmount)}.`

export function PriceRuleEditor({ cell, onClose, onSaved, onRefresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const requestKey = useRef('')
  const [rule, setRule] = useState(cell.rule)
  const [draft, setDraft] = useState(cell.rule?.amount.toString() ?? '')
  const [fieldError, setFieldError] = useState('')
  const [message, setMessage] = useState('')
  const [refreshed, setRefreshed] = useState(false)
  const [recovery, setRecovery] = useState<'duplicate' | 'version' | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const { seatType, category, categoryLabel } = cell
  const amount = Number(draft)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  async function loadCurrent() {
    setBusy(true)
    try {
      const current = rule ? await getAdminPriceRule(rule.id) :
        (await listAdminPriceRules()).find((item) => item.seatType === seatType && item.category === category)
      if (!current) {
        setMessage('Chưa tìm thấy giá hiện có. Tải lại trang để xem bảng giá mới nhất.')
        return
      }
      onRefresh(current)
      setRule(current)
      setDraft(String(current.amount))
      setRecovery(null)
      requestKey.current = ''
      setRefreshed(true)
      setMessage(rule
        ? `Giá vừa được người khác sửa thành ${formatVnd(current.amount)}. Xem lại rồi bấm "Lưu giá" nếu vẫn muốn đổi.`
        : `Đã tải giá hiện có: ${formatVnd(current.amount)}.`)
    } catch {
      setMessage('Chưa tải được giá hiện tại. Kiểm tra kết nối rồi bấm "Thử lại".')
    } finally {
      setBusy(false)
    }
  }

  async function save() {
    setConfirming(false)
    setBusy(true)
    setMessage('')
    setRefreshed(false)
    requestKey.current ||= generateIdempotencyKey('price')
    try {
      const saved = rule
        ? await updatePriceRule(rule.id, { expectedVersion: rule.version, amount }, requestKey.current)
        : await createPriceRule({ seatType, category, amount, currency: 'VND' }, requestKey.current)
      onSaved(saved)
    } catch (error) {
      const body = error instanceof ApiHttpError ? error.body : undefined
      if (body?.code === 'PRICE_RULE_DUPLICATE') {
        setRecovery('duplicate')
        setMessage('Đã có giá cho loại ghế và loại suất này.')
      } else if (body?.code === 'VERSION_CONFLICT') {
        setRecovery('version')
        await loadCurrent()
      } else if (body?.code === 'INVALID_REFERENCE') {
        setMessage('Loại ghế chưa được cấu hình.')
      } else if (body?.code === 'VALIDATION_ERROR' && body.details.some((detail) => detail.field === 'amount')) {
        setFieldError(amountHint)
      } else if (body?.code?.startsWith('IDEMPOTENCY_')) {
        if (body.code === 'IDEMPOTENCY_KEY_REUSED') requestKey.current = ''
        setMessage('Yêu cầu lưu chưa hoàn tất. Bấm "Thử lại" để gửi lại.')
      } else if (error instanceof ApiHttpError && [401, 403].includes(error.status)) {
        setMessage('Tài khoản đang đăng nhập không có quyền sửa giá vé. Đăng nhập lại bằng tài khoản quản trị.')
      } else {
        setMessage('Chưa lưu được giá vé. Kiểm tra kết nối rồi bấm "Thử lại".')
      }
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || recovery) return
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > maxAmount) {
      setFieldError(amountHint)
      dialog.current?.querySelector('input')?.focus()
      return
    }
    if (rule) setConfirming(true)
    else void save()
  }

  return (
    <>
      <dialog ref={dialog} aria-labelledby="price-editor-title" aria-describedby="price-cell"
        onCancel={(event) => {
          event.preventDefault()
          if (!busy) onClose()
        }}
        className="m-auto w-[min(100%-2rem,28rem)] rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge p-6 text-screen backdrop:bg-house/80"
      >
        <h2 id="price-editor-title" className="display-wide text-step-2 font-bold">{rule ? 'Sửa giá vé' : 'Thêm giá vé'}</h2>
        <p id="price-cell" className="mt-2 text-dust">{SEAT_TYPE_LABEL[seatType]}, {categoryLabel.toLowerCase()}</p>
        <form className="mt-5 space-y-5" onSubmit={submit} noValidate>
          {message && <Notice title={message} tone={refreshed ? 'info' : 'error'} />}
          <Field id="price-amount" label="Giá vé (₫)" required error={fieldError}>
            <Input type="number" name="amount" required min={1} max={maxAmount} step={1}
              disabled={busy || !!recovery} value={draft} onChange={(event) => {
                setDraft(event.target.value)
                setFieldError('')
                setMessage('')
                requestKey.current = ''
              }}
            />
          </Field>
          <div className="flex flex-wrap justify-end gap-3">
            <Button id="price-cancel" variant="secondary" disabled={busy} onClick={onClose}>Huỷ</Button>
            {recovery ? (
              <Button id="price-recover" busy={busy} onClick={loadCurrent}>{recovery === 'duplicate' ? 'Sửa giá hiện có' : 'Thử lại'}</Button>
            ) : (
              <Button id="price-save" type="submit" busy={busy} busyLabel="Đang lưu…">{message && !refreshed ? 'Thử lại' : 'Lưu giá'}</Button>
            )}
          </div>
        </form>
      </dialog>
      <ConfirmDialog confirmId="price-edit-confirm" cancelId="price-edit-cancel" open={confirming} title="Xác nhận sửa giá vé"
        description={<><p>{SEAT_TYPE_LABEL[seatType]}, {categoryLabel.toLowerCase()}: đổi từ {rule && formatVnd(rule.amount)} thành {formatVnd(amount)}.</p>
          <p className="mt-2">Các đơn đã tạo giữ nguyên giá cũ. Giá mới áp dụng cho các lượt báo giá sau.</p></>}
        cancelLabel="Quay lại" confirmLabel="Xác nhận lưu" onCancel={() => setConfirming(false)} onConfirm={save}
      />
    </>
  )
}

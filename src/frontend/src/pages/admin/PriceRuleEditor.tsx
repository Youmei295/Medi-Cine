import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPriceRule, getAdminPriceRule, listAdminPriceRules, updatePriceRule } from '../../api/adminPricing'
import { ApiHttpError, generateIdempotencyKey } from '../../api/client'
import { SeatTypeIcon } from '../../components/admin/SeatTypeIcon'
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

const money = new Intl.NumberFormat('vi-VN')
const percentage = new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero' })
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
  const amount = /^\d+$/.test(draft) ? Number(draft) : NaN
  const valid = Number.isSafeInteger(amount) && amount >= 1 && amount <= maxAmount
  const unchanged = rule?.amount === amount
  const delta = rule && valid ? amount - rule.amount : 0
  const displayed = Number.isSafeInteger(amount) ? money.format(amount) : draft

  function changeAmount(next: string) {
    setDraft(next)
    setFieldError('')
    setMessage('')
    requestKey.current = ''
  }

  function editAmount(input: HTMLInputElement, inputEvent: InputEvent) {
    const text = input.value
    if ((inputEvent.inputType === 'insertFromPaste' || inputEvent.data?.includes('.')) && !/^(?:\d+|\d{1,3}(?:\.\d{3})+)$/.test(text)) {
      setFieldError(amountHint)
      return
    }
    const digits = text.replaceAll('.', '')
    if (!/^\d*$/.test(digits)) {
      setFieldError(amountHint)
      return
    }
    const after = text.slice(input.selectionStart ?? text.length).replaceAll('.', '').length
    changeAmount(digits)
    // Anchor the caret by trailing digits when a separator appears or disappears.
    if (digits && Number.isSafeInteger(Number(digits))) input.value = money.format(Number(digits))
    let cursor = input.value.length
    let remaining = after
    while (cursor > 0 && remaining > 0) {
      if (input.value[--cursor] !== '.') remaining--
    }
    input.setSelectionRange(cursor, cursor)
  }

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
        ? `Giá vừa được người khác sửa thành ${formatVnd(current.amount)}. Nhập giá mới nếu vẫn muốn đổi.`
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
    if (busy || recovery || unchanged || fieldError) return
    if (!valid) {
      setFieldError(amountHint)
      dialog.current?.querySelector('input')?.focus()
      return
    }
    if (rule) setConfirming(true)
    else void save()
  }

  return (
    <>
      <dialog ref={dialog} data-unsaved={draft !== (rule?.amount.toString() ?? '') || undefined} aria-labelledby="price-editor-title" aria-describedby="price-cell"
        onCancel={(event) => {
          event.preventDefault()
          if (!busy) onClose()
        }}
        className="m-auto w-[min(100%-1rem,30rem)] max-h-[92dvh] flex-col overflow-hidden open:flex rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge text-screen backdrop:bg-house/80"
      >
        <header className="flex items-center justify-between gap-2 border-b border-aisle shrink-0 px-4 py-3 sm:px-6">
          <h2 id="price-editor-title" className="display-wide text-step-1 font-bold">{rule ? 'Sửa giá vé' : 'Thêm giá vé'}</h2>
          <button aria-label="Đóng" disabled={busy} onClick={onClose}
            className="size-9 rounded-control text-2xl text-dust hover:bg-aisle hover:text-screen">×</button>
        </header>
        <form className="flex min-h-0 flex-col" onSubmit={submit} noValidate>
          <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-3 sm:px-6">
            <div id="price-cell" className="flex flex-wrap items-center gap-3">
              <SeatTypeIcon seatType={seatType} size={32} />
              <div>
                <p className="font-semibold">{SEAT_TYPE_LABEL[seatType]}</p>
                <p className="text-caption text-dust">{categoryLabel} · {seatType === 'SWEETBOX' ? '2 chỗ / 1 vé' : '1 chỗ ngồi'}</p>
              </div>
              {rule && <div className="ml-auto text-right">
                <p className="text-caption text-dust">Giá hiện tại</p>
                <strong className="tabular-nums">{formatVnd(rule.amount)}</strong>
              </div>}
            </div>
            {message && <Notice title={message} tone={refreshed ? 'info' : 'error'} />}
            <Field id="price-amount" label={rule ? 'Giá mới (₫)' : 'Giá vé (₫)'} required error={fieldError}>
              <Input type="text" inputMode="numeric" name="amount" autoComplete="off" required
                className="text-lg font-semibold tabular-nums"
                disabled={busy || !!recovery} value={displayed}
                onChange={(event) => editAmount(event.currentTarget, event.nativeEvent as InputEvent)}
                onKeyDown={(event) => {
                  const input = event.currentTarget
                  const pos = input.selectionStart
                  if (pos === null || pos !== input.selectionEnd) return
                  if (event.key === 'Backspace' && input.value[pos - 1] === '.') input.setSelectionRange(pos - 1, pos - 1)
                  if (event.key === 'Delete' && input.value[pos] === '.') input.setSelectionRange(pos + 1, pos + 1)
                }} />
            </Field>
            {rule && <div role="status" className="flex flex-wrap justify-between gap-1 text-caption text-dust">
              <span>Chênh lệch</span>
              <strong className="tabular-nums text-screen">
                {!valid ? '—' : delta === 0 ? 'Không đổi' : (
                  <>{delta > 0 ? '+' : '−'}{formatVnd(Math.abs(delta))} ({percentage.format(delta / rule.amount)})</>
                )}
              </strong>
            </div>}
            <div className="grid grid-cols-2 gap-2 min-[380px]:grid-cols-4">
              {[-10000, -5000, 5000, 10000].map((step) => {
                const next = (draft ? amount : 0) + step
                return (
                  <button key={step} type="button" disabled={busy || !!recovery || !Number.isSafeInteger(next) || next < 1 || next > maxAmount}
                    className="min-h-10 rounded-control border border-seat-line text-caption font-semibold tabular-nums enabled:hover:border-lamp enabled:hover:text-lamp disabled:opacity-40"
                    onClick={() => changeAmount(String(next))}>
                    {step > 0 ? '+' : '−'}{money.format(Math.abs(step))}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-3 border-t border-aisle shrink-0 px-4 py-3 sm:px-6">
            <Button id="price-cancel" variant="secondary" disabled={busy} onClick={onClose}>Huỷ</Button>
            {recovery ? (
              <Button id="price-recover" busy={busy} onClick={loadCurrent}>{recovery === 'duplicate' ? 'Sửa giá hiện có' : 'Thử lại'}</Button>
            ) : (
              <Button id="price-save" type="submit" disabled={unchanged || !!fieldError} busy={busy} busyLabel="Đang lưu…">{message && !refreshed ? 'Thử lại' : 'Lưu giá'}</Button>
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

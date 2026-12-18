import { useEffect, useId, useMemo, useRef } from 'react'
import { Button, Field, Notice, Textarea } from '../../../components/ui'
import { FormErrorSummary } from '../../../components/ui/StateViews'
import { formatTime, formatWeekdayDay } from '../../../lib/format'
import type { CancellationImpact, Showtime } from '../../../types/api'
import type { ErrorBanner } from './errors'

export function CancellationImpactDialog({
  showtime,
  impact,
  movieTitle,
  roomName,
  reason,
  error,
  busy,
  refreshingImpact,
  onReasonChange,
  onRefreshImpact,
  onCancel,
  onConfirm,
}: {
  showtime: Showtime | null
  impact: CancellationImpact | null
  movieTitle: string
  roomName: string
  reason: string
  error: ErrorBanner | null
  busy: boolean
  refreshingImpact: boolean
  onReasonChange: (value: string) => void
  onRefreshImpact: () => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const descriptionId = useId()
  const reasonId = 'admin-showtime-cancel-reason'
  const reasonLinks = useMemo(() => error?.fields?.reason ? [{ id: reasonId, message: error.fields.reason }] : [], [error, reasonId])
  const open = showtime !== null && impact !== null

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      cancelBtnRef.current?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={open ? descriptionId : undefined}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
      className="m-auto w-[min(100%-2rem,34rem)] rounded-panel border border-aisle bg-wall shadow-float inset-shadow-edge p-6 text-screen backdrop:bg-house/80"
    >
      <h2 id={titleId} className="display-wide text-step-2 font-bold text-velvet">
        Cảnh báo huỷ suất chiếu
      </h2>

      {showtime && impact && (
        <div className="mt-3 grid gap-4">
          <p id={descriptionId} className="wrap-anywhere text-dust">
            Bạn sắp huỷ suất chiếu <span className="font-semibold text-screen">{movieTitle}</span> tại{' '}
            <span className="font-semibold text-screen">{roomName}</span> lúc{' '}
            <span className="tabular font-semibold text-lamp">{formatTime(showtime.startsAt)}</span> (
            {formatWeekdayDay(showtime.startsAt)}).
          </p>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Ghế đang giữ</p>
              <p className="tabular mt-1 text-step-2 font-bold text-screen">{impact.heldSeats}</p>
            </div>
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Vé đã bán</p>
              <p className="tabular mt-1 text-step-2 font-bold text-velvet">{impact.soldTickets}</p>
            </div>
            <div className="rounded-control border border-aisle bg-house p-3">
              <p className="text-caption text-dust">Đơn ảnh hưởng</p>
              <p className="tabular mt-1 text-step-2 font-bold text-screen">{impact.affectedBookings}</p>
            </div>
          </div>

          <p className="tabular text-caption text-dust">
            Thông tin ảnh hưởng có hiệu lực đến {formatTime(impact.expiresAt)}. Hành động huỷ không thể hoàn tác.
          </p>

          {error?.validation && <FormErrorSummary errors={reasonLinks} message={reasonLinks.length === 0 ? error.message : undefined} />}
          {error && !error.validation && (
            <Notice
              tone="error"
              title={error.title}
              action={
                error.code === 'CANCELLATION_IMPACT_STALE' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    busy={refreshingImpact}
                    busyLabel="Đang cập nhật…"
                    onClick={onRefreshImpact}
                  >
                    Cập nhật thống kê ảnh hưởng
                  </Button>
                ) : undefined
              }
            >
              {error.message}
            </Notice>
          )}

          <Field
            id={reasonId}
            label="Lý do huỷ suất chiếu"
            required
            hint="Nhập tối đa 500 ký tự."
            error={error?.fields?.reason}
          >
            <Textarea name="reason"
              value={reason}
              maxLength={500}
              placeholder="Ví dụ: Bảo trì khẩn cấp máy chiếu phòng A"
              onChange={(e) => onReasonChange(e.target.value)}
            />
          </Field>

          <div className="mt-2 flex flex-wrap justify-end gap-3">
            <Button id="admin-showtime-cancel-back" ref={cancelBtnRef} variant="secondary" disabled={busy} onClick={onCancel}>
              Ở lại
            </Button>
            <Button id="admin-showtime-cancel-confirm" variant="danger" busy={busy} busyLabel="Đang huỷ suất…" onClick={onConfirm}>
              Xác nhận huỷ suất chiếu
            </Button>
          </div>
        </div>
      )}
    </dialog>
  )
}

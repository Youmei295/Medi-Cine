import type { ReactNode } from 'react'
import type { ConfirmAdmissionResult } from '../../api/admission'
import type { ApiHttpError } from '../../api/client'
import { getApiErrorMessage, type ApiErrorMessage } from '../../lib/apiErrorMessages'
import { formatTime, formatWeekdayDay } from '../../lib/format'
import type { AdmissionPreview, TicketLookup } from '../../types/api'
import { Button, LoadingSkeleton, StatusBadge } from '../ui'

const TIME_ZONE = 'Asia/Ho_Chi_Minh'
const WINDOW_BEFORE_MS = 30 * 60_000
const WINDOW_AFTER_MS = 15 * 60_000

function formatServerClock(iso: string): string {
  const time = new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIME_ZONE,
  }).format(new Date(iso))
  return `${time}, ${formatWeekdayDay(iso)}`
}

function formatRecordedClock(iso: string): string {
  return new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIME_ZONE,
  }).format(new Date(iso))
}

interface MappedConfirmError {
  title: string
  message: string
  retryable: boolean
}

// oxlint-disable-next-line react/only-export-components -- Shared presentation copy for staff results and their dialog.
export const ADMISSION_ERROR_COPY = {
  TICKET_ALREADY_USED: ['Vé đã được sử dụng', 'Đối chiếu lượt soát trước đó với khách.'],
  SHOWTIME_CANCELLED: ['Suất chiếu đã bị huỷ', 'Hướng dẫn khách đến quầy hỗ trợ để kiểm tra đơn vé.'],
  OUTSIDE_ADMISSION_WINDOW: ['Ngoài giờ nhận khách', 'Đối chiếu giờ nhận khách trước khi kiểm tra vé lại.'],
  WRONG_SHOWTIME: ['Vé không thuộc suất đang chọn', 'Chọn đúng suất hoặc hướng dẫn khách đến đúng phòng.'],
  TICKET_CANCELLED: ['Vé đã bị huỷ', 'Hướng dẫn khách đến quầy hỗ trợ để đối chiếu vé.'],
  UNPAID_TICKET: ['Vé chưa thanh toán', 'Hướng dẫn khách đến quầy để kiểm tra thanh toán.'],
  TICKET_NOT_FOUND: ['Không tìm thấy vé', 'Đối chiếu mã vé với khách rồi thử lại.'],
  IDEMPOTENCY_IN_PROGRESS: ['Lượt xác nhận đang được xử lý', 'Bấm Thử lại xác nhận để kiểm tra kết quả của lượt này.'],
  IDEMPOTENCY_KEY_REUSED: ['Cần kiểm tra vé lại', 'Kiểm tra lại mã vé để bắt đầu một lượt xác nhận mới.'],
  ADMISSION_ATTEMPT_REUSED: ['Lượt xác nhận này đã được dùng', 'Kiểm tra lại mã vé trước khi bắt đầu lượt xác nhận mới.'],
} as const

function mapConfirmError(err: ApiHttpError): MappedConfirmError {
  const code = err.body.code
  const copy = getApiErrorMessage(err, {
    overrides: {
      ...ADMISSION_ERROR_COPY,
      VALIDATION_ERROR: ['Không thể xác nhận với thông tin này', 'Kiểm tra lại suất chiếu và mã vé.'],
      SERVICE_UNAVAILABLE: ['Chưa nhận được kết quả xác nhận', 'Bấm Thử lại xác nhận và chờ kết quả trước khi cho khách vào.'],
    },
    fallback: ['Chưa nhận được kết quả xác nhận', 'Bấm Thử lại xác nhận và chờ kết quả trước khi cho khách vào.'],
  }) ?? { title: 'Chưa xác nhận được lượt vào rạp', message: 'Kiểm tra lại vé trước khi cho khách vào.' }

  if (err.status === 409) {
    switch (code) {
      case 'TICKET_ALREADY_USED':
        return {
          ...copy,
          retryable: false,
        }
      case 'SHOWTIME_CANCELLED':
        return {
          ...copy,
          retryable: false,
        }
      case 'OUTSIDE_ADMISSION_WINDOW':
        return {
          ...copy,
          retryable: false,
        }
      case 'WRONG_SHOWTIME':
        return {
          ...copy,
          retryable: false,
        }
      case 'TICKET_CANCELLED':
        return {
          ...copy,
          retryable: false,
        }
      case 'UNPAID_TICKET':
        return {
          ...copy,
          retryable: false,
        }
      case 'IDEMPOTENCY_IN_PROGRESS':
        return {
          ...copy,
          retryable: true,
        }
      case 'IDEMPOTENCY_KEY_REUSED':
      case 'ADMISSION_ATTEMPT_REUSED':
        return {
          ...copy,
          retryable: false,
        }
      default:
        return {
          ...copy,
          retryable: false,
        }
    }
  }

  if (err.status === 404 && code === 'TICKET_NOT_FOUND') {
    return {
      ...copy,
      retryable: false,
    }
  }

  if (err.status === 422) {
    return {
      ...copy,
      retryable: false,
    }
  }

  if (err.status === 401 || err.status === 403) {
    return {
      ...copy,
      retryable: false,
    }
  }

  return {
    ...copy,
    retryable: true,
  }
}

export interface ConfirmAdmissionState {
  attemptId: string
  idempotencyKey: string
  busy: boolean
  error: ApiHttpError | null
  result: ConfirmAdmissionResult | null
}

export type ValidationPanelData =
  | {
      mode: 'preview'
      preview: AdmissionPreview
      ticketIdentifier: string
      selectedShowtimeSummary: string | null
      confirmState: ConfirmAdmissionState | null
      switchingShowtime?: boolean
      onConfirm: () => void
      onReset: () => void
      onOpenShowtimePicker: () => void
      onSwitchToTicketShowtime?: (ticket: TicketLookup, ticketIdentifier: string) => void
      onLookupTicket: (ticketId: string) => void
      onFocusManualInput: () => void
      onOpenAlertModal: () => void
    }
  | {
      mode: 'lookup'
      lookup: TicketLookup
      hasSelectedShowtime: boolean
      selectedShowtimeId: string | null
      switchingShowtime?: boolean
      onCheckAdmission: (ticketId: string) => void
      onSwitchAndCheckAdmission?: (lookup: TicketLookup) => void
      onReset: () => void
    }

export interface ValidationResultPanelProps {
  lookupMode?: boolean
  loading?: boolean
  confirmationInDialog?: boolean
  error?: { title?: string; message: string } | null
  onRetryRequest?: () => void
  data: ValidationPanelData | null
}

export function ValidationResultPanel(props: ValidationResultPanelProps) {
  const { loading = false, error, data, confirmationInDialog = false } = props
  const confirmation = data?.mode === 'preview' ? data.confirmState : null
  const confirmError = confirmation?.error ? mapConfirmError(confirmation.error) : null
  let status = ''
  let alert = ''

  if (!loading) {
    if (error) {
      alert = error.title ?? 'Không thể kiểm tra vé'
    } else if (data?.mode === 'lookup') {
      status = `Đã tìm thấy vé ghế ${data.lookup.seatLabel}.`
    } else if (confirmation?.result) {
      status = `Đã cho vào lúc ${formatTime(confirmation.result.admission.recordedAt)}.`
    } else if (confirmError && !confirmationInDialog) {
      alert = confirmError.title
    } else if (data?.mode === 'preview' && data.preview.result === 'VALID' && !confirmError && !confirmation?.busy) {
      status = data.preview.ticket
        ? `Vé ghế ${data.preview.ticket.seatLabel} hợp lệ, chờ xác nhận.`
        : 'Vé hợp lệ, chờ xác nhận.'
    }
  }

  return (
    <>
      <p role="status" aria-atomic="true" className="sr-only">{status}</p>
      <p role="alert" aria-atomic="true" className="sr-only">{alert}</p>
      <ValidationResultContent {...props} confirmError={confirmError} />
    </>
  )
}

const resultActions = 'sticky bottom-0 mt-auto flex flex-wrap items-center gap-2.5 bg-wall py-2 lg:static'

function ValidationResultContent({
  lookupMode,
  loading = false,
  error = null,
  onRetryRequest,
  data,
  confirmError,
}: ValidationResultPanelProps & { confirmError: MappedConfirmError | null }) {
  if (loading) {
    return (
      <div className="flex flex-1 flex-col gap-4">
        <p className="font-semibold text-screen">Đang kiểm tra dữ liệu vé…</p>
        <LoadingSkeleton rows={4} label="Đang tải kết quả kiểm tra vé" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex flex-1 flex-col justify-between gap-4">
        <ResultError
          title={error.title ?? 'Không thể kiểm tra vé'}
          action={
            onRetryRequest ? (
              <Button variant="secondary" size="sm" onClick={onRetryRequest}>
                Thử lại
              </Button>
            ) : undefined
          }
          message={error.message}
        />
        <p className="border-t border-aisle pt-3.5 text-caption text-dust">
          Vé hợp lệ sẽ có nút xác nhận. Vé sai suất hoặc đã sử dụng sẽ hiển thị lý do rõ ràng.
        </p>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="flex flex-1 flex-col justify-between gap-4">
        <div className="flex flex-1 flex-col items-center justify-center px-3 py-6 text-center">
          <span
            aria-hidden="true"
            className="flex size-11 items-center justify-center rounded-control border border-seat-line text-dust"
          >
            <MarkIcon kind="lookup" />
          </span>
          <strong className="mt-3 display-wide text-step-1 font-bold text-screen">{lookupMode ? 'Chờ tra cứu vé' : 'Chờ quét mã vé'}</strong>
          <p className="mt-1.5 max-w-xs text-caption text-dust">
            {lookupMode
              ? 'Nhập mã vé để xem thông tin và trạng thái sử dụng.'
              : 'Kiểm tra phòng và ghế trước khi xác nhận khách vào rạp.'}
          </p>
        </div>
      </div>
    )
  }

  // Case 8: UC19 Read-only Lookup
  if (data.mode === 'lookup') {
    const {
      lookup,
      hasSelectedShowtime,
      selectedShowtimeId,
      switchingShowtime = false,
      onCheckAdmission,
      onSwitchAndCheckAdmission,
      onReset,
    } = data
    const needsShowtimeSwitch = !hasSelectedShowtime || selectedShowtimeId !== lookup.showtimeId
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-control border border-seat-line px-2.5 py-0.5 text-caption font-semibold text-screen">
            {lookup.status === 'UNUSED' ? 'Chưa sử dụng' : lookup.status === 'USED' ? 'Đã sử dụng' : 'Đã huỷ'}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <StateMark kind="lookup" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Đã tìm thấy vé</h3>
        </div>

        <p className="text-caption text-dust">
          Thao tác này chỉ đọc dữ liệu và không làm thay đổi trạng thái vé.
        </p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Mã vé</dt>
            <dd className="tabular font-semibold text-screen wrap-anywhere">{lookup.ticketId}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phim</dt>
            <dd className="font-semibold text-screen">{lookup.movieTitle.trim() || 'Phim chưa có tên'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phòng</dt>
            <dd className="font-semibold text-screen">{lookup.roomName.trim() || 'Chưa có thông tin phòng chiếu'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Ghế</dt>
            <dd className="tabular text-step-2 font-bold text-screen">{lookup.seatLabel}</dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-dust">Suất chiếu</dt>
            <dd className="tabular font-semibold text-screen">
              {formatTime(lookup.startsAt)}, {formatWeekdayDay(lookup.startsAt)}
            </dd>
          </div>
        </dl>

        {!hasSelectedShowtime && !onSwitchAndCheckAdmission && (
          <p className="text-caption text-screen">
            Hãy chọn một suất chiếu ở thanh phía trên để kiểm tra điều kiện vào rạp cho vé này.
          </p>
        )}

        <div className={resultActions}>
          {needsShowtimeSwitch && onSwitchAndCheckAdmission ? (
            <Button
              variant="primary"
              id="staff-check-admission"
              busy={switchingShowtime}
              busyLabel="Đang chuyển suất…"
              onClick={() => onSwitchAndCheckAdmission(lookup)}
            >
              Chuyển sang suất {formatTime(lookup.startsAt)} và kiểm tra
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!hasSelectedShowtime}
              id="staff-check-admission"
              onClick={() => onCheckAdmission(lookup.ticketId)}
            >
              Kiểm tra điều kiện vào rạp
            </Button>
          )}
          <Button variant="secondary" disabled={switchingShowtime} onClick={onReset}>
            Tra cứu vé khác
          </Button>
        </div>
      </div>
    )
  }

  const {
    preview,
    ticketIdentifier,
    selectedShowtimeSummary,
    confirmState,
    switchingShowtime = false,
    onConfirm,
    onReset,
    onOpenShowtimePicker,
    onSwitchToTicketShowtime,
    onLookupTicket,
    onFocusManualInput,
    onOpenAlertModal,
  } = data

  const confirmed = confirmState?.result ?? null
  const ticket = preview.ticket

  // Case 2: Confirmed admission (201 Created vs 200 Replay)
  if (confirmed) {
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusBadge
            status={confirmed.replayed ? 'USED' : 'VALID'}
            labelOverride={confirmed.replayed ? 'Đã ghi nhận trước đó' : 'Ghi nhận mới'}
          />
        </div>

        <div className="flex items-center gap-2.5">
          <StateMark kind="confirmed" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Đã cho vào</h3>
        </div>

        <p className="animate-notice-in text-caption text-dust">
          Đã ghi nhận lúc{' '}
          <strong className="tabular text-screen">{formatRecordedClock(confirmed.admission.recordedAt)}</strong>. Mời
          khách đến {ticket?.roomName.trim() || 'phòng chiếu'}.
        </p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Phim</dt>
            <dd className="font-semibold text-screen">{ticket?.movieTitle.trim() || 'Phim chưa có tên'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phòng</dt>
            <dd className="font-semibold text-screen">{ticket?.roomName.trim() || 'Chưa có thông tin phòng chiếu'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Ghế</dt>
            <dd className="tabular text-step-2 font-bold text-screen">{ticket?.seatLabel ?? 'Chưa rõ'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Mã xác nhận</dt>
            <dd className="tabular font-semibold text-screen wrap-anywhere">{confirmed.admission.id}</dd>
          </div>
        </dl>

        <div className={resultActions}>
          <Button variant="primary" onClick={onReset}>
            Quét vé tiếp theo
          </Button>
        </div>
      </div>
    )
  }

  // Case 1: VALID awaiting staff confirmation
  if (preview.result === 'VALID') {
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <StateMark kind="waiting" />
          <h3 className="display-wide text-step-1 font-bold text-screen">
            {confirmError ? 'Chưa ghi nhận vào rạp' : 'Hợp lệ, chờ xác nhận'}
          </h3>
        </div>

        <p className="text-caption text-dust">Chưa ghi nhận vào rạp. Chờ xác nhận thành công rồi mới cho khách vào.</p>

        {ticket && (
          <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-dust">Phim và giờ chiếu</dt>
              <dd className="tabular font-semibold text-screen">
                {ticket.movieTitle.trim() || 'Phim chưa có tên'}, {formatTime(ticket.startsAt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Phòng</dt>
              <dd className="font-semibold text-screen">{ticket.roomName.trim() || 'Chưa có thông tin phòng chiếu'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Ghế</dt>
              <dd className="tabular text-step-2 font-bold text-screen">{ticket.seatLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Giờ máy chủ</dt>
              <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
            </div>
          </dl>
        )}

        {confirmError && (
          <ResultError title={confirmError.title} message={confirmError.message} />
        )}

        <div className={resultActions}>
          {!confirmError && (
            <Button
              variant="primary"
              busy={confirmState?.busy ?? false}
              id="staff-confirm-admission"
              busyLabel="Đang ghi nhận vào rạp…"
              onClick={onConfirm}
            >
              Xác nhận vào rạp
            </Button>
          )}
          {confirmError?.retryable && (
            <Button
              variant="primary"
              busy={confirmState?.busy ?? false}
              id="staff-retry-admission"
              busyLabel="Đang thử lại xác nhận…"
              onClick={onConfirm}
            >
              Thử lại xác nhận
            </Button>
          )}
          <Button variant="secondary" disabled={confirmState?.busy ?? false} onClick={onReset}>
            Quét vé khác
          </Button>
        </div>
      </div>
    )
  }

  // Case 3: USED / ALREADY_USED
  if (preview.result === 'USED' || preview.reason === 'ALREADY_USED') {
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <p className="text-caption font-semibold text-velvet">Không thể xác nhận</p>

        <div className="flex items-center gap-2.5">
          <StateMark kind="used" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Vé đã được sử dụng</h3>
        </div>

        <p className="text-caption text-dust">
          {preview.usedAt
            ? `Vé này đã được xác nhận lúc ${formatServerClock(preview.usedAt)}.`
            : 'Vé này đã được xác nhận vào rạp trước đó.'}{' '}
          Đối chiếu với khách hoặc liên hệ quản lý nếu cần.
        </p>

        {ticket && (
          <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-dust">Mã vé</dt>
              <dd className="tabular font-semibold text-screen wrap-anywhere">{ticket.ticketId}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Suất chiếu</dt>
              <dd className="tabular font-semibold text-screen">
                {ticket.movieTitle.trim() || 'Phim chưa có tên'}, {formatTime(ticket.startsAt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Phòng</dt>
              <dd className="font-semibold text-screen">{ticket.roomName.trim() || 'Chưa có thông tin phòng chiếu'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Ghế</dt>
              <dd className="tabular text-step-1 font-bold text-screen">{ticket.seatLabel}</dd>
            </div>
          </dl>
        )}

        <p className="text-caption text-dust">Giữ vé ở trạng thái hiện tại và hướng dẫn khách đến quầy nếu cần hỗ trợ.</p>

        <div className={resultActions}>
          <Button variant="secondary" onClick={onReset}>
            Quét vé khác
          </Button>
          {ticket && (
            <Button variant="secondary" onClick={() => onLookupTicket(ticket.ticketId)}>
              Xem thông tin vé
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onOpenAlertModal}>
            Mở hướng dẫn
          </Button>
        </div>
      </div>
    )
  }

  // Case 4: WRONG_SHOWTIME
  if (preview.reason === 'WRONG_SHOWTIME') {
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <p className="text-caption font-semibold text-velvet">Không thể xác nhận</p>

        <div className="flex items-center gap-2.5">
          <StateMark kind="wrong" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Vé không thuộc suất đang chọn</h3>
        </div>

        <p className="text-caption text-dust">Kiểm tra lại suất chiếu hoặc hướng dẫn khách đến đúng phòng.</p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption">
          <div className="min-w-0">
            <dt className="text-dust">Vé của khách</dt>
            <dd className="tabular font-semibold text-screen">
              {ticket
                ? `${ticket.movieTitle.trim() || 'Phim chưa có tên'}, ${formatTime(ticket.startsAt)}, ${ticket.roomName.trim() || 'Chưa có thông tin phòng chiếu'}`
                : ticketIdentifier}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Đang soát</dt>
            <dd className="tabular font-semibold text-screen">{selectedShowtimeSummary ?? 'Suất chiếu hiện tại'}</dd>
          </div>
        </dl>

        <p className="text-caption text-dust">Giữ vé ở trạng thái hiện tại và hướng dẫn khách đến quầy nếu cần hỗ trợ.</p>

        <div className={resultActions}>
          {ticket && onSwitchToTicketShowtime && (
            <Button
              variant="primary"
              id="staff-switch-ticket-showtime"
              busy={switchingShowtime}
              busyLabel="Đang chuyển suất…"
              onClick={() => onSwitchToTicketShowtime(ticket, ticketIdentifier)}
            >
              Chuyển sang suất của vé này
            </Button>
          )}
          <Button variant="secondary" disabled={switchingShowtime} onClick={onOpenShowtimePicker}>
            Đổi suất chiếu
          </Button>
          <Button variant="secondary" disabled={switchingShowtime} onClick={onReset}>
            Quét vé khác
          </Button>
          <Button variant="ghost" size="sm" disabled={switchingShowtime} onClick={onOpenAlertModal}>
            Mở hướng dẫn
          </Button>
        </div>
      </div>
    )
  }

  // Case 5: OUTSIDE_WINDOW
  if (preview.reason === 'OUTSIDE_WINDOW') {
    const startsMs = ticket ? new Date(ticket.startsAt).getTime() : null
    const serverMs = new Date(preview.serverTime).getTime()
    const isBeforeWindow = startsMs !== null && serverMs < startsMs - WINDOW_BEFORE_MS
    const openIso = startsMs !== null ? new Date(startsMs - WINDOW_BEFORE_MS).toISOString() : null
    const closeIso = startsMs !== null ? new Date(startsMs + WINDOW_AFTER_MS).toISOString() : null

    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <p className={`text-caption font-semibold ${isBeforeWindow ? 'text-dust' : 'text-velvet'}`}>
          {isBeforeWindow ? 'Chưa thể xác nhận' : 'Không thể xác nhận'}
        </p>

        <div className="flex items-center gap-2.5">
          <StateMark kind={isBeforeWindow ? 'waiting' : 'late'} />
          <h3 className="display-wide text-step-1 font-bold text-screen">
            {isBeforeWindow ? 'Chưa đến giờ nhận khách' : 'Đã quá giờ nhận khách'}
          </h3>
        </div>

        <p className="text-caption text-dust">
          {isBeforeWindow && ticket && openIso
            ? `Suất chiếu bắt đầu lúc ${formatTime(ticket.startsAt)}. Cổng nhận khách mở lúc ${formatTime(openIso)} theo giờ máy chủ.`
            : ticket && closeIso
              ? `Cổng nhận khách đã đóng lúc ${formatTime(closeIso)} (15 phút sau giờ chiếu) theo giờ máy chủ.`
              : 'Ngoài khung giờ nhận khách cho phép (30 phút trước đến trước 15 phút sau giờ chiếu) theo giờ máy chủ.'}
        </p>

        {ticket && (
          <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-dust">Phim</dt>
              <dd className="font-semibold text-screen">{ticket.movieTitle.trim() || 'Phim chưa có tên'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Phòng</dt>
              <dd className="font-semibold text-screen">{ticket.roomName.trim() || 'Chưa có thông tin phòng chiếu'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Ghế</dt>
              <dd className="tabular text-step-1 font-bold text-screen">{ticket.seatLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Giờ máy chủ</dt>
              <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
            </div>
          </dl>
        )}

        <p className="text-caption text-dust">Giữ vé ở trạng thái hiện tại và hướng dẫn khách đến quầy nếu cần hỗ trợ.</p>

        <div className={resultActions}>
          <Button variant="secondary" onClick={onReset}>
            Quét vé khác
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenAlertModal}>
            Mở hướng dẫn
          </Button>
        </div>
      </div>
    )
  }

  // Case 6: NOT_FOUND
  if (preview.reason === 'NOT_FOUND') {
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <p className="text-caption font-semibold text-velvet">Không tìm thấy vé</p>

        <div className="flex items-center gap-2.5">
          <StateMark kind="missing" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Không nhận diện được mã vé</h3>
        </div>

        <p className="text-caption text-dust">
          Kiểm tra lại mã hoặc thử quét lần nữa. Nếu vẫn không được, hãy nhờ quản lý hỗ trợ.
        </p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Mã đã kiểm tra</dt>
            <dd className="tabular font-semibold text-screen wrap-anywhere">{ticketIdentifier}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Giờ máy chủ</dt>
            <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
          </div>
        </dl>

        <div className={resultActions}>
          <Button variant="secondary" onClick={onReset}>
            Thử quét lại
          </Button>
          <Button variant="secondary" onClick={onFocusManualInput}>
            Nhập mã thủ công
          </Button>
          <Button variant="ghost" size="sm" onClick={onOpenAlertModal}>
            Mở hướng dẫn
          </Button>
        </div>
      </div>
    )
  }

  // Case 7: SHOWTIME_CANCELLED / TICKET_CANCELLED / UNPAID
  const cancelledTitle =
    preview.reason === 'SHOWTIME_CANCELLED'
      ? 'Suất chiếu đã bị huỷ'
      : preview.reason === 'TICKET_CANCELLED'
        ? 'Vé đã bị huỷ'
        : 'Vé chưa hoàn tất thanh toán'
  const cancelledDesc =
    preview.reason === 'SHOWTIME_CANCELLED'
      ? 'Suất chiếu của vé này đã bị huỷ. Hướng dẫn khách đến quầy hỗ trợ.'
      : preview.reason === 'TICKET_CANCELLED'
        ? 'Vé này đã bị huỷ. Hướng dẫn khách đến quầy để đối chiếu đơn vé.'
        : 'Chưa có thanh toán được xác nhận. Hướng dẫn khách đến quầy để kiểm tra.'

  return (
    <div className="animate-panel-in flex flex-1 flex-col gap-4">
      <p className="text-caption font-semibold text-velvet">Không thể xác nhận</p>

      <div className="flex items-center gap-2.5">
        <StateMark kind={preview.reason === 'UNPAID' ? 'unpaid' : 'blocked'} />
        <h3 className="display-wide text-step-1 font-bold text-screen">{cancelledTitle}</h3>
      </div>

      <p className="text-caption text-dust">{cancelledDesc}</p>

      {ticket && (
        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Phim</dt>
            <dd className="font-semibold text-screen">{ticket.movieTitle.trim() || 'Phim chưa có tên'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phòng</dt>
            <dd className="font-semibold text-screen">{ticket.roomName.trim() || 'Chưa có thông tin phòng chiếu'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Ghế</dt>
            <dd className="tabular text-step-1 font-bold text-screen">{ticket.seatLabel}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Giờ máy chủ</dt>
            <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
          </div>
        </dl>
      )}

      <p className="text-caption text-dust">Giữ vé ở trạng thái hiện tại và hướng dẫn khách đến quầy nếu cần hỗ trợ.</p>

      <div className={resultActions}>
        <Button variant="secondary" onClick={onReset}>
          Quét vé khác
        </Button>
        <Button variant="ghost" size="sm" onClick={onOpenAlertModal}>
          Mở hướng dẫn
        </Button>
      </div>
    </div>
  )
}

const MARK_PATHS = {
  confirmed: 'M4 8.5 6.5 11 12 5.5',
  waiting: 'M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM8 4.5V8l2 1.5',
  lookup: 'M10.5 6.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1.2 3 3.7 3.7',
  used: 'M8 2v2.5M8 11.5V14M2 8h2.5m7 0H14M4 4l8 8m0-8-8 8',
  wrong: 'M3 5h10m-3-3 3 3-3 3M13 11H3m3-3-3 3 3 3',
  late: 'M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM5 8h6',
  missing: 'M10.5 6.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1.2 3 3.7 3.7M5 6.5h3',
  blocked: 'M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM4.1 11.9l7.8-7.8',
  unpaid: 'M2.5 4h11v8h-11zm0 3h11M9.5 9.5h2',
  error: 'M8 2 14 13H2zm0 4v3m0 2h.01',
} as const

type MarkKind = keyof typeof MARK_PATHS

function MarkIcon({ kind }: { kind: MarkKind }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={MARK_PATHS[kind]} />
    </svg>
  )
}

function StateMark({ kind }: { kind: MarkKind }) {
  const tone = kind === 'confirmed'
    ? 'border-moss text-moss'
    : kind === 'waiting' || kind === 'lookup' ? 'border-seat-line text-screen' : 'border-velvet text-velvet'

  return (
    <span className={`grid size-8 shrink-0 place-items-center rounded-control border ${tone}`}>
      <MarkIcon kind={kind} />
    </span>
  )
}

function ResultError({ title, message, action }: ApiErrorMessage & { action?: ReactNode }) {
  return (
    <div className="animate-notice-in wrap-anywhere rounded-panel border border-velvet bg-house px-4 py-3.5">
      <div className="flex items-center gap-2 font-semibold text-velvet">
        <MarkIcon kind="error" />
        <p>{title}</p>
      </div>
      <p className="mt-1 text-caption text-dust">{message}</p>
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

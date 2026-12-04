import type { ConfirmAdmissionResult } from '../../api/admission'
import { ApiHttpError } from '../../api/client'
import { formatTime, formatWeekdayDay } from '../../lib/format'
import type { AdmissionPreview, TicketLookup } from '../../types/api'
import { Button, LoadingSkeleton, Notice, StatusBadge } from '../ui'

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

function mapConfirmError(err: ApiHttpError): MappedConfirmError {
  const code = err.body.code
  const prefix = `${err.status} ${code}`

  if (err.status === 409) {
    switch (code) {
      case 'TICKET_ALREADY_USED':
        return {
          title: `Vé đã được soát trước đó (${prefix})`,
          message: 'Vé vừa được xác nhận bởi lượt quét khác hoặc không còn ở trạng thái chưa sử dụng.',
          retryable: false,
        }
      case 'SHOWTIME_CANCELLED':
        return {
          title: `Suất chiếu đã bị huỷ (${prefix})`,
          message: 'Suất chiếu vừa bị huỷ nên không thể xác nhận vào rạp. Nhân viên không thể ghi đè điều kiện này.',
          retryable: false,
        }
      case 'OUTSIDE_ADMISSION_WINDOW':
        return {
          title: `Ngoài khung giờ soát vé (${prefix})`,
          message: 'Đã vượt quá khung giờ cho phép từ 30 phút trước đến trước 15 phút sau giờ chiếu theo đồng hồ máy chủ.',
          retryable: false,
        }
      case 'WRONG_SHOWTIME':
        return {
          title: `Vé sai suất chiếu (${prefix})`,
          message: 'Vé không thuộc suất chiếu đang chọn soát vé.',
          retryable: false,
        }
      case 'TICKET_CANCELLED':
        return {
          title: `Vé đã bị huỷ (${prefix})`,
          message: 'Vé ở trạng thái đã huỷ và không thể vào rạp.',
          retryable: false,
        }
      case 'UNPAID_TICKET':
        return {
          title: `Vé chưa thanh toán (${prefix})`,
          message: 'Thanh toán của vé chưa được xác minh hoàn tất.',
          retryable: false,
        }
      case 'IDEMPOTENCY_IN_PROGRESS':
        return {
          title: `Yêu cầu đang được xử lý (${prefix})`,
          message: 'Yêu cầu xác nhận cho vé này đang được máy chủ xử lý. Bạn có thể bấm thử lại ngay.',
          retryable: true,
        }
      case 'IDEMPOTENCY_KEY_REUSED':
      case 'ADMISSION_ATTEMPT_REUSED':
        return {
          title: `Mã phiên xác nhận bị trùng (${prefix})`,
          message: 'Mã phiên xác nhận đã được dùng cho một giao dịch khác. Hãy kiểm tra lại vé để tạo lượt mới.',
          retryable: false,
        }
      default:
        return {
          title: `Không thể xác nhận vào rạp (${prefix})`,
          message: err.body.message || 'Yêu cầu bị từ chối do xung đột trạng thái.',
          retryable: false,
        }
    }
  }

  if (err.status === 404 && code === 'TICKET_NOT_FOUND') {
    return {
      title: `Không tìm thấy vé (${prefix})`,
      message: 'Mã vé hoặc chuỗi QR không khớp với vé nào trong hệ thống.',
      retryable: false,
    }
  }

  if (err.status === 422) {
    return {
      title: `Dữ liệu xác nhận không hợp lệ (${prefix})`,
      message: err.body.message || 'Vui lòng kiểm tra lại suất chiếu và mã vé.',
      retryable: false,
    }
  }

  if (err.status === 401 || err.status === 403) {
    return {
      title: `Không đủ quyền thực hiện (${prefix})`,
      message: 'Phiên đăng nhập đã hết hạn hoặc tài khoản không có quyền nhân viên soát vé.',
      retryable: false,
    }
  }

  return {
    title: `Lỗi kết nối hoặc máy chủ (${prefix})`,
    message:
      'Có thể bấm "Thử lại xác nhận" để gửi lại đúng attemptId và Idempotency-Key này. Máy chủ đảm bảo không ghi nhận trùng vé.',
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
      onConfirm: () => void
      onReset: () => void
      onOpenShowtimePicker: () => void
      onLookupTicket: (ticketId: string) => void
      onFocusManualInput: () => void
      onOpenAlertModal: () => void
    }
  | {
      mode: 'lookup'
      lookup: TicketLookup
      hasSelectedShowtime: boolean
      onCheckAdmission: (ticketId: string) => void
      onReset: () => void
    }

export interface ValidationResultPanelProps {
  loading?: boolean
  error?: { title?: string; message: string } | null
  onRetryRequest?: () => void
  data: ValidationPanelData | null
}

export function ValidationResultPanel({
  loading = false,
  error = null,
  onRetryRequest,
  data,
}: ValidationResultPanelProps) {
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
        <Notice
          tone="error"
          title={error.title ?? 'Không thể kiểm tra vé'}
          action={
            onRetryRequest ? (
              <Button variant="secondary" size="sm" onClick={onRetryRequest}>
                Thử lại
              </Button>
            ) : undefined
          }
        >
          {error.message}
        </Notice>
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
            className="flex size-11 items-center justify-center rounded-control border-2 border-lamp text-lamp"
          >
            <CheckIcon />
          </span>
          <strong className="mt-3 display-wide text-step-1 font-bold text-screen">Chờ quét mã vé</strong>
          <p className="mt-1.5 max-w-xs text-caption text-dust">
            Sau khi quét, kiểm tra trạng thái vé, phòng và ghế trước khi xác nhận khách vào rạp.
          </p>
        </div>
        <p className="border-t border-aisle pt-3.5 text-caption text-dust">
          Vé hợp lệ sẽ có nút xác nhận. Vé sai suất hoặc đã sử dụng sẽ hiển thị lý do rõ ràng.
        </p>
      </div>
    )
  }

  // Case 8: UC19 Read-only Lookup
  if (data.mode === 'lookup') {
    const { lookup, hasSelectedShowtime, onCheckAdmission, onReset } = data
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-caption font-semibold text-lamp">Tra cứu chỉ đọc</p>
          <StatusBadge status={lookup.status} />
        </div>

        <div className="flex items-center gap-2.5">
          <StateMark tone="lamp" symbol="✓" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Thông tin vé</h3>
        </div>

        <p className="text-caption text-dust">
          Thao tác này chỉ đọc dữ liệu và không làm thay đổi trạng thái vé.
        </p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Mã vé</dt>
            <dd className="tabular font-semibold text-screen break-all">{lookup.ticketId}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phim</dt>
            <dd className="font-semibold text-screen">{lookup.movieTitle}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phòng</dt>
            <dd className="font-semibold text-screen">{lookup.roomName}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Ghế</dt>
            <dd className="tabular text-step-2 font-bold text-lamp">{lookup.seatLabel}</dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-dust">Suất chiếu</dt>
            <dd className="tabular font-semibold text-screen">
              {formatTime(lookup.startsAt)}, {formatWeekdayDay(lookup.startsAt)}
            </dd>
          </div>
        </dl>

        {!hasSelectedShowtime && (
          <p className="text-caption text-lamp">
            Hãy chọn một suất chiếu ở thanh phía trên để kiểm tra điều kiện vào rạp cho vé này.
          </p>
        )}

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
          <Button
            variant="primary"
            disabled={!hasSelectedShowtime}
            onClick={() => onCheckAdmission(lookup.ticketId)}
          >
            Kiểm tra điều kiện vào rạp
          </Button>
          <Button variant="secondary" onClick={onReset}>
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
    onConfirm,
    onReset,
    onOpenShowtimePicker,
    onLookupTicket,
    onFocusManualInput,
    onOpenAlertModal,
  } = data

  const confirmed = confirmState?.result ?? null
  const confirmError = confirmState?.error ? mapConfirmError(confirmState.error) : null
  const ticket = preview.ticket

  // Case 2: Confirmed admission (201 Created vs 200 Replay)
  if (confirmed) {
    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-caption font-semibold text-moss">Sau khi xác nhận</p>
          <StatusBadge
            status={confirmed.replayed ? 'PENDING' : 'VALID'}
            labelOverride={confirmed.replayed ? 'Đã ghi nhận trước đó' : 'Ghi nhận mới'}
          />
        </div>

        <div className="flex items-center gap-2.5">
          <StateMark tone="moss" symbol="✓" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Đã xác nhận vào rạp</h3>
        </div>

        <p className="animate-notice-in text-caption text-dust">
          Đã ghi nhận lúc{' '}
          <strong className="tabular text-screen">{formatRecordedClock(confirmed.admission.recordedAt)}</strong>. Mời
          khách đến {ticket?.roomName ?? 'phòng chiếu'}.
        </p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Phim</dt>
            <dd className="font-semibold text-screen">{ticket?.movieTitle ?? 'Đã ghi nhận'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phòng</dt>
            <dd className="font-semibold text-screen">{ticket?.roomName ?? 'Theo suất chiếu'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Ghế</dt>
            <dd className="tabular text-step-2 font-bold text-lamp">{ticket?.seatLabel ?? 'Chưa rõ'}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Mã xác nhận</dt>
            <dd className="tabular font-semibold text-screen break-all">{confirmed.admission.id}</dd>
          </div>
        </dl>

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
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
        <p className="text-caption font-semibold text-moss">Chờ nhân viên xác nhận</p>

        <div className="flex items-center gap-2.5">
          <StateMark tone="moss" symbol="✓" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Vé hợp lệ</h3>
        </div>

        <p className="text-caption text-dust">Vé đúng suất chiếu và đang trong thời gian nhận khách.</p>

        {ticket && (
          <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-dust">Phim và giờ chiếu</dt>
              <dd className="tabular font-semibold text-screen">
                {ticket.movieTitle}, {formatTime(ticket.startsAt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Phòng</dt>
              <dd className="font-semibold text-screen">{ticket.roomName}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Ghế</dt>
              <dd className="tabular text-step-2 font-bold text-lamp">{ticket.seatLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Giờ máy chủ</dt>
              <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
            </div>
          </dl>
        )}

        {confirmError && (
          <Notice tone="error" title={confirmError.title}>
            {confirmError.message}
          </Notice>
        )}

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
          {!confirmError && (
            <Button
              variant="primary"
              busy={confirmState?.busy ?? false}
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
              busyLabel="Đang thử lại xác nhận…"
              onClick={onConfirm}
            >
              Thử lại xác nhận
            </Button>
          )}
          <Button variant="secondary" disabled={confirmState?.busy ?? false} onClick={onReset}>
            Huỷ, quét vé khác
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
          <StateMark tone="velvet" symbol="!" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Vé đã được sử dụng</h3>
        </div>

        <p className="text-caption text-dust">
          {preview.usedAt
            ? `Vé này đã được xác nhận lúc ${formatServerClock(preview.usedAt)}.`
            : 'Vé này đã được xác nhận vào rạp trước đó.'}{' '}
          Vui lòng đối chiếu với khách hoặc liên hệ quản lý.
        </p>

        {ticket && (
          <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-dust">Mã vé</dt>
              <dd className="tabular font-semibold text-screen break-all">{ticket.ticketId}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Suất chiếu</dt>
              <dd className="tabular font-semibold text-screen">
                {ticket.movieTitle}, {formatTime(ticket.startsAt)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Phòng</dt>
              <dd className="font-semibold text-screen">{ticket.roomName}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Ghế</dt>
              <dd className="tabular text-step-1 font-bold text-lamp">{ticket.seatLabel}</dd>
            </div>
          </dl>
        )}

        <p className="text-caption text-dust">Nhân viên không thể ghi đè điều kiện soát vé.</p>

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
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
          <StateMark tone="velvet" symbol="!" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Vé không thuộc suất đang chọn</h3>
        </div>

        <p className="text-caption text-dust">Kiểm tra lại suất chiếu hoặc hướng dẫn khách đến đúng phòng.</p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption">
          <div className="min-w-0">
            <dt className="text-dust">Vé của khách</dt>
            <dd className="tabular font-semibold text-screen">
              {ticket
                ? `${ticket.movieTitle}, ${formatTime(ticket.startsAt)}, ${ticket.roomName}`
                : ticketIdentifier}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Đang soát</dt>
            <dd className="tabular font-semibold text-lamp">{selectedShowtimeSummary ?? 'Suất chiếu hiện tại'}</dd>
          </div>
        </dl>

        <p className="text-caption text-dust">Nhân viên không thể ghi đè điều kiện soát vé.</p>

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
          <Button variant="secondary" onClick={onOpenShowtimePicker}>
            Đổi suất chiếu
          </Button>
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

  // Case 5: OUTSIDE_WINDOW
  if (preview.reason === 'OUTSIDE_WINDOW') {
    const startsMs = ticket ? new Date(ticket.startsAt).getTime() : null
    const serverMs = new Date(preview.serverTime).getTime()
    const isBeforeWindow = startsMs !== null && serverMs < startsMs - WINDOW_BEFORE_MS
    const openIso = startsMs !== null ? new Date(startsMs - WINDOW_BEFORE_MS).toISOString() : null
    const closeIso = startsMs !== null ? new Date(startsMs + WINDOW_AFTER_MS).toISOString() : null

    return (
      <div className="animate-panel-in flex flex-1 flex-col gap-4">
        <p className={`text-caption font-semibold ${isBeforeWindow ? 'text-lamp' : 'text-velvet'}`}>
          {isBeforeWindow ? 'Chưa thể xác nhận' : 'Không thể xác nhận'}
        </p>

        <div className="flex items-center gap-2.5">
          <StateMark tone={isBeforeWindow ? 'lamp' : 'velvet'} symbol="!" />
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
              <dd className="font-semibold text-screen">{ticket.movieTitle}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Phòng</dt>
              <dd className="font-semibold text-screen">{ticket.roomName}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Ghế</dt>
              <dd className="tabular text-step-1 font-bold text-lamp">{ticket.seatLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-dust">Giờ máy chủ</dt>
              <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
            </div>
          </dl>
        )}

        <p className="text-caption text-dust">Nhân viên không thể ghi đè điều kiện soát vé.</p>

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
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
          <StateMark tone="velvet" symbol="!" />
          <h3 className="display-wide text-step-1 font-bold text-screen">Không nhận diện được mã vé</h3>
        </div>

        <p className="text-caption text-dust">
          Kiểm tra lại mã hoặc thử quét lần nữa. Nếu vẫn không được, hãy nhờ quản lý hỗ trợ.
        </p>

        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Mã đã kiểm tra</dt>
            <dd className="tabular font-semibold text-screen break-all">{ticketIdentifier}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Giờ máy chủ</dt>
            <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
          </div>
        </dl>

        <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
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
      ? 'Suất chiếu của vé này đã bị huỷ. Hệ thống chặn hoàn toàn việc xác nhận vào rạp.'
      : preview.reason === 'TICKET_CANCELLED'
        ? 'Vé này đã bị huỷ và không còn giá trị sử dụng.'
        : 'Giao dịch đặt vé chưa hoàn tất thanh toán hoặc chưa được xác minh hợp lệ.'

  return (
    <div className="animate-panel-in flex flex-1 flex-col gap-4">
      <p className="text-caption font-semibold text-velvet">Không thể xác nhận</p>

      <div className="flex items-center gap-2.5">
        <StateMark tone="velvet" symbol="!" />
        <h3 className="display-wide text-step-1 font-bold text-screen">{cancelledTitle}</h3>
      </div>

      <p className="text-caption text-dust">{cancelledDesc}</p>

      {ticket && (
        <dl className="grid gap-3 rounded-control bg-house p-3.5 text-caption sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-dust">Phim</dt>
            <dd className="font-semibold text-screen">{ticket.movieTitle}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Phòng</dt>
            <dd className="font-semibold text-screen">{ticket.roomName}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Ghế</dt>
            <dd className="tabular text-step-1 font-bold text-lamp">{ticket.seatLabel}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-dust">Giờ máy chủ</dt>
            <dd className="tabular font-semibold text-screen">{formatServerClock(preview.serverTime)}</dd>
          </div>
        </dl>
      )}

      <p className="text-caption text-dust">Nhân viên không thể ghi đè điều kiện soát vé.</p>

      <div className="mt-auto flex flex-wrap items-center gap-2.5 pt-2">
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

function StateMark({ tone, symbol }: { tone: 'moss' | 'lamp' | 'velvet'; symbol: '✓' | '!' }) {
  const toneClass =
    tone === 'moss'
      ? 'border-moss text-moss'
      : tone === 'lamp'
        ? 'border-lamp text-lamp'
        : 'border-velvet text-velvet'

  return (
    <span
      aria-hidden="true"
      className={`flex size-8 shrink-0 items-center justify-center rounded-full border text-step-0 font-bold ${toneClass}`}
    >
      {symbol}
    </span>
  )
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

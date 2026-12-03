import type { ConfirmAdmissionResult } from '../../api/admission'
import { ApiHttpError } from '../../api/client'
import { formatDate, formatTime, formatWeekdayDay } from '../../lib/format'
import type {
  AdmissionPreview,
  AdmissionPreviewResult,
  AdmissionReason,
  TicketLookup,
} from '../../types/api'
import { Button, LoadingSkeleton, Notice, StatusBadge } from '../ui'

const TIME_ZONE = 'Asia/Ho_Chi_Minh'

function formatServerClock(iso: string): string {
  const time = new Intl.DateTimeFormat('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: TIME_ZONE,
  }).format(new Date(iso))
  return `${time} (${formatWeekdayDay(iso)})`
}

function describeReason(reason: AdmissionReason, usedAt: string | null): string {
  switch (reason) {
    case 'NONE':
      return 'Vé đáp ứng đầy đủ điều kiện: chưa sử dụng, đã thanh toán hợp lệ, đúng suất chiếu và đang trong khung giờ mở cửa [-30 phút, +15 phút).'
    case 'NOT_FOUND':
      return 'Không tìm thấy vé nào khớp với mã QR hoặc mã vé đã nhập trong hệ thống.'
    case 'UNPAID':
      return 'Giao dịch đặt vé chưa hoàn tất thanh toán hoặc chưa được xác minh hợp lệ.'
    case 'WRONG_SHOWTIME':
      return 'Vé này thuộc một suất chiếu khác, không khớp với suất chiếu bạn đang chọn soát vé.'
    case 'SHOWTIME_CANCELLED':
      return 'Suất chiếu của vé này đã bị huỷ. Hệ thống chặn hoàn toàn việc xác nhận vào rạp.'
    case 'OUTSIDE_WINDOW':
      return 'Ngoài khung giờ soát vé cho phép [-30 phút, +15 phút) so với giờ bắt đầu chiếu theo đồng hồ máy chủ.'
    case 'TICKET_CANCELLED':
      return 'Vé này đã bị huỷ và không còn giá trị sử dụng.'
    case 'ALREADY_USED':
      return usedAt
        ? `Vé đã được soát vào rạp lúc ${formatServerClock(usedAt)}. Mỗi vé chỉ được sử dụng một lần.`
        : 'Vé đã được soát vào rạp trước đó. Mỗi vé chỉ được sử dụng một lần.'
  }
}

const PREVIEW_HEADING: Record<AdmissionPreviewResult, string> = {
  VALID: 'Vé hợp lệ, sẵn sàng vào rạp',
  USED: 'Vé đã sử dụng trước đó',
  INVALID: 'Vé không đủ điều kiện vào rạp',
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
          message: 'Đã vượt quá khung giờ cho phép [-30 phút, +15 phút) tính theo đồng hồ máy chủ.',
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
      confirmState: ConfirmAdmissionState | null
      onConfirm: () => void
      onReset: () => void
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
  error?: string | null
  onRetryRequest?: () => void
  data: ValidationPanelData | null
  emptyTitle: string
  emptyDescription: string
}

export function ValidationResultPanel({
  loading = false,
  error = null,
  onRetryRequest,
  data,
  emptyTitle,
  emptyDescription,
}: ValidationResultPanelProps) {
  if (loading) {
    return (
      <div className="grid gap-4">
        <p className="font-semibold text-screen">Đang kiểm tra dữ liệu vé…</p>
        <LoadingSkeleton rows={4} label="Đang tải kết quả kiểm tra vé" />
      </div>
    )
  }

  if (error) {
    return (
      <Notice
        tone="error"
        title="Không thể kiểm tra vé"
        action={
          onRetryRequest ? (
            <Button variant="secondary" size="sm" onClick={onRetryRequest}>
              Thử lại
            </Button>
          ) : undefined
        }
      >
        {error}
      </Notice>
    )
  }

  if (!data) {
    return (
      <div className="flex min-h-52 flex-col items-center justify-center rounded-control bg-house/60 px-5 py-8 text-center">
        <ResultEmptyIcon />
        <h3 className="mt-3 display-wide text-step-1 font-bold text-screen">{emptyTitle}</h3>
        <p className="mt-1.5 max-w-md text-caption text-dust">{emptyDescription}</p>
      </div>
    )
  }

  if (data.mode === 'lookup') {
    const { lookup, hasSelectedShowtime, onCheckAdmission, onReset } = data
    return (
      <div className="grid gap-5">
        <Notice tone="info" title="Tra cứu chỉ đọc, không thay đổi trạng thái vé">
          Kết quả bên dưới chỉ hiển thị thông tin vé hiện tại và không ghi nhận soát vé vào rạp.
        </Notice>

        <TicketMetadataCard ticket={lookup} />

        <div className="flex flex-wrap items-center gap-3 border-t border-aisle pt-4">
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

        {!hasSelectedShowtime && (
          <p className="text-caption text-lamp">
            Hãy chọn một suất chiếu ở mục Suất chiếu soát vé phía trên để kiểm tra điều kiện vào rạp cho vé này.
          </p>
        )}
      </div>
    )
  }

  const { preview, confirmState, onConfirm, onReset } = data
  const confirmed = confirmState?.result ?? null
  const confirmError = confirmState?.error ? mapConfirmError(confirmState.error) : null
  const canConfirm = preview.result === 'VALID' && !confirmed

  return (
    <div className="grid gap-5">
      {/* Verdict banner */}
      <div
        className={`animate-panel-in rounded-control border p-4 ${
          preview.result === 'VALID'
            ? 'border-moss/60 bg-moss/10'
            : preview.result === 'USED'
              ? 'border-lamp/60 bg-lamp/10'
              : 'border-velvet/60 bg-velvet/10'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <VerdictIcon result={preview.result} />
            <h3 className="display-wide text-step-1 font-bold text-screen">{PREVIEW_HEADING[preview.result]}</h3>
          </div>
          <StatusBadge
            status={preview.result}
            labelOverride={
              preview.result === 'VALID' ? 'Hợp lệ' : preview.result === 'USED' ? 'Đã sử dụng' : 'Không hợp lệ'
            }
          />
        </div>

        <p className="mt-2 text-step-0 text-screen">{describeReason(preview.reason, preview.usedAt)}</p>

        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-caption text-dust">
          <span>
            Giờ máy chủ:{' '}
            <strong className="tabular font-semibold text-lamp">{formatServerClock(preview.serverTime)}</strong>
          </span>
          <span>
            Mã kiểm tra: <strong className="tabular font-semibold text-screen">{preview.reason}</strong>
          </span>
          {preview.usedAt && (
            <span>
              Đã vào lúc:{' '}
              <strong className="tabular font-semibold text-screen">{formatServerClock(preview.usedAt)}</strong>
            </span>
          )}
        </div>
      </div>

      {/* No Staff Override reminder whenever preview is not VALID */}
      {preview.result !== 'VALID' && (
        <Notice tone="warning" title="Nhân viên không thể ghi đè điều kiện soát vé">
          Hệ thống không cho phép bỏ qua kiểm tra khi vé chưa hợp lệ, sai suất chiếu, ngoài khung giờ [-30 phút, +15 phút) hoặc suất chiếu đã bị huỷ.
        </Notice>
      )}

      {/* Ticket metadata when matched */}
      {preview.ticket && <TicketMetadataCard ticket={preview.ticket} />}

      {/* Confirmed admission summary */}
      {confirmed && (
        <div className="animate-notice-in rounded-control border-t-2 border-moss bg-moss/10 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="display-wide text-step-1 font-bold text-moss">Đã ghi nhận vào rạp thành công</p>
            <StatusBadge
              status={confirmed.replayed ? 'PENDING' : 'VALID'}
              labelOverride={confirmed.replayed ? 'Đã ghi nhận trước đó (trùng khóa)' : 'Ghi nhận mới'}
            />
          </div>
          <dl className="mt-3 grid gap-2.5 text-caption sm:grid-cols-2">
            <div>
              <dt className="text-dust">Mã lượt vào rạp</dt>
              <dd className="tabular font-semibold text-screen break-all">{confirmed.admission.id}</dd>
            </div>
            <div>
              <dt className="text-dust">Thời điểm ghi nhận</dt>
              <dd className="tabular font-semibold text-screen">{formatServerClock(confirmed.admission.recordedAt)}</dd>
            </div>
            <div>
              <dt className="text-dust">Mã lượt thử</dt>
              <dd className="tabular font-semibold text-screen break-all">{confirmed.admission.attemptId}</dd>
            </div>
            <div>
              <dt className="text-dust">Trạng thái bản ghi</dt>
              <dd className="font-semibold text-moss">
                {confirmed.admission.status === 'RECORDED' ? 'Đã ghi nhận' : confirmed.admission.status}
              </dd>
            </div>
          </dl>
        </div>
      )}

      {/* Confirmation error notice */}
      {confirmError && (
        <Notice tone="error" title={confirmError.title}>
          {confirmError.message}
        </Notice>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-3 border-t border-aisle pt-4">
        {canConfirm && !confirmError && (
          <Button
            variant="primary"
            busy={confirmState?.busy ?? false}
            busyLabel="Đang ghi nhận vào rạp…"
            onClick={onConfirm}
          >
            Xác nhận vào rạp
          </Button>
        )}

        {canConfirm && confirmError?.retryable && (
          <Button
            variant="primary"
            busy={confirmState?.busy ?? false}
            busyLabel="Đang thử lại xác nhận…"
            onClick={onConfirm}
          >
            Thử lại xác nhận
          </Button>
        )}

        <Button
          variant={confirmed || preview.result !== 'VALID' ? 'primary' : 'secondary'}
          disabled={confirmState?.busy ?? false}
          onClick={onReset}
        >
          Quét vé tiếp theo
        </Button>
      </div>

      {canConfirm && confirmState && (
        <p className="text-caption text-dust">
          Mã phiên xác nhận: <span className="tabular text-screen">{confirmState.attemptId}</span>
        </p>
      )}
    </div>
  )
}

function TicketMetadataCard({ ticket }: { ticket: TicketLookup }) {
  return (
    <div className="animate-value-settle border-t border-aisle pt-4">
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3">
        <div className="min-w-0">
          <p className="text-caption text-dust">Phim</p>
          <p className="display-wide text-step-1 font-bold text-screen">{ticket.movieTitle}</p>
        </div>
        <StatusBadge status={ticket.status} />
      </div>

      <dl className="grid gap-3 text-caption sm:grid-cols-2">
        <div>
          <dt className="text-dust">Ghế</dt>
          <dd className="tabular text-step-2 font-bold text-lamp">{ticket.seatLabel}</dd>
        </div>
        <div>
          <dt className="text-dust">Phòng chiếu</dt>
          <dd className="font-semibold text-screen">{ticket.roomName}</dd>
        </div>
        <div>
          <dt className="text-dust">Suất chiếu</dt>
          <dd className="tabular font-semibold text-screen">
            {formatTime(ticket.startsAt)}, {formatDate(ticket.startsAt)}
          </dd>
        </div>
        <div>
          <dt className="text-dust">Mã vé</dt>
          <dd className="tabular font-semibold text-screen break-all">{ticket.ticketId}</dd>
        </div>
      </dl>
    </div>
  )
}

function VerdictIcon({ result }: { result: AdmissionPreviewResult }) {
  if (result === 'VALID') {
    return (
      <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5 shrink-0 text-moss" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="10" cy="10" r="8" />
        <path d="M6.5 10.5 9 13l4.5-5.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (result === 'USED') {
    return (
      <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5 shrink-0 text-lamp" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="10" cy="10" r="8" />
        <path d="M10 6v4.5l3 1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5 shrink-0 text-velvet" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="10" cy="10" r="8" />
      <path d="M7.5 7.5 12.5 12.5M12.5 7.5 7.5 12.5" strokeLinecap="round" />
    </svg>
  )
}

function ResultEmptyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-8 text-dust" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M4 9V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v3a2 2 0 0 0 0 6v3a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-6Z" />
      <path d="M9 12h6" strokeLinecap="round" />
    </svg>
  )
}

import { useEffect, useId, useRef } from 'react'
import { ApiHttpError } from '../../api/client'
import { formatTime, formatWeekdayDay } from '../../lib/format'
import type { AdmissionPreview, TicketLookup } from '../../types/api'
import { Button } from '../ui'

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

export type AdmissionAlertScenario =
  | {
      kind: 'preview'
      preview: AdmissionPreview
      ticketIdentifier: string
      selectedShowtimeSummary: string | null
    }
  | {
      kind: 'confirm_error'
      error: ApiHttpError
      preview: AdmissionPreview | null
      ticketIdentifier: string
      selectedShowtimeSummary: string | null
    }

interface AlertContent {
  tone: 'lamp' | 'velvet'
  kicker: string
  title: string
  summary: string
  infoTitle: string
  infoPrimary: string
  infoSecondary: string
  guidance: string
  primaryLabel: string
  primaryAction: 'reset' | 'picker'
  secondaryLabel: string
  secondaryAction: 'close' | 'reset' | 'manual'
}

function formatTicketSummary(ticket: TicketLookup): string {
  return `Mã vé ${ticket.ticketId}, ${ticket.movieTitle}, ${ticket.roomName}, ghế ${ticket.seatLabel}`
}

function buildAlertContent(scenario: AdmissionAlertScenario): AlertContent {
  if (scenario.kind === 'preview') {
    const { preview, ticketIdentifier, selectedShowtimeSummary } = scenario
    const ticket = preview.ticket

    if (preview.result === 'USED' || preview.reason === 'ALREADY_USED') {
      return {
        tone: 'lamp',
        kicker: 'Không thể xác nhận vào rạp',
        title: 'Vé đã được sử dụng',
        summary: 'Vé này đã được xác nhận vào rạp trước đó.',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã quét: ${ticketIdentifier}`,
        infoSecondary: preview.usedAt
          ? `Đã xác nhận lúc ${formatServerClock(preview.usedAt)}.`
          : 'Mỗi vé chỉ có thể sử dụng một lần.',
        guidance:
          'Vui lòng kiểm tra lại vé với khách hoặc liên hệ quản lý nếu cần đối chiếu. Nhân viên không thể ghi đè điều kiện soát vé.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem thông tin vé',
        secondaryAction: 'close',
      }
    }

    if (preview.reason === 'WRONG_SHOWTIME') {
      return {
        tone: 'velvet',
        kicker: 'Không thể xác nhận vào rạp',
        title: 'Vé không thuộc suất đang chọn',
        summary: 'Không thể xác nhận vé cho suất chiếu hiện tại.',
        infoTitle: 'Đối chiếu suất chiếu',
        infoPrimary: ticket
          ? `Vé của khách: ${ticket.movieTitle}, ${formatTime(ticket.startsAt)}, ${ticket.roomName}`
          : `Mã đã quét: ${ticketIdentifier}`,
        infoSecondary: `Đang soát: ${selectedShowtimeSummary ?? 'Suất chiếu hiện tại'}`,
        guidance:
          'Hướng dẫn khách đến đúng phòng hoặc đổi suất chiếu nếu bạn đang chọn nhầm suất. Nhân viên không thể ghi đè điều kiện soát vé.',
        primaryLabel: 'Đóng và đổi suất chiếu',
        primaryAction: 'picker',
        secondaryLabel: 'Quét vé khác',
        secondaryAction: 'reset',
      }
    }

    if (preview.reason === 'NOT_FOUND') {
      return {
        tone: 'velvet',
        kicker: 'Không tìm thấy vé',
        title: 'Không nhận diện được mã vé',
        summary: 'Mã vé không khớp với bất kỳ vé nào trong hệ thống.',
        infoTitle: 'Kiểm tra lại mã vé',
        infoPrimary: `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance:
          'Kiểm tra lại mã, thử quét lần nữa hoặc nhập mã vé thủ công. Nhân viên không thể ghi đè điều kiện soát vé.',
        primaryLabel: 'Thử quét lại',
        primaryAction: 'reset',
        secondaryLabel: 'Nhập mã thủ công',
        secondaryAction: 'manual',
      }
    }

    if (preview.reason === 'OUTSIDE_WINDOW') {
      const startsMs = ticket ? new Date(ticket.startsAt).getTime() : null
      const serverMs = new Date(preview.serverTime).getTime()
      const isBeforeWindow = startsMs !== null && serverMs < startsMs - WINDOW_BEFORE_MS
      const openIso = startsMs !== null ? new Date(startsMs - WINDOW_BEFORE_MS).toISOString() : null
      const closeIso = startsMs !== null ? new Date(startsMs + WINDOW_AFTER_MS).toISOString() : null

      return {
        tone: isBeforeWindow ? 'lamp' : 'velvet',
        kicker: isBeforeWindow ? 'Chưa thể xác nhận' : 'Không thể xác nhận vào rạp',
        title: isBeforeWindow ? 'Chưa đến giờ nhận khách' : 'Đã quá giờ nhận khách',
        summary: isBeforeWindow && ticket && openIso
          ? `Suất chiếu bắt đầu lúc ${formatTime(ticket.startsAt)}. Cổng nhận khách mở lúc ${formatTime(openIso)} theo giờ máy chủ.`
          : ticket && closeIso
            ? `Cổng nhận khách đã đóng lúc ${formatTime(closeIso)} (15 phút sau giờ chiếu) theo giờ máy chủ.`
            : 'Ngoài khung giờ nhận khách cho phép (30 phút trước đến 15 phút sau giờ chiếu).',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance:
          'Khung giờ nhận khách được tính theo đồng hồ máy chủ. Nhân viên không thể ghi đè điều kiện soát vé.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem chi tiết',
        secondaryAction: 'close',
      }
    }

    if (preview.reason === 'SHOWTIME_CANCELLED') {
      return {
        tone: 'velvet',
        kicker: 'Không thể xác nhận vào rạp',
        title: 'Suất chiếu đã bị huỷ',
        summary: 'Suất chiếu của vé này đã bị huỷ nên hệ thống chặn hoàn toàn việc nhận khách.',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance: 'Mời khách liên hệ quầy hỗ trợ hoặc quản lý để được xử lý vé. Nhân viên không thể ghi đè điều kiện soát vé.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem chi tiết',
        secondaryAction: 'close',
      }
    }

    if (preview.reason === 'TICKET_CANCELLED') {
      return {
        tone: 'velvet',
        kicker: 'Không thể xác nhận vào rạp',
        title: 'Vé đã bị huỷ',
        summary: 'Vé này đã bị huỷ và không còn giá trị vào rạp.',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance: 'Vui lòng kiểm tra lại với khách hoặc liên hệ quản lý nếu cần hỗ trợ. Nhân viên không thể ghi đè điều kiện soát vé.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem chi tiết',
        secondaryAction: 'close',
      }
    }

    return {
      tone: 'velvet',
      kicker: 'Không thể xác nhận vào rạp',
      title: 'Vé chưa hoàn tất thanh toán',
      summary: 'Giao dịch đặt vé chưa được xác nhận thanh toán hợp lệ.',
      infoTitle: 'Thông tin đối chiếu',
      infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
      infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
      guidance: 'Hướng dẫn khách kiểm tra lại trạng thái thanh toán hoặc liên hệ quản lý. Nhân viên không thể ghi đè điều kiện soát vé.',
      primaryLabel: 'Quét vé khác',
      primaryAction: 'reset',
      secondaryLabel: 'Đóng và xem chi tiết',
      secondaryAction: 'close',
    }
  }

  // Confirm error (409 / 404 non-retryable)
  const { error, preview, ticketIdentifier, selectedShowtimeSummary } = scenario
  const code = error.body.code
  const ticket = preview?.ticket ?? null

  if (code === 'TICKET_ALREADY_USED') {
    return {
      tone: 'lamp',
      kicker: 'Không thể xác nhận vào rạp',
      title: 'Vé đã được sử dụng',
      summary: 'Vé vừa được xác nhận ở một lượt quét khác trước khi bạn kịp ghi nhận.',
      infoTitle: 'Thông tin đối chiếu',
      infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã vé: ${ticketIdentifier}`,
      infoSecondary: `Mã lỗi từ máy chủ: ${error.status} ${code}`,
      guidance: 'Vui lòng đối chiếu trực tiếp với khách hoặc liên hệ quản lý. Nhân viên không thể ghi đè điều kiện soát vé.',
      primaryLabel: 'Quét vé khác',
      primaryAction: 'reset',
      secondaryLabel: 'Đóng và xem thông tin vé',
      secondaryAction: 'close',
    }
  }

  if (code === 'WRONG_SHOWTIME') {
    return {
      tone: 'velvet',
      kicker: 'Không thể xác nhận vào rạp',
      title: 'Vé không thuộc suất đang chọn',
      summary: 'Không thể xác nhận vé cho suất chiếu hiện tại.',
      infoTitle: 'Đối chiếu suất chiếu',
      infoPrimary: ticket
        ? `Vé của khách: ${ticket.movieTitle}, ${formatTime(ticket.startsAt)}, ${ticket.roomName}`
        : `Mã vé: ${ticketIdentifier}`,
      infoSecondary: `Đang soát: ${selectedShowtimeSummary ?? 'Suất chiếu hiện tại'}`,
      guidance: 'Đổi sang đúng suất chiếu hoặc hướng dẫn khách đến đúng phòng. Nhân viên không thể ghi đè điều kiện soát vé.',
      primaryLabel: 'Đóng và đổi suất chiếu',
      primaryAction: 'picker',
      secondaryLabel: 'Quét vé khác',
      secondaryAction: 'reset',
    }
  }

  if (code === 'TICKET_NOT_FOUND') {
    return {
      tone: 'velvet',
      kicker: 'Không tìm thấy vé',
      title: 'Không nhận diện được mã vé',
      summary: 'Máy chủ không tìm thấy vé khớp với mã đang xác nhận.',
      infoTitle: 'Kiểm tra lại mã vé',
      infoPrimary: `Mã đã gửi: ${ticketIdentifier}`,
      infoSecondary: `Mã lỗi từ máy chủ: ${error.status} ${code}`,
      guidance: 'Thử quét lại mã QR hoặc nhập mã thủ công. Nhân viên không thể ghi đè điều kiện soát vé.',
      primaryLabel: 'Thử quét lại',
      primaryAction: 'reset',
      secondaryLabel: 'Nhập mã thủ công',
      secondaryAction: 'manual',
    }
  }

  const titleByCode: Record<string, string> = {
    SHOWTIME_CANCELLED: 'Suất chiếu đã bị huỷ',
    OUTSIDE_ADMISSION_WINDOW: 'Ngoài giờ nhận khách',
    TICKET_CANCELLED: 'Vé đã bị huỷ',
    UNPAID_TICKET: 'Vé chưa hoàn tất thanh toán',
  }

  return {
    tone: 'velvet',
    kicker: 'Không thể xác nhận vào rạp',
    title: titleByCode[code] ?? 'Không thể xác nhận vào rạp',
    summary: error.body.message || 'Máy chủ từ chối xác nhận do thay đổi trạng thái vé hoặc suất chiếu.',
    infoTitle: 'Thông tin đối chiếu',
    infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã vé: ${ticketIdentifier}`,
    infoSecondary: `Mã lỗi từ máy chủ: ${error.status} ${code}`,
    guidance: 'Kiểm tra lại thông tin cùng khách hoặc liên hệ quản lý hỗ trợ. Nhân viên không thể ghi đè điều kiện soát vé.',
    primaryLabel: 'Quét vé khác',
    primaryAction: 'reset',
    secondaryLabel: 'Đóng và xem chi tiết',
    secondaryAction: 'close',
  }
}

export interface AdmissionAlertModalProps {
  open: boolean
  scenario: AdmissionAlertScenario | null
  onClose: () => void
  onResetScan: () => void
  onOpenShowtimePicker: () => void
  onFocusManualInput: () => void
}

export function AdmissionAlertModal({
  open,
  scenario,
  onClose,
  onResetScan,
  onOpenShowtimePicker,
  onFocusManualInput,
}: AdmissionAlertModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open && scenario && !dialog.open) {
      dialog.showModal()
      primaryRef.current?.focus()
    } else if ((!open || !scenario) && dialog.open) {
      dialog.close()
    }
  }, [open, scenario])

  const content = scenario ? buildAlertContent(scenario) : null

  function handlePrimary() {
    if (!content) return
    if (content.primaryAction === 'picker') {
      onOpenShowtimePicker()
      return
    }
    onResetScan()
  }

  function handleSecondary() {
    if (!content) return
    if (content.secondaryAction === 'reset') {
      onResetScan()
      return
    }
    if (content.secondaryAction === 'manual') {
      onFocusManualInput()
      return
    }
    onClose()
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
      className="m-auto w-[min(100%-2rem,27.5rem)] rounded-panel border border-seat-line bg-wall p-6 text-screen backdrop:bg-house/80"
    >
      {content && (
        <div className="animate-panel-in">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className={`flex size-10 shrink-0 items-center justify-center rounded-full border text-step-1 font-bold ${
                content.tone === 'lamp' ? 'border-lamp text-lamp' : 'border-velvet text-velvet'
              }`}
            >
              !
            </span>
            <div className="min-w-0">
              <p className={`text-caption font-semibold ${content.tone === 'lamp' ? 'text-lamp' : 'text-velvet'}`}>
                {content.kicker}
              </p>
              <h2 id={titleId} className="mt-0.5 display-wide text-step-2 font-bold text-screen">
                {content.title}
              </h2>
              <p className="mt-1 text-caption text-dust">{content.summary}</p>
            </div>
          </div>

          <div className="mt-5 rounded-control bg-house p-3.5 text-caption">
            <p className="font-semibold text-screen">{content.infoTitle}</p>
            <p className="mt-1 text-dust break-words">{content.infoPrimary}</p>
            <p className="mt-1 tabular text-dust">{content.infoSecondary}</p>
          </div>

          <p className="mt-4 text-step-0 text-screen">{content.guidance}</p>

          <div className="mt-5 flex flex-wrap gap-2.5">
            <button
              ref={primaryRef}
              type="button"
              onClick={handlePrimary}
              className="inline-flex items-center justify-center rounded-control bg-lamp px-4 py-2.5 text-caption font-semibold text-house transition-transform duration-150 ease-(--ease-enter) hover:brightness-105 active:scale-[.985]"
            >
              {content.primaryLabel}
            </button>
            <Button variant="secondary" size="sm" onClick={handleSecondary}>
              {content.secondaryLabel}
            </Button>
          </div>
        </div>
      )}
    </dialog>
  )
}

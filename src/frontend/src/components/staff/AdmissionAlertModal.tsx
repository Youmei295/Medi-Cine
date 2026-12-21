import { useEffect, useId, useRef } from 'react'
import { ApiHttpError } from '../../api/client'
import { getApiErrorMessage } from '../../lib/apiErrorMessages'
import { formatTime, formatWeekdayDay } from '../../lib/format'
import type { AdmissionPreview, TicketLookup } from '../../types/api'
import { Button } from '../ui'
import { ADMISSION_ERROR_COPY } from './ValidationResultPanel'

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
  tone: 'warning' | 'error'
  title: string
  summary: string
  infoTitle: string
  infoPrimary: string
  infoSecondary?: string
  guidance: string
  primaryLabel: string
  primaryAction: 'reset' | 'picker' | 'switch-ticket-showtime'
  primaryTicket?: TicketLookup
  secondaryLabel: string
  secondaryAction: 'close' | 'reset' | 'manual' | 'picker'
  tertiaryLabel?: string
  tertiaryAction?: 'reset'
}

function formatTicketSummary(ticket: TicketLookup): string {
  return [`Mã vé ${ticket.ticketId}`, ticket.movieTitle.trim() || 'Phim chưa có tên', ticket.roomName.trim(), `ghế ${ticket.seatLabel}`]
    .filter(Boolean)
    .join(', ')
}

function buildAlertContent(scenario: AdmissionAlertScenario): AlertContent {
  if (scenario.kind === 'preview') {
    const { preview, ticketIdentifier, selectedShowtimeSummary } = scenario
    const ticket = preview.ticket

    if (preview.result === 'USED' || preview.reason === 'ALREADY_USED') {
      return {
        tone: 'warning',
        title: 'Vé đã được sử dụng',
        summary: preview.usedAt ? `Vé đã được soát lúc ${formatServerClock(preview.usedAt)}.` : 'Vé này đã được soát trước đó.',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã quét: ${ticketIdentifier}`,
        infoSecondary: 'Mỗi vé chỉ có thể sử dụng một lần.',
        guidance: 'Đối chiếu vé với khách hoặc liên hệ quản lý nếu cần.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem thông tin vé',
        secondaryAction: 'close',
      }
    }

    if (preview.reason === 'WRONG_SHOWTIME') {
      return {
        tone: 'error',
        title: 'Vé không thuộc suất đang chọn',
        summary: 'Không thể xác nhận vé cho suất chiếu hiện tại.',
        infoTitle: 'Đối chiếu suất chiếu',
        infoPrimary: ticket
          ? `Vé của khách: ${[ticket.movieTitle.trim() || 'Phim chưa có tên', formatTime(ticket.startsAt), ticket.roomName.trim()].filter(Boolean).join(', ')}`
          : `Mã đã quét: ${ticketIdentifier}`,
        infoSecondary: `Đang soát: ${selectedShowtimeSummary ?? 'Suất chiếu hiện tại'}`,
        guidance: 'Hướng dẫn khách đến đúng phòng, hoặc chuyển nhanh sang đúng suất của vé nếu bạn đang chọn nhầm suất.',
        primaryLabel: ticket ? 'Chuyển sang suất của vé này' : 'Đóng và đổi suất chiếu',
        primaryAction: ticket ? 'switch-ticket-showtime' : 'picker',
        primaryTicket: ticket ?? undefined,
        secondaryLabel: ticket ? 'Mở danh sách suất' : 'Quét vé khác',
        secondaryAction: ticket ? 'picker' : 'reset',
        tertiaryLabel: ticket ? 'Quét vé khác' : undefined,
        tertiaryAction: ticket ? 'reset' : undefined,
      }
    }

    if (preview.reason === 'NOT_FOUND') {
      return {
        tone: 'error',
        title: 'Không nhận diện được mã vé',
        summary: 'Mã vé không khớp với bất kỳ vé nào trong hệ thống.',
        infoTitle: 'Kiểm tra lại mã vé',
        infoPrimary: `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance: 'Kiểm tra lại mã, thử quét lần nữa hoặc nhập mã vé thủ công.',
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
        tone: isBeforeWindow ? 'warning' : 'error',
        title: isBeforeWindow ? 'Chưa đến giờ nhận khách' : 'Đã quá giờ nhận khách',
        summary: isBeforeWindow && ticket && openIso
          ? `Cổng nhận khách mở lúc ${formatTime(openIso)} cho suất chiếu ${formatTime(ticket.startsAt)}.`
          : ticket && closeIso
            ? `Cổng nhận khách đã đóng lúc ${formatTime(closeIso)} (15 phút sau giờ chiếu) theo giờ máy chủ.`
            : 'Ngoài khung giờ nhận khách cho phép (30 phút trước đến 15 phút sau giờ chiếu).',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance: 'Khung giờ nhận khách được tính theo đồng hồ máy chủ.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem chi tiết',
        secondaryAction: 'close',
      }
    }

    if (preview.reason === 'SHOWTIME_CANCELLED') {
      return {
        tone: 'error',
        title: 'Suất chiếu đã bị huỷ',
        summary: 'Suất chiếu của vé này đã bị huỷ nên hệ thống chặn hoàn toàn việc nhận khách.',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance: 'Mời khách liên hệ quầy hỗ trợ hoặc quản lý để được xử lý vé.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem chi tiết',
        secondaryAction: 'close',
      }
    }

    if (preview.reason === 'TICKET_CANCELLED') {
      return {
        tone: 'error',
        title: 'Vé đã bị huỷ',
        summary: 'Vé này đã bị huỷ và không còn giá trị vào rạp.',
        infoTitle: 'Thông tin đối chiếu',
        infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
        infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
        guidance: 'Kiểm tra lại với khách hoặc liên hệ quản lý nếu cần hỗ trợ.',
        primaryLabel: 'Quét vé khác',
        primaryAction: 'reset',
        secondaryLabel: 'Đóng và xem chi tiết',
        secondaryAction: 'close',
      }
    }

    return {
      tone: 'error',
      title: 'Vé chưa hoàn tất thanh toán',
      summary: 'Giao dịch đặt vé chưa được xác nhận thanh toán hợp lệ.',
      infoTitle: 'Thông tin đối chiếu',
      infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã đã kiểm tra: ${ticketIdentifier}`,
      infoSecondary: `Giờ máy chủ: ${formatServerClock(preview.serverTime)}.`,
      guidance: 'Hướng dẫn khách kiểm tra lại trạng thái thanh toán hoặc liên hệ quản lý.',
      primaryLabel: 'Quét vé khác',
      primaryAction: 'reset',
      secondaryLabel: 'Đóng và xem chi tiết',
      secondaryAction: 'close',
    }
  }

  // Confirm error (409 / 404 non-retryable)
  const { error, preview, ticketIdentifier, selectedShowtimeSummary } = scenario
  const code = error.body.code
  const copy = getApiErrorMessage(error, {
    overrides: ADMISSION_ERROR_COPY,
    fallback: ['Chưa xác nhận được lượt vào rạp', 'Kiểm tra lại thông tin vé hoặc nhờ quản lý hỗ trợ.'],
  }) ?? { title: 'Chưa xác nhận được lượt vào rạp', message: 'Kiểm tra lại thông tin vé.' }
  const ticket = preview?.ticket ?? null

  if (code === 'TICKET_ALREADY_USED') {
    return {
      tone: 'warning',
      title: copy.title,
      summary: copy.message,
      infoTitle: 'Thông tin đối chiếu',
      infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã vé: ${ticketIdentifier}`,
      guidance: 'Đối chiếu trực tiếp với khách hoặc liên hệ quản lý.',
      primaryLabel: 'Quét vé khác',
      primaryAction: 'reset',
      secondaryLabel: 'Đóng và xem thông tin vé',
      secondaryAction: 'close',
    }
  }

  if (code === 'WRONG_SHOWTIME') {
    return {
      tone: 'error',
      title: copy.title,
      summary: copy.message,
      infoTitle: 'Đối chiếu suất chiếu',
      infoPrimary: ticket
        ? `Vé của khách: ${[ticket.movieTitle.trim() || 'Phim chưa có tên', formatTime(ticket.startsAt), ticket.roomName.trim()].filter(Boolean).join(', ')}`
        : `Mã vé: ${ticketIdentifier}`,
      infoSecondary: `Đang soát: ${selectedShowtimeSummary ?? 'Suất chiếu hiện tại'}`,
      guidance: 'Hướng dẫn khách đến đúng phòng, hoặc chuyển nhanh sang đúng suất của vé nếu bạn đang chọn nhầm suất.',
      primaryLabel: ticket ? 'Chuyển sang suất của vé này' : 'Đóng và đổi suất chiếu',
      primaryAction: ticket ? 'switch-ticket-showtime' : 'picker',
      primaryTicket: ticket ?? undefined,
      secondaryLabel: ticket ? 'Mở danh sách suất' : 'Quét vé khác',
      secondaryAction: ticket ? 'picker' : 'reset',
      tertiaryLabel: ticket ? 'Quét vé khác' : undefined,
      tertiaryAction: ticket ? 'reset' : undefined,
    }
  }

  if (code === 'TICKET_NOT_FOUND') {
    return {
      tone: 'error',
      title: copy.title,
      summary: copy.message,
      infoTitle: 'Kiểm tra lại mã vé',
      infoPrimary: `Mã đã gửi: ${ticketIdentifier}`,
      guidance: 'Thử quét lại mã QR hoặc nhập mã thủ công.',
      primaryLabel: 'Thử quét lại',
      primaryAction: 'reset',
      secondaryLabel: 'Nhập mã thủ công',
      secondaryAction: 'manual',
    }
  }

  return {
    tone: 'error',
    title: copy.title,
    summary: copy.message,
    infoTitle: 'Thông tin đối chiếu',
    infoPrimary: ticket ? formatTicketSummary(ticket) : `Mã vé: ${ticketIdentifier}`,
    guidance: 'Kiểm tra lại thông tin cùng khách hoặc liên hệ quản lý hỗ trợ.',
    primaryLabel: 'Quét vé khác',
    primaryAction: 'reset',
    secondaryLabel: 'Đóng và xem chi tiết',
    secondaryAction: 'close',
  }
}

export interface AdmissionAlertModalProps {
  open: boolean
  scenario: AdmissionAlertScenario | null
  switchingShowtime?: boolean
  onClose: () => void
  onResetScan: () => void
  onOpenShowtimePicker: () => void
  onSwitchToTicketShowtime?: (ticket: TicketLookup, ticketIdentifier: string) => void
  onFocusManualInput: () => void
}

export function AdmissionAlertModal({
  open,
  scenario,
  switchingShowtime = false,
  onClose,
  onResetScan,
  onOpenShowtimePicker,
  onSwitchToTicketShowtime,
  onFocusManualInput,
}: AdmissionAlertModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const summaryId = useId()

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
    if (content.primaryAction === 'switch-ticket-showtime' && content.primaryTicket && scenario && onSwitchToTicketShowtime) {
      onSwitchToTicketShowtime(content.primaryTicket, scenario.ticketIdentifier)
      return
    }
    if (content.primaryAction === 'picker') {
      onOpenShowtimePicker()
      return
    }
    onResetScan()
  }

  function handleSecondary() {
    if (!content) return
    if (content.secondaryAction === 'picker') {
      onOpenShowtimePicker()
      return
    }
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
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={content ? titleId : undefined}
      aria-describedby={content ? summaryId : undefined}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose()
      }}
      className="m-auto w-[min(100%-2rem,27.5rem)] rounded-panel border border-seat-line bg-wall shadow-float inset-shadow-edge p-6 text-screen backdrop:bg-house/80"
    >
      {content && (
        <div className="animate-panel-in">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className={`grid size-10 shrink-0 place-items-center rounded-control border ${
                content.tone === 'warning' ? 'border-seat-line text-screen' : 'border-velvet text-velvet'
              }`}
            >
              <svg viewBox="0 0 16 16" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M8 2 14 13H2zm0 4v3m0 2h.01" />
              </svg>
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="mt-0.5 display-wide text-step-2 font-bold text-screen">
                {content.title}
              </h2>
              <p id={summaryId} className="mt-1 text-caption text-dust">{content.summary}</p>
            </div>
          </div>

          <div className="mt-5 rounded-control bg-house p-3.5 text-caption">
            <p className="font-semibold text-screen">{content.infoTitle}</p>
            <p className="mt-1 text-dust wrap-anywhere">{content.infoPrimary}</p>
            {content.infoSecondary && <p className="mt-1 tabular text-dust">{content.infoSecondary}</p>}
          </div>

          <p className="mt-4 text-step-0 text-screen">{content.guidance}</p>

          <div className="mt-5 flex flex-wrap gap-2.5">
            <button
              ref={primaryRef}
              id={content.primaryAction === 'switch-ticket-showtime' ? 'staff-alert-switch-ticket-showtime' : undefined}
              type="button"
              disabled={switchingShowtime}
              onClick={handlePrimary}
              className="inline-flex items-center justify-center rounded-control bg-lamp px-4 py-2.5 text-caption font-semibold text-house transition-transform duration-150 ease-(--ease-enter) hover:brightness-105 active:scale-[.985] disabled:cursor-wait disabled:opacity-70"
            >
              {switchingShowtime && content.primaryAction === 'switch-ticket-showtime'
                ? 'Đang chuyển suất…'
                : content.primaryLabel}
            </button>
            <Button variant="secondary" size="sm" disabled={switchingShowtime} onClick={handleSecondary}>
              {content.secondaryLabel}
            </Button>
            {content.tertiaryLabel && content.tertiaryAction === 'reset' && (
              <Button variant="ghost" size="sm" disabled={switchingShowtime} onClick={onResetScan}>
                {content.tertiaryLabel}
              </Button>
            )}
          </div>
        </div>
      )}
    </dialog>
  )
}

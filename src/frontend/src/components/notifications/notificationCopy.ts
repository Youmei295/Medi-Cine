import { formatVnd } from '../../lib/format'
import type { Notification, NotificationType } from '../../types/api'

export const notificationLabels: Record<NotificationType, string> = {
  BOOKING_CONFIRMED: 'Đặt vé',
  PAYMENT_UPDATE: 'Thanh toán',
  E_TICKET: 'Vé điện tử',
  SHOWTIME_REMINDER: 'Nhắc lịch chiếu',
  PROMOTION: 'Ưu đãi',
  SHOWTIME_CANCELLED: 'Huỷ suất chiếu',
}

interface Copy {
  title: string
  summary: string
  details: string
}

/** Text the workers generate is plain ASCII English; authored Vietnamese text has diacritics. */
const isGeneratedEnglish = (text: string) => /[a-z]/i.test(text) && /^[\x20-\x7E\s]*$/.test(text)

/**
 * Vietnamese copy for a notification (OQ-16). The current backend workers store English
 * templates with the booking id inside. This keeps the movie, seat, room, amount and any
 * text an admin wrote, drops raw ids, and falls back to plain Vietnamese per type when a
 * worker template changes, so English never reaches the customer.
 */
export function notificationCopy(item: Notification): Copy {
  const clean = (text: string) => [item.id, item.relatedId]
    .filter((id) => id.length >= 8)
    .reduce((message, id) => message.replaceAll(id, ''), text)
    .replace(/\s{2,}/g, ' ')
    .trim()
  const title = clean(item.title)
  const summary = clean(item.summary)
  const details = clean(item.details)
  const movie = /^(?:Upcoming showtime|E-ticket ready):\s*(.+)$/i.exec(title)?.[1]?.trim()
  const seat = /^Seat (.+?) in (.+?) (?:starts soon|is ready for check-in)\.?$/i.exec(summary)
  // Movie and room names carry diacritics, so a matched template also counts as generated.
  const generated = isGeneratedEnglish(title) || isGeneratedEnglish(summary) || movie !== undefined || seat !== null
  const seatLabel = seat ? `Ghế ${seat[1]}, ${seat[2]}.` : ''
  const withSeat = (text: string) => (seatLabel ? `${seatLabel} ${text}` : text)

  switch (item.type) {
    case 'BOOKING_CONFIRMED': {
      if (!generated) break
      const amount = /Payment of (\d+) VND/i.exec(summary)?.[1]
      const paid = amount ? `Đã thanh toán ${formatVnd(Number(amount))}. ` : ''
      return {
        title: 'Đã xác nhận đặt vé',
        summary: `${paid}Đơn đặt vé đã được xác nhận.`,
        details: `${paid}Đơn đặt vé đã được xác nhận, vé điện tử đang được cấp. Mở đơn để xem tình trạng cấp vé.`,
      }
    }
    case 'PAYMENT_UPDATE':
      if (!generated) break
      if (/did not complete|failed/i.test(`${summary} ${details}`)) {
        return {
          title: 'Thanh toán chưa hoàn tất',
          summary: 'Thanh toán cho đơn của bạn chưa hoàn tất.',
          details: 'Thanh toán chưa hoàn tất. Ghế giữ cho đơn này đã được trả lại. Mở đơn để xem trạng thái hiện tại.',
        }
      }
      return {
        title: 'Cập nhật thanh toán',
        summary: 'Trạng thái thanh toán của đơn đã thay đổi.',
        details: 'Trạng thái thanh toán của đơn đã thay đổi. Mở đơn để xem trạng thái hiện tại.',
      }
    case 'SHOWTIME_CANCELLED': {
      // details holds the cancellation reason an admin typed; keep it as written.
      const localTitle = isGeneratedEnglish(title) ? 'Suất chiếu đã huỷ' : title
      const localSummary = isGeneratedEnglish(summary) ? 'Suất chiếu của bạn đã bị huỷ.' : summary
      return { title: localTitle, summary: localSummary, details: details ? `${localSummary} Lý do: ${details}` : localSummary }
    }
    case 'SHOWTIME_REMINDER': {
      const update = item.currentShowtimeStatus === 'CANCELLED' ? 'Suất chiếu của bạn đã bị huỷ.'
        : item.currentTicketStatus === 'USED' ? 'Vé cho suất chiếu này đã được sử dụng.'
        : item.currentTicketStatus === 'CANCELLED' ? 'Vé cho suất chiếu này đã bị huỷ.'
        : item.currentShowtimeStatus === 'COMPLETED' ? 'Suất chiếu của bạn đã kết thúc.'
        : item.currentBookingStatus === 'EXPIRED' ? 'Đơn đặt vé cho suất chiếu này đã hết hạn.'
        : null
      const localTitle = movie ? `Nhắc lịch chiếu: ${movie}` : generated ? 'Nhắc lịch chiếu' : title
      if (update) return { title: localTitle, summary: update, details: update }
      if (!generated) break
      const opens = /Admission opens (\d+) minutes/i.exec(details)?.[1]
      const admission = opens ? `Cửa soát vé mở ${opens} phút trước giờ chiếu. ` : ''
      return {
        title: localTitle,
        summary: seatLabel || 'Suất chiếu của bạn sắp bắt đầu.',
        details: withSeat(`${admission}Mở vé để xem giờ chiếu và thông tin vào rạp.`),
      }
    }
    case 'E_TICKET':
      if (!generated) break
      return {
        title: movie ? `Vé điện tử đã sẵn sàng: ${movie}` : 'Vé điện tử đã sẵn sàng',
        summary: seatLabel || 'Vé điện tử của bạn đã được cấp.',
        details: withSeat('Mở vé để xem mã QR và thông tin chi tiết.'),
      }
    case 'PROMOTION':
      // Promotion text is written by an admin; show it as written.
      break
  }
  return { title, summary, details }
}

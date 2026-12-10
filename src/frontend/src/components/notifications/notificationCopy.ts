import type { Notification, NotificationType } from '../../types/api'

export const notificationLabels: Record<NotificationType, string> = {
  BOOKING_CONFIRMED: 'Đặt vé',
  PAYMENT_UPDATE: 'Thanh toán',
  E_TICKET: 'Vé điện tử',
  SHOWTIME_REMINDER: 'Nhắc lịch chiếu',
  PROMOTION: 'Ưu đãi',
  SHOWTIME_CANCELLED: 'Huỷ suất chiếu',
}

export function notificationCopy(item: Notification) {
  const clean = (text: string) => [item.id, item.relatedId]
    .filter((id) => id.length >= 8)
    .reduce((message, id) => message.replaceAll(id, '').trim(), text)
  const title = clean(item.title)
  const summary = clean(item.summary)
  const details = clean(item.details)

  // The current workers store English templates. Localize those templates while
  // preserving the movie, seat, room and authored promotion or cancellation copy.
  if (item.type === 'BOOKING_CONFIRMED' && title === 'Booking confirmed') {
    return {
      title: 'Đã xác nhận đặt vé',
      summary: 'Đơn đặt vé đã được xác nhận.',
      details: 'Đơn đặt vé đã được xác nhận. Mở đơn để xem tình trạng cấp vé điện tử.',
    }
  }
  if (item.type === 'PAYMENT_UPDATE' && title === 'Payment update' && summary.includes('did not complete')) {
    return {
      title: 'Thanh toán chưa hoàn tất',
      summary: 'Thanh toán cho đơn của bạn chưa hoàn tất.',
      details: 'Thanh toán chưa hoàn tất. Ghế giữ cho đơn này đã được giải phóng. Mở đơn để xem trạng thái hiện tại.',
    }
  }
  if (item.type === 'SHOWTIME_CANCELLED' && title === 'Showtime cancelled') {
    return { title: 'Suất chiếu đã huỷ', summary: 'Suất chiếu của bạn đã bị huỷ.', details }
  }

  const reminder = item.type === 'SHOWTIME_REMINDER'
  const movie = reminder ? /^Upcoming showtime: (.+)$/.exec(title)?.[1] : /^E-ticket ready: (.+)$/.exec(title)?.[1]
  const seat = /^Seat (.+?) in (.+?) (?:starts soon|is ready for check-in)\.$/.exec(summary)
  const seatLabel = seat ? `Ghế ${seat[1]}, ${seat[2]}.` : ''
  const localizedTitle = movie ? `${reminder ? 'Nhắc lịch chiếu' : 'Vé điện tử đã sẵn sàng'}: ${movie}` : title

  if (reminder) {
    const update = item.currentShowtimeStatus === 'CANCELLED' ? 'Suất chiếu của bạn đã bị huỷ.'
      : item.currentTicketStatus === 'USED' ? 'Vé cho suất chiếu này đã được sử dụng.'
      : item.currentTicketStatus === 'CANCELLED' ? 'Vé cho suất chiếu này đã bị huỷ.'
      : item.currentShowtimeStatus === 'COMPLETED' ? 'Suất chiếu của bạn đã kết thúc.'
      : item.currentBookingStatus === 'EXPIRED' ? 'Đơn đặt vé cho suất chiếu này đã hết hạn.'
      : null
    if (update) return { title: localizedTitle, summary: update, details: update }
    if (movie) return {
      title: localizedTitle,
      summary: seatLabel || 'Suất chiếu của bạn sắp bắt đầu.',
      details: `${seatLabel ? seatLabel + ' ' : ''}Mở vé để xem giờ chiếu và thông tin vào rạp.`,
    }
  }
  if (item.type === 'E_TICKET' && movie) {
    return {
      title: localizedTitle,
      summary: seatLabel || 'Vé điện tử của bạn đã được cấp.',
      details: `${seatLabel ? seatLabel + ' ' : ''}Mở vé để xem thông tin chi tiết.`,
    }
  }
  return { title, summary, details }
}

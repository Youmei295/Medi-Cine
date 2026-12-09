type ClosedStatus = 'EXPIRED' | 'FAILED'

const EXPIRED = 'Đã hết thời hạn thanh toán và ghế đã được trả lại. Bạn có thể chọn ghế và đặt lại.'
const FAILED = 'Thanh toán không thành công và ghế đã được trả lại. Bạn có thể chọn ghế và đặt lại.'

// Includes the current backend reasons and the legacy declined-payment code.
const FAILURE_MESSAGES = {
  HOLD_EXPIRED: EXPIRED,
  BOOKING_EXPIRED: EXPIRED,
  PAYMENT_EXPIRED: EXPIRED,
  SHOWTIME_CANCELLED: 'Suất chiếu đã bị huỷ và ghế đã được trả lại. Bạn có thể chọn suất chiếu khác.',
  PROVIDER_PAYMENT_FAILED: 'Cổng thanh toán báo giao dịch không thành công. Ghế đã được trả lại, bạn có thể đặt lại.',
  PAYMENT_DECLINED: 'Giao dịch bị từ chối và ghế đã được trả lại. Bạn có thể chọn ghế và đặt lại.',
  BOOKING_FAILED: FAILED,
}

export function getBookingFailureMessage(status: ClosedStatus, reason: string | null): string {
  if (reason && Object.hasOwn(FAILURE_MESSAGES, reason)) {
    return FAILURE_MESSAGES[reason as keyof typeof FAILURE_MESSAGES]
  }
  return status === 'EXPIRED' ? EXPIRED : FAILED
}

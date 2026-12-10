import { ApiHttpError } from '../api/client'

export interface ApiErrorMessage {
  title: string
  message: string
}

type Copy = readonly [title: string, message: string]

const GENERAL_ERROR: Copy = [
  'Không thể hoàn tất yêu cầu',
  'Thao tác chưa hoàn tất. Hãy thử lại sau.',
]
const NETWORK_ERROR: Copy = [
  'Không kết nối được',
  'Kiểm tra kết nối mạng rồi thử lại.',
]
const TEMPORARILY_UNAVAILABLE: Copy = [
  'Dịch vụ tạm gián đoạn',
  'Rạp chưa thể xử lý yêu cầu. Hãy thử lại sau.',
]

const CODE_MESSAGES = {
  ACCOUNT_EXISTS: ['Email đã có tài khoản', 'Đăng nhập bằng email này hoặc dùng email khác để đăng ký.'],
  AUTH_REQUIRED: ['Cần đăng nhập', 'Đăng nhập để tiếp tục.'],
  BOOKING_NOT_PENDING: ['Đơn không còn chờ thanh toán', 'Mở lại đơn để xem trạng thái mới nhất.'],
  BOOKING_UNPAID: ['Đơn chưa được thanh toán', 'Kiểm tra đơn và hoàn tất thanh toán để nhận vé.'],
  CURRENT_PASSWORD_INVALID: ['Mật khẩu hiện tại chưa đúng', 'Kiểm tra mật khẩu rồi thử lại.'],
  DEVICE_SUBSCRIPTION_CONFLICT: ['Thiết bị đã đăng ký nhận thông báo', 'Tắt rồi bật lại thông báo trên thiết bị này.'],
  FEATURE_DISABLED: ['Tính năng chưa mở', 'Bạn có thể tiếp tục xem phim và đặt vé.'],
  HOLD_ALREADY_CONSUMED: ['Ghế đã được dùng để đặt vé', 'Mở đơn hiện có trong mục Vé của tôi.'],
  HOLD_CONSUMED: ['Ghế đã được dùng để đặt vé', 'Mở đơn hiện có trong mục Vé của tôi.'],
  HOLD_EXPIRED: ['Đã hết thời gian giữ ghế', 'Chọn ghế lại để tiếp tục đặt vé.'],
  HOLD_HAS_BOOKING: ['Đã có đơn cho các ghế này', 'Mở đơn hiện có trong mục Vé của tôi.'],
  IDEMPOTENCY_IN_PROGRESS: ['Yêu cầu đang được xử lý', 'Chờ một lát rồi thử lại tại trang này.'],
  IDEMPOTENCY_KEY_REUSED: ['Yêu cầu đã thay đổi', 'Tải lại trang rồi thực hiện lại thao tác.'],
  INTERNAL_ERROR: TEMPORARILY_UNAVAILABLE,
  INVALID_CREDENTIALS: ['Không đăng nhập được', 'Kiểm tra lại email và mật khẩu rồi thử lại.'],
  INVALID_CURSOR: ['Danh sách đã thay đổi', 'Tải lại danh sách từ đầu.'],
  INVALID_MESSAGE: ['Chưa nhận được cập nhật ghế', 'Tải lại sơ đồ ghế rồi kiểm tra trước khi đặt.'],
  INVALID_QUERY: ['Bộ lọc chưa hợp lệ', 'Kiểm tra bộ lọc rồi tìm lại.'],
  INVALID_REFERENCE: ['Lựa chọn không còn hợp lệ', 'Tải lại trang và chọn lại.'],
  LIMIT_EXCEEDED: ['Đã vượt giới hạn cho thao tác này', 'Giảm số lượng hoặc rút ngắn nội dung rồi thử lại.'],
  MALFORMED_JSON: ['Không đọc được yêu cầu', 'Tải lại trang rồi thử lại.'],
  MALFORMED_REQUEST: ['Yêu cầu chưa hợp lệ', 'Kiểm tra thông tin rồi thử lại.'],
  METHOD_NOT_ALLOWED: ['Thao tác này hiện chưa thực hiện được', 'Tải lại trang rồi thử lại.'],
  MOVIE_NOT_FOUND: ['Không tìm thấy phim', 'Quay lại danh sách để chọn phim khác.'],
  PAYMENT_BELOW_GATEWAY_MINIMUM: ['Số tiền phải trả chưa đủ để thanh toán', 'Điều chỉnh đơn hoặc bỏ mã giảm giá rồi thử lại.'],
  PAYMENT_SANDBOX_UNAVAILABLE: ['Chưa mở được trang thanh toán', 'Quay lại đơn và thử thanh toán sau.'],
  PERMISSION_REQUIRED: ['Tài khoản thiếu quyền thực hiện thao tác', 'Dùng tài khoản có quyền hoặc liên hệ người quản lý.'],
  PRICING_UNAVAILABLE: ['Chưa có giá vé cho suất này', 'Chọn suất chiếu khác hoặc quay lại sau.'],
  PROMOTION_INELIGIBLE: ['Đơn này chưa đủ điều kiện giảm giá', 'Kiểm tra điều kiện của mã hoặc tiếp tục với giá vé hiện tại.'],
  PROMOTION_INVALID: ['Mã giảm giá không hợp lệ', 'Kiểm tra mã hoặc tiếp tục với giá vé hiện tại.'],
  PROMOTION_SERVICE_UNAVAILABLE: ['Chưa kiểm tra được mã giảm giá', 'Thử lại sau hoặc tiếp tục với giá vé hiện tại.'],
  PROVIDER_UNAVAILABLE: ['Chưa kết nối được cổng thanh toán', 'Quay lại đơn và thử thanh toán sau.'],
  PUSH_CONFIGURATION_UNAVAILABLE: ['Chưa bật được thông báo trên thiết bị này', 'Thử bật lại sau.'],
  PUSH_ENDPOINT_OWNED_BY_OTHER: ['Thiết bị đã nhận thông báo cho tài khoản khác', 'Tắt thông báo ở tài khoản đó rồi bật lại ở tài khoản này.'],
  QUOTE_EXPIRED: ['Báo giá đã hết hạn', 'Mở lại đơn đặt vé để kiểm tra giá mới.'],
  QUOTE_STALE: ['Giá vé vừa thay đổi', 'Kiểm tra giá mới rồi xác nhận lại.'],
  RATE_LIMITED: ['Bạn đã thử quá nhiều lần', 'Chờ một lát rồi thử lại.'],
  RESOURCE_NOT_FOUND: ['Không tìm thấy thông tin', 'Quay lại trang trước và kiểm tra lựa chọn.'],
  REVIEW_ALREADY_EXISTS: ['Bạn đã đánh giá phim này', 'Mở phần đánh giá để xem nội dung đã gửi.'],
  REVIEW_INELIGIBLE: ['Bạn chưa thể đánh giá phim', 'Bạn có thể đánh giá sau khi dùng vé để vào rạp.'],
  ROLE_FORBIDDEN: ['Không có quyền truy cập', 'Dùng tài khoản có quyền hoặc quay về trang chính.'],
  SEAT_CONFLICT: ['Có ghế vừa được người khác chọn', 'Kiểm tra sơ đồ và chọn ghế khác.'],
  SERVICE_UNAVAILABLE: TEMPORARILY_UNAVAILABLE,
  SHOWTIME_CANCELLED: ['Suất chiếu đã bị huỷ', 'Mở lịch chiếu để chọn suất khác.'],
  SHOWTIME_CLOSED: ['Suất chiếu đã đóng bán vé', 'Chọn suất chiếu khác.'],
  SHOWTIME_NOT_FOUND: ['Không tìm thấy suất chiếu', 'Mở lịch chiếu để xem các suất còn mở.'],
  TICKET_CANCELLED: ['Vé đã bị huỷ', 'Mở đơn đặt vé để xem thông tin hoặc liên hệ quầy vé.'],
  TICKET_NOT_FOUND: ['Không tìm thấy vé', 'Mở lại vé từ mục Vé của tôi.'],
  VALIDATION_ERROR: ['Thông tin nhập chưa hợp lệ', 'Kiểm tra thông tin rồi thử lại.'],
  VERSION_CONFLICT: ['Thông tin vừa thay đổi', 'Tải lại trang để xem thông tin mới rồi thử lại.'],
  ZERO_PAYABLE_UNSUPPORTED: ['Đơn giảm về 0 đồng chưa thanh toán được', 'Đổi mã giảm giá hoặc tiếp tục với giá vé hiện tại.'],
} satisfies Record<string, Copy>

/** "45 giây" / "10 phút" for a Retry-After value; null when it is missing or not plausible (> 1 h). */
export function formatRetryWait(seconds: number | null): string | null {
  if (seconds === null || !Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 3600) return null
  return seconds < 60 ? `${seconds} giây` : `${Math.ceil(seconds / 60)} phút`
}

function byStatus(error: ApiHttpError): Copy | undefined {
  if (error.network) return NETWORK_ERROR
  if (error.status === 503) {
    const wait = formatRetryWait(error.retryAfterSeconds)
    if (wait) {
      return [TEMPORARILY_UNAVAILABLE[0], `Chờ khoảng ${wait} rồi thử lại.`]
    }
    return TEMPORARILY_UNAVAILABLE
  }
  switch (error.status) {
    case 401: return CODE_MESSAGES.AUTH_REQUIRED
    case 403: return CODE_MESSAGES.ROLE_FORBIDDEN
    case 404: return CODE_MESSAGES.RESOURCE_NOT_FOUND
    case 409: return ['Thông tin có thể đã thay đổi', 'Tải lại trang để kiểm tra rồi thử lại.']
    case 422: return CODE_MESSAGES.VALIDATION_ERROR
    case 429: return CODE_MESSAGES.RATE_LIMITED
    default: return error.status >= 500 && error.status < 600 ? TEMPORARILY_UNAVAILABLE : undefined
  }
}

export function getApiErrorMessage(
  error: unknown,
  options: { overrides?: Readonly<Record<string, Copy>>; fallback?: Copy } = {},
): ApiErrorMessage | null {
  if (error instanceof Error && error.name === 'AbortError') return null

  let copy: Copy | undefined
  if (error instanceof ApiHttpError) {
    const code = error.body.code
    if (options.overrides && Object.hasOwn(options.overrides, code)) {
      copy = options.overrides[code]
    } else if (code === 'SERVICE_UNAVAILABLE') {
      // The client uses this code both offline and for an HTTP response.
      copy = byStatus(error) ?? CODE_MESSAGES.SERVICE_UNAVAILABLE
    } else if (Object.hasOwn(CODE_MESSAGES, code)) {
      copy = CODE_MESSAGES[code as keyof typeof CODE_MESSAGES]
    } else {
      copy = byStatus(error)
    }
  }
  const [title, message] = copy ?? options.fallback ?? GENERAL_ERROR
  return { title, message }
}

/** One line for callers that already show their own heading: what happened, then what to do. */
export function apiErrorSentence(copy: ApiErrorMessage): string {
  return `${copy.title}. ${copy.message}`
}

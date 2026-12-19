import { ApiHttpError } from '../../../api/client'
import { getApiErrorMessage } from '../../../lib/apiErrorMessages'

export interface ErrorBanner {
  code: string
  title: string
  message: string
  validation?: boolean
  fields?: Partial<Record<'movieId' | 'roomId' | 'date' | 'time' | 'pricingCategory' | 'createStatus' | 'reason', string>>
}

const SHOWTIME_ERROR_COPY = {
  SCHEDULE_OVERLAP: ['Trùng lịch chiếu trong phòng', 'Giờ chiếu và thời gian dọn phòng trùng với suất khác. Chọn giờ bắt đầu hoặc phòng khác.'],
  SHOWTIME_HAS_RESERVATIONS: ['Suất chiếu đã có ghế được giữ hoặc đã bán', 'Nếu cần đổi phim, phòng, giờ chiếu hoặc khung giá, hãy huỷ suất chiếu này.'],
  SHOWTIME_TERMINAL: ['Suất chiếu đã kết thúc', 'Suất đã huỷ hoặc chiếu xong không thể sửa. Chọn suất khác.'],
  VERSION_CONFLICT: ['Suất chiếu vừa được người khác cập nhật', 'Tải lại để xem thông tin mới rồi sửa tiếp.'],
  PERMISSION_REQUIRED: ['Thiếu quyền huỷ suất chiếu', 'Liên hệ quản trị viên có quyền để kiểm tra ảnh hưởng hoặc huỷ suất.'],
  CANCELLATION_IMPACT_STALE: ['Thống kê ảnh hưởng đã thay đổi', 'Cập nhật lại số ghế và vé bị ảnh hưởng trước khi xác nhận huỷ.'],
  SHOWTIME_ALREADY_CANCELLED: ['Suất chiếu đã được huỷ trước đó', 'Làm mới danh sách để xem trạng thái mới nhất.'],
  SHOWTIME_COMPLETED: ['Suất chiếu đã chiếu xong', 'Chọn suất khác nếu cần huỷ.'],
} as const

export function describeShowtimeError(err: unknown): ErrorBanner {
  const copy = getApiErrorMessage(err, {
    overrides: SHOWTIME_ERROR_COPY,
    fallback: ['Không thể thực hiện', 'Kiểm tra kết nối rồi thử lại.'],
  }) ?? { title: 'Không thể thực hiện', message: 'Thử lại thao tác.' }
  if (!(err instanceof ApiHttpError)) return { ...copy, code: 'UNKNOWN_ERROR' }
  if (err.status !== 422) return { ...copy, code: err.body.code }

  const fields: NonNullable<ErrorBanner['fields']> = {}
  for (const { field } of err.body.details) {
    switch (field) {
      case 'movieId': fields.movieId = 'Chọn phim đang có trong danh mục.'; break
      case 'roomId': fields.roomId = 'Chọn phòng chiếu phù hợp.'; break
      case 'startsAt':
        fields.date = 'Kiểm tra ngày chiếu.'
        fields.time = 'Kiểm tra giờ bắt đầu của suất chiếu.'
        break
      case 'pricingCategory': fields.pricingCategory = 'Chọn khung giá vé hợp lệ.'; break
      case 'status': fields.createStatus = 'Kiểm tra trạng thái mở bán.'; break
      case 'reason': fields.reason = 'Nhập lý do huỷ từ 1 đến 500 ký tự.'; break
    }
  }
  return { ...copy, code: err.body.code, validation: true, fields }
}

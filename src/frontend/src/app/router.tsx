import { createBrowserRouter } from 'react-router'
import RootLayout from './RootLayout'
import { RequireRole } from './RoleGuard'
import HomePage from '../pages/HomePage'
import {
  AdminLayout,
  AdminWorkspacePlaceholder,
  BookingPendingPage,
  CheckoutPage,
  LoginPage,
  MovieDetailPage,
  MovieListPage,
  NotFoundPage,
  SeatSelectionPage,
  UiKitPreviewPage,
} from './lazyPages'

// One URL per screen. Customer routes sit under RootLayout; Staff and Admin
// routes share AdminLayout guarded by RequireRole (SAD §4.2).
export const router = createBrowserRouter([
  {
    path: '/',
    element: <RootLayout />,
    children: [
      { index: true, element: <HomePage /> }, // 0 Home (UC01)
      { path: 'movies', element: <MovieListPage /> }, // 1 Catalogue (UC01)
      { path: 'movies/:movieId', element: <MovieDetailPage /> }, // 2 Details + showtimes (UC01)
      { path: 'login', element: <LoginPage /> }, // 3 Login (UC06, UC02 alt 2.2.2.1)
      { path: 'showtimes/:showtimeId/seats', element: <SeatSelectionPage /> }, // 4 Seats (UC02)
      { path: 'checkout', element: <CheckoutPage /> }, // 5 Booking review (UC03)
      { path: 'bookings/:bookingId', element: <BookingPendingPage /> }, // 5b PENDING booking (UC03)
      ...(import.meta.env.DEV ? [{ path: 'dev/ui-kit', element: <UiKitPreviewPage /> }] : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/staff',
    element: <RequireRole allowed={['STAFF', 'ADMIN']} />,
    children: [
      {
        element: <AdminLayout />,
        children: [
          {
            path: 'check-in',
            element: (
              <AdminWorkspacePlaceholder
                title="Soát vé tại rạp (Check-in)"
                uc="UC12 & UC19"
                owner="Huỳnh Vĩnh An (FS)"
                description="Quét mã QR, tra cứu thủ công mã vé và xác nhận vào rạp."
              />
            ),
          },
        ],
      },
    ],
  },
  {
    path: '/admin',
    element: <RequireRole allowed={['ADMIN']} />,
    children: [
      {
        element: <AdminLayout />,
        children: [
          {
            index: true,
            element: (
              <AdminWorkspacePlaceholder
                title="Tổng quan vận hành"
                uc="UC13"
                owner="Vân Hoàng Nhật (FE)"
                description="Doanh thu, số vé bán, tỷ lệ lấp đầy và tình trạng đối soát."
              />
            ),
          },
          {
            path: 'movies',
            element: (
              <AdminWorkspacePlaceholder
                title="Quản lý danh mục phim"
                uc="UC07"
                owner="Trần Tấn Phát (FS)"
                description="Tạo, chỉnh sửa và vô hiệu hoá phim trong danh mục rạp."
              />
            ),
          },
          {
            path: 'rooms',
            element: (
              <AdminWorkspacePlaceholder
                title="Quản lý phòng chiếu & sơ đồ ghế"
                uc="UC08"
                owner="Trần Tấn Phát (FS)"
                description="Cấu hình phòng chiếu, lối đi, loại ghế và trạng thái bảo trì."
              />
            ),
          },
          {
            path: 'showtimes',
            element: (
              <AdminWorkspacePlaceholder
                title="Quản lý lịch chiếu"
                uc="UC09"
                owner="Trần Tấn Phát (FS)"
                description="Xếp lịch chống trùng giờ dọn phòng và huỷ suất chiếu có cảnh báo."
              />
            ),
          },
          {
            path: 'pricing',
            element: (
              <AdminWorkspacePlaceholder
                title="Quản lý giá vé"
                uc="UC10"
                owner="Vân Hoàng Nhật (FE)"
                description="Thiết lập bảng giá VND theo loại ghế và khung giờ chiếu."
              />
            ),
          },
          {
            path: 'promotions',
            element: (
              <AdminWorkspacePlaceholder
                title="Quản lý khuyến mãi & mã giảm giá"
                uc="UC15"
                owner="Vân Hoàng Nhật (FE)"
                description="Tạo mã giảm giá cố định hoặc phần trăm kèm điều kiện áp dụng."
              />
            ),
          },
          {
            path: 'reports',
            element: (
              <AdminWorkspacePlaceholder
                title="Báo cáo doanh thu & vận hành"
                uc="UC13"
                owner="Vân Hoàng Nhật (FE)"
                description="Lọc báo cáo theo thời gian, phim, suất chiếu và tra cứu giao dịch."
              />
            ),
          },
        ],
      },
    ],
  },
])

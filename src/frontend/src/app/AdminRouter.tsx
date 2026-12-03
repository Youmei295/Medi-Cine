import { Navigate, type RouteObject } from 'react-router'
import { RequireRole } from './RoleGuard'
import { AdminLayout, AdminNotFoundPage, AdminWorkspacePlaceholder } from './lazyPages'

/*
 * AdminRouter (SAD §4.2): the Staff and Admin route tree, mounted by router.tsx
 * next to the customer routes.
 *
 *   /staff/*  STAFF and ADMIN  (ADMIN may do Staff work, API_GUIDE.md)
 *   /admin/*  ADMIN only
 *
 * Every branch goes through RequireRole first (getSession, fail closed), then
 * AdminLayout (sidebar + header). The screens are placeholders until their
 * tasks land: replace the element of a route, keep its path.
 */

const screen = (title: string, uc: string, owner: string, description: string) => (
  <AdminWorkspacePlaceholder title={title} uc={uc} owner={owner} description={description} />
)

export const adminRoutes: RouteObject[] = [
  {
    path: '/staff',
    element: <RequireRole allowed={['STAFF', 'ADMIN']} />,
    children: [
      { index: true, element: <Navigate to="/staff/check-in" replace /> },
      {
        element: <AdminLayout />,
        children: [
          {
            path: 'check-in',
            element: screen(
              'Soát vé tại rạp',
              'UC12 và UC19',
              'Huỳnh Vĩnh An (FS)',
              'Quét mã QR, tra cứu thủ công mã vé và xác nhận vào rạp.',
            ),
          },
          { path: '*', element: <AdminNotFoundPage /> },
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
            element: screen(
              'Tổng quan vận hành',
              'UC13',
              'Vân Hoàng Nhật (FE)',
              'Doanh thu, số vé bán, tỷ lệ lấp đầy và tình trạng đối soát.',
            ),
          },
          {
            path: 'movies',
            element: screen(
              'Quản lý danh mục phim',
              'UC07',
              'Trần Tấn Phát (FS)',
              'Tạo, chỉnh sửa và vô hiệu hoá phim trong danh mục rạp.',
            ),
          },
          {
            path: 'rooms',
            element: screen(
              'Quản lý phòng chiếu và sơ đồ ghế',
              'UC08',
              'Trần Tấn Phát (FS)',
              'Cấu hình phòng chiếu, lối đi, loại ghế và trạng thái bảo trì.',
            ),
          },
          {
            path: 'showtimes',
            element: screen(
              'Quản lý lịch chiếu',
              'UC09',
              'Trần Tấn Phát (FS)',
              'Xếp lịch chống trùng giờ dọn phòng và huỷ suất chiếu có cảnh báo.',
            ),
          },
          {
            path: 'pricing',
            element: screen(
              'Quản lý giá vé',
              'UC10',
              'Vân Hoàng Nhật (FE)',
              'Thiết lập bảng giá VND theo loại ghế và khung giờ chiếu.',
            ),
          },
          {
            path: 'promotions',
            element: screen(
              'Quản lý khuyến mãi và mã giảm giá',
              'UC15',
              'Vân Hoàng Nhật (FE)',
              'Tạo mã giảm giá cố định hoặc phần trăm kèm điều kiện áp dụng.',
            ),
          },
          {
            path: 'reports',
            element: screen(
              'Báo cáo doanh thu và vận hành',
              'UC13',
              'Vân Hoàng Nhật (FE)',
              'Lọc báo cáo theo thời gian, phim, suất chiếu và tra cứu giao dịch.',
            ),
          },
          { path: '*', element: <AdminNotFoundPage /> },
        ],
      },
    ],
  },
]

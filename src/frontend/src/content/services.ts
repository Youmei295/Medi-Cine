/** What the cinema offers on site (D37). Information only: snacks are not sold on the web. */
export interface Service {
  /** Also the address of its place on Home: `/#bap-nuoc`. */
  id: string
  title: string
  text: string
  image: string
  link?: { to: string; label: string }
}

export const SERVICES: Service[] = [
  {
    id: 'phong-imax',
    title: 'Phòng IMAX',
    text: 'Màn hình cong lớn nhất rạp. Khi đặt vé, chọn suất có nhãn IMAX.',
    image: '/art/service-imax.webp',
    link: { to: '/movies?format=IMAX', label: 'Xem phim IMAX' },
  },
  {
    id: 'ghe-doi',
    title: 'Ghế đôi hàng cuối',
    text: 'Một ghế rộng cho hai người, không có tay vịn ngăn giữa. Giá tính cho cả hai.',
    image: '/art/service-duo.webp',
  },
  {
    id: 'bap-nuoc',
    title: 'Bắp nước tại quầy',
    text: 'Mua trực tiếp ở sảnh trước giờ chiếu. Trang web chưa bán kèm bắp nước.',
    image: '/art/service-corn.webp',
  },
  {
    id: 've-qr',
    title: 'Vé điện tử QR',
    text: 'Vé nằm trong tài khoản sau khi thanh toán xong. Đưa mã cho nhân viên ở cửa phòng chiếu.',
    image: '/art/service-ticket.webp',
    link: { to: '/bookings', label: 'Mở vé của tôi' },
  },
]

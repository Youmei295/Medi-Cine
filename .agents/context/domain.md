# Nghiệp vụ Medi-Cine

Phạm vi nghiệp vụ mục tiêu của Medi-Cine gồm tra cứu phim và suất chiếu, đặt vé, thanh toán và soát vé tại rạp. Khách hàng đặt vé và xem vé của mình. Nhân viên tra cứu và soát vé. Quản trị viên quản lý danh mục, phòng chiếu, lịch chiếu, giá và báo cáo. Quyền huỷ suất và quyền duyệt hoàn tiền được cấp và kiểm toán riêng.

## Luồng đặt vé

1. Khách chọn suất chiếu và ghế. Máy chủ giữ cả nhóm ghế hoặc từ chối cả nhóm nếu có xung đột.
2. Máy chủ tạo báo giá từ lượt giữ ghế, kiểm tra lại trước khi xác nhận và lưu giá cuối cùng cùng đơn đặt vé. Số tiền dùng đơn vị đồng Việt Nam dưới dạng số nguyên.
3. Máy chủ xác nhận kết quả thanh toán bằng webhook hoặc truy vấn trạng thái gateway đã xác minh. Trang quay về từ cổng thanh toán chỉ hiển thị trạng thái. Sau khi đơn hết hạn và ghế đã được giải phóng, khoản thu đến muộn được đưa vào đối soát.
4. Mỗi ghế đã bán có một vé. Tra cứu hoặc xem trước chỉ đọc dữ liệu. Xác nhận soát vé dùng giờ máy chủ, kiểm tra lại điều kiện và ghi nhận một lần cho mỗi vé.

## Tích hợp thanh toán hiện tại

Mock Payment Gateway chạy trên Cloudflare Worker, giao diện chỉ QR; ngrok chuyển
webhook có chữ ký về backend local. Quét hoặc mở QR chỉ đọc, người dùng phải xác
nhận thanh toán mô phỏng. ACK nhận webhook và kết quả gateway không đồng nghĩa
vé đã READY; backend có thể xác minh bằng webhook hoặc signed status query rồi
cấp vé theo điều kiện của đơn. Thay tunnel không đổi chính sách hết hạn/hoàn tiền.
Xem [runbook Worker + ngrok](../../docs/test/payment-worker-ngrok.md).


Trang xác nhận sau khi quét QR có mục thu gọn **Kịch bản mô phỏng** với 7 lựa
chọn: success (mặc định), fail, timeout, delay, late, duplicate và conflict. Chọn
mục chưa thanh toán; phải bấm xác nhận trước hạn. Late được Worker tính từ
expiresAt lưu trên máy chủ cộng ít nhất 5 giây. Mỗi case dùng booking mới, không
đổi kết quả sau submit. Xem [checklist và giới hạn bằng chứng](../../docs/test/payment-simulation-checklist.md).

## Phạm vi và nguồn

- AI gợi ý phim (UC17) và thông báo đẩy PWA (UC20) là tính năng tuỳ chọn. Luồng đặt vé, thanh toán và soát vé vẫn phải hoạt động khi chúng bị tắt.
- Dùng [nhật ký quyết định](../../docs/api/DECISIONS.md) để kiểm tra chính sách đã duyệt và cấu hình còn mở. Dùng [trạng thái và sự kiện](../../docs/api/STATE_AND_EVENTS.md) khi thay đổi quy tắc chuyển trạng thái, tranh chấp đồng thời hoặc phục hồi.

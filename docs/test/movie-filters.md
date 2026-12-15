# Bộ lọc danh mục phim — UC01

Ngày xác minh: 2026-12-15. Phạm vi: trang `/movies`, chi tiết phim và dữ liệu `listMovies`, `listShowtimes`.

## Mục tiêu và tiêu chí chấp nhận

- Chọn nhiều thể loại, phân loại tuổi và định dạng lấy từ dữ liệu danh mục thực tế.
- Trong một nhóm dùng OR, giữa các nhóm dùng AND; số cạnh mỗi lựa chọn là số phim khớp lựa chọn đó và các nhóm còn lại.
- Lọc điểm đánh giá nội bộ từ 3, 4 hoặc 4.5 trên thang 5; phim chưa có đánh giá không khớp ngưỡng điểm.
- Giữ tab Đang chiếu/Sắp chiếu, tìm tên không dấu, lưu điều kiện trên URL, xóa lọc và sắp xếp.
- Mặc định đang chiếu sắp theo ngày khởi chiếu mới nhất, sắp chiếu theo ngày gần nhất. Có lựa chọn khởi chiếu mới nhất, đánh giá cao nhất, A–Z. Ngày chưa công bố và điểm chưa có nằm cuối.
- Đếm/lọc trên toàn bộ các cursor page, sau đó hiển thị từng 24 phim. Đổi điều kiện hoặc tab trở về trang đầu. Lỗi bất kỳ trang dữ liệu nào được hiển thị với nút Thử lại.
- Lọc lịch chiếu theo Hôm nay, Ngày mai hoặc ngày bất kỳ; sáng 00:00–11:59, chiều 12:00–17:59, tối 18:00–23:59 theo giờ Việt Nam. Ngày, giờ và định dạng phải khớp cùng một suất ACTIVE do API công khai trả về.
- Giữ ngày/khung giờ/định dạng khi mở chi tiết. Nếu chưa chọn ngày cụ thể, chọn ngày của suất khớp đầu tiên khi mở phim. Không có suất khớp phải hiển thị thông báo, không tự đổi sang ngày khác.

## Bằng chứng

PASS: `npm run build`, `npm run lint`, `git diff --check`.

PASS: 3 kiểm thử trong `src/frontend/tests/movie-filters.spec.ts`, dữ liệu API giả lập:

1. OR/AND, đếm theo nhóm, phim ở cursor page tiếp theo, tải lại URL, tìm không dấu, xóa lọc và không có API ngoài dự kiến.
2. Multi-select định dạng, loại phim chưa có điểm khi lọc rating, thứ tự A–Z/điểm, không tràn ngang tại 375px.
3. API lỗi → thử lại, hiển thị 24/30 phim, tải thêm, chuyển tab và reset phân trang.

Chạy từ `src/frontend` bằng PowerShell (Edge có sẵn, đổi cổng vì 5179 không khả dụng trên máy kiểm tra):

```powershell
$env:PLAYWRIGHT_CHANNEL = 'msedge'
$env:PLAYWRIGHT_PORT = '5187'
npx playwright test movie-filters.spec.ts showtime-filters.spec.ts
```

Ảnh giao diện mới dùng danh mục thực qua `http://localhost:5173`, được chụp lại sau khi áp dụng migration 026:

- [Desktop 1440px](movie-filters-desktop.png)
- [Mobile 375px](movie-filters-mobile.png)

## Giới hạn và bước tiếp theo

Không thay đổi HTTP contract hoặc database. Client tải hết danh mục của tab trước khi lọc để số đếm và sắp xếp chính xác. Với danh mục lớn cần chuyển bộ lọc/facet count xuống backend để giảm thời gian tải và bộ nhớ; hiện chưa kiểm thử tải lớn.

Chưa bổ sung ngôn ngữ/phụ đề, quốc gia, thành phố/cụm rạp, suất chiếu sớm, IMDb/Rotten Tomatoes, độ hot hoặc sắp hết suất vì chưa có dữ liệu tương ứng trong danh mục. Khi chưa lọc lịch chiếu, định dạng dùng `supportedFormats` của phim; khi có ngày hoặc khung giờ, định dạng phải khớp suất thực tế. Chỉ hiển thị các mã tuổi/định dạng thực có trong dữ liệu.

NOT RUN: nghiệm thu với backend/database thực, dữ liệu lớn và toàn bộ bộ kiểm thử thanh toán/đặt vé; thay đổi chỉ thuộc discovery UI của UC01.

## Kiểm tra bổ sung với backend local — 2026-12-15

Trang chủ báo “Không tải được lịch chiếu” vì `GET /movies` trả 503. PostgreSQL log xác nhận thiếu hàm `fold_vietnamese`, lịch sử migration chỉ đến `025_movie_backdrops.sql`. API `/showtimes` và `/ready` vẫn trả 200. Trang chủ tải phim và lịch chiếu cùng nhau nên lỗi danh mục làm cả trang chuyển sang trạng thái lỗi.

Đã áp dụng nguyên bản migration `026_movie_title_search.sql` và ghi `schema_migrations` trong cùng giao dịch; không reset hoặc seed lại database.

PASS sau sửa môi trường: `/ready`, hai trạng thái `/movies` (8 đang chiếu, 3 sắp chiếu), `/showtimes` (33 suất) trả 200; `/movies` và `/showtimes` qua proxy `http://localhost:5173` cũng trả 200. Smoke bằng Playwright/Edge với API thật xác nhận trang chủ hiện tên phim và `/movies` hiện 8 phim, không còn thông báo lỗi. Đây là smoke kết nối thực, chưa thay thế nghiệm thu toàn bộ bộ lọc với database hoặc kiểm thử tải lớn.

## Điều chỉnh giao diện

Thay khối checkbox mở sẵn bằng các menu gọn, chỉ mở một nhóm mỗi lần. Tab trạng thái dùng gạch chân; tìm kiếm nằm cùng phần tiêu đề trên desktop. Mobile chia bộ lọc thành hai cột. Các lựa chọn xuất hiện dưới dạng chip có nút bỏ từng điều kiện, giữ nút Xóa lọc.

PASS: build, lint và 3 kiểm thử Playwright sau điều chỉnh. Kiểm thử bổ sung việc chuyển giữa menu, Escape trả focus về nút mở, bấm ra ngoài đóng menu và bỏ lọc bằng chip. Smoke với dữ liệu thật xác nhận desktop 1440px, mobile 375px và menu mở trên mobile không tràn ngang. Đã xem ảnh desktop và mobile trước khi bàn giao.

## Nối ngày/khung giờ từ dữ liệu có sẵn

Căn cứ UC01 (`listShowtimes`, `getShowtime`, `getSeatMap`): schema `showtimes.start_time`, định dạng từ `rooms.format`, API đã trả `startsAt`, `format`, `movieId` và hỗ trợ lọc `date`. Chỉ sửa frontend; không tạo trường hoặc migration mới.

Không triển khai các nguồn chưa có: schema phim chưa có ngôn ngữ/phụ đề, quốc gia; phòng chiếu chưa gắn thành phố/cụm rạp. `pricingCategory=EARLY` là nhóm giá, không phải cờ suất chiếu trước ngày công chiếu; không dùng nó để gắn nhãn suất chiếu sớm.

Chỉ gọi API lịch chiếu khi có điều kiện ngày/giờ; đọc hết cursor page. Lỗi lịch chiếu được hiển thị kèm Thử lại, không bị hiểu thành 0 phim. Xóa điều kiện cho phép xem danh mục ngay cả khi API lịch chiếu lỗi. Đếm theo các nhóm thể loại/tuổi/định dạng dùng cùng điều kiện suất chiếu.

PASS: tổng 7 kiểm thử Playwright (3 danh mục và 4 trong `showtime-filters.spec.ts`). Các kiểm thử lịch chiếu dùng browser timezone `America/Los_Angeles`, xác minh ngày Việt Nam, ranh giới 00:00/12:00/18:00, loại suất hủy, ngày không hợp lệ, phân trang, không ghép điều kiện từ hai suất khác nhau, URL reload, chuyển sang chi tiết và lỗi/retry/xóa lọc. Kiểm tra menu mobile mở không tràn ngang.

PASS với API/database thật: lọc ngày 19/12/2026 trả 4 phim đang chiếu; mở phim giữ ngày và hiển thị suất đặt vé, có bộ lọc khung giờ. Đây là smoke tích hợp, chưa phải kiểm thử tải lớn. Ảnh dùng dữ liệu thật:

- [Bộ lọc lịch chiếu desktop](movie-schedule-desktop.png)
- [Menu lịch chiếu mobile](movie-schedule-mobile.png)

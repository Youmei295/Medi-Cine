# Frontend selectors for PA5

Start the PostgreSQL, Rust and Vite services using [Run the Full Stack](../../README.md#run-the-full-stack). The development accounts and roles are listed there. Use the development database for test data.

Prefer the Katalon **ID** strategy for `id=…`, and **XPath** for rows marked `xpath=…`. A `name=…` beside an ID identifies the form field. Use the ID when several forms share a name. Replace values in braces with the current fixture's visible label, local date or time, or booking reference. Dates and times use Vietnam time. A row marked **Many** intentionally matches a collection. Read the fixture's title, room, label or reference to narrow it before clicking.

From 1 December 2026 to 3 January 2027 the site wears its Christmas look. For a quiet, repeatable run open the first page as `/?season=off&popup=off`: this switches off the sleigh, snow, seasonal hero slides and the offer pop-up for the rest of that tab. `popup=off` alone keeps the look and only stops the pop-up. The sign-in page always shows its scene; nothing in it covers the form.

Wait for the target to be present and visible after first navigation. Lazy screens can take about 1.5 seconds to appear on a cold local run. Wait for enabled controls when a request is in progress. Login sessions are per tab, and the backend limits sign-in to 20 attempts per minute per IP. The simulated payment gateway opens in a new tab. Keep the original booking tab open for the backend's result.

## UC06 · Sign in, register and manage profile

### Customer header · guest

<!-- case: guest-header -->

| UI element | Selector | Notes |
|---|---|---|
| Đăng nhập | `id=header-login` | Guest. |
| Menu | `id=header-menu` | Opens the side menu at every width. |
| Đặt vé | `id=header-book` | 640 px or wider for guests, 1280 px or wider when signed in. |
| Bắp nước | `id=header-snacks` | 1280 px or wider for guests, 1536 px or wider when signed in. Goes to `/#bap-nuoc`. |
| Đang chiếu | `id=header-now-showing` | 768 px or wider. |
| Sắp chiếu | `id=header-coming-soon` | 768 px or wider. |
| Ưu đãi | `id=header-offers` | 1280 px or wider. |
| Tìm phim theo tên | `id=header-search; name=search` | 1024 px or wider for guests, 1344 px or wider when signed in, except on the catalogue. |

### Customer header · signed in

<!-- case: customer-header -->

| UI element | Selector | Notes |
|---|---|---|
| Tài khoản (tên hiển thị) | `id=header-profile-desktop` | Desktop at 1024 px or wider. |
| Tài khoản | `id=header-profile-compact` | Shown below 1024 px. |
| Đăng xuất | `id=header-logout` | Desktop customer header. Mobile customers sign out in the profile. |
| Vé của tôi | `id=header-bookings` | Customer only. |

### Side menu

<!-- case: site-menu -->

| UI element | Selector | Notes |
|---|---|---|
| Đóng | `id=site-menu-close` | Escape also closes it. |
| Đăng xuất | `id=site-menu-logout` | Signed in. |

### Sign in · /login

<!-- case: login -->

| UI element | Selector | Notes |
|---|---|---|
| Đăng nhập (tab) | `id=login-tab-login` |  |
| Đăng ký (tab) | `id=login-tab-register` |  |
| Email | `id=login-email; name=email` |  |
| Mật khẩu | `id=login-password; name=password` |  |
| Hiện mật khẩu / Ẩn mật khẩu | `id=login-password-toggle` | `aria-pressed` is true while visible. Submit or switch tabs to hide. |
| Đăng nhập | `id=login-submit` | Label changes while signing in. |
| Kéo dây đèn để gọi xe tuần lộc | `id=login-cord` | Decoration only. Not needed in a test. |
| Tiếng chuông xe tuần lộc | `id=login-bells` | Decoration only. `aria-pressed` is true while the bells are on. |

### Registration · /login?mode=register

<!-- case: register -->

| UI element | Selector | Notes |
|---|---|---|
| Họ tên | `id=login-display-name; name=displayName` | Registration mode. |
| Email | `id=login-email; name=email` |  |
| Mật khẩu | `id=login-password; name=password` |  |
| Hiện mật khẩu / Ẩn mật khẩu | `id=login-password-toggle` | Same behavior as sign-in. |
| Tạo tài khoản | `id=login-submit` | Same submit control as sign-in. |

### Profile · /profile

<!-- case: profile -->

| UI element | Selector | Notes |
|---|---|---|
| Tên hiển thị | `id=profile-display-name; name=displayName` | Customer. |
| Lưu tên | `id=profile-save-name` |  |
| Mật khẩu hiện tại | `id=profile-current-password; name=currentPassword` |  |
| Mật khẩu mới | `id=profile-new-password; name=newPassword` |  |
| Nhập lại mật khẩu mới | `id=profile-confirm-password; name=confirmPassword` |  |
| Hiện mật khẩu / Ẩn mật khẩu | `id=profile-current-password-toggle`, `id=profile-new-password-toggle`, `id=profile-confirm-password-toggle` | Independent toggles. Submitting hides all three. |
| Đổi mật khẩu | `id=profile-change-password` | Success sends the customer back to sign-in. |
| Đăng xuất | `id=profile-logout` |  |

## UC01 · Browse movies and showtimes

### Home · /

<!-- case: home -->

| UI element | Selector | Notes |
|---|---|---|
| Chọn slide | `xpath=//*[@data-hero-slide='{slide}']` | `hot`, an event or offer id, or a film id. Clicking one shows it. |
| Dừng tự chuyển | `id=hero-stop` | `aria-pressed` is true while stopped. Click it before reading a slide. |
| Đặt vé | `id=home-movie-details` | On a film slide. Opens the film's page. |
| Xem tất cả ưu đãi | `id=home-offers-all` | |
| Rạp chọn trong tháng | `id=picks-list` | Film links inside use `data-movie-title`. |
| Dịch vụ tại rạp | `id=dich-vu` | Open `/#bap-nuoc` to go straight to the snack counter. |
| Đóng ưu đãi | `id=offer-popup-close` | In the pop-up `id=offer-popup`, once per tab, after the sleigh has landed. |
| Sao chép mã | `xpath=//*[@data-offer-code='{code}']` | Also on /offers. |

### Catalogue · /movies

<!-- case: catalogue -->

| UI element | Selector | Notes |
|---|---|---|
| Đang chiếu | `id=movies-tab-now-showing` |  |
| Sắp chiếu | `id=movies-tab-coming-soon` |  |
| Tên phim | `id=movies-search; name=search` | Results update as the text changes. |
| Thể loại | `id=movies-genre; name=genre` |  |
| Thẻ phim | `xpath=//*[@data-movie-title='{movie-title}']` | Select a title present in the current catalogue. Add the catalogue region if the query is reused on Home. |
| Thẻ phim (danh sách) | `xpath=//*[@data-movie-title]` | Many. Select a title before clicking. |

### Catalogue with a later page · /movies

<!-- case: catalogue-paged -->

| UI element | Selector | Notes |
|---|---|---|
| Tải thêm | `id=movies-load-more` | Appears when the API has a next page. |

### Catalogue with a search yielding no results

<!-- case: catalogue-empty -->

| UI element | Selector | Notes |
|---|---|---|
| Xoá bộ lọc | `id=movies-clear-filters` | Visible when a filter yields no match. |

### Movie detail · /movies/:movieId

<!-- case: movie -->

| UI element | Selector | Notes |
|---|---|---|
| Ngày chiếu | `xpath=//*[@data-showtime-day='{showtime-date}']` | Choose an available day. |
| Khung giờ | `id=showtimes-time` | Optional filter. |
| Suất chiếu | `xpath=//a[@data-showtime-date='{showtime-date}' and @data-showtime-time='{showtime-time}' and @data-showtime-format='{showtime-format}']` | If two rooms have the same slot, also match `data-showtime-room` where the API supplies it. Sold-out slots are display text. |

### Trailer on movie detail

<!-- case: trailer -->

| UI element | Selector | Notes |
|---|---|---|
| Xem trailer | `id=movie-trailer-open` | Requires a trailer URL. External links open a separate tab. |
| Đóng | `id=movie-trailer-close` | After opening an embedded trailer. |

## UC02 · Select seats

### Showtime seats · /showtimes/:showtimeId/seats

<!-- case: seats -->

| UI element | Selector | Notes |
|---|---|---|
| Ghế theo nhãn | `xpath=//*[@data-seat='{seat-label}']` | Select a free seat to enable the hold button. |
| Làm nổi loại ghế | `xpath=//*[@data-seat-type='{REGULAR\|VIP\|SWEETBOX}']` | Card with the type's price. Other types dim and stay selectable. |
| Giữ ghế | `id=seats-hold` | Desktop. For guests this control starts sign-in. |
| Giữ ghế (mobile) | `id=seats-hold-compact` | Visible below 1024 px. |

### Seat map with an active hold

<!-- case: held -->

| UI element | Selector | Notes |
|---|---|---|
| Bỏ giữ ghế | `id=seats-release` | Desktop. |
| Bỏ giữ ghế (mobile) | `id=seats-release-compact` | Below 1024 px. |
| Tiếp tục | `id=seats-continue` | Desktop. |
| Tiếp tục (mobile) | `id=seats-continue-compact` | Below 1024 px. |

## UC03, UC18 · Confirm booking and apply discounts

### Checkout · /checkout

<!-- case: checkout -->

| UI element | Selector | Notes |
|---|---|---|
| Mã giảm giá | `id=checkout-discount-code; name=code` | Active hold, without a code. |
| Áp dụng | `id=checkout-apply-discount` |  |
| Tiếp tục thanh toán / Đồng ý giá mới và tiếp tục | `id=checkout-confirm` | The same control accepts a refreshed price. |
| Quay lại chọn ghế | `id=checkout-back-to-seats` | Opens the hold-release dialog. |

### Checkout with a code applied

<!-- case: checkout-discount -->

| UI element | Selector | Notes |
|---|---|---|
| Bỏ mã | `id=checkout-remove-discount` | After applying a valid code. |

### Hold-release dialog

<!-- case: checkout-dialog -->

| UI element | Selector | Notes |
|---|---|---|
| Ở lại trang này | `id=checkout-release-cancel` | After clicking Quay lại chọn ghế. |
| Bỏ giữ ghế | `id=checkout-release-confirm` | Confirm only when the test is meant to release the hold. |

## UC04 · Make payment

### Pending booking · /bookings/:bookingId

<!-- case: booking-pending -->

| UI element | Selector | Notes |
|---|---|---|
| Thanh toán giả lập | `id=booking-pay` | Before a checkout session is ready. |
| Cập nhật trạng thái | `id=booking-refresh-payment` | Refreshes authoritative status. |

### Pending booking with a ready gateway session

<!-- case: booking-ready -->

| UI element | Selector | Notes |
|---|---|---|
| Mở trang thanh toán giả lập | `id=booking-open-payment` | Opens the already prepared checkout in a new tab. |

### Booking with a load failure

<!-- case: booking-retry -->

| UI element | Selector | Notes |
|---|---|---|
| Thử lại | `id=booking-retry` | Temporary booking read failure. |

### Successful booking

<!-- case: booking-success -->

| UI element | Selector | Notes |
|---|---|---|
| Xem vé điện tử | `id=booking-view-tickets` | After successful payment. |

## UC05 · View and retrieve e-tickets

### Booking tickets · /bookings/:bookingId/tickets

<!-- case: tickets -->

| UI element | Selector | Notes |
|---|---|---|
| Vé theo ghế | `xpath=//*[@data-ticket-seat='{ticket-seat}']` | Scope a repeated action to its ticket card. |
| Tải vé PDF (theo ghế) | `xpath=//*[@data-ticket-seat='{ticket-seat}']//*[@data-ticket-action='download']` |  |
| Cập nhật trạng thái (theo ghế) | `xpath=//*[@data-ticket-seat='{ticket-seat}']//*[@data-ticket-action='refresh']` |  |
| Thêm vào lịch (theo ghế) | `xpath=//*[@data-ticket-seat='{ticket-seat}']//*[@data-ticket-action='calendar']` |  |

### Booking with multiple issued tickets

<!-- case: multi-tickets -->

| UI element | Selector | Notes |
|---|---|---|
| Tất cả | `id=tickets-show-all` |  |
| Ghế (lọc nhanh) | `xpath=//*[@data-ticket-filter-seat='{ticket-seat}']` |  |
| Mở riêng vé này | `xpath=//*[@data-ticket-seat='{ticket-seat}']//*[@data-ticket-action='open']` | Requires more than one ticket. |

### Individual ticket · /tickets/:ticketId

<!-- case: ticket -->

| UI element | Selector | Notes |
|---|---|---|
| Tải vé PDF | `id=ticket-download-pdf` | One issued ticket. |

## UC12, UC19 · Check in and look up tickets

### Staff workspace · /staff/check-in

<!-- case: staff -->

| UI element | Selector | Notes |
|---|---|---|
| Đổi suất chiếu / Đổi bộ lọc | `id=staff-showtime-open` | Staff or Admin. |
| Soát vào rạp | `id=staff-mode-admission` |  |
| Tra cứu chỉ đọc | `id=staff-mode-lookup` |  |
| Nhập mã vé thủ công | `id=staff-manual-code; name=ticketIdentifier` | Same field in both modes. |
| Kiểm tra vé / Tra cứu vé | `id=staff-manual-submit` | Changes with the mode. |
| Chọn ảnh mã QR | `id=staff-choose-qr-image` | Opens the file picker. |
| Chọn ảnh mã QR từ thiết bị | `id=staff-qr-file; name=qrImage` | File input for Upload File in Katalon. |
| Bật camera quét mã | `id=staff-start-camera` | Requires a selected showtime. |
| Xem lịch sử phiên | `id=staff-history-toggle` |  |
| Đăng xuất | `id=workspace-logout` |  |

### Staff camera running

<!-- case: staff-camera -->

| UI element | Selector | Notes |
|---|---|---|
| Tắt camera | `id=staff-stop-camera` | Visible while opening or using the camera. |

### Showtime picker

<!-- case: staff-picker -->

| UI element | Selector | Notes |
|---|---|---|
| Ngày chiếu | `id=staff-showtime-date; name=date` | Opens on today's date (Vietnam time). Choose another date to see its sessions; clearing the field returns to today. |
| Định dạng | `id=staff-showtime-format; name=format` |  |
| Hôm nay | `id=staff-showtime-today` |  |
| Đóng | `id=staff-showtime-close` |  |
| Suất chiếu | `xpath=//button[@data-showtime-date='{staff-date}' and @data-showtime-time='{staff-time}' and @data-movie-title='{staff-movie}']` | Add room via `data-showtime-room` when needed. If the title is unavailable, identify the slot by date, time and format within the selected date. |

### Staff valid admission preview

<!-- case: staff-valid -->

| UI element | Selector | Notes |
|---|---|---|
| Xác nhận vào rạp | `id=staff-confirm-admission` | A valid ticket selected for the matching showtime within the admission window. |

## UC11 · Booking history

### Booking history · /bookings

<!-- case: history -->

| UI element | Selector | Notes |
|---|---|---|
| Tất cả | `id=bookings-filter-all` |  |
| Chờ thanh toán | `id=bookings-filter-pending` |  |
| Đã thanh toán | `id=bookings-filter-success` |  |
| Thất bại | `id=bookings-filter-failed` |  |
| Hết hạn | `id=bookings-filter-expired` |  |
| Xem chi tiết đơn | `xpath=//*[@data-booking-code='{booking-code}']//*[@data-booking-action='details']` | Use the visible 8-character order reference from the current account (for example `EBEA90FA`, shown as "Mã đơn"). |
| Xem vé điện tử | `xpath=//*[@data-booking-code='{booking-code}']//*[@data-booking-action='tickets']` | Successful booking. |
| Tiếp tục thanh toán | `xpath=//*[@data-booking-code='{pending-code}']//*[@data-booking-action='pay']` | Pending booking. |

### Booking history with a later page

<!-- case: history-paged -->

| UI element | Selector | Notes |
|---|---|---|
| Tải thêm | `id=bookings-load-more` | Requires a next page. |

## UC14 · Rate and review a movie

### Eligible review form · /movies/:movieId

<!-- case: review -->

| UI element | Selector | Notes |
|---|---|---|
| 1 sao | `id=reviews-rating-1; name=rating` | Radio value 1. The label can be clicked where the radio is visually hidden. |
| 2 sao | `id=reviews-rating-2; name=rating` | Radio value 2. |
| 3 sao | `id=reviews-rating-3; name=rating` | Radio value 3. |
| 4 sao | `id=reviews-rating-4; name=rating` | Radio value 4. |
| 5 sao | `id=reviews-rating-5; name=rating` | Radio value 5. |
| Nhận xét (không bắt buộc) | `id=reviews-text; name=text` |  |
| Gửi đánh giá | `id=reviews-submit` | Requires an eligible customer who has not reviewed the film. |

## UC16 · View notifications

### Notification list · /notifications

<!-- case: notifications -->

| UI element | Selector | Notes |
|---|---|---|
| Chuông thông báo | `id=header-notifications` | Customer, in the header. |
| Tất cả | `id=notifications-filter-all` |  |
| Chưa đọc | `id=notifications-filter-unread` |  |
| Đã đọc | `id=notifications-filter-read` |  |
| Thông báo vé điện tử | `xpath=//*[@data-notification-type='E_TICKET']` | Many. Scope by the visible title and time if several exist. |

### Notifications with a later page

<!-- case: notifications-paged -->

| UI element | Selector | Notes |
|---|---|---|
| Tải thêm | `id=notifications-load-more` | Requires a next page. |

### Notification detail · /notifications/:notificationId

<!-- case: notification -->

| UI element | Selector | Notes |
|---|---|---|
| Về danh sách thông báo | `id=notification-back` |  |
| Xem vé điện tử | `id=notification-related-ticket` | Ticket notification. |

### Other notification targets

<!-- case: notification-related -->

| UI element | Selector | Notes |
|---|---|---|
| Xem chi tiết đơn | `id=notification-related-booking` | Booking target. |
| Xem vé điện tử | `id=notification-booking-tickets` | A successful booking's ticket list. |

### Movie notification target

<!-- case: notification-movie -->

| UI element | Selector | Notes |
|---|---|---|
| Xem chi tiết phim | `id=notification-related-movie` | Movie target. |

### Showtime notification target

<!-- case: notification-showtime -->

| UI element | Selector | Notes |
|---|---|---|
| Xem suất chiếu | `id=notification-related-showtime` | Showtime target. |

## UC17 · Ask the assistant

### Assistant panel on customer pages

<!-- case: assistant -->

| UI element | Selector | Notes |
|---|---|---|
| Mở trợ lý gợi ý phim | `id=assistant-toggle` | Available when the capability is enabled. |
| Câu hỏi | `id=assistant-question; name=query` | After opening the assistant. |
| Gửi | `id=assistant-send` |  |
| Đóng trợ lý gợi ý phim | `id=assistant-close` |  |
| Xoá hội thoại | `id=assistant-clear` | When a thread contains a message. |

## UC07 · Manage movies

### Movies · /admin/movies

<!-- case: admin-movies -->

| UI element | Selector | Notes |
|---|---|---|
| Tìm theo tên phim | `id=admin-movies-search; name=search` |  |
| Trạng thái | `id=admin-movies-status; name=status` |  |
| Thể loại | `id=admin-movies-genre; name=genre` |  |
| Thêm phim mới | `id=admin-movie-create` |  |
| Sửa (theo phim) | `xpath=//*[@data-row-key='{admin-movie}']//*[@data-row-action='edit']` | Use the title in the table. |

### Create or edit a movie

<!-- case: admin-movie-form -->

| UI element | Selector | Notes |
|---|---|---|
| Tên phim | `id=admin-movie-title; name=title` |  |
| Thời lượng (phút) | `id=admin-movie-duration; name=durationMinutes` | Optional unless the status is Đang chiếu. |
| Đạo diễn | `id=admin-movie-directors; name=directors` | Names separated by commas. |
| Diễn viên | `id=admin-movie-cast; name=cast` | Names separated by commas. |
| Tóm tắt phim | `id=admin-movie-synopsis; name=synopsis` |  |
| Thể loại | `id=admin-movie-genres; name=genres` |  |
| Phân loại độ tuổi | `id=admin-movie-age; name=ageRating` |  |
| Trạng thái | `id=admin-movie-status; name=status` |  |
| Định dạng 2D | `id=admin-movie-format-2d` | Other supported formats follow the visible value lowercased. |
| Liên kết poster | `id=admin-movie-poster; name=posterUrl` |  |
| Liên kết ảnh nền | `id=admin-movie-backdrop; name=backdropUrl` |  |
| Liên kết trailer | `id=admin-movie-trailer; name=trailerUrl` |  |
| Tạo phim / Lưu thay đổi | `id=admin-movie-save` | Changes with the editor mode. |
| Huỷ | `id=admin-movie-cancel` |  |
| Đóng biểu mẫu | `id=admin-movie-close` |  |

## UC08 · Manage rooms and seats

### Rooms · /admin/rooms

<!-- case: admin-rooms -->

| UI element | Selector | Notes |
|---|---|---|
| Thêm phòng chiếu mới | `id=admin-room-create` |  |
| Sửa phòng và sơ đồ | `xpath=//*[@data-row-key='{room-name}']//*[@data-row-action='edit']` | Use the room name in the table. |

### New room form

<!-- case: admin-room-create -->

| UI element | Selector | Notes |
|---|---|---|
| Tên phòng chiếu | `id=admin-room-create-name; name=name` |  |
| Định dạng | `id=admin-room-create-format; name=format` |  |
| Số hàng | `id=admin-room-create-rows; name=rowCount` |  |
| Số cột | `id=admin-room-create-columns; name=columnCount` |  |
| Tạo phòng chiếu | `id=admin-room-create-save` |  |
| Huỷ | `id=admin-room-create-cancel` |  |

### Room and layout editor

<!-- case: admin-room-edit -->

| UI element | Selector | Notes |
|---|---|---|
| Tên phòng chiếu | `id=admin-room-name; name=name` |  |
| Định dạng chiếu | `id=admin-room-format; name=format` |  |
| Trạng thái vận hành | `id=admin-room-status; name=operationalStatus` |  |
| Lưu thông tin phòng | `id=admin-room-save` |  |
| Số hàng | `id=admin-room-layout-rows; name=rowCount` |  |
| Số cột | `id=admin-room-layout-columns; name=columnCount` |  |
| Áp dụng kích thước | `id=admin-room-layout-apply-size` |  |
| Ghế thường | `id=admin-room-tool-regular` | Default for free rooms. If the room has unfinished active showtimes or its schedule is unknown, only the seat status tool is available. |
| Ghế VIP | `id=admin-room-tool-vip` |  |
| Ghế đôi (2 người) | `id=admin-room-tool-sweetbox` |  |
| Lối đi (xoá ghế) | `id=admin-room-tool-aisle` |  |
| Tạm ngưng / mở lại ghế | `id=admin-room-tool-out-of-service` |  |
| Chọn để sửa nhãn | `id=admin-room-tool-select` | Choose it before clicking a seat to edit its label, type or status. |
| Ô A1 | `xpath=//*[@data-seat-position='A1']` | Room grid position, independent of the editable seat label. |
| Nhãn ghế | `id=admin-room-seat-label; name=label` | When a seat is selected. |
| Loại ghế | `id=admin-room-seat-type; name=seatType` |  |
| Trạng thái ghế | `id=admin-room-seat-status; name=operationalStatus` |  |
| Lưu sơ đồ ghế | `id=admin-room-layout-save` |  |

## UC09 · Manage showtimes

### Schedule · /admin/showtimes

<!-- case: admin-showtimes -->

| UI element | Selector | Notes |
|---|---|---|
| Phòng chiếu | `id=admin-showtimes-room; name=roomId` |  |
| Ngày chiếu | `id=admin-showtimes-date; name=date` |  |
| Phim | `id=admin-showtimes-movie; name=movieId` |  |
| Định dạng | `id=admin-showtimes-format; name=format` |  |
| Trạng thái | `id=admin-showtimes-status; name=status` |  |
| Thêm suất chiếu mới | `id=admin-showtime-create` |  |
| Sửa suất | `xpath=//*[@data-row-key='{showtime-row}']//*[@data-row-action='edit']` | Row key joins Vietnam date, time, room and film with a spaced middle dot. |
| Huỷ suất | `xpath=//*[@data-row-key='{showtime-row}']//*[@data-row-action='cancel']` | A cancellable showtime. |

### New showtime form

<!-- case: admin-showtime-create -->

| UI element | Selector | Notes |
|---|---|---|
| Phim chiếu | `id=admin-showtime-movie; name=movieId` |  |
| Phòng chiếu | `id=admin-showtime-room; name=roomId` |  |
| Ngày chiếu | `id=admin-showtime-date; name=date` |  |
| Giờ bắt đầu (UTC+7) | `id=admin-showtime-time; name=time` |  |
| Khung giá vé | `id=admin-showtime-pricing; name=pricingCategory` |  |
| Trạng thái ban đầu | `id=admin-showtime-status; name=status` | Create form. The draft edit form uses the same ID and `name=activateDraft` for its checkbox. |
| Tạo suất chiếu / Lưu thay đổi | `id=admin-showtime-save` | Changes with the editor mode. |
| Huỷ | `id=admin-showtime-close-form` |  |

### Showtime cancellation dialog

<!-- case: admin-showtime-cancel -->

| UI element | Selector | Notes |
|---|---|---|
| Lý do huỷ | `id=admin-showtime-cancel-reason; name=reason` | Wait for the cancellation impact preview for an active showtime. |
| Ở lại | `id=admin-showtime-cancel-back` |  |
| Xác nhận huỷ suất chiếu | `id=admin-showtime-cancel-confirm` |  |

## UC10 · Manage ticket prices

### Price rules · /admin/pricing

<!-- case: admin-pricing -->

| UI element | Selector | Notes |
|---|---|---|
| Sửa giá / Thêm giá (ghế thường, suất sớm) | `id=pricing-regular-early` | Other cell IDs use the seat type and pricing category lowercased. |
| Giá vé (₫) | `id=price-amount; name=amount` | After opening the price editor. |
| Lưu giá | `id=price-save` |  |
| Huỷ | `id=price-cancel` |  |
| Xác nhận | `id=price-edit-confirm` | After submitting an edited existing price. |
| Huỷ xác nhận | `id=price-edit-cancel` | In the edit confirmation dialog. |

## UC15 · Manage promotions

### Promotions · /admin/promotions

<!-- case: admin-promotions -->

| UI element | Selector | Notes |
|---|---|---|
| Tạo mã | `id=promo-create` |  |
| Chỉnh sửa mã | `xpath=//*[@data-row-key='{promo-code}']//*[@data-row-action='edit']` |  |
| Ngừng mã | `xpath=//*[@data-row-key='{promo-code}']//*[@data-row-action='deactivate']` | Active codes only. |

### Promotion form

<!-- case: promo-form -->

| UI element | Selector | Notes |
|---|---|---|
| Mã khuyến mãi | `id=promo-code; name=code` |  |
| Tên chương trình | `id=promo-name; name=name` |  |
| Bắt đầu (giờ Việt Nam) | `id=promo-start; name=startsAt` |  |
| Kết thúc (giờ Việt Nam) | `id=promo-end; name=endsAt` |  |
| Cách giảm giá | `id=promo-type; name=discountType` |  |
| Mức giảm | `id=promo-value; name=value` |  |
| Giảm tối đa (₫) | `id=promo-cap; name=maxDiscount` |  |
| Giá trị đơn tối thiểu (₫) | `id=promo-min; name=minimumSubtotal` |  |
| Phim áp dụng | `xpath=//input[@name='movieIds' and @data-option-label='{promo-movie}']` |  |
| Suất chiếu áp dụng | `xpath=//input[@name='showtimeIds' and @data-option-label='{promo-showtime}']` | Use the visible choice caption. |
| Loại ghế (ghế thường) | `xpath=//input[@name='seatTypes' and @value='REGULAR']` |  |
| Lưu khuyến mãi | `id=promo-save` |  |
| Huỷ | `id=promo-cancel` |  |
| Xác nhận lưu | `id=promotion-edit-confirm` | Dialog on edit. |
| Huỷ xác nhận | `id=promotion-edit-cancel` | Dialog on edit. |

### Promotion deactivation dialog

<!-- case: promo-deactivate -->

| UI element | Selector | Notes |
|---|---|---|
| Xác nhận ngừng | `id=promotion-deactivate-confirm` |  |
| Huỷ | `id=promotion-deactivate-cancel` |  |

## UC13 · Overview and reports

### Overview · /admin

<!-- case: admin-dashboard -->

| UI element | Selector | Notes |
|---|---|---|
| Hôm nay | `id=dashboard-period-today` |  |
| 7 ngày | `id=dashboard-period-7d` |  |
| 30 ngày | `id=dashboard-period-30d` |  |
| Cập nhật số liệu | `id=dashboard-refresh` |  |

### Reports · /admin/reports

<!-- case: admin-reports -->

| UI element | Selector | Notes |
|---|---|---|
| Từ ngày | `id=report-start; name=from` |  |
| Đến ngày | `id=report-end; name=to` |  |
| Nhóm theo | `id=report-group; name=groupBy` |  |
| Phim | `id=report-movie; name=movieId` |  |
| Phòng | `id=report-room; name=roomId` |  |
| Suất chiếu | `id=report-showtime; name=showtimeId` |  |
| Xem báo cáo | `id=report-submit` |  |
| Mã thanh toán | `id=payment-id; name=paymentId` |  |
| Tra cứu | `id=payment-lookup-submit` |  |

## Suggested first recordings

1. **UC06** · Fill `login-email` and `login-password`, then click `login-submit`. Use the development account for a successful sign-in and an incorrect password for the Vietnamese failure message.
2. **UC01** · Fill `movies-search` with a seeded film title and click that title's `data-movie-title` link. Repeat with an unmatched phrase and assert that `movies-clear-filters` appears.
3. **UC19** · Choose `staff-mode-lookup`, enter a used ticket identifier in `staff-manual-code` and click `staff-manual-submit`. Repeat with an identifier absent from the database and verify the not-found result.

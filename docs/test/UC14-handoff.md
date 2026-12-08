# UC14 — Đánh giá và chấm điểm phim

## Phạm vi và kết quả

Ngày kiểm tra: **3 December 2026**. Branch `feat/movie-reviews`, nền `main`
`d98c880`, với thay đổi UC14 chưa commit. Backend/API; không sửa giao diện.

Ba operation đã triển khai theo contract:

| Operation | Endpoint | Quyền |
| --- | --- | --- |
| `listMovieReviews` | `GET /api/v1/movies/{movieId}/reviews` | Public |
| `getReviewEligibility` | `GET /api/v1/movies/{movieId}/review-eligibility` | CUSTOMER |
| `submitMovieReview` | `POST /api/v1/movies/{movieId}/reviews` | CUSTOMER |

Điều kiện dùng chung: **cùng Customer, cùng booking, đúng phim**; booking
SUCCESS, payment của booking SUCCESS và VERIFIED, ít nhất một vé USED của
booking đó. Vé của người khác, phim khác hoặc payment/vé ở hai booking khác
nhau không tạo quyền đánh giá. `eligible=true` chỉ là thông tin tại thời điểm
đọc; POST kiểm tra lại và giữ khóa chia sẻ trên booking/payment/ticket tới commit.

Điểm là số nguyên 1–5, text tối đa 2.000 ký tự; bỏ text được hiểu là chuỗi rỗng.
Mỗi Customer chỉ có một review/phim kể cả có nhiều vé hoặc gửi đồng thời.
Không có API sửa/xóa. Retry dùng actor + operation + key, fingerprint có movie
ID và payload; replay trả response ban đầu, đổi payload/movie cùng key trả 409.

Eligibility ưu tiên ALREADY_REVIEWED, sau đó ELIGIBLE hoặc NO_USED_TICKET.
Phim không tồn tại trả MOVIE_NOT_FOUND; không tự cấm phim INACTIVE hoặc yêu cầu
suất phải COMPLETED. Vé USED được giữ sau hủy vẫn được xét theo điều kiện trên.

Response public chỉ gồm id, movieId, displayName, rating, text, createdAt;
không có user ID/email/booking/ticket/QR. Danh sách sắp xếp createdAt DESC rồi
id DESC; cursor gắn với movie và operation. Comment NULL của dữ liệu cũ được
đọc thành chuỗi rỗng. Display name lấy từ hồ sơ hiện tại; replay giữ response gốc.

`averageRating` và `reviewCount` tiếp tục tính trực tiếp từ reviews ở cả
`listMovies`/`getMovie`, không tạo bộ đếm cache riêng. Không có review trả null/0;
hai review 4 và 5 trả 4.5/2. Mỗi review có trọng số bằng nhau, không theo số vé.
Các thao tác review không sửa booking, payment, ticket hoặc inventory.

## Dữ liệu và khả năng tương thích

Không thêm migration hoặc backfill. Dùng các constraint sẵn có:
`uq_reviews_user_movie`, `ck_reviews_rating`, `ck_reviews_comment_length` và UUID
public của migration 014. Database mới chạy migration 001–020 của main hiện tại.

ReviewInput được bổ sung vào snapshot schema runtime và kiểm tra bằng script
export hiện có. OpenAPI/API guide bổ sung ROLE_FORBIDDEN cho POST và diễn giải
rõ điều kiện SUCCESS/VERIFIED trên cùng booking; không đổi response schema,
đường dẫn hay thêm điều kiện hoàn tiền/thời gian ngoài contract.

## Minh chứng kiểm tra

Môi trường: Windows, Rust 1.99.1, PostgreSQL 16.6 trong container kiểm thử riêng
`medi-cine-uc0609-pg`, cổng loopback 55546. SQLx tạo database mới cho từng test;
không chạy fixture vào database ứng dụng chung. Fixture là mô phỏng dữ liệu
local, gồm cả các tổ hợp tài chính không nhất quán có chủ đích để thử fail-closed.

Test `backend/tests/reviews.rs` gọi production router qua HTTP thật; test binary
khởi động executable do Cargo build với đúng database riêng của test. Process
được dừng khi test kết thúc. Token fixture chỉ dùng cho test, có digest trong
database và phải đi qua kiểm tra session thật.

| Kịch bản / kiểm tra | Kết quả | Bằng chứng |
| --- | --- | --- |
| SC-U14-B01, B02 | PASS | Eligibility, tạo review 201, public list và rating/count ở cả danh sách/chi tiết phim; cùng luồng chạy lại trên binary thật |
| SC-U14-A01 | PASS | Tám trường hợp: UNUSED, CANCELLED, payment FAILED, UNVERIFIED, booking PENDING, người khác, phim khác, hai booking không thể ghép điều kiện |
| SC-U14-A02 | PASS | Điểm 0/6/số lẻ/chuỗi/thiếu; text null hoặc quá 2.000; trường lạ; không tạo review |
| SC-U14-A03 | PASS | Key khác trả REVIEW_ALREADY_EXISTS; hai POST đồng thời chỉ tạo một review; nhiều vé USED vẫn chỉ có một review |
| SC-U14-A04 và RBAC | PASS | Thiếu/hết hạn/thu hồi session, tài khoản LOCKED trả 401; Staff/Admin trả ROLE_FORBIDDEN |
| Idempotency | PASS | Replay giữ cả displayName gốc dù hồ sơ đổi; sai payload/movie trả KEY_REUSED; cạnh tranh cùng key và retry không tăng count |
| Public DTO và phân trang | PASS | Không có PII/booking/ticket fields, text bỏ qua thành rỗng, text 2.000 hợp lệ, không trùng trang, cursor phim khác và query sai bị từ chối |
| Aggregate khi hai tác giả gửi đồng thời | PASS | Cả hai 201, count 2 và average 4.5; không mất cập nhật |
| Điều kiện thay đổi khi POST chờ khóa | PASS | Đợi thấy request ở khóa payment, đổi VERIFIED thành CONFLICT rồi commit; POST trả 403 và không lưu review |
| Chỉ đọc và bất biến nghiệp vụ | PASS | Snapshot booking/payment/ticket/inventory không đổi sau GET và các thao tác review |
| Database lỗi | PASS | Đóng pool: public list, eligibility và getMovie trả 503; không tạo dữ liệu thay thế |
| Full regression, clippy, fmt, build và contract | PASS | 75 test qua, 0 fail, 0 ignored; clippy `-D warnings`, rustfmt check, build, schema snapshot check, API validator và whitespace check qua |

Bộ UC14: **8 passed, 0 failed**, gồm binary integration. Binary đã chạy tích hợp có SHA-256
`a297cb8595d784185686bf9fb80ba0330be95a64bb1b5a381e9c0ed1ee4bcab5`.
Các ca cạnh tranh dùng PostgreSQL và đồng bộ qua waiter, không dùng sleep đoán thứ tự.

## Tái lập

Khởi động lại container kiểm thử nếu đã tồn tại, hoặc tạo PostgreSQL 16.6 riêng
với quyền tạo database. Các lệnh dưới dùng kết nối local trust chỉ cho kiểm thử.

```powershell
docker start medi-cine-uc0609-pg
$env:DATABASE_URL = 'postgres://postgres@127.0.0.1:55546/postgres'
cargo test --locked -j 1 --manifest-path backend/Cargo.toml --test reviews -- --test-threads=1 --nocapture
cargo fmt --manifest-path backend/Cargo.toml --check
cargo clippy --locked -j 1 --manifest-path backend/Cargo.toml --all-targets -- -D warnings
python scripts/export_uc0609_schemas.py --check
python docs/api/validate_contract.py
git diff --check
```

Để chạy cả hai test cũ mặc định ignored, đặt DATABASE_URL và TEST_DATABASE_URL
cùng trỏ tới một database kiểm thử đã migration và nạp seed 001–003 trước khi
chạy `cargo test --locked -j 1 --manifest-path backend/Cargo.toml -- --include-ignored --test-threads=1`.
Không dùng database fixture UC14 thay cho seed demo của các test cũ. Lượt hồi quy này dùng `uc0609_final_20261202_fresh` làm database demo cho hai test cũ; các test SQLx còn lại vẫn tạo database riêng với migration 001–020.

## Giới hạn và bước tiếp theo

- UI form/review list chưa kiểm tra, theo phạm vi backend/API đã chốt.
- Điều kiện VERIFIED trong fixture là bằng chứng xử lý dữ liệu cục bộ, không
  chứng minh chữ ký IPN/gateway status query hoặc xác nhận ngân hàng thực tế.
- Load/latency NFR chưa chạy. Không coi các ca HTTP chức năng là bằng chứng tải.
- Consumer frontend có thể dùng ba endpoint trên; chỉ hiển thị form theo
  eligibility và vẫn xử lý 403/409 khi gửi vì preview không giữ quyền cho POST.

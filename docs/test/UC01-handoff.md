# UC01 — Tra cứu phim và suất chiếu công khai

## Phạm vi và thay đổi

Kiểm tra ngày 2–3 December 2026 (Asia/Ho_Chi_Minh) trên checkout nền `528e7ab` cùng các thay đổi chưa
commit của UC06–UC09. Không tự commit hoặc loại bỏ những thay đổi trước đó.

Nghiệm thu `listMovies`, `getMovie`, `listShowtimes`, `getShowtime` theo OpenAPI.
Không thay đổi đường dẫn, schema response hoặc migration. Ba lỗi đầu vào đã sửa:
search vượt 200 ký tự, genre vượt 60 ký tự và ngày không đúng dạng chuẩn
`YYYY-MM-DD` phải trả 400 INVALID_QUERY. Trước sửa, chuỗi search 201 ký tự trả 200.

`scripts/verify_uc01.py` chứa kỳ vọng HTTP/schema dùng chung. Test Rust gọi script
qua HTTP thật tới production router; `scripts/check_uc01_build.py` dùng cùng bộ
kỳ vọng với executable build bằng Cargo. Các nhóm được chạy độc lập để lỗi một
nhóm không che kết quả các nhóm khác. Không dùng handler mock.

Fixture riêng gồm ba phim công khai và một phim INACTIVE, thể loại khác nhau,
phim chưa có suất, rating trung bình 4.5 từ hai đánh giá, phòng 2D/3D, hai suất
công khai và các suất DRAFT/CANCELLED/COMPLETED/đã bắt đầu. Tên `100%_ Example`
kiểm tra ký tự `%`/`_` được tìm như chuỗi literal. Các suất công khai lúc 16:59Z
và 17:00Z nằm ở hai ngày khác nhau tại Việt Nam.

## Kiểm tra cục bộ

Môi trường: PostgreSQL 16.6, database riêng do SQLx tạo cho từng test, thời gian
máy chủ cố định `2026-11-20T10:00:00Z`. Python dùng PyYAML và jsonschema, cùng
phụ thuộc với trình kiểm tra contract. Có thể đặt `PYTHON` thành đường dẫn
interpreter phù hợp.

| Nhóm | Kết quả | Bằng chứng |
| --- | --- | --- |
| Tra cứu/bộ lọc/phân trang | PASS | Substring trim/case, genre/status độc lập và AND, literal `%_`, rỗng, limit 1/100, duyệt đủ trang không trùng/cycle |
| Chi tiết phim | PASS | Metadata đúng schema, rating/count/null, INACTIVE và thiếu ID trả 404, phim chưa có suất trả danh sách rỗng |
| Suất công khai | PASS | Phim/phòng/format/ngày và AND; biên nửa đêm Việt Nam; startsAt/endsAt/cleaning/occupiedUntil; trạng thái ẩn và giờ đã qua |
| Đầu vào/cursor lỗi | PASS | Search/genre quá dài, ngày sai/không chuẩn, limit ngoài khoảng hoặc trùng, query không hỗ trợ; cursor lỗi, đổi bộ lọc hoặc đổi operation |
| Database không khả dụng | PASS | Pool đóng trả 503 SERVICE_UNAVAILABLE cho cả bốn API |
| Tính chỉ đọc | PASS | So sánh dữ liệu movies/showtimes/inventory/holds/bookings/payments/tickets/reviews trước và sau mỗi nhóm thành công |

Lệnh: `cargo test --locked --manifest-path backend/Cargo.toml --lib uc01_ -- --nocapture`.
Kết quả sau sửa: **5 passed, 0 failed**.

## Kiểm tra build tích hợp

Build tích hợp là binary từ checkout hiện tại. Runner tạo database mới với tên
duy nhất trên container PostgreSQL riêng, áp dụng migration 001–018 và nạp fixture
theo giờ UTC thực tế. Hai suất công khai được đặt sau hai ngày để fixture không
hết hạn theo ngày kiểm tra. Runner không nạp seed demo 001–003 vào database này.

Runner ghi commit, working tree, SHA-256 binary/Cargo.lock/contract/fixture/script,
phiên bản PostgreSQL và thư viện Python, request/status, snapshot trước/sau và
log tiến trình vào `backend/target/uc01/<run>/`. File manifest ghi giờ chuẩn và
ID dùng để chạy lại cùng bộ kiểm tra. Database được giữ để rà soát; các tiến
trình backend do runner tạo luôn được dừng sau kiểm tra.

| Nhóm | Kết quả | Bằng chứng |
| --- | --- | --- |
| Tra cứu, chi tiết, suất chiếu, đầu vào/cursor | PASS | 72 request, toàn bộ response được đối chiếu schema và kết quả fixture |
| Chỉ đọc trên database tích hợp | PASS | Hash trước/sau cùng `a14ec5cdc4668875d24d4bcda80e6ca8` |
| Health/readiness và database lỗi | PASS | Health 200 ở cả hai process; ready 200/503 tương ứng; bốn API trả 503 đúng Error schema khi mất kết nối |
| Cargo hồi quy, rustfmt, clippy, contract validator | PASS | 56 test qua, 0 fail, 0 ignored; build, rustfmt, clippy `-D warnings`, 66 operation/82 schema/504 ví dụ và `git diff --check` qua |

Lượt tích hợp PASS: `backend/target/uc01/uc01_20261202165815_3d12509c/report.json`.
Database: `uc01_20261202165815_3d12509c`. Binary SHA-256:
`fac1497ec532e893373c8e12151eb18d2321a9d121a4dcde4673936812a9dc45`.
PostgreSQL 16.6, PyYAML 6.0.2, jsonschema 4.26.0. Tổng cộng **76 request
API** (72 discovery + 4 outage), ngoài các probe health/readiness.

Timeout client là 5 giây cho các ca thông thường. Ca database mất kết nối cho
phép 40 giây/request để nhận 503 sau timeout lấy kết nối mặc định khoảng 30 giây
của SQLx; pool đóng trong test cục bộ trả lỗi ngay. Đây là xác minh phản hồi khi
lỗi, không phải bằng chứng đạt NFR độ trễ. `/ready` vẫn có deadline hai giây.

## Tái lập

Dùng container kiểm thử `medi-cine-uc0609-pg` đang có, cổng loopback 55546;
nếu chưa có thì khởi tạo PostgreSQL 16.6 riêng tại cổng này. Không trỏ SQLx tests
tới database ứng dụng dùng chung.

```powershell
python -m pip install PyYAML jsonschema openapi-spec-validator pypdf
$env:DATABASE_URL = 'postgres://postgres@127.0.0.1:55546/postgres'
$env:CARGO_BUILD_JOBS = '1'
cargo test --locked --manifest-path backend/Cargo.toml --lib uc01_ -- --nocapture
python scripts/check_uc01_build.py
python docs/api/validate_contract.py
git diff --check
```

Lượt hồi quy đầy đủ dùng database kiểm thử `uc0609_final_20261202_fresh` đã nạp seed 001–003, với `DATABASE_URL` và `TEST_DATABASE_URL` cùng trỏ tới đó: `cargo test --locked -j 1 --manifest-path backend/Cargo.toml -- --include-ignored --test-threads=1`. Không dùng database fixture UC01 thay thế vì hai test cũ cần dữ liệu vé/thanh toán demo.

Một lượt biên dịch hồi quy song song gặp lỗi Windows 1455 (thiếu bộ nhớ ảo). Chạy lại với `-j 1` và `--test-threads=1` để giảm mức dùng bộ nhớ; không thay đổi pagefile hoặc cấu hình hệ thống.

Runner mặc định build lại binary. `--no-build` dùng khi cần kiểm tra lại artifact
đã build; checksum luôn được ghi. `--container` và `--port` chọn PostgreSQL kiểm
thử khác. Script tạo database mới, không reset hoặc seed vào database đã có.

Để chạy lại các ca chỉ đọc trên server và manifest đã chuẩn bị:

```powershell
python scripts/verify_uc01.py --base-url http://127.0.0.1:3000/api/v1 --manifest path/to/manifest.json --output backend/target/uc01/recheck.json
```

## Truy vết và giới hạn

- SC-U01-B01, A01, A02, A03: bao phủ phần API của danh mục, lọc, không có kết quả,
  phim không có suất và lỗi truy xuất. Hành vi giao diện chưa được kiểm tra.
- SC-U01-B02: metadata, aggregate rating và suất chiếu đã kiểm tra. API danh sách
  reviews (`listMovieReviews`) **NOT RUN**, nằm ngoài phạm vi đã chốt.
- SC-U01-B03: điều hướng giao diện và `getSeatMap` **NOT RUN**, nằm ngoài đợt này.
- Load/latency NFR và build triển khai bên ngoài **NOT RUN**. Không suy diễn kết
  quả của executable cục bộ thành nghiệm thu staging hoặc toàn bộ UC01.

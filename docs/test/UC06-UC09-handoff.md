# Bàn giao backend UC06–UC09

## Phạm vi và kết quả

Ngày kiểm tra: **2 December 2026**, checkout nền `528e7ab` cùng thay đổi chưa commit.
Môi trường: Windows, Rust **1.99.1**, PostgreSQL **16.6** trong container riêng
`medi-cine-uc0609-pg`, cổng loopback **55546**. Không dùng database ứng dụng chung.

Đã triển khai 22 operation UC06–UC09 theo contract, trong đó login/session/logout
được giữ và kiểm tra hồi quy; bổ sung bốn API công khai đọc phim/suất chiếu.
Schema, đường dẫn và operation ID công khai giữ nguyên. `capabilities` đọc cấu hình
PostgreSQL; mặc định max seats hiện là 8 theo migration, thay cho giá trị 20 ghi cứng.

- UC06: đăng ký Customer, ba vai trò đăng nhập/session/logout, hồ sơ riêng,
  mật khẩu Argon2id và thu hồi mọi session khi đổi mật khẩu. Hồ sơ không có
  `expectedVersion`; lần commit sau thắng và replay giữ kết quả gốc.
- UC07: quản trị phim có version, chống trùng toàn bộ identity, cờ rà soát tiêu đề,
  phân loại tuổi/format cấu hình và kiểm tra lịch khi đổi thời lượng. INACTIVE giữ
  tham chiếu và snapshot lịch sử.
- UC08: phòng mới ở trạng thái DRAFT. Thiết kế sơ đồ trong DRAFT hoặc
  MAINTENANCE. Khi phòng ACTIVE, chỉ được đổi trạng thái phục vụ của ghế
  nếu không có suất đang chiếm phòng và còn ít nhất một ghế hoạt động.
  Giữ ID ghế còn tồn tại và snapshot lịch sử khi thay sơ đồ.
- UC09: DRAFT/ACTIVE và terminal guards, lịch có cleaning interval, PostgreSQL
  exclusion constraint, cảnh báo tác động với token 5 phút và quyền hủy riêng.
  Hủy trả 202 sau khi commit fence/outbox. Worker hoàn tất giải phóng/expiry,
  vé UNUSED, thông báo in-app và yêu cầu hoàn tiền chờ phê duyệt; giữ SUCCESS,
  SOLD và USED history. Không tự gọi cổng hoàn tiền.

Idempotency dùng khóa actor/email + operation + key, fingerprint HMAC không lưu
mật khẩu thô, savepoint và kết quả bền vững tối thiểu 24 giờ. Khóa suất chiếu
tuần tự hóa hủy với giữ ghế, fulfillment, phát hành vé và admission. Admission
đọc lại thời gian máy chủ sau khi chờ khóa. Thay đổi cấu hình/lịch dùng thêm
advisory lock để thống nhất thứ tự khóa giữa phim, phòng và suất.

## Seed và vận hành

Tài khoản ở `sql/seed/003_uc0609.sql`. Trong database kiểm thử, nạp tiếp `sql/fixtures/003_uc0609_catalogue.sql` để tạo phòng 2×3, phim và lịch sử đặt vé với UUID ổn định:

| Email | Vai trò/quyền |
| --- | --- |
| `customer@uc0609.example.invalid` | CUSTOMER |
| `staff@uc0609.example.invalid` | STAFF |
| `admin@uc0609.example.invalid` | ADMIN + SHOWTIME_CANCEL |
| `admin-limited@uc0609.example.invalid` | ADMIN, không có quyền hủy |

Mật khẩu mẫu chung: `UC0609ExampleOnly123!`. Seed có phim NOW_SHOWING/INACTIVE,
phòng 2×3 có lối đi, ghế OUT_OF_SERVICE, layout version 1, suất tương lai và
suất COMPLETED với booking/payment SUCCESS và vé USED. Chạy lại seed 003 giữ
các chỉnh sửa đã có, kể cả layout mới và suất đã hủy.

Các seed 001/002 cũ vẫn là fixture refreshable, có thể phục hồi trạng thái demo;
không dùng chúng để giữ nguyên một buổi demo đang thao tác. Seed 001 đã được giới
hạn tạo ghế/layout trong hai phòng của nó để không thêm ghế vào phòng khác.

<a id="room-lifecycle-027"></a>

### Nâng cấp phòng và lịch chiếu (027)

1. Dừng API và worker cũ, sao lưu PostgreSQL, chạy `make migrate` đến
   `027_room_lifecycle.sql`. Migration chuyển phòng `INACTIVE` sang
   `MAINTENANCE` và tăng version của các phòng này. Phòng `ACTIVE` giữ nguyên.
   Nếu lỗi, sửa nguyên nhân và chạy lại migration. Không cần reset hoặc seed lại.
2. Khởi động backend và frontend cùng phiên bản. Kiểm tra `GET /api/v1/admin/rooms`
   có `operationalStatus` và `hasActiveShowtimes`. Chỉ xếp lịch cho phòng
   `ACTIVE`. Để kích hoạt phòng mới hoặc mở lại sau bảo trì, cần ít nhất một ghế
   hoạt động. Suất ACTIVE trong tương lai hoặc chưa hết thời gian dọn phòng
   chặn chuyển sang bảo trì. Kiểm tra SC-U08-B02 đến SC-U08-B04.
3. Kiểm tra `GET /api/v1/admin/showtimes?date=2026-12-18&windowDays=1`
   với quyền Admin. Cửa sổ 1–8 ngày theo giờ Việt Nam gồm cả suất từ hôm trước
   còn chiếm phòng. Bỏ `windowDays` để lọc theo ngày bắt đầu. Dùng `serverTime`
   để hiển thị trạng thái và `cleaningMinutes` cấp trang cho suất mới. Mỗi suất
   đã lưu giữ thời gian dọn riêng. Nếu cấu hình thiếu hoặc sai, cấp trang trả
   `null`. Kiểm tra `system_settings.cleaning_minutes` trước khi xếp lịch.

Khi cần quay lui, dừng ghi và sao lưu dữ liệu mới. Làm theo hướng dẫn trong
migration 027 để chuyển DRAFT và MAINTENANCE về INACTIVE, khôi phục ràng buộc
và mặc định cũ, đồng thời gỡ bản ghi migration trong cùng giao dịch. Sau đó mới
chạy phiên bản cũ. Phép chuyển ngược mất phân biệt giữa phòng nháp và phòng
bảo trì. Dùng bản sao lưu trước nâng cấp nếu cần phục hồi đúng trạng thái cũ.

### Ghi chú triển khai trước migration 027

Chạy migration trước khi khởi động. Migration 018 thêm hai bảng hỗ trợ retry và
impact token cùng các index và hàm đọc nhãn ghế theo snapshot layout của suất. Trước nâng cấp dữ liệu thực, kiểm tra trùng email
chuẩn hóa, identity phim và nhiều refund đang chờ trên một payment; migration
từ chối dữ liệu trùng thay vì tự gộp lịch sử. Rollback ứng dụng có thể giữ schema
018; khôi phục dữ liệu dùng backup PostgreSQL trước nâng cấp.

Quyền Staff/Admin cấp qua deployment SQL/configuration, không có API cấp quyền.
Ví dụ tạo PHC hash bằng stdin:

```powershell
'ExampleProvisioningPassword123!' | cargo run --locked --manifest-path backend/Cargo.toml --example dev_account_hash
```

`room_formats` trong seed và danh sách tuổi mặc định là cấu hình minh họa Q-06,
chưa phải bằng chứng phê duyệt của rạp. Môi trường không nạp seed phải tự cấu hình
`room_formats` trước khi quản trị phim/phòng. Audit lưu tại `audit_logs`.

## Bằng chứng kiểm tra

Các test UC06–UC09 dùng HTTP thật qua production router, PostgreSQL riêng cho
mỗi test và đồng hồ có thể điều khiển. Ca tranh chấp chờ thấy waiter trong
`pg_stat_activity` trước khi commit fence, không dùng sleep để đoán thứ tự. Có thêm ca UUID vé viết hoa để bảo đảm đường tra cứu vẫn lấy khóa suất chính xác.
Fulfillment nhận đầu vào mô phỏng đã xác minh ở ranh giới dịch vụ nội bộ.

| Kiểm tra | Kết quả | Bằng chứng |
| --- | --- | --- |
| UC06 cơ bản/lỗi và SC-X-ACCOUNT, SC-X-PROFILE-CONCURRENCY | PASS | Đăng ký/replay/trùng email/injection; hồ sơ; đổi mật khẩu, thu hồi mọi phiên; login/session/logout ba vai trò, kiểm tra quyền admission thực tế và các test BE-01/BE-04 |
| Nhánh getReport trong SC-U06-A04 | NOT RUN | API báo cáo UC13 chưa triển khai; policy Admin có test BE-01, còn từ chối Customer trên admission đã kiểm tra qua HTTP thật |
| UC06 cạnh tranh | PASS | Hai đăng ký cùng email chuẩn hóa chỉ tạo một account; đổi mật khẩu tranh chấp login không phát hành phiên theo hash cũ |
| UC07 quản trị và hồi quy | PASS | Create/get/list/update, duplicate identity/title review, stale version, URL lỗi, INACTIVE ẩn discovery, từ chối Staff |
| UC08 layout và lịch sử | PASS | ID ổn định, label/geometry/OOS, version, trùng label rollback, ACTIVE layout guard, thay layout sau hủy, retire ghế có lịch sử và giữ snapshot/capacity/vé USED; nhãn vé lấy từ layout snapshot kể cả khi ghế giữ ID nhưng đổi nhãn |
| UC09 lịch và quyền | PASS | Biên cleaning 14:10 bị chặn/14:15 hợp lệ, duration overlap, HELD guard, stale impact, thiếu grant, terminal guards, worker chạy lại |
| SC-X-CANCEL-RACE | PASS | Endpoint hủy HTTP thật được xếp trước fulfillment/admission bằng hàng đợi khóa PostgreSQL; thanh toán/check-in commit trước hủy giữ lịch sử; hủy thắng chặn fulfillment/admission, không phát vé; thu muộn chờ duyệt hoàn tiền |
| Worker fault/retry | PASS | Trigger gây lỗi giữa job rollback toàn bộ; retry tạo đúng một notification/refund và chỉ sau đó COMPLETED |
| Fresh migration và seeded upgrade 017 → 018 | PASS | Database riêng cho mỗi hướng, seed 001–003; hash lịch sử booking/payment/ticket/layout không đổi |
| Seed 003 chạy lại và 18 tệp SQL constraint tests | PASS | `verify_uc0609_database.py`, thêm test HTTP seed/layout lịch sử |
| BE-04 discovery | PASS | Đã bỏ ignore; public filtering, pagination, Vietnam date, 404/400/503 và Staff session |
| OpenAPI/traceability validator | PASS | 66 operation, 82 schema, 504 ví dụ, 20 UC/90 nhánh thay thế/199 scenario; sửa link BE-02 hỏng |
| Full Cargo/fmt/build/clippy và hai test PostgreSQL từng ignored | PASS | 51 test qua, 0 lỗi, 0 ignored khi chạy `--include-ignored`; rustfmt, build và clippy `-D warnings` qua |
| Main process `/health`, `/ready` khi DB tốt/lỗi | PASS | Khởi động binary thực ở cổng tạm: health 200 cả hai trường hợp; ready 200 với PostgreSQL và 503 với kết nối lỗi |
| UI, load/latency NFR, provider IPN/gateway status query/refund thực tế, WSS transport | NOT RUN | Ngoài đợt backend UC06–UC09; không suy diễn từ test giao dịch cục bộ |

## Tái lập và phần tích hợp tiếp theo

```powershell
docker run --detach --name medi-cine-uc0609-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55546:5432 postgres:16.6-alpine
$env:DATABASE_URL = 'postgres://postgres@127.0.0.1:55546/postgres'
cargo fmt --manifest-path backend/Cargo.toml --check
cargo build --locked --manifest-path backend/Cargo.toml
cargo clippy --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings
$taskPrefix = 'uc0609_' + (Get-Date).ToUniversalTime().ToString('yyyyMMddHHmmss')
python scripts/verify_uc0609_database.py --prefix $taskPrefix
$env:DATABASE_URL = "postgres://postgres@127.0.0.1:55546/${taskPrefix}_fresh"
$env:TEST_DATABASE_URL = $env:DATABASE_URL
cargo test --locked --manifest-path backend/Cargo.toml -- --include-ignored
python scripts/export_uc0609_schemas.py --check
python docs/api/validate_contract.py
git diff --check
```

Nếu container đã tồn tại thì dùng lại. Script database tạo tên mới theo thời gian,
từ chối database đã tồn tại và giữ hai database để rà soát. Lượt kiểm tra này tạo `uc0609_final_20261202_fresh` và `uc0609_final_20261202_upgrade`. Hai test cũ cần seed đã được chạy trực tiếp trên database fresh này; không tính chúng là PASS từ một lượt chạy mặc định có ignore. Kiểm tra request schema
snapshot bằng `export_uc0609_schemas.py --check` khi sửa OpenAPI; chạy không có
`--check` để xuất lại snapshot sau khi cập nhật validator tương ứng.

Các HTTP endpoint booking/payment và provider adapter vẫn cần tích hợp với dịch
vụ giao dịch `acquire_hold`/`apply_verified_success`; hàm fulfillment nội bộ không
thay thế xác minh chữ ký, merchant, reference và amount của MOCK_GATEWAY. Không đưa hàm
này lên endpoint công khai nhận kết quả từ trình duyệt. Q-01/Q-03 vẫn giữ trạng
thái bằng chứng Sandbox riêng trong báo cáo BE-02. Worker lưu intent WSS nhưng
chưa có transport phát sự kiện; notification in-app là dữ liệu bền vững cục bộ.

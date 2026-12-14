# Bàn giao Mock Payment Gateway — UC04

Bổ sung giao diện mô phỏng 07/12/2026: sau khi quét QR hoặc tiếp tục trên cùng
thiết bị, mở **Kịch bản mô phỏng** để chọn 1 trong 7 kết quả rồi bấm xác nhận.
Trang máy tính vẫn chỉ QR; mỗi kịch bản dùng booking mới. Xem
[checklist kết quả và bằng chứng](payment-simulation-checklist.md). Bộ kiểm thử
local/bundle đã qua; nghiệm thu đủ 7 case trên booking thật qua ngrok còn NOT RUN.

Cập nhật vận hành 07/12/2026: checkout QR-only đã deploy lên Cloudflare Worker;
ngrok thay cloudflared để chuyển webhook về Rust backend local. Xem
[runbook hiện tại](payment-worker-ngrok.md) và [bàn giao checkout](gateway-checkout-handoff.md).
Các số liệu kiểm thử bên dưới là lịch sử bàn giao adapter, không phải xác nhận
giao dịch public mới qua ngrok.

## Phạm vi và kết quả

Quyết định ngày 06/12/2026 thay provider bằng Cloudflare Worker cho initiate,
POST JSON webhook, status polling và full refund đã được duyệt. Giữ operation ID,
giao dịch, retry key, reference, inbox, state machine và quyền refund hiện có.
Webhook đổi thành `POST /api/v1/integrations/payments/gateway/webhook`.
Ký HMAC-SHA256 với `MOCK_GATEWAY_WEBHOOK_SECRET`; số tiền nguyên VND.

Dùng lại `PaymentProvider::simulation()` và đổi fixture HTTP thành
`local_gateway_fixture()`. `PaymentGatewayClient` là ranh giới adapter cho initiate,
verify, query và refund. Worker lưu trạng thái và callback trong Durable Object;
alarm thực hiện delay, forwarding và retry. Có duplicate, late, timeout, conflict,
export/replay khi backend không có tunnel. Callback xung đột không thay kết quả
có thẩm quyền dùng cho đối soát. Browser checkout không có quyền sửa booking.

Worker đối soát giữ nguyên tên và chu kỳ chạy; bổ sung phát hiện payment UNKNOWN
đã quá hạn mà chưa có job để không bỏ sót trường hợp hoàn toàn mất callback.
Kết quả pending không bị suy diễn thành FAILED. Bằng chứng thu muộn chỉ tạo refund
intent chờ `REFUND_APPROVE`, không mở lại booking hay chiếm lại ghế.

## Cấu hình và triển khai

Backend: `MOCK_GATEWAY_BASE_URL`, `MOCK_GATEWAY_WEBHOOK_SECRET`.
Worker: cùng secret, `BACKEND_WEBHOOK_URL` (tunnel HTTPS đầy đủ path; có thể bỏ
trống để giữ callback cho replay). `MOCK_GATEWAY_CLIENT_IP` là tùy chọn cho field
ký truy vấn, mặc định loopback; không cần credential merchant.

[Hướng dẫn deploy, local checkout và replay](../../mock-payment-gateway/README.md).
Ở lần bàn giao adapter ban đầu chưa triển khai public; dry-run chỉ kiểm tra bundle.
Checkout public đã được deploy sau đó; cấu hình và giới hạn nghiệm thu hiện tại
được ghi trong [runbook Worker + ngrok](payment-worker-ngrok.md).

## Dữ liệu và nâng cấp

Migration 024 mở rộng constraint checkout URL cho HTTP trên localhost,
127.0.0.1 và ::1; URL remote vẫn phải HTTPS. Partial unique index ngăn hai worker xếp trùng job timeout; trạng thái đối soát được ghi REQUIRED khi phát hiện. Không sửa checksum migration cũ.
Các migration lịch sử 021/022 và PDF/DOCX baseline còn tên provider cũ vì là lịch
sử bất biến; runtime, setup và đặc tả hiện tại dùng mock gateway.

Không tự chuyển giao dịch của provider cũ thành giao dịch mock: reference và raw
bằng chứng cũ vẫn được giữ để đọc/kiểm toán. Với database demo cũ, dùng database
thử nghiệm mới và seed mới để chạy mock end-to-end. Cần đối soát riêng các payment
cũ còn pending trước khi ngừng provider cũ; không đánh dấu chúng là đã thu/đã hoàn.
Migration có thể chạy lại qua cơ chế versioning SQLx, không có backfill tài chính.
Rollback ứng dụng cần xử lý các checkout HTTP local trước khi khôi phục constraint
chỉ HTTPS; không chạy rollback constraint khi còn URL không tương thích.

## Bằng chứng kiểm tra

Môi trường: Windows, Rust/Cargo 1.100.1, PostgreSQL 16.6 riêng cho test,
Node 24.15.0, Wrangler 4.171.0. Database dùng cho các ca seed chung đã nạp migration
001–024 và seed 001–003; SQLx tạo database riêng cho từng test giao dịch.
`TEST_DATABASE_URL` được đặt cùng `DATABASE_URL` vào database thử nghiệm.

| Lệnh hoặc kịch bản | Kết quả | Bằng chứng |
| --- | --- | --- |
| `cargo test --locked --offline --manifest-path backend/Cargo.toml -- --include-ignored --test-threads=4` | **PASS 147/147**, 0 ignored | Lib 59; foundation 8; BE02 11; BE05 21; pricing 14; push 10; reports 5; reviews 8; tickets 6; UC02 5. Bao gồm cấp vé qua executable thật, health/ready, expiry race, rollback, callback trùng/xung đột, late success, refund approval và HTTP refund query sau lỗi kết nối. |
| Hai worker phát hiện timeout đồng thời | **PASS** | `silent_timeout_is_discovered_and_kept_pending_without_unverified_fulfillment`: một job, UNKNOWN/EXPIRED/REQUIRED khi provider pending; phản hồi success có chữ ký sau đó tạo refund chờ duyệt và giữ booking EXPIRED. |
| `npm test` trong `mock-payment-gateway` | **PASS 10/10** | Signing, initiate idempotency, checkout, duplicate, late sau restart, timeout, conflict, offline replay/ACK99 và refund idempotency. |
| `node scripts/runtime-smoke.js` trong Worker, với secret test và `wrangler dev` | **PASS** | Durable Object local thật: register/retry, checkout, pending query, alarm tạo duplicate giống hệt nhau, offline queue, verify HMAC, full refund/retry và signed refund query. |
| `npx wrangler deploy --dry-run --outdir .wrangler/dry-run` | **PASS** | Worker bundle và binding SQLite Durable Object hợp lệ; không deploy public. |
| `python -m unittest discover -s scripts -p test_verify_mock_gateway.py -v` | **PASS 3/3** | Canonical encoding, số tiền VND, key sai và payload bị sửa. |
| `python docs/api/validate_contract.py` | **PASS** | 66 operation ID, 84 schema, 505 ví dụ, 20 use case và 90 alternative flow. |
| `npm run build` trong frontend | **PASS** | TypeScript và Vite production build sau khi đồng bộ dependency bằng `npm ci`. |
| `cargo fmt --manifest-path backend/Cargo.toml -- --check`; `git diff --check` | **PASS** | Không có lỗi định dạng/whitespace. |
| Fresh migrations 001–024; nâng cấp 023 → 024 có sẵn seed | **PASS** | Toàn bộ Cargo SQLx tests dùng schema mới. Probe nâng cấp đối chiếu public ID/status/providerOutcome/amount của tất cả payment trước/sau giống nhau; SQL test 024 chấp nhận HTTPS/loopback và từ chối HTTP remote/hostname giả localhost. |
| Worker public + tunnel backend | **NOT RUN** | Chưa cấu hình tài khoản, secret và tunnel đích; hướng dẫn deploy đã sẵn sàng. |

Lần chạy đầu trong sandbox bị chặn loopback (Windows socket 10013); các lượt xác
minh cuối dùng quyền mạng cho fixture local. Lượt full suite đầu thiếu schema/seed
của một test nền tảng; lượt cuối dùng database riêng đã nạp đủ fixture và pass toàn bộ.
Không sửa code nghiệp vụ khác để che lỗi môi trường. PostgreSQL thử nghiệm và
Wrangler dev đã được dừng sau xác minh; không thay đổi `.env` chứa credential thật.

## Danh sách tệp

Tổng cộng 59 tệp thay đổi/thêm/xóa. Không gồm dependency, runtime data và log thử nghiệm.

| Tệp | Thay đổi |
| --- | --- |
| [.agents/context/domain.md](<../../.agents/context/domain.md>) | Đồng bộ hướng dẫn repository theo provider mock hiện tại. |
| [.agents/context/project.md](<../../.agents/context/project.md>) | Đồng bộ hướng dẫn repository theo provider mock hiện tại. |
| [.agents/skills/medicine-release-readiness/SKILL.md](<../../.agents/skills/medicine-release-readiness/SKILL.md>) | Đồng bộ hướng dẫn repository theo provider mock hiện tại. |
| [.env.example](<../../.env.example>) | Thay credential provider bằng base URL và secret mock. |
| [DESIGN.md](<../../DESIGN.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [README.md](<../../README.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [backend/src/http/uc0609_tests.rs](<../../backend/src/http/uc0609_tests.rs>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [backend/src/http/v1/reservations/mod.rs](<../../backend/src/http/v1/reservations/mod.rs>) | Đổi webhook route sang POST /integrations/payments/gateway/webhook. |
| [backend/src/http/v1/reservations/payment.rs](<../../backend/src/http/v1/reservations/payment.rs>) | Nhận JSON, xác minh chữ ký; giữ inbox/state machine; gọi adapter sau commit. |
| [backend/src/infrastructure/payment/mod.rs](<../../backend/src/infrastructure/payment/mod.rs>) | Adapter PaymentGatewayClient, HMAC-SHA256, JSON/VND, HTTP initiate/query/refund; dùng lại simulation/fixture. |
| [backend/src/jobs/payment_reconcile.rs](<../../backend/src/jobs/payment_reconcile.rs>) | GET status, phát hiện timeout, chống xếp trùng và test hai worker. |
| [backend/src/jobs/refund.rs](<../../backend/src/jobs/refund.rs>) | Gửi/query refund qua mock, giữ approval/retry; cập nhật HTTP fixture. |
| [backend/tests/be05.rs](<../../backend/tests/be05.rs>) | POST JSON và amount VND; giữ race/replay/rollback/late/refund, thêm timeout và route method. |
| [backend/tests/fixtures/uc14.sql](<../../backend/tests/fixtures/uc14.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [backend/tests/reports_and_notifications.rs](<../../backend/tests/reports_and_notifications.rs>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [backend/tests/support/be02.rs](<../../backend/tests/support/be02.rs>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [docs/analysis and design/UI_Design_Brief.md](<../../docs/analysis and design/UI_Design_Brief.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/analysis and design/UI_Prototype_v1.0.md](<../../docs/analysis and design/UI_Prototype_v1.0.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/api/API_GUIDE.md](<../../docs/api/API_GUIDE.md>) | Đồng bộ mô tả operation, xác minh JSON và hướng dẫn gateway. |
| [docs/api/CONTRACT_SCENARIOS.md](<../../docs/api/CONTRACT_SCENARIOS.md>) | SC-X-GATEWAY-VERIFY, VND nguyên và mapping bốn scenario Worker. |
| [docs/api/DECISIONS.md](<../../docs/api/DECISIONS.md>) | Ghi quyết định provider/route/HMAC/VND ngày 06/12; giữ mức tối thiểu nghiệp vụ. |
| [docs/api/README.md](<../../docs/api/README.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/api/STATE_AND_EVENTS.md](<../../docs/api/STATE_AND_EVENTS.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/api/TRACEABILITY.md](<../../docs/api/TRACEABILITY.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/api/openapi.yaml](<../../docs/api/openapi.yaml>) | Breaking webhook POST JSON, schema/signature 64 hex, tên provider trung lập. |
| [docs/database/db-notes.md](<../../docs/database/db-notes.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/BE-02-handoff.md](<../../docs/test/BE-02-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/BE-05-handoff.md](<../../docs/test/BE-05-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/UC03-handoff.md](<../../docs/test/UC03-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/UC04-handoff.md](<../../docs/test/UC04-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/UC06-UC09-handoff.md](<../../docs/test/UC06-UC09-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/UC14-handoff.md](<../../docs/test/UC14-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/UC18-handoff.md](<../../docs/test/UC18-handoff.md>) | Đồng bộ tên provider, mô tả hoặc liên kết hướng dẫn; phân biệt bằng chứng lịch sử và mock. |
| [docs/test/mock-gateway-handoff.md](<../../docs/test/mock-gateway-handoff.md>) | Phạm vi, env, nâng cấp, bằng chứng, danh mục file và bước deploy. |
| [mock-payment-gateway/.gitignore](<../../mock-payment-gateway/.gitignore>) | Loại dependency, runtime state và secret local khỏi Git. |
| [mock-payment-gateway/README.md](<../../mock-payment-gateway/README.md>) | Deploy, local setup, protocol, scenario và manual replay. |
| [mock-payment-gateway/package-lock.json](<../../mock-payment-gateway/package-lock.json>) | Khóa dependency Worker, gồm Wrangler 4.171.0. |
| [mock-payment-gateway/package.json](<../../mock-payment-gateway/package.json>) | Lệnh test/dev/deploy và dependency Wrangler. |
| [mock-payment-gateway/scripts/runtime-smoke.js](<../../mock-payment-gateway/scripts/runtime-smoke.js>) | Smoke test runtime wrangler local với Durable Object thật. |
| [mock-payment-gateway/src/protocol.js](<../../mock-payment-gateway/src/protocol.js>) | Canonical signing HMAC-SHA256, ordered query/refund fields và scenario plan. |
| [mock-payment-gateway/src/worker.js](<../../mock-payment-gateway/src/worker.js>) | Worker và Durable Object: checkout, state, callback/alarm/replay, query và refund. |
| [mock-payment-gateway/test/gateway.test.js](<../../mock-payment-gateway/test/gateway.test.js>) | 10 test protocol/scenario/retry/refund độc lập với mạng. |
| [mock-payment-gateway/wrangler.jsonc](<../../mock-payment-gateway/wrangler.jsonc>) | Binding Durable Object SQLite và biến backend webhook URL. |
| [scripts/test_upgrade_v6.sh](<../../scripts/test_upgrade_v6.sh>) | Chuyển fixture nâng cấp sang tên gateway trung lập. |
| [scripts/test_verify_mock_gateway.py](<../../scripts/test_verify_mock_gateway.py>) | Ba test canonical encoding, VND và signature tampering. |
| `scripts/test_verify_vnpay_sandbox.py` (đã xóa) | Xóa công cụ/fixture provider cũ; thay bằng công cụ mock. |
| [scripts/verify_mock_gateway.py](<../../scripts/verify_mock_gateway.py>) | Điều khiển scenario, export/replay và kiểm chữ ký webhook. |
| `scripts/verify_vnpay_sandbox.py` (đã xóa) | Xóa công cụ/fixture provider cũ; thay bằng công cụ mock. |
| [sql/migrations/024_mock_gateway_checkout_urls.sql](<../../sql/migrations/024_mock_gateway_checkout_urls.sql>) | Constraint loopback checkout và unique timeout job; không đổi dữ liệu tài chính. |
| [sql/fixtures/002_seed_payments.sql](<../../sql/fixtures/002_seed_payments.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/fixtures/003_uc0609_catalogue.sql](<../../sql/fixtures/003_uc0609_catalogue.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/006_payments_unique_ref.sql](<../../sql/tests/006_payments_unique_ref.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/015_one_payment_per_booking_and_ipn_dedup.sql](<../../sql/tests/015_one_payment_per_booking_and_ipn_dedup.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/018_refunds_awaiting_approval.sql](<../../sql/tests/018_refunds_awaiting_approval.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/020_payment_domain_events_and_booking_immutability.sql](<../../sql/tests/020_payment_domain_events_and_booking_immutability.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/021_seat_hold_selections.sql](<../../sql/tests/021_seat_hold_selections.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/022_identity_administration_constraints.sql](<../../sql/tests/022_identity_administration_constraints.sql>) | Chuyển tên gateway, field hoặc checkout URL trong fixture/seed/test; giữ kịch bản nghiệp vụ. |
| [sql/tests/024_mock_gateway_checkout_urls.sql](<../../sql/tests/024_mock_gateway_checkout_urls.sql>) | Probe URL HTTPS/loopback hợp lệ, HTTP remote bị từ chối; rollback toàn bộ. |
| [src/frontend/src/pages/BookingPendingPage.tsx](<../../src/frontend/src/pages/BookingPendingPage.tsx>) | Bổ sung sau bàn giao adapter: kích hoạt nút thanh toán, mở checkout tab mới và theo dõi trạng thái backend. Xem frontend-payment-handoff.md. |

## Vận hành tiếp theo

Worker checkout đã deploy. Khi đổi URL ngrok, cập nhật `BACKEND_WEBHOOK_URL` và
deploy lại Worker theo [runbook](payment-worker-ngrok.md). Chạy kiểm tra trên đơn
mới còn hạn, ghi ACK/delivery và vé READY; kiểm thử refund public riêng khi cần.
Không dùng kết quả provider cũ hoặc test local làm bằng chứng ngrok end-to-end.

## Frontend follow-up

Nút thanh toán đã được nối vào API; xem [bàn giao frontend](frontend-payment-handoff.md)
về hành vi, 12 browser checks và ảnh desktop/mobile. Kết quả public Worker ở trên
là trạng thái tại lần bàn giao adapter, không phải kết luận về cấu hình deploy sau đó.

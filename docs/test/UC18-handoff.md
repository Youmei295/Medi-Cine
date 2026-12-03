# Bàn giao UC18 — Mã khuyến mãi

## Phạm vi và kết quả

UC18 dùng các route đặt vé hiện có trên nhánh `feat/UC18-apply-promptions`. `createQuote` định giá các ghế trong hold từ phiên bản giá UC10, rồi kiểm tra một mã UC15 theo khoảng hiệu lực `[startAt, endAt)`, tổng giá tối thiểu, phim, suất chiếu và loại của toàn bộ ghế. Khi đọc điều kiện, giao dịch giữ khóa chia sẻ trên mã để đọc cùng phiên bản với lần cập nhật UC15 gần nhất.

Giảm giá phần trăm dùng điểm cơ bản. Công thức `(subtotal * basis_points + 5_000) / 10_000` làm tròn half-up một lần cho cả booking, sau đó áp giới hạn giảm giá. Hệ thống phân bổ số tiền giảm theo phần dư lớn nhất, với thứ tự ID ghế để xử lý phần dư bằng nhau. Tổng 0 VND trả `ZERO_PAYABLE_UNSUPPORTED`. Tổng dương dưới 5.000 VND trả `PAYMENT_BELOW_GATEWAY_MINIMUM`. Cả hai lỗi xảy ra trước khi ghi báo giá, nên giá ghế gốc được giữ nguyên.

`createBooking` tính lại phiên bản và các khoản tiền của báo giá mới nhất, kiểm tra thời hạn ngay trước khi ghi và trả `QUOTE_STALE` nếu mã hết hiệu lực hoặc đầu vào thay đổi. Cả hai route kiểm tra lại giờ sau khi chờ khóa. Giờ trên báo giá và thời gian còn lại được tính tại thời điểm định giá xong. Booking hợp lệ lưu snapshot bất biến cùng các khoản giảm theo ghế. Các bảng, cột và ràng buộc hiện có đủ cho UC18.

## Minh chứng / vướng mắc

| Minh chứng / vướng mắc |
| --- |
| - **PASS 5/5 ca** (SC-U18-B02, SC-U18-A01, SC-U18-A02, SC-X-ROUNDING, SC-X-ZERO-AMOUNT) qua router Axum trên PostgreSQL 16.6.<br>- `DEMO10` giảm 200.000 xuống 190.000 VND, chia đều 5.000 VND/ghế. Mã hết hạn hoặc sai điều kiện bị từ chối, giá gốc giữ nguyên.<br>- Half-up: 2.500,5 → 2.501 VND. Backend từ chối tổng 0 và 4.999 VND, chấp nhận 5.000 VND theo [Q-04](../api/DECISIONS.md).<br>- Xác nhận: mã hết hạn hoặc đổi phiên bản → `409 QUOTE_STALE`. Booking đã tạo giữ snapshot bất biến.<br>- **109/109 test Rust PASS**.<br>- **VNPAY Sandbox:** NCB từ chối 5.000 VND do hạn mức và chấp nhận 25.000 VND ngày 03/12/2026. Chữ ký URL trả về hợp lệ, số tiền khớp và cả hai mã kết quả đều là `00`.<br>- **Vướng mắc:** Chưa xác định ngưỡng tối thiểu chính xác của NCB. Xác nhận thanh toán phía backend còn cần IPN hoặc QueryDr đã xác minh. |

## Tái lập

SQLx tạo database riêng cho từng test và áp dụng toàn bộ migration. Fixture `be02`, `be05` và `uc18` nạp dữ liệu có UUID ánh xạ từ fixture hợp đồng. Đồng hồ test điều khiển các mốc hết hạn.

Kiểm tra database mới và nâng cấp từ dữ liệu mẫu, OpenAPI validator, `cargo fmt`, Clippy và `git diff --check` đều đạt.

Đặt `DATABASE_URL` đến PostgreSQL kiểm thử có quyền tạo database, rồi chạy từ thư mục gốc.

```powershell
cargo test --locked --manifest-path backend/Cargo.toml --test pricing_and_promotions
cargo test --locked --manifest-path backend/Cargo.toml --lib sc_x_rounding
```

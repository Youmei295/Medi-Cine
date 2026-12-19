-- The four December offers shown on the site (hero, pop-up, Home, /offers).
-- The server judges them by booking time, whole order and seat type; end_at is exclusive, Vietnam time.
-- Keep in step with src/frontend/src/content/campaigns.ts. Safe to run again: a code that exists is left alone.
BEGIN;
SELECT pg_advisory_xact_lock(600909);

INSERT INTO promotions (code, name, discount_type, discount_value, max_discount, min_order, start_at, end_at, active) VALUES
  ('NOEL26', 'Vé Giáng sinh', 'PERCENTAGE', 1000, 50000, 0, '2026-12-20 00:00+07', '2026-12-26 00:00+07', true),
  ('GHEDOI', 'Đơn chỉ gồm ghế đôi', 'FIXED_AMOUNT', 30000, NULL, 0, '2026-12-18 00:00+07', '2027-01-01 00:00+07', true),
  ('CANHA4', 'Đi cả nhà', 'FIXED_AMOUNT', 40000, NULL, 320000, '2026-12-18 00:00+07', '2027-01-04 00:00+07', true),
  ('CHAO2027', 'Chào năm mới', 'FIXED_AMOUNT', 27000, NULL, 160000, '2026-12-31 00:00+07', '2027-01-04 00:00+07', true)
ON CONFLICT (code) DO NOTHING;

-- GHEDOI: every seat of the order must be a couple seat.
INSERT INTO promotion_seat_types (promotion_id, seat_type_id)
SELECT p.id, t.id FROM promotions p JOIN seat_types t ON t.name = 'SWEETBOX'
WHERE p.code = 'GHEDOI'
ON CONFLICT DO NOTHING;

COMMIT;

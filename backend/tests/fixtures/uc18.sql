-- TEST ONLY. Applied after BE-02 and BE-05 in an isolated SQLx database.
-- Use the same contract aliases, mapped to UUIDs as in the shared fixture.
ALTER TABLE seat_holds ALTER COLUMN public_id SET DEFAULT be02_demo.id('hld_demo_01');
ALTER TABLE bookings ALTER COLUMN public_id SET DEFAULT be02_demo.id('bkg_demo_01');

INSERT INTO promotions (code, name, active, discount_type, discount_value, min_order, start_at, end_at)
VALUES
  ('DEMO_INACTIVE', 'Inactive', false, 'FIXED_AMOUNT', 10000, 0, '2026-11-01Z', '2026-12-01Z'),
  ('DEMO_FUTURE', 'Future', true, 'FIXED_AMOUNT', 10000, 0, '2026-11-21Z', '2026-12-01Z'),
  ('DEMO_ENDS_SOON', 'Ends soon', true, 'FIXED_AMOUNT', 10000, 0, '2026-11-20T10:00:00Z', '2026-11-20T10:01:00Z'),
  ('DEMO_HALF', 'Half', true, 'PERCENTAGE', 5000, 0, '2026-11-01Z', '2026-12-01Z');

-- Bridge the reusable BE-02 demo data to the API's production tables and UUIDs.
UPDATE room_layout_versions
SET seats_snapshot = (
  SELECT jsonb_agg(item || jsonb_build_object('seatId', be02_demo.id(item->>'seatId')) ORDER BY ord)
  FROM jsonb_array_elements(seats_snapshot) WITH ORDINALITY AS items(item, ord)
)
WHERE room_id = (SELECT id FROM rooms WHERE public_id = be02_demo.id('rom_demo_01'));

UPDATE sessions SET expires_at = GREATEST(expires_at, now() + interval '1 hour')
WHERE user_id IN (SELECT id FROM users WHERE public_id = be02_demo.id(full_name));

INSERT INTO price_rules (seat_type_id, category, price, version)
SELECT st.id, p.category, p.unit_price, p.version
FROM be02_demo.pricing p JOIN seat_types st ON st.name = p.seat_type;

INSERT INTO promotions (code, name, version, active, discount_type, discount_value, min_order, start_at, end_at)
SELECT code, code, version, true, discount_type, discount_value, minimum_subtotal, starts_at, ends_at
FROM be02_demo.promotions;

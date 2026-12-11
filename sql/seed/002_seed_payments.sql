-- Refreshable seed for payment lifecycle states (PENDING, SUCCESS, FAILED, EXPIRED)
-- along with seat_holds, quotes, bookings, booking_items, payment_events, tickets, and refunds.
-- Re-running scripts/seed.sh refreshes all fixture timestamps and restores the active
-- PENDING window (24h TTL) and Showtime 1 fixture seat states (A1 HELD, A2 SOLD, A3/A4 AVAILABLE).

-- 1) Seat holds for 4 payment scenarios on Showtime 1 (Customer id=1)
INSERT INTO seat_holds (id, user_id, showtime_id, status, created_at, expires_at)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, 'ACTIVE',   now() - interval '2 minutes',  now() + interval '24 hours'),
  (2, 1, 1, 'CONSUMED', now() - interval '2 hours',    now() - interval '110 minutes'),
  (3, 1, 1, 'EXPIRED',  now() - interval '3 hours',    now() - interval '170 minutes'),
  (4, 1, 1, 'EXPIRED',  now() - interval '4 hours',    now() - interval '230 minutes')
ON CONFLICT (id) DO UPDATE SET
  user_id     = EXCLUDED.user_id,
  showtime_id = EXCLUDED.showtime_id,
  status      = EXCLUDED.status,
  created_at  = EXCLUDED.created_at,
  expires_at  = EXCLUDED.expires_at;

SELECT setval(pg_get_serial_sequence('seat_holds', 'id'), GREATEST((SELECT MAX(id) FROM seat_holds), 1));

-- Refresh showtime_seats for fixture seats on Showtime 1: A1 HELD, A2 SOLD, A3/A4 AVAILABLE
UPDATE showtime_seats ss
SET status       = 'HELD',
    held_hold_id = 1,
    held_until   = (SELECT expires_at FROM seat_holds WHERE id = 1)
FROM seats s
WHERE ss.seat_id = s.id
  AND ss.showtime_id = 1
  AND s.label = 'A1';

UPDATE showtime_seats ss
SET status       = 'SOLD',
    held_hold_id = NULL,
    held_until   = NULL
FROM seats s
WHERE ss.seat_id = s.id
  AND ss.showtime_id = 1
  AND s.label = 'A2';

UPDATE showtime_seats ss
SET status       = 'AVAILABLE',
    held_hold_id = NULL,
    held_until   = NULL
FROM seats s
WHERE ss.seat_id = s.id
  AND ss.showtime_id = 1
  AND s.label IN ('A3', 'A4');

-- 2) Immutable quotes for each hold
BEGIN;

INSERT INTO quotes (
  id, hold_id, showtime_id, promotion_id, promotion_code,
  pricing_version, promotion_version,
  subtotal, discount_amount, total_amount, currency, snapshot, created_at, expires_at
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, NULL, NULL, 1, NULL, 65000,  0,    65000,  'VND',
   '{"seatLabel":"A1","seatType":"REGULAR","unitPrice":65000,"discount":0,"payable":65000}'::jsonb,
   now() - interval '2 minutes', now() + interval '24 hours'),
  (2, 2, 1, 1, 'SAVE10', 1, 1,   65000,  6500, 58500,  'VND',
   '{"seatLabel":"A2","seatType":"REGULAR","unitPrice":65000,"discount":6500,"payable":58500}'::jsonb,
   now() - interval '2 hours',   now() - interval '110 minutes'),
  (3, 3, 1, NULL, NULL, 1, NULL, 100000, 0,    100000, 'VND',
   '{"seatLabel":"A3","seatType":"VIP","unitPrice":100000,"discount":0,"payable":100000}'::jsonb,
   now() - interval '3 hours',   now() - interval '170 minutes'),
  (4, 4, 1, NULL, NULL, 1, NULL, 100000, 0,    100000, 'VND',
   '{"seatLabel":"A4","seatType":"VIP","unitPrice":100000,"discount":0,"payable":100000}'::jsonb,
   now() - interval '4 hours',   now() - interval '230 minutes')
ON CONFLICT (id) DO UPDATE SET
  hold_id           = EXCLUDED.hold_id,
  showtime_id       = EXCLUDED.showtime_id,
  promotion_id      = EXCLUDED.promotion_id,
  promotion_code    = EXCLUDED.promotion_code,
  pricing_version   = EXCLUDED.pricing_version,
  promotion_version = EXCLUDED.promotion_version,
  subtotal          = EXCLUDED.subtotal,
  discount_amount   = EXCLUDED.discount_amount,
  total_amount      = EXCLUDED.total_amount,
  currency          = EXCLUDED.currency,
  snapshot          = EXCLUDED.snapshot,
  created_at        = EXCLUDED.created_at,
  expires_at        = EXCLUDED.expires_at;

SELECT setval(pg_get_serial_sequence('quotes', 'id'), GREATEST((SELECT MAX(id) FROM quotes), 1));

UPDATE quotes q
SET snapshot = jsonb_build_object(
  'id', q.public_id, 'holdId', h.public_id, 'showtimeId', sh.public_id,
  'movieId', m.public_id, 'movieTitle', m.title, 'roomId', r.public_id, 'roomName', r.name,
  'startsAt', to_char(sh.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'items', jsonb_build_array(jsonb_build_object(
    'seatId', s.public_id, 'seatLabel', s.label, 'seatType', st.name,
    'unitPrice', q.subtotal, 'discount', q.discount_amount, 'payable', q.total_amount
  )),
  'subtotal', q.subtotal, 'discount', q.discount_amount, 'total', q.total_amount,
  'currency', q.currency, 'promotionCode', q.promotion_code,
  'pricingVersion', q.pricing_version, 'promotionVersion', q.promotion_version,
  'serverTime', to_char(q.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'expiresAt', to_char(q.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'remainingSeconds', LEAST(3600, GREATEST(0, floor(extract(epoch FROM q.expires_at - q.created_at))))
)
FROM seat_holds h
JOIN showtimes sh ON sh.id = h.showtime_id
JOIN movies m ON m.id = sh.movie_id
JOIN rooms r ON r.id = sh.room_id
JOIN showtime_seats ss ON ss.showtime_id = sh.id
JOIN seats s ON s.id = ss.seat_id
JOIN seat_types st ON st.id = s.seat_type_id
WHERE q.id BETWEEN 1 AND 4 AND q.hold_id = h.id AND q.showtime_id = sh.id
  AND s.label = q.snapshot->>'seatLabel' AND s.retired_at IS NULL;

-- Upgrade only recognized seed snapshots, with every monetary and identity field
-- checked before the repair. The rolling fixtures can refresh their display context.
-- The named trigger is restored in the same transaction before the normal upsert.
LOCK TABLE bookings IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE _seed_booking_snapshot_repairs ON COMMIT DROP AS
SELECT b.id, q.snapshot
FROM bookings b
JOIN quotes q ON q.id = b.quote_id AND q.id = b.id AND q.hold_id = b.hold_id
CROSS JOIN (VALUES (ARRAY['movieTitle', 'roomName', 'startsAt', 'serverTime', 'expiresAt', 'remainingSeconds']))
  AS fixture_fields(keys)
WHERE b.id BETWEEN 1 AND 4 AND b.user_id = 1 AND b.promotion_id IS NOT DISTINCT FROM q.promotion_id
  AND (b.subtotal, b.discount_amount, b.total_amount) = (q.subtotal, q.discount_amount, q.total_amount)
  AND q.snapshot ? 'items' AND b.quote_snapshot <> q.snapshot
  AND (
    b.quote_snapshot = jsonb_build_object('seatLabel', q.snapshot#>>'{items,0,seatLabel}',
      'subtotal', b.subtotal, 'discount', b.discount_amount, 'total', b.total_amount)
    OR b.quote_snapshot - fixture_fields.keys = q.snapshot - fixture_fields.keys
  );

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM _seed_booking_snapshot_repairs) THEN
    ALTER TABLE bookings DISABLE TRIGGER booking_price_snapshot_immutable;
    UPDATE bookings b SET quote_snapshot = repair.snapshot
    FROM _seed_booking_snapshot_repairs repair WHERE b.id = repair.id;
    ALTER TABLE bookings ENABLE TRIGGER booking_price_snapshot_immutable;
  END IF;
END;
$$;

-- 3) Bookings matching the 4 payment states
INSERT INTO bookings (
  id, user_id, promotion_id, hold_id, quote_id, quote_snapshot,
  subtotal, discount_amount, total_amount, status,
  failure_reason, ticket_issuance_status, resolution_status, created_at, expires_at
)
OVERRIDING SYSTEM VALUE
SELECT q.id, h.user_id, q.promotion_id, h.id, q.id, q.snapshot,
  q.subtotal, q.discount_amount, q.total_amount, v.status, v.failure_reason,
  v.ticket_issuance_status, v.resolution_status, q.created_at, h.expires_at
FROM (VALUES
  (1, 'PENDING', NULL,               'NOT_REQUESTED', 'NONE'),
  (2, 'SUCCESS', NULL,               'READY',         'NONE'),
  (3, 'FAILED',  'PAYMENT_DECLINED', 'NOT_REQUESTED', 'NONE'),
  (4, 'EXPIRED', 'HOLD_EXPIRED',     'NOT_REQUESTED', 'REQUIRED')
) AS v(quote_id, status, failure_reason, ticket_issuance_status, resolution_status)
JOIN quotes q ON q.id = v.quote_id
JOIN seat_holds h ON h.id = q.hold_id
WHERE q.snapshot ? 'items'
ON CONFLICT (id) DO UPDATE SET
  status                 = EXCLUDED.status,
  failure_reason         = EXCLUDED.failure_reason,
  ticket_issuance_status = EXCLUDED.ticket_issuance_status,
  resolution_status      = EXCLUDED.resolution_status,
  created_at             = EXCLUDED.created_at,
  expires_at             = EXCLUDED.expires_at
WHERE bookings.user_id = EXCLUDED.user_id AND bookings.hold_id = EXCLUDED.hold_id
  AND bookings.quote_id = EXCLUDED.quote_id AND bookings.quote_snapshot = EXCLUDED.quote_snapshot;

SELECT setval(pg_get_serial_sequence('bookings', 'id'), GREATEST((SELECT MAX(id) FROM bookings), 1));

COMMIT;

-- 4) Booking items (A1/A2 ACTIVE, A3/A4 RELEASED)
INSERT INTO booking_items (id, booking_id, showtime_seat_id, unit_price, discount_amount, price, status)
OVERRIDING SYSTEM VALUE
SELECT v.item_id, v.booking_id, ss.id, v.unit_price, v.discount_amount, v.price, v.status
FROM (
  VALUES
    (1, 1, 'A1', 65000,  0,    65000,  'ACTIVE'),
    (2, 2, 'A2', 65000,  6500, 58500,  'ACTIVE'),
    (3, 3, 'A3', 100000, 0,    100000, 'RELEASED'),
    (4, 4, 'A4', 100000, 0,    100000, 'RELEASED')
) AS v(item_id, booking_id, seat_label, unit_price, discount_amount, price, status)
JOIN seats s ON s.room_id = 1 AND s.label = v.seat_label AND s.retired_at IS NULL
JOIN showtime_seats ss ON ss.showtime_id = 1 AND ss.seat_id = s.id
ON CONFLICT (id) DO UPDATE SET
  booking_id       = EXCLUDED.booking_id,
  showtime_seat_id = EXCLUDED.showtime_seat_id,
  unit_price       = EXCLUDED.unit_price,
  discount_amount  = EXCLUDED.discount_amount,
  price            = EXCLUDED.price,
  status           = EXCLUDED.status;

SELECT setval(pg_get_serial_sequence('booking_items', 'id'), GREATEST((SELECT MAX(id) FROM booking_items), 1));

-- 5) Payments covering all 4 API PaymentStatus values: PENDING, SUCCESS, FAILED, EXPIRED
INSERT INTO payments (
  id, booking_id, gateway, transaction_ref, amount, currency,
  status, provider_outcome, verification_status, session_status, checkout_url,
  paid_at, expires_at, reconciliation_status, resolution_reason,
  provider_txn_no, refund_status, refunded_amount, raw_response
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 'MOCK_GATEWAY', 'SEED-VNP-PENDING-001', 65000, 'VND',
   'PENDING', 'UNKNOWN', 'UNVERIFIED', 'READY',
   'https://gateway.example.invalid/checkout?providerRef=SEED-VNP-PENDING-001',
   NULL, now() + interval '24 hours', 'NONE', NULL,
   NULL, 'NONE', 0, NULL),

  (2, 2, 'MOCK_GATEWAY', 'SEED-VNP-SUCCESS-002', 58500, 'VND',
   'SUCCESS', 'SUCCESS', 'VERIFIED', 'READY',
   'https://gateway.example.invalid/checkout?providerRef=SEED-VNP-SUCCESS-002',
   now() - interval '115 minutes', now() - interval '110 minutes', 'NONE', NULL,
   '14500002', 'NONE', 0, '{"responseCode":"00","statusCode":"00"}'::jsonb),

  (3, 3, 'MOCK_GATEWAY', 'SEED-VNP-FAILED-003', 100000, 'VND',
   'FAILED', 'FAILED', 'VERIFIED', 'READY',
   'https://gateway.example.invalid/checkout?providerRef=SEED-VNP-FAILED-003',
   NULL, now() - interval '170 minutes', 'NONE', NULL,
   '14500003', 'NONE', 0, '{"responseCode":"24","statusCode":"02"}'::jsonb),

  -- Late verified provider success after booking expiry -> EXPIRED + reconciliation REQUIRED + refund AWAITING_APPROVAL (Q-03)
  (4, 4, 'MOCK_GATEWAY', 'SEED-VNP-EXPIRED-004', 100000, 'VND',
   'EXPIRED', 'SUCCESS', 'VERIFIED', 'READY',
   'https://gateway.example.invalid/checkout?providerRef=SEED-VNP-EXPIRED-004',
   NULL, now() - interval '230 minutes', 'REQUIRED', 'LATE_SUCCESS_AFTER_EXPIRY',
   '14500004', 'AWAITING_APPROVAL', 0, '{"responseCode":"00","statusCode":"00"}'::jsonb)
ON CONFLICT (id) DO UPDATE SET
  booking_id            = EXCLUDED.booking_id,
  gateway               = EXCLUDED.gateway,
  transaction_ref       = EXCLUDED.transaction_ref,
  amount                = EXCLUDED.amount,
  currency              = EXCLUDED.currency,
  status                = EXCLUDED.status,
  provider_outcome      = EXCLUDED.provider_outcome,
  verification_status   = EXCLUDED.verification_status,
  session_status        = EXCLUDED.session_status,
  checkout_url          = EXCLUDED.checkout_url,
  paid_at               = EXCLUDED.paid_at,
  expires_at            = EXCLUDED.expires_at,
  reconciliation_status = EXCLUDED.reconciliation_status,
  resolution_reason     = EXCLUDED.resolution_reason,
  provider_txn_no       = EXCLUDED.provider_txn_no,
  refund_status         = EXCLUDED.refund_status,
  refunded_amount       = EXCLUDED.refunded_amount,
  raw_response          = EXCLUDED.raw_response;

SELECT setval(pg_get_serial_sequence('payments', 'id'), GREATEST((SELECT MAX(id) FROM payments), 1));

-- 6) Durable IPN events (payment_events)
INSERT INTO payment_events (
  id, payment_id, provider_txn_no, payload_fingerprint, outcome, amount, currency, raw_payload, occurred_at
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 2, '14500002', repeat('2', 64), 'SUCCESS', 58500,  'VND',
   '{"providerRef":"SEED-VNP-SUCCESS-002","responseCode":"00","statusCode":"00"}'::jsonb,
   now() - interval '115 minutes'),
  (2, 3, '14500003', repeat('3', 64), 'FAILED',  100000, 'VND',
   '{"providerRef":"SEED-VNP-FAILED-003","responseCode":"24","statusCode":"02"}'::jsonb,
   now() - interval '175 minutes'),
  (3, 4, '14500004', repeat('4', 64), 'SUCCESS', 100000, 'VND',
   '{"providerRef":"SEED-VNP-EXPIRED-004","responseCode":"00","statusCode":"00"}'::jsonb,
   now() - interval '225 minutes')
ON CONFLICT (id) DO UPDATE SET
  payment_id          = EXCLUDED.payment_id,
  provider_txn_no     = EXCLUDED.provider_txn_no,
  payload_fingerprint = EXCLUDED.payload_fingerprint,
  outcome             = EXCLUDED.outcome,
  amount              = EXCLUDED.amount,
  currency            = EXCLUDED.currency,
  raw_payload         = EXCLUDED.raw_payload,
  occurred_at         = EXCLUDED.occurred_at;

SELECT setval(pg_get_serial_sequence('payment_events', 'id'), GREATEST((SELECT MAX(id) FROM payment_events), 1));

-- 7) E-ticket issued for SUCCESS booking (booking_item_id = 2)
INSERT INTO tickets (id, booking_item_id, qr_code, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 2, 'SEED-QR-SUCCESS-002-A2', 'UNUSED')
ON CONFLICT (id) DO UPDATE SET
  booking_item_id = EXCLUDED.booking_item_id,
  qr_code         = EXCLUDED.qr_code,
  status          = EXCLUDED.status,
  used_at         = NULL;

SELECT setval(pg_get_serial_sequence('tickets', 'id'), GREATEST((SELECT MAX(id) FROM tickets), 1));

-- 8) Refund awaiting approval for late-collected EXPIRED payment (payment_id = 4)
INSERT INTO refunds (id, payment_id, processed_by, amount, reason, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 4, NULL, 100000, 'Late MOCK_GATEWAY success after booking expiry (Q-03)', 'AWAITING_APPROVAL')
ON CONFLICT (id) DO UPDATE SET
  payment_id         = EXCLUDED.payment_id,
  processed_by       = EXCLUDED.processed_by,
  amount             = EXCLUDED.amount,
  reason             = EXCLUDED.reason,
  status             = EXCLUDED.status,
  gateway_refund_ref = NULL,
  processed_at       = NULL,
  requested_by       = NULL,
  approved_by        = NULL;

SELECT setval(pg_get_serial_sequence('refunds', 'id'), GREATEST((SELECT MAX(id) FROM refunds), 1));

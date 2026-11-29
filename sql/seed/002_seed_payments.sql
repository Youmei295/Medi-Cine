-- Idempotent seed for payment lifecycle states (PENDING, SUCCESS, FAILED, EXPIRED)
-- along with seat_holds, quotes, bookings, booking_items, payment_events, tickets, and refunds.
-- Re-run safe via ON CONFLICT DO NOTHING.

-- 1) Seat holds for 4 payment scenarios on Showtime 1 (Customer id=1)
INSERT INTO seat_holds (id, user_id, showtime_id, status, created_at, expires_at)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, 'ACTIVE',   now() - interval '2 minutes',  now() + interval '8 minutes'),
  (2, 1, 1, 'CONSUMED', now() - interval '2 hours',    now() - interval '110 minutes'),
  (3, 1, 1, 'EXPIRED',  now() - interval '3 hours',    now() - interval '170 minutes'),
  (4, 1, 1, 'EXPIRED',  now() - interval '4 hours',    now() - interval '230 minutes')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('seat_holds', 'id'), GREATEST((SELECT MAX(id) FROM seat_holds), 1));

-- Update showtime_seats for active HELD (A1) and SOLD (A2) on Showtime 1
UPDATE showtime_seats ss
SET status       = 'HELD',
    held_hold_id = 1,
    held_until   = (SELECT expires_at FROM seat_holds WHERE id = 1)
FROM seats s
WHERE ss.seat_id = s.id
  AND ss.showtime_id = 1
  AND s.label = 'A1'
  AND ss.status = 'AVAILABLE';

UPDATE showtime_seats ss
SET status       = 'SOLD',
    held_hold_id = NULL,
    held_until   = NULL
FROM seats s
WHERE ss.seat_id = s.id
  AND ss.showtime_id = 1
  AND s.label = 'A2'
  AND ss.status = 'AVAILABLE';

-- 2) Immutable quotes for each hold
INSERT INTO quotes (
  id, hold_id, showtime_id, promotion_id, promotion_code,
  pricing_version, promotion_version,
  subtotal, discount_amount, total_amount, currency, snapshot, created_at, expires_at
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, 1, NULL, NULL, 1, NULL, 65000,  0,    65000,  'VND',
   '{"seatLabel":"A1","seatType":"REGULAR","unitPrice":65000,"discount":0,"payable":65000}'::jsonb,
   now() - interval '2 minutes', now() + interval '8 minutes'),
  (2, 2, 1, 1, 'SAVE10', 1, 1,   65000,  6500, 58500,  'VND',
   '{"seatLabel":"A2","seatType":"REGULAR","unitPrice":65000,"discount":6500,"payable":58500}'::jsonb,
   now() - interval '2 hours',   now() - interval '110 minutes'),
  (3, 3, 1, NULL, NULL, 1, NULL, 100000, 0,    100000, 'VND',
   '{"seatLabel":"A3","seatType":"VIP","unitPrice":100000,"discount":0,"payable":100000}'::jsonb,
   now() - interval '3 hours',   now() - interval '170 minutes'),
  (4, 4, 1, NULL, NULL, 1, NULL, 100000, 0,    100000, 'VND',
   '{"seatLabel":"A4","seatType":"VIP","unitPrice":100000,"discount":0,"payable":100000}'::jsonb,
   now() - interval '4 hours',   now() - interval '230 minutes')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('quotes', 'id'), GREATEST((SELECT MAX(id) FROM quotes), 1));

-- 3) Bookings matching the 4 payment states
INSERT INTO bookings (
  id, user_id, promotion_id, hold_id, quote_id, quote_snapshot,
  subtotal, discount_amount, total_amount, status,
  failure_reason, ticket_issuance_status, resolution_status, created_at, expires_at
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 1, NULL, 1, 1,
   '{"seatLabel":"A1","subtotal":65000,"discount":0,"total":65000}'::jsonb,
   65000,  0,    65000,  'PENDING', NULL,               'NOT_REQUESTED', 'NONE',
   now() - interval '2 minutes', now() + interval '8 minutes'),
  (2, 1, 1,    2, 2,
   '{"seatLabel":"A2","subtotal":65000,"discount":6500,"total":58500}'::jsonb,
   65000,  6500, 58500,  'SUCCESS', NULL,               'READY',         'NONE',
   now() - interval '2 hours',   now() - interval '110 minutes'),
  (3, 1, NULL, 3, 3,
   '{"seatLabel":"A3","subtotal":100000,"discount":0,"total":100000}'::jsonb,
   100000, 0,    100000, 'FAILED',  'PAYMENT_DECLINED', 'NOT_REQUESTED', 'NONE',
   now() - interval '3 hours',   now() - interval '170 minutes'),
  (4, 1, NULL, 4, 4,
   '{"seatLabel":"A4","subtotal":100000,"discount":0,"total":100000}'::jsonb,
   100000, 0,    100000, 'EXPIRED', 'HOLD_EXPIRED',     'NOT_REQUESTED', 'REQUIRED',
   now() - interval '4 hours',   now() - interval '230 minutes')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('bookings', 'id'), GREATEST((SELECT MAX(id) FROM bookings), 1));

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
ON CONFLICT (id) DO NOTHING;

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
  (1, 1, 'VNPAY', 'SEED-VNP-PENDING-001', 65000, 'VND',
   'PENDING', 'UNKNOWN', 'UNVERIFIED', 'READY',
   'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?vnp_TxnRef=SEED-VNP-PENDING-001',
   NULL, now() + interval '8 minutes', 'NONE', NULL,
   NULL, 'NONE', 0, NULL),

  (2, 2, 'VNPAY', 'SEED-VNP-SUCCESS-002', 58500, 'VND',
   'SUCCESS', 'SUCCESS', 'VERIFIED', 'READY',
   'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?vnp_TxnRef=SEED-VNP-SUCCESS-002',
   now() - interval '115 minutes', now() - interval '110 minutes', 'NONE', NULL,
   '14500002', 'NONE', 0, '{"vnp_ResponseCode":"00","vnp_TransactionStatus":"00"}'::jsonb),

  (3, 3, 'VNPAY', 'SEED-VNP-FAILED-003', 100000, 'VND',
   'FAILED', 'FAILED', 'VERIFIED', 'READY',
   'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?vnp_TxnRef=SEED-VNP-FAILED-003',
   NULL, now() - interval '170 minutes', 'NONE', NULL,
   '14500003', 'NONE', 0, '{"vnp_ResponseCode":"24","vnp_TransactionStatus":"02"}'::jsonb),

  -- Late verified provider success after booking expiry -> EXPIRED + reconciliation REQUIRED + refund AWAITING_APPROVAL (Q-03)
  (4, 4, 'VNPAY', 'SEED-VNP-EXPIRED-004', 100000, 'VND',
   'EXPIRED', 'SUCCESS', 'VERIFIED', 'READY',
   'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?vnp_TxnRef=SEED-VNP-EXPIRED-004',
   NULL, now() - interval '230 minutes', 'REQUIRED', 'LATE_SUCCESS_AFTER_EXPIRY',
   '14500004', 'AWAITING_APPROVAL', 0, '{"vnp_ResponseCode":"00","vnp_TransactionStatus":"00"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('payments', 'id'), GREATEST((SELECT MAX(id) FROM payments), 1));

-- 6) Durable IPN events (payment_events)
INSERT INTO payment_events (
  id, payment_id, provider_txn_no, payload_fingerprint, outcome, amount, currency, raw_payload, occurred_at
)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 2, '14500002', repeat('2', 64), 'SUCCESS', 58500,  'VND',
   '{"vnp_TxnRef":"SEED-VNP-SUCCESS-002","vnp_ResponseCode":"00","vnp_TransactionStatus":"00"}'::jsonb,
   now() - interval '115 minutes'),
  (2, 3, '14500003', repeat('3', 64), 'FAILED',  100000, 'VND',
   '{"vnp_TxnRef":"SEED-VNP-FAILED-003","vnp_ResponseCode":"24","vnp_TransactionStatus":"02"}'::jsonb,
   now() - interval '175 minutes'),
  (3, 4, '14500004', repeat('4', 64), 'SUCCESS', 100000, 'VND',
   '{"vnp_TxnRef":"SEED-VNP-EXPIRED-004","vnp_ResponseCode":"00","vnp_TransactionStatus":"00"}'::jsonb,
   now() - interval '225 minutes')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('payment_events', 'id'), GREATEST((SELECT MAX(id) FROM payment_events), 1));

-- 7) E-ticket issued for SUCCESS booking (booking_item_id = 2)
INSERT INTO tickets (id, booking_item_id, qr_code, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 2, 'SEED-QR-SUCCESS-002-A2', 'UNUSED')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('tickets', 'id'), GREATEST((SELECT MAX(id) FROM tickets), 1));

-- 8) Refund awaiting approval for late-collected EXPIRED payment (payment_id = 4)
INSERT INTO refunds (id, payment_id, processed_by, amount, reason, status)
OVERRIDING SYSTEM VALUE
VALUES
  (1, 4, NULL, 100000, 'Late VNPAY success after booking expiry (Q-03)', 'AWAITING_APPROVAL')
ON CONFLICT (id) DO NOTHING;

SELECT setval(pg_get_serial_sequence('refunds', 'id'), GREATEST((SELECT MAX(id) FROM refunds), 1));

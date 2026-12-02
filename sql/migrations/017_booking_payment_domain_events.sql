-- The gateway inbox (payment_events) stores evidence. This table stores
-- fulfillment events written in the same transaction as the local outcome.
CREATE TABLE payment_domain_events (
  event_id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type         TEXT        NOT NULL,
  aggregate_id       UUID        NOT NULL REFERENCES payments (public_id) ON DELETE RESTRICT,
  aggregate_version  INTEGER     NOT NULL CHECK (aggregate_version >= 1),
  schema_version     INTEGER     NOT NULL DEFAULT 1 CHECK (schema_version = 1),
  occurred_at        TIMESTAMPTZ NOT NULL,
  correlation_id     TEXT        NOT NULL CHECK (length(correlation_id) > 0),
  payload            JSONB       NOT NULL,
  UNIQUE (aggregate_id, aggregate_version),
  CHECK (event_type IN ('EVT-PAYMENT-CONFIRMED', 'EVT-PAYMENT-FAILED')),
  CHECK (
    (jsonb_typeof(payload) = 'object'
      AND payload->>'paymentId' = aggregate_id::text
      AND jsonb_typeof(payload->'paymentId') = 'string'
      AND jsonb_typeof(payload->'bookingId') = 'string'
      AND length(payload->>'bookingId') > 0
      AND (event_type <> 'EVT-PAYMENT-FAILED'
        OR (jsonb_typeof(payload->'reason') = 'string' AND length(payload->>'reason') > 0))
    ) IS TRUE
  )
);

CREATE FUNCTION preserve_booking_price_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.quote_id, NEW.promotion_id, NEW.quote_snapshot,
         NEW.subtotal, NEW.discount_amount, NEW.total_amount)
     IS DISTINCT FROM
     ROW(OLD.quote_id, OLD.promotion_id, OLD.quote_snapshot,
         OLD.subtotal, OLD.discount_amount, OLD.total_amount) THEN
    RAISE EXCEPTION 'committed booking price is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER booking_price_snapshot_immutable
BEFORE UPDATE OF quote_id, promotion_id, quote_snapshot, subtotal, discount_amount, total_amount
ON bookings FOR EACH ROW EXECUTE FUNCTION preserve_booking_price_snapshot();

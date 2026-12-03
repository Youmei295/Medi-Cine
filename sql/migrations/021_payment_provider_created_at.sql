-- Keep the original checkout creation time so QueryDr queries the exact provider transaction.
ALTER TABLE payments ADD COLUMN provider_created_at TIMESTAMPTZ;

UPDATE payments
SET provider_created_at = COALESCE(paid_at, now())
WHERE provider_created_at IS NULL;

ALTER TABLE payments
  ALTER COLUMN provider_created_at SET DEFAULT now(),
  ALTER COLUMN provider_created_at SET NOT NULL;

CREATE INDEX ix_outbox_payment_reconcile
  ON outbox_events (available_at, id)
  WHERE event_type = 'JOB-PAYMENT-RECONCILE' AND status IN ('PENDING', 'FAILED');

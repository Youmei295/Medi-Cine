-- Preserve remote HTTPS while permitting the local mock checkout during development.
-- Existing provider references and financial evidence are deliberately not relabelled.
ALTER TABLE payments DROP CONSTRAINT ck_payments_checkout_url_https;
ALTER TABLE payments ADD CONSTRAINT ck_payments_checkout_url_https CHECK (
    checkout_url IS NULL
    OR checkout_url ~ '^https://'
    OR checkout_url ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?/'
);

-- Concurrent timeout discovery must enqueue only one recovery item per payment.
CREATE UNIQUE INDEX uq_payment_timeout_reconcile ON outbox_events(aggregate_id)
WHERE aggregate_type='PAYMENT' AND event_type='JOB-PAYMENT-RECONCILE'
  AND (payload->>'reason')='PAYMENT_TIMEOUT';

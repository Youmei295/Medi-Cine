-- The refund public ID is also the stable VNPAY request ID. A recorded submission
-- start survives a process crash and must be reconciled before any new submission.
ALTER TABLE refunds
  ADD COLUMN provider_submission_started_at TIMESTAMPTZ,
  ADD COLUMN provider_payment_txn_no VARCHAR(15),
  ADD COLUMN provider_check_at TIMESTAMPTZ,
  ADD COLUMN provider_response TEXT,
  ADD COLUMN provider_reconciliation_response TEXT,
  ADD COLUMN provider_error TEXT,
  ADD CONSTRAINT ck_refunds_provider_submission
    CHECK ((provider_submission_started_at IS NULL AND provider_payment_txn_no IS NULL
            AND provider_check_at IS NULL)
        OR (provider_submission_started_at IS NOT NULL AND provider_payment_txn_no IS NOT NULL));

CREATE INDEX ix_refunds_approved_for_processing
  ON refunds (provider_check_at, id)
  WHERE status = 'PENDING' AND approved_by IS NOT NULL;

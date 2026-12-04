-- UC20: Enforce at most one active owner per push endpoint and add durable push dispatch ledger

CREATE UNIQUE INDEX uq_push_subscriptions_active_endpoint
  ON push_subscriptions (endpoint)
  WHERE active = TRUE;

CREATE TABLE push_dispatches (
  id               BIGINT GENERATED ALWAYS AS IDENTITY,
  notification_id  BIGINT       NOT NULL,
  subscription_id  BIGINT       NOT NULL,
  status           VARCHAR(20)  NOT NULL DEFAULT 'QUEUED',
  attempts         INTEGER      NOT NULL DEFAULT 0,
  max_attempts     INTEGER      NOT NULL DEFAULT 5,
  next_attempt_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  submitted_at     TIMESTAMPTZ,
  last_http_status INTEGER,
  last_error       VARCHAR(300),
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT pk_push_dispatches PRIMARY KEY (id),
  CONSTRAINT fk_push_dispatches_notification_id
    FOREIGN KEY (notification_id) REFERENCES notifications (id) ON DELETE RESTRICT,
  CONSTRAINT fk_push_dispatches_subscription_id
    FOREIGN KEY (subscription_id) REFERENCES push_subscriptions (id) ON DELETE RESTRICT,
  CONSTRAINT ck_push_dispatches_status CHECK (
    status IN ('QUEUED', 'SUBMITTED', 'RETRYING', 'FAILED', 'STALE_DEACTIVATED', 'SKIPPED')
  ),
  CONSTRAINT ck_push_dispatches_attempts CHECK (attempts >= 0),
  CONSTRAINT ck_push_dispatches_max_attempts CHECK (max_attempts >= 1),
  CONSTRAINT uq_push_dispatches_notif_sub UNIQUE (notification_id, subscription_id)
);

CREATE INDEX ix_push_dispatches_pending
  ON push_dispatches (status, next_attempt_at)
  WHERE status IN ('QUEUED', 'RETRYING');

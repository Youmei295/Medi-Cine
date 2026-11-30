-- API alignment (docs/api/openapi.yaml là nguồn chuẩn từ migration 010)
-- Nhóm: tài khoản, phiên đăng nhập (ADR-01), idempotency (ADR-06), cấu hình (ADR-11), outbox

-- users: API Id là chuỗi opaque, không lộ thứ tự -> public_id UUID
ALTER TABLE users
  ADD COLUMN public_id UUID NOT NULL DEFAULT gen_random_uuid();

ALTER TABLE users
  ADD CONSTRAINT uq_users_public_id UNIQUE (public_id);

-- ADR-01: opaque bearer token, chỉ lưu digest phía server, không có refresh/rotation
ALTER TABLE refresh_tokens DROP CONSTRAINT fk_refresh_tokens_replaced_by;
ALTER TABLE refresh_tokens DROP COLUMN replaced_by;

ALTER TABLE refresh_tokens RENAME TO sessions;
ALTER SEQUENCE refresh_tokens_id_seq RENAME TO sessions_id_seq;
ALTER TABLE sessions RENAME CONSTRAINT pk_refresh_tokens TO pk_sessions;
ALTER TABLE sessions RENAME CONSTRAINT uq_refresh_tokens_token_hash TO uq_sessions_token_hash;
ALTER TABLE sessions RENAME CONSTRAINT fk_refresh_tokens_user_id TO fk_sessions_user_id;
ALTER INDEX ix_refresh_tokens_user_id RENAME TO ix_sessions_user_id;

ALTER TABLE sessions
  ADD CONSTRAINT ck_sessions_expires_after_created CHECK (expires_at > created_at);

-- ADR-06: Idempotency-Key, scope = actor + operationId (registerCustomer: email chuẩn hóa)
CREATE TABLE idempotency_keys (
  id               BIGINT GENERATED ALWAYS AS IDENTITY,
  scope            VARCHAR(320) NOT NULL,
  operation_id     VARCHAR(80)  NOT NULL,
  idempotency_key  VARCHAR(128) NOT NULL,
  request_hash     CHAR(64)     NOT NULL,
  status           VARCHAR(20)  NOT NULL DEFAULT 'IN_PROGRESS',
  response_status  INTEGER,
  response_body    JSONB,
  resource_type    VARCHAR(50),
  resource_id      BIGINT,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at       TIMESTAMPTZ  NOT NULL,
  CONSTRAINT pk_idempotency_keys PRIMARY KEY (id),
  CONSTRAINT uq_idempotency_keys_scope_operation_key
    UNIQUE (scope, operation_id, idempotency_key),
  CONSTRAINT ck_idempotency_keys_key_format
    CHECK (idempotency_key ~ '^[!-~]{16,128}$'),
  CONSTRAINT ck_idempotency_keys_request_hash
    CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ck_idempotency_keys_status
    CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  CONSTRAINT ck_idempotency_keys_completed
    CHECK (status <> 'COMPLETED' OR response_status IS NOT NULL),
  CONSTRAINT ck_idempotency_keys_expiry CHECK (expires_at > created_at)
);

-- ADR-11 / Q-06: cấu hình vận hành (getCapabilities, cleaning interval, admission window)
CREATE TABLE system_settings (
  key              VARCHAR(100) NOT NULL,
  value            JSONB        NOT NULL,
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_by       BIGINT,
  CONSTRAINT pk_system_settings PRIMARY KEY (key),
  CONSTRAINT fk_system_settings_updated_by
    FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE RESTRICT
);

INSERT INTO system_settings (key, value)
VALUES
  ('hold_ttl_seconds',          '600'),
  ('max_seats_per_hold',        '8'),
  ('cleaning_minutes',          '15'),
  ('admission_window_minutes',  '{"before": 30, "after": 15}'),
  ('ai_enabled',                'false'),
  ('push_enabled',              'false'),
  ('age_ratings',               '["P", "K", "T13", "T16", "T18"]')
ON CONFLICT (key) DO NOTHING;

-- Durable intents cho job nền: phát hành vé, nhả ghế khi hủy suất, thông báo, sự kiện WSS
CREATE TABLE outbox_events (
  id               BIGINT GENERATED ALWAYS AS IDENTITY,
  aggregate_type   VARCHAR(50)  NOT NULL,
  aggregate_id     BIGINT       NOT NULL,
  event_type       VARCHAR(80)  NOT NULL,
  payload          JSONB        NOT NULL DEFAULT '{}'::jsonb,
  status           VARCHAR(20)  NOT NULL DEFAULT 'PENDING',
  attempts         INTEGER      NOT NULL DEFAULT 0,
  available_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  last_error       TEXT,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  processed_at     TIMESTAMPTZ,
  CONSTRAINT pk_outbox_events PRIMARY KEY (id),
  CONSTRAINT ck_outbox_events_status
    CHECK (status IN ('PENDING', 'PROCESSING', 'DONE', 'FAILED')),
  CONSTRAINT ck_outbox_events_attempts CHECK (attempts >= 0)
);

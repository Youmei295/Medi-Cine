-- Security NFRs (2.1, 2.2, 2.5):
-- - Refresh token rotation & family revocation (sessions.family_id + refresh_tokens)
-- - Provider webhook eventId deduplication and keyId rotation metadata on payment_events
-- - Configurable anti-hold-hogging limits in system_settings

ALTER TABLE sessions
  ADD COLUMN family_id UUID;

CREATE INDEX ix_sessions_family_id
  ON sessions (family_id)
  WHERE family_id IS NOT NULL;

CREATE TABLE refresh_tokens (
  id              BIGINT GENERATED ALWAYS AS IDENTITY,
  family_id       UUID        NOT NULL,
  user_id         BIGINT      NOT NULL,
  token_hash      CHAR(64)    NOT NULL,
  replaced_by_id  BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  CONSTRAINT pk_refresh_tokens PRIMARY KEY (id),
  CONSTRAINT uq_refresh_tokens_token_hash UNIQUE (token_hash),
  CONSTRAINT fk_refresh_tokens_user_id
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_refresh_tokens_replaced_by_id
    FOREIGN KEY (replaced_by_id) REFERENCES refresh_tokens (id) ON DELETE RESTRICT,
  CONSTRAINT ck_refresh_tokens_token_hash_hex
    CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ck_refresh_tokens_expires_after_created
    CHECK (expires_at > created_at)
);

CREATE INDEX ix_refresh_tokens_family_id ON refresh_tokens (family_id);
CREATE INDEX ix_refresh_tokens_user_id ON refresh_tokens (user_id);

ALTER TABLE payment_events
  ADD COLUMN provider_event_id VARCHAR(128),
  ADD COLUMN key_id            VARCHAR(64);

CREATE UNIQUE INDEX uq_payment_events_payment_provider_event_id
  ON payment_events (payment_id, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

INSERT INTO system_settings (key, value)
VALUES
  ('max_active_holds_per_showtime_per_customer', '1'),
  ('max_active_holds_per_customer',              '2')
ON CONFLICT (key) DO NOTHING;

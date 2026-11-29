ALTER TABLE users ADD COLUMN public_id VARCHAR(64) NOT NULL UNIQUE
    DEFAULT gen_random_uuid()::text
    CHECK (public_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$');

CREATE TABLE http_sessions (
    token_digest BYTEA PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX http_sessions_user_id ON http_sessions(user_id);

CREATE TABLE user_permissions (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL CHECK (permission IN ('SHOWTIME_CANCEL', 'REFUND_APPROVE')),
    PRIMARY KEY (user_id, permission)
);

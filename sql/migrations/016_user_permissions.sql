CREATE TABLE user_permissions (
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL CHECK (permission IN ('SHOWTIME_CANCEL', 'REFUND_APPROVE')),
    PRIMARY KEY (user_id, permission)
);

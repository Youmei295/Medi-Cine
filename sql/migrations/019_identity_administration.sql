-- UC06-09: private retry fingerprints, stable list ordering and cancellation warnings.
CREATE TABLE idempotency_secret (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    secret BYTEA NOT NULL DEFAULT decode(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hex')
);
INSERT INTO idempotency_secret DEFAULT VALUES;
ALTER TABLE movies ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE rooms ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE TABLE cancellation_impacts (
    token_hash CHAR(64) PRIMARY KEY,
    actor_id BIGINT NOT NULL REFERENCES users(id),
    showtime_id BIGINT NOT NULL REFERENCES showtimes(id),
    version INTEGER NOT NULL,
    inventory_version BIGINT NOT NULL,
    counts JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX ix_cancellation_impacts_expiry ON cancellation_impacts(expires_at);
CREATE UNIQUE INDEX uq_cancel_notification ON notifications(user_id, related_id)
    WHERE type = 'SHOWTIME_CANCELLED' AND related_type = 'SHOWTIME';
CREATE UNIQUE INDEX uq_pending_full_refund ON refunds(payment_id)
    WHERE status IN ('AWAITING_APPROVAL', 'PENDING');
-- Existing duplicate identities must be resolved explicitly before this migration.
CREATE UNIQUE INDEX uq_movies_identity ON movies
    (lower(regexp_replace(btrim(title), '\s+', ' ', 'g')), duration_min, age_rating);
CREATE UNIQUE INDEX uq_users_email_normalized ON users(lower(btrim(email)));

-- A surviving physical seat may be renamed in a later layout. Tickets and
-- admission must continue displaying the label from their showtime's layout.
CREATE FUNCTION showtime_seat_label(p_showtime BIGINT, p_seat BIGINT) RETURNS TEXT
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
        (SELECT item->>'label'
         FROM room_layout_versions lv CROSS JOIN LATERAL jsonb_array_elements(lv.seats_snapshot) item
         WHERE lv.room_id=sh.room_id AND lv.layout_version=sh.layout_version
           AND item->>'seatId'=s.public_id::text LIMIT 1),
        s.label)
    FROM showtimes sh CROSS JOIN seats s
    WHERE sh.id=p_showtime AND s.id=p_seat;
$$;

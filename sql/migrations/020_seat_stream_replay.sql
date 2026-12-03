-- Recover selections from allocations and bookings written by older workflow entrypoints.
INSERT INTO seat_hold_selections (hold_id, showtime_seat_id)
SELECT held_hold_id, id FROM showtime_seats WHERE held_hold_id IS NOT NULL
UNION
SELECT b.hold_id, bi.showtime_seat_id
FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id
ON CONFLICT DO NOTHING;

CREATE INDEX ix_seat_hold_selections_showtime_seat
    ON seat_hold_selections (showtime_seat_id);

CREATE INDEX ix_outbox_seat_stream_version
    ON outbox_events (aggregate_id, ((payload->>'version')::bigint))
    WHERE aggregate_type = 'SHOWTIME' AND event_type = 'EVT-SEAT';

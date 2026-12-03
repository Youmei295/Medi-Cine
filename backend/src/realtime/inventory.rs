use chrono::{DateTime, Utc};
use sqlx::PgConnection;

/// Called inside the allocation transaction, while the showtime row is locked.
pub(crate) async fn append_changes(
    db: &mut PgConnection,
    showtime: i64,
    now: DateTime<Utc>,
    changed: &[i64],
) -> Result<(), sqlx::Error> {
    if changed.is_empty() {
        return Ok(());
    }
    // A bounded number of changes per event keeps even a whole-room update under 64 KiB.
    sqlx::query(
        "WITH changed AS (
           SELECT s.public_id, ss.status, (row_number() OVER (ORDER BY ss.id) - 1) / 200 AS chunk
           FROM showtime_seats ss JOIN seats s ON s.id = ss.seat_id
           WHERE ss.showtime_id = $1 AND ss.id = ANY($3)
         ), batches AS (
           SELECT chunk, jsonb_agg(jsonb_build_object('seatId', public_id, 'state', status)
                                  ORDER BY public_id) AS changes
           FROM changed GROUP BY chunk
         ), inventory AS (
           UPDATE showtimes SET inventory_version = inventory_version + (SELECT count(*) FROM batches)
           WHERE id = $1
           RETURNING id, public_id, inventory_version, layout_version, stream_epoch
         )
         INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, available_at)
         SELECT 'SHOWTIME', id, 'EVT-SEAT',
           jsonb_build_object('type', 'seat_state_changed', 'showtimeId', public_id,
                              'version', inventory_version - (SELECT count(*) FROM batches) + chunk + 1,
                              'layoutVersion', layout_version, 'streamEpoch', stream_epoch,
                              'eventId', gen_random_uuid(), 'occurredAt', $2::timestamptz,
                              'changes', changes), $2
         FROM inventory CROSS JOIN batches",
    )
    .bind(showtime)
    .bind(now)
    .bind(changed)
    .execute(db)
    .await?;
    Ok(())
}

/// Records a structural change at the inventory version already advanced by scheduling.
pub(crate) async fn append_layout_change(
    db: &mut PgConnection,
    showtime: i64,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, available_at)
         SELECT 'SHOWTIME', id, 'EVT-SEAT', jsonb_build_object(
             'type', 'layout_changed', 'version', inventory_version, 'layoutVersion', layout_version,
             'streamEpoch', stream_epoch, 'showtimeId', public_id, 'eventId', gen_random_uuid(),
             'occurredAt', $2::timestamptz
         ), $2 FROM showtimes WHERE id = $1",
    )
    .bind(showtime)
    .bind(now)
    .execute(db)
    .await?;
    Ok(())
}

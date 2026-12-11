-- December 2026 web demo. Keep the published showtime IDs and Vietnam screening times.
-- Rooms 1 and 2 and their version 1 layouts come from 001; movie IDs come from 004.
DO $$
DECLARE
  slot record;
  show_id bigint;
  seat_count integer;
BEGIN
  FOR slot IN
    SELECT * FROM (VALUES
      ('add1d269-7aa6-47b6-8e3d-092f22872738', 'd9747e4a-e74e-54a8-892d-cf92806fad80', 1, '2026-12-11 13:30+07', 108, 'WEEKDAY'),
      ('532d19df-f67d-4315-8bd7-27910370237c', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-11 13:30+07', 135, 'WEEKDAY'),
      ('b468dd94-eab7-459e-a183-2dfb2b1db895', '67b22f1c-c174-58f8-8d77-78bc20fa5cf2', 1, '2026-12-11 17:00+07', 113, 'WEEKDAY'),
      ('cfd7d642-4ccd-49e8-9bfc-fbe25b880c62', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-11 17:00+07', 158, 'WEEKDAY'),
      ('fa8221ea-6e1e-4072-9133-b57ce38b1b6e', '6dd07f30-c5c8-5286-8b42-7a454b314fbf', 1, '2026-12-11 20:30+07', 90, 'WEEKDAY'),
      ('644aa792-ca24-4245-ae66-148236c665f7', '39414d1f-608a-5e00-a5b1-8e98513cde75', 1, '2026-12-12 09:30+07', 116, 'EARLY'),
      ('cb7c58af-b3e6-4b82-9869-5287de656d0d', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-12 09:30+07', 135, 'EARLY'),
      ('f08231da-4af1-4c07-8676-574e026545e3', 'ce5286db-dadc-579e-b1b3-47035af1b095', 1, '2026-12-12 13:30+07', 127, 'WEEKEND'),
      ('8526e729-a63b-400c-a259-6a606734248a', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-12 13:30+07', 158, 'WEEKEND'),
      ('5b609fae-3c13-44f0-b410-77b6774e358c', 'e1243b8d-2af7-5101-9e58-85615084ab24', 1, '2026-12-12 17:00+07', 105, 'WEEKEND'),
      ('cbffd388-326e-419a-ae0c-73f3fe46bc69', 'd9747e4a-e74e-54a8-892d-cf92806fad80', 1, '2026-12-12 20:30+07', 108, 'WEEKEND'),
      ('c2ad020f-aa2e-4eca-a075-12a70e83f8f0', '67b22f1c-c174-58f8-8d77-78bc20fa5cf2', 1, '2026-12-13 09:30+07', 113, 'EARLY'),
      ('29e502ae-0fc3-4263-809a-8e798c16631d', '6dd07f30-c5c8-5286-8b42-7a454b314fbf', 1, '2026-12-13 13:30+07', 90, 'WEEKEND'),
      ('56844234-863a-4de5-80fa-680266d9f681', '39414d1f-608a-5e00-a5b1-8e98513cde75', 1, '2026-12-13 17:00+07', 116, 'WEEKEND'),
      ('0fb57ca7-bd44-4bbf-bfa5-d574957c99f6', 'ce5286db-dadc-579e-b1b3-47035af1b095', 1, '2026-12-13 20:30+07', 127, 'WEEKEND'),
      ('653ea4b8-8900-4d9c-acc6-3dece4726ad9', 'e1243b8d-2af7-5101-9e58-85615084ab24', 1, '2026-12-14 09:30+07', 105, 'EARLY'),
      ('cbbc6c77-5588-46ed-930a-17af7e8dedf4', '71d3b380-7370-53e3-9d3a-2d66c01e5904', 1, '2026-12-16 09:30+07', 113, 'EARLY'),
      ('b4d33f58-2ccb-4b76-9601-42b872f743cf', 'eed1a567-9bc3-5773-854f-4cf5fa9f383a', 2, '2026-12-18 09:30+07', 150, 'EARLY'),
      ('2456abd1-87c0-4c89-ae57-4ed95db3574e', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 2, '2026-12-18 13:30+07', 150, 'WEEKDAY')
    ) AS schedule(showtime_uuid, movie_uuid, room_id, starts_at, duration_min, category)
  LOOP
    INSERT INTO showtimes (
      public_id, movie_id, room_id, start_time, end_time, occupied_until,
      cleaning_minutes, layout_version, capacity_snapshot, pricing_category, status
    ) VALUES (
      slot.showtime_uuid::uuid, (SELECT id FROM movies WHERE public_id = slot.movie_uuid::uuid),
      slot.room_id, slot.starts_at::timestamptz,
      slot.starts_at::timestamptz + make_interval(mins => slot.duration_min),
      slot.starts_at::timestamptz + make_interval(mins => slot.duration_min + 15),
      15, 1, 20, slot.category, 'ACTIVE'
    )
    ON CONFLICT (public_id) DO NOTHING
    RETURNING id INTO show_id;

    -- Initialize new shows only. Existing bookings, holds and cancellations survive a rerun.
    IF FOUND THEN
      INSERT INTO showtime_seats (showtime_id, seat_id)
      SELECT show_id, s.id
      FROM room_layout_versions layout
      CROSS JOIN LATERAL jsonb_array_elements(layout.seats_snapshot) AS entry(seat)
      JOIN seats s ON s.public_id = (entry.seat->>'seatId')::uuid
      WHERE layout.room_id = slot.room_id AND layout.layout_version = 1
        AND s.room_id = layout.room_id AND entry.seat->>'operationalStatus' = 'ACTIVE';

      GET DIAGNOSTICS seat_count = ROW_COUNT;
      IF seat_count <> 20 THEN
        RAISE EXCEPTION 'Expected 20 seats for demo showtime %, found %', slot.showtime_uuid, seat_count;
      END IF;
    END IF;
  END LOOP;
END;
$$;

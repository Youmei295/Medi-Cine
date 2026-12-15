-- December 2026 web demo (Dec 11-24). Keep the published showtime IDs and Vietnam screening times.
-- Rooms 1 and 2 and their version 1 layouts come from 001; movie IDs come from 004.
DO $$
DECLARE
  slot record;
  show_id bigint;
  resolved_movie_id bigint;
  seat_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(600709);
  FOR slot IN
    WITH catalogue(movie_uuid, title) AS (VALUES
      ('d9747e4a-e74e-54a8-892d-cf92806fad80', 'Bò Sữa Bay'),
      ('74011e51-d598-5c82-8fdf-690551603fa1', 'Godzilla Trừ Không'),
      ('67b22f1c-c174-58f8-8d77-78bc20fa5cf2', 'Ngày Con Còn Mẹ'),
      ('6dd07f30-c5c8-5286-8b42-7a454b314fbf', 'Ma Mút Con Vượt Kỷ Băng Hà'),
      ('39414d1f-608a-5e00-a5b1-8e98513cde75', 'Ebenezer Phép Màu Đêm Giáng Sinh'),
      ('6307356b-24c5-5ee4-b261-b66e4d3779d0', 'Đấu Trường Sinh Tử: Bình Minh Ngày Chiêu Quân'),
      ('ce5286db-dadc-579e-b1b3-47035af1b095', 'Trại Giam Hạnh Phúc'),
      ('e1243b8d-2af7-5101-9e58-85615084ab24', 'Thòng Lọng Ma: Quỷ Cái Đòi Mạng'),
      ('71d3b380-7370-53e3-9d3a-2d66c01e5904', 'Mẹ Mìn: Giao Kèo Với Quỷ'),
      ('eed1a567-9bc3-5773-854f-4cf5fa9f383a', 'Dune: Hành Tinh Cát – Phần Ba'),
      ('31c8deca-29ad-5c51-906b-bffb1bc1e481', 'Avengers: Ngày Tận Thế')
    )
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
      ('2456abd1-87c0-4c89-ae57-4ed95db3574e', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 2, '2026-12-18 13:30+07', 150, 'WEEKDAY'),
      -- Dec 19-24 keep the demo bookable through presentation and submission (Dec 23) plus one spare day.
      -- Room 1 stays free after 17:00 for the two rolling shows of 001 (run date + 2 days).
      ('d58b424d-59d3-49ff-a04a-879e79480c24', 'd9747e4a-e74e-54a8-892d-cf92806fad80', 1, '2026-12-19 09:30+07', 108, 'EARLY'),
      ('cfa54bed-0950-4d60-8b95-e844c07c228b', '67b22f1c-c174-58f8-8d77-78bc20fa5cf2', 1, '2026-12-19 13:30+07', 113, 'WEEKEND'),
      ('5173fc2f-abe1-4b43-96ba-2178d8ec4477', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-19 13:30+07', 135, 'WEEKEND'),
      ('26c3bd73-e64b-4ce1-b366-8f0c0b279304', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-19 17:00+07', 158, 'WEEKEND'),
      ('e62da70d-c237-4cbb-9936-4cb6b25f1f9d', 'eed1a567-9bc3-5773-854f-4cf5fa9f383a', 2, '2026-12-19 20:30+07', 150, 'WEEKEND'),
      ('95a4f61f-76c9-454a-a772-7539b2f7d8b5', '39414d1f-608a-5e00-a5b1-8e98513cde75', 1, '2026-12-20 09:30+07', 116, 'EARLY'),
      ('66a9dac8-fc49-45f3-a8ed-1be5b159c385', 'e1243b8d-2af7-5101-9e58-85615084ab24', 1, '2026-12-20 13:30+07', 105, 'WEEKEND'),
      ('877348c2-9040-4325-9a1b-7d3743a6de5b', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 2, '2026-12-20 13:30+07', 150, 'WEEKEND'),
      ('48b65ae2-245f-4211-9fe1-898e03c92fc6', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-20 17:00+07', 135, 'WEEKEND'),
      ('6a56183b-234d-4e2e-94fb-d47b938376c0', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-20 20:30+07', 158, 'WEEKEND'),
      ('3fd162c9-b694-432c-9373-515e93f3438c', '6dd07f30-c5c8-5286-8b42-7a454b314fbf', 1, '2026-12-21 09:30+07', 90, 'EARLY'),
      ('f6fd18bd-20de-4cac-b009-a5b2509f4f67', 'ce5286db-dadc-579e-b1b3-47035af1b095', 1, '2026-12-21 13:30+07', 127, 'WEEKDAY'),
      ('c10678aa-43fc-4ba2-a54b-7794b440a479', 'eed1a567-9bc3-5773-854f-4cf5fa9f383a', 2, '2026-12-21 13:30+07', 150, 'WEEKDAY'),
      ('5bf95cae-be28-454b-8e5a-783e59a3aa82', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 2, '2026-12-21 17:00+07', 150, 'WEEKDAY'),
      ('484d96d7-011e-45cc-8a07-da636d6c558c', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-21 20:30+07', 135, 'WEEKDAY'),
      ('cf745203-9cfc-4c9d-8e5f-96efa23281f9', '71d3b380-7370-53e3-9d3a-2d66c01e5904', 1, '2026-12-22 09:30+07', 113, 'EARLY'),
      ('24ac65f1-28bc-40a8-bb45-54ed8d0f88a8', 'd9747e4a-e74e-54a8-892d-cf92806fad80', 1, '2026-12-22 13:30+07', 108, 'WEEKDAY'),
      ('d682a2ab-019a-45f0-89fe-eceaf35aa16f', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-22 13:30+07', 158, 'WEEKDAY'),
      ('871f2fcc-c660-40e7-8066-28deac33fa7e', 'eed1a567-9bc3-5773-854f-4cf5fa9f383a', 2, '2026-12-22 17:00+07', 150, 'WEEKDAY'),
      ('9cd7cc9b-8070-44ae-a24e-4cbbd0fa719f', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 2, '2026-12-22 20:30+07', 150, 'WEEKDAY'),
      ('239fe1be-5155-416a-99b2-b0be2b37c98c', '67b22f1c-c174-58f8-8d77-78bc20fa5cf2', 1, '2026-12-23 09:30+07', 113, 'EARLY'),
      ('44b058f2-2328-43a7-83ba-ebbd91887e5b', '39414d1f-608a-5e00-a5b1-8e98513cde75', 1, '2026-12-23 13:30+07', 116, 'WEEKDAY'),
      ('61d11c8a-5dd0-410c-aa85-bff29007044e', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-23 13:30+07', 135, 'WEEKDAY'),
      ('99240c6d-9b82-436c-bb76-f80ca45cd720', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-23 17:00+07', 158, 'WEEKDAY'),
      ('68435e69-8431-4164-84dd-9be541d7d14f', 'eed1a567-9bc3-5773-854f-4cf5fa9f383a', 2, '2026-12-23 20:30+07', 150, 'WEEKDAY'),
      ('8a44b604-cdcd-42ea-a642-ca809a8e9b57', 'e1243b8d-2af7-5101-9e58-85615084ab24', 1, '2026-12-24 09:30+07', 105, 'EARLY'),
      ('8f265b09-2b99-47ef-b528-f28676a51e5c', '6dd07f30-c5c8-5286-8b42-7a454b314fbf', 1, '2026-12-24 13:30+07', 90, 'WEEKDAY'),
      ('9b68f443-6ab4-411b-9a26-b252bf59009e', '31c8deca-29ad-5c51-906b-bffb1bc1e481', 2, '2026-12-24 13:30+07', 150, 'WEEKDAY'),
      ('38b23b58-7665-47f3-b1f0-cc9848165657', '74011e51-d598-5c82-8fdf-690551603fa1', 2, '2026-12-24 17:00+07', 135, 'WEEKDAY'),
      ('3b7986e8-5953-41db-8d73-3d4f352501b0', '6307356b-24c5-5ee4-b261-b66e4d3779d0', 2, '2026-12-24 20:30+07', 158, 'WEEKDAY')
    ) AS schedule(showtime_uuid, movie_uuid, room_id, starts_at, duration_min, category)
    JOIN catalogue USING (movie_uuid)
  LOOP
    -- 004 preserves pre-existing movies with an equivalent title and another UUID.
    SELECT id INTO resolved_movie_id FROM movies WHERE public_id = slot.movie_uuid::uuid;
    IF NOT FOUND THEN
      SELECT min(id) INTO resolved_movie_id
      FROM movies
      WHERE lower(regexp_replace(btrim(title), '\s+', ' ', 'g')) = lower(slot.title)
      HAVING count(*) = 1;
      IF resolved_movie_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM movies m JOIN rooms r ON r.id = slot.room_id
        WHERE m.id = resolved_movie_id AND m.status <> 'INACTIVE'
          AND m.duration_min = slot.duration_min AND r.format = ANY(m.supported_formats)
      ) THEN
        RAISE WARNING 'Skipping demo showtime %: no unique compatible movie for %', slot.showtime_uuid, slot.title;
        CONTINUE;
      END IF;
    END IF;

    BEGIN
      INSERT INTO showtimes (
        public_id, movie_id, room_id, start_time, end_time, occupied_until,
        cleaning_minutes, layout_version, capacity_snapshot, pricing_category, status
      ) VALUES (
        slot.showtime_uuid::uuid, resolved_movie_id,
        slot.room_id, slot.starts_at::timestamptz,
        slot.starts_at::timestamptz + make_interval(mins => slot.duration_min),
        slot.starts_at::timestamptz + make_interval(mins => slot.duration_min + 15),
        15, 1, 20, slot.category, 'ACTIVE'
      )
      ON CONFLICT (public_id) DO NOTHING
      RETURNING id INTO show_id;
    EXCEPTION WHEN exclusion_violation THEN
      -- A local database may already hold a show in that room and time (created by an admin).
      RAISE NOTICE 'Skipped demo showtime %: room % is already booked at %', slot.showtime_uuid, slot.room_id, slot.starts_at;
      CONTINUE;
    END;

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

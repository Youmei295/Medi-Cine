-- Isolated SQLx fixture. UUID storage and production constraints stay intact.
INSERT INTO movies (public_id,title,duration_min,age_rating,status,supported_formats) VALUES
('04000000-0000-0000-0000-000000000001','BE04 Example Film',120,'T13','NOW_SHOWING',ARRAY['2D','3D']),
('04000000-0000-0000-0000-000000000002','BE04 Coming Soon',120,'P','COMING_SOON',ARRAY['2D']),
('04000000-0000-0000-0000-000000000003','BE04 Hidden',120,'P','INACTIVE',ARRAY['2D']);
INSERT INTO genres (name) VALUES ('Drama');
INSERT INTO movie_genres SELECT m.id,g.id FROM movies m CROSS JOIN genres g;
INSERT INTO rooms (public_id,name,format,row_count,column_count,status) VALUES
('04000000-0000-0000-0000-000000000010','BE04 Room','2D',1,1,'ACTIVE'),
('04000000-0000-0000-0000-000000000011','BE04 3D Room','3D',1,1,'ACTIVE');
INSERT INTO seats (room_id,seat_type_id,col_index,row_index,label)
SELECT r.id,t.id,1,1,'A1' FROM rooms r CROSS JOIN seat_types t WHERE t.name='REGULAR';
INSERT INTO price_rules (seat_type_id,category,price)
SELECT id,'WEEKDAY',100000 FROM seat_types WHERE name='REGULAR';
-- T0 = 2026-11-20T10:00Z. The last active slot is on Nov 21 in Vietnam.
INSERT INTO showtimes (public_id,movie_id,room_id,start_time,end_time,status,pricing_category,occupied_until,layout_version,capacity_snapshot,cancellation_status)
SELECT v.pid::uuid,m.id,r.id,v.starts::timestamptz,v.starts::timestamptz+interval '120 minutes',v.status,'WEEKDAY',v.starts::timestamptz+interval '135 minutes',1,1,v.cancellation
FROM (VALUES
('04000000-0000-0000-0000-000000000021','2026-11-20T12:00Z','ACTIVE','NONE','2D'),
('04000000-0000-0000-0000-000000000022','2026-11-20T18:00Z','ACTIVE','NONE','3D'),
('04000000-0000-0000-0000-000000000023','2026-11-20T06:00Z','ACTIVE','NONE','2D'),
('04000000-0000-0000-0000-000000000024','2026-11-20T15:00Z','CANCELLED','COMPLETED','2D')
) v(pid,starts,status,cancellation,format)
CROSS JOIN movies m CROSS JOIN rooms r
WHERE r.format=v.format AND m.public_id='04000000-0000-0000-0000-000000000001';
INSERT INTO showtime_seats (showtime_id,seat_id,status)
SELECT st.id,s.id,'AVAILABLE' FROM showtimes st JOIN seats s ON s.room_id=st.room_id;

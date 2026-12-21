-- Test-only aliases preserve the shared contract fixture IDs on UUID-backed tables.
ALTER TABLE users ALTER COLUMN public_id TYPE TEXT USING public_id::text;
ALTER TABLE movies ALTER COLUMN public_id TYPE TEXT USING public_id::text;
ALTER TABLE rooms ALTER COLUMN public_id TYPE TEXT USING public_id::text;
ALTER TABLE showtimes ALTER COLUMN public_id TYPE TEXT USING public_id::text;
INSERT INTO movies (public_id,title,duration_min,age_rating,status)
VALUES ('mov_demo_01','Example Film',120,'T13','NOW_SHOWING');
INSERT INTO rooms (public_id,name,format,row_count,column_count,status) VALUES ('rom_demo_01','Room A','2D',1,2,'ACTIVE');
INSERT INTO showtimes (public_id,movie_id,room_id,start_time,end_time,status,pricing_category,occupied_until,layout_version,capacity_snapshot)
SELECT 'shw_demo_01',m.id,r.id,'2026-11-21T12:00:00Z','2026-11-21T14:00:00Z','ACTIVE','WEEKEND','2026-11-21T14:15:00Z',1,2
FROM movies m CROSS JOIN rooms r WHERE m.public_id='mov_demo_01' AND r.public_id='rom_demo_01';

-- Test-only public identifiers for the numeric catalogue schema.
ALTER TABLE movies ADD COLUMN public_id TEXT UNIQUE;
ALTER TABLE rooms ADD COLUMN public_id TEXT UNIQUE;
ALTER TABLE showtimes ADD COLUMN public_id TEXT UNIQUE;
INSERT INTO movies (public_id,title,duration_min,age_rating,status)
VALUES ('mov_demo_01','Example Film',120,'T13','NOW_SHOWING');
INSERT INTO rooms (public_id,name,format) VALUES ('rom_demo_01','Room A','2D');
INSERT INTO showtimes (public_id,movie_id,room_id,start_time,end_time,status)
SELECT 'shw_demo_01',m.id,r.id,'2026-11-21T12:00:00Z','2026-11-21T14:00:00Z','ACTIVE'
FROM movies m CROSS JOIN rooms r WHERE m.public_id='mov_demo_01' AND r.public_id='rom_demo_01';

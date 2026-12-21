-- Isolated discovery fixture. Override uc01.now before loading for a real-clock binary.
INSERT INTO movies(public_id,title,duration_min,age_rating,supported_formats,status,created_at) VALUES
('01000000-0000-0000-0000-000000000001','UC01 Example Film',120,'T13',ARRAY['2D','3D'],'NOW_SHOWING','2026-01-01Z'),
('01000000-0000-0000-0000-000000000002','UC01 Coming Soon',100,'P',ARRAY['2D'],'COMING_SOON','2026-01-01Z'),
('01000000-0000-0000-0000-000000000003','UC01 Hidden Film',90,'P',ARRAY['2D'],'INACTIVE','2026-01-01Z'),
('01000000-0000-0000-0000-000000000004','100%_ Example',110,'T16',ARRAY['2D'],'NOW_SHOWING','2026-01-01Z');
INSERT INTO genres(name) VALUES('Drama'),('Comedy'),('Action');
INSERT INTO movie_genres(movie_id,genre_id)
SELECT m.id,g.id FROM movies m CROSS JOIN genres g WHERE
 (m.title='UC01 Example Film' AND g.name='Drama') OR
 (m.title='UC01 Coming Soon' AND g.name='Comedy') OR
 (m.title='100%_ Example' AND g.name IN ('Drama','Action'));
INSERT INTO users(email,password_hash,full_name,role) VALUES
('review1@uc01.invalid','TEST_ONLY_NO_LOGIN','Reviewer 1','CUSTOMER'),
('review2@uc01.invalid','TEST_ONLY_NO_LOGIN','Reviewer 2','CUSTOMER');
INSERT INTO reviews(user_id,movie_id,rating)
SELECT u.id,m.id,CASE WHEN u.email='review1@uc01.invalid' THEN 4 ELSE 5 END
FROM users u CROSS JOIN movies m WHERE m.title='UC01 Example Film';
INSERT INTO rooms(public_id,name,format,row_count,column_count,status) VALUES
('01000000-0000-0000-0000-000000000010','UC01 2D','2D',1,1,'ACTIVE'),
('01000000-0000-0000-0000-000000000011','UC01 3D','3D',1,1,'ACTIVE');
INSERT INTO seats(room_id,seat_type_id,row_index,col_index,label)
SELECT r.id,t.id,1,1,'A1' FROM rooms r CROSS JOIN seat_types t WHERE t.name='REGULAR';
INSERT INTO showtimes(public_id,movie_id,room_id,start_time,end_time,occupied_until,cleaning_minutes,
    layout_version,capacity_snapshot,pricing_category,status,cancellation_status)
SELECT v.pid::uuid,m.id,r.id,t.starts,t.starts+interval '120 minutes',t.starts+interval '135 minutes',
    15,1,1,'WEEKDAY',v.status,v.cancellation
FROM (VALUES
 ('01000000-0000-0000-0000-000000000021','2D',2,1019,'ACTIVE','NONE'),
 ('01000000-0000-0000-0000-000000000022','3D',2,1020,'ACTIVE','NONE'),
 ('01000000-0000-0000-0000-000000000023','2D',-1,360,'ACTIVE','NONE'),
 ('01000000-0000-0000-0000-000000000024','2D',2,720,'CANCELLED','COMPLETED'),
 ('01000000-0000-0000-0000-000000000025','2D',2,360,'DRAFT','NONE'),
 ('01000000-0000-0000-0000-000000000026','2D',-2,360,'COMPLETED','NONE')
) v(pid,format,days,minutes,status,cancellation)
CROSS JOIN movies m CROSS JOIN rooms r
CROSS JOIN LATERAL(SELECT date_trunc('day',COALESCE(NULLIF(current_setting('uc01.now',true),''),'2026-11-20T10:00:00Z')::timestamptz AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'+make_interval(days=>v.days,mins=>v.minutes) AS starts) t
WHERE m.title='UC01 Example Film' AND r.format=v.format;
INSERT INTO showtime_seats(showtime_id,seat_id)
SELECT sh.id,s.id FROM showtimes sh JOIN seats s ON s.room_id=sh.room_id;

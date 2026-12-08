-- DEV / TEST ONLY. Stable IDs, published catalogue, usable role accounts and layout history.
-- All four demo accounts use UC0609ExampleOnly123!; never load these credentials in production.
-- Every insert preserves an existing row; rerunning does not reopen cancellations or move schedules.
INSERT INTO system_settings(key,value) VALUES
    ('room_formats','["2D","3D","IMAX"]') ON CONFLICT DO NOTHING;

INSERT INTO users(public_id,email,password_hash,full_name,role)
SELECT md5('uc0609/user/'||v.name)::uuid, v.name||'@uc0609.example.invalid',
    '$argon2id$v=19$m=19456,t=2,p=1$PGKcmAo/DauZ4oBWhCiphw$yhUxWzX/k4/xU3NK1/eiYUKudghJYV3qkxEyQWmYOKI',v.name,v.role
FROM (VALUES ('customer','CUSTOMER'),('staff','STAFF'),('admin','ADMIN'),('admin-limited','ADMIN')) v(name,role)
ON CONFLICT DO NOTHING;
INSERT INTO user_permissions(user_id,permission)
SELECT id,'SHOWTIME_CANCEL' FROM users WHERE public_id=md5('uc0609/user/admin')::uuid ON CONFLICT DO NOTHING;

INSERT INTO movies(public_id,title,duration_min,age_rating,supported_formats,status)
VALUES (md5('uc0609/movie/published')::uuid,'UC0609 Published Film',120,'T13',ARRAY['2D'],'NOW_SHOWING'),
       (md5('uc0609/movie/inactive')::uuid,'UC0609 Historical Film',90,'P',ARRAY['2D'],'INACTIVE')
ON CONFLICT DO NOTHING;
INSERT INTO genres(name) VALUES('UC0609 Drama') ON CONFLICT DO NOTHING;
INSERT INTO movie_genres(movie_id,genre_id)
SELECT m.id,g.id FROM movies m CROSS JOIN genres g
WHERE m.public_id IN (md5('uc0609/movie/published')::uuid,md5('uc0609/movie/inactive')::uuid) AND g.name='UC0609 Drama'
ON CONFLICT DO NOTHING;

INSERT INTO rooms(public_id,name,format,row_count,column_count)
VALUES(md5('uc0609/room/aisle')::uuid,'UC0609 Aisle Room','2D',2,3) ON CONFLICT DO NOTHING;
INSERT INTO seats(public_id,room_id,seat_type_id,row_index,col_index,label,is_active)
SELECT md5('uc0609/seat/'||v.label)::uuid,r.id,t.id,v.row,v.col,v.label,v.active
FROM rooms r CROSS JOIN seat_types t CROSS JOIN
    (VALUES(1,1,'Blue',true),(1,3,'Moon',true),(2,1,'Leaf',false),(2,3,'Sun',true)) v(row,col,label,active)
WHERE r.public_id=md5('uc0609/room/aisle')::uuid AND r.layout_version=1 AND t.name='REGULAR'
ON CONFLICT DO NOTHING;
INSERT INTO room_layout_versions(room_id,layout_version,row_count,column_count,seats_snapshot)
SELECT r.id,1,2,3,jsonb_agg(jsonb_build_object('seatId',s.public_id,'row',s.row_index,'number',s.col_index,'label',s.label,'type',t.name,'operationalStatus',CASE WHEN s.is_active THEN 'ACTIVE' ELSE 'OUT_OF_SERVICE' END) ORDER BY s.row_index,s.col_index)
FROM rooms r JOIN seats s ON s.room_id=r.id JOIN seat_types t ON t.id=s.seat_type_id
WHERE r.public_id=md5('uc0609/room/aisle')::uuid AND r.layout_version=1 AND s.retired_at IS NULL
GROUP BY r.id ON CONFLICT DO NOTHING;
INSERT INTO price_rules(seat_type_id,category,price)
SELECT id,'WEEKDAY',100000 FROM seat_types WHERE name='REGULAR' ON CONFLICT DO NOTHING;

INSERT INTO showtimes(public_id,movie_id,room_id,start_time,end_time,occupied_until,cleaning_minutes,layout_version,capacity_snapshot,pricing_category,status)
SELECT md5('uc0609/show/'||v.alias)::uuid,m.id,r.id,base.starts,base.starts+make_interval(mins=>m.duration_min),base.starts+make_interval(mins=>m.duration_min+15),15,1,3,'WEEKDAY',v.status
FROM (VALUES('upcoming','published',2,'ACTIVE'),('past','inactive',-7,'COMPLETED')) v(alias,movie,days,status)
CROSS JOIN movies m CROSS JOIN rooms r
CROSS JOIN LATERAL(SELECT date_trunc('day',now())+make_interval(days=>v.days)+interval '12 hours' AS starts) base
WHERE m.public_id=md5('uc0609/movie/'||v.movie)::uuid AND r.public_id=md5('uc0609/room/aisle')::uuid
ON CONFLICT DO NOTHING;
INSERT INTO showtime_seats(showtime_id,seat_id)
SELECT sh.id,s.id FROM showtimes sh JOIN rooms r ON r.id=sh.room_id JOIN seats s ON s.room_id=r.id
WHERE sh.public_id IN (md5('uc0609/show/upcoming')::uuid,md5('uc0609/show/past')::uuid) AND s.is_active AND s.retired_at IS NULL
ON CONFLICT DO NOTHING;

-- Retained paid/used history on a completed showtime, independent of current movie visibility.
INSERT INTO seat_holds(public_id,user_id,showtime_id,status,created_at,expires_at)
SELECT md5('uc0609/hold/history')::uuid,u.id,sh.id,'CONSUMED',sh.start_time-interval '2 hours',sh.start_time-interval '1 hour'
FROM users u CROSS JOIN showtimes sh
WHERE u.public_id=md5('uc0609/user/customer')::uuid AND sh.public_id=md5('uc0609/show/past')::uuid ON CONFLICT DO NOTHING;
INSERT INTO quotes(public_id,hold_id,showtime_id,pricing_version,subtotal,total_amount,snapshot,created_at,expires_at)
SELECT md5('uc0609/quote/history')::uuid,h.id,h.showtime_id,1,100000,100000,'{"movieTitle":"UC0609 Historical Film","seatLabel":"Blue","total":100000}',h.created_at,h.expires_at
FROM seat_holds h WHERE h.public_id=md5('uc0609/hold/history')::uuid ON CONFLICT DO NOTHING;
INSERT INTO bookings(public_id,user_id,subtotal,total_amount,status,hold_id,quote_id,quote_snapshot,ticket_issuance_status,created_at,expires_at)
SELECT md5('uc0609/booking/history')::uuid,h.user_id,100000,100000,'SUCCESS',h.id,q.id,q.snapshot,'READY',h.created_at,h.expires_at
FROM seat_holds h JOIN quotes q ON q.hold_id=h.id WHERE h.public_id=md5('uc0609/hold/history')::uuid ON CONFLICT DO NOTHING;
INSERT INTO booking_items(booking_id,showtime_seat_id,price,unit_price)
SELECT b.id,ss.id,100000,100000 FROM bookings b JOIN seat_holds h ON h.id=b.hold_id
JOIN showtime_seats ss ON ss.showtime_id=h.showtime_id JOIN seats s ON s.id=ss.seat_id
WHERE b.public_id=md5('uc0609/booking/history')::uuid AND s.public_id=md5('uc0609/seat/Blue')::uuid
AND NOT EXISTS(SELECT 1 FROM booking_items WHERE booking_id=b.id) ON CONFLICT DO NOTHING;
UPDATE showtime_seats ss SET status='SOLD' FROM booking_items bi JOIN bookings b ON b.id=bi.booking_id
WHERE bi.showtime_seat_id=ss.id AND b.public_id=md5('uc0609/booking/history')::uuid AND ss.status='AVAILABLE';
INSERT INTO payments(public_id,booking_id,gateway,transaction_ref,amount,status,provider_outcome,verification_status,session_status,expires_at,paid_at)
SELECT md5('uc0609/payment/history')::uuid,b.id,'MOCK_GATEWAY','UC0609-HISTORY',100000,'SUCCESS','SUCCESS','VERIFIED','READY',b.expires_at,b.created_at
FROM bookings b WHERE b.public_id=md5('uc0609/booking/history')::uuid ON CONFLICT DO NOTHING;
INSERT INTO tickets(public_id,booking_item_id,qr_code,status,used_at)
SELECT md5('uc0609/ticket/history')::uuid,bi.id,'UC0609-TEST-ONLY-HISTORICAL-QR','USED',sh.start_time
FROM booking_items bi JOIN bookings b ON b.id=bi.booking_id JOIN seat_holds h ON h.id=b.hold_id JOIN showtimes sh ON sh.id=h.showtime_id
WHERE b.public_id=md5('uc0609/booking/history')::uuid ON CONFLICT DO NOTHING;

-- Isolated UC14 fixture; inconsistent rows deliberately exercise fail-closed checks.
INSERT INTO movies(public_id,title,duration_min,age_rating,supported_formats,status)
SELECT md5('uc14/movie/'||v.name)::uuid,'UC14 '||v.name,90,'P',ARRAY['2D'],v.status
FROM (VALUES('film','NOW_SHOWING'),('other','NOW_SHOWING'),('history','INACTIVE')) v(name,status);
INSERT INTO genres(name) VALUES('UC14 Drama');
INSERT INTO movie_genres SELECT m.id,g.id FROM movies m CROSS JOIN genres g;
INSERT INTO rooms(public_id,name,format,row_count,column_count,status)
VALUES(md5('uc14/room')::uuid,'UC14 Room','2D',1,2,'ACTIVE');
INSERT INTO seats(public_id,room_id,seat_type_id,row_index,col_index,label)
SELECT md5('uc14/seat/'||n)::uuid,r.id,t.id,1,n,'A'||n FROM rooms r CROSS JOIN seat_types t
CROSS JOIN generate_series(1,2) n WHERE t.name='REGULAR';
INSERT INTO room_layout_versions(room_id,layout_version,row_count,column_count,seats_snapshot)
SELECT r.id,1,1,2,jsonb_agg(jsonb_build_object('seatId',s.public_id,'label',s.label,'row',1,'number',s.col_index,'type','REGULAR','operationalStatus','ACTIVE') ORDER BY s.col_index)
FROM rooms r JOIN seats s ON s.room_id=r.id GROUP BY r.id;
INSERT INTO users(public_id,email,password_hash,full_name,role)
SELECT md5('uc14/user/'||name)::uuid,name||'@uc14.invalid','TEST_ONLY_NO_LOGIN','Author '||name,
CASE WHEN name='staff' THEN 'STAFF' WHEN name='admin' THEN 'ADMIN' ELSE 'CUSTOMER' END
FROM unnest(ARRAY['alice','bob','unused','cancelled','unpaid','unverified','pending','foreign','othermovie','mixed','history','multi','staff','admin','expired','revoked','locked']) name;
INSERT INTO sessions(user_id,token_hash,created_at,expires_at,revoked_at)
SELECT id,encode(sha256(convert_to('uc14-session-'||split_part(email,'@',1)||'-token-0123456789abcdef','UTF8')),'hex'),now()-interval '1 day',
CASE WHEN email LIKE 'expired@%' THEN now()-interval '1 second' ELSE now()+interval '1 day' END,
CASE WHEN email LIKE 'revoked@%' THEN now() ELSE NULL END FROM users;
UPDATE users SET status='LOCKED' WHERE email='locked@uc14.invalid';
DO $$
DECLARE
    v RECORD; uid BIGINT; mid BIGINT; rid BIGINT; sh BIGINT; h BIGINT; q BIGINT; b BIGINT;
    inv BIGINT; item BIGINT; s RECORD; starts TIMESTAMPTZ;
BEGIN
    SELECT id INTO rid FROM rooms;
    FOR v IN SELECT * FROM (VALUES
      (1,'alice','film','SUCCESS','SUCCESS','VERIFIED','USED',1),
      (2,'bob','film','SUCCESS','SUCCESS','VERIFIED','USED',1),
      (3,'unused','film','SUCCESS','SUCCESS','VERIFIED','UNUSED',1),
      (4,'cancelled','film','SUCCESS','SUCCESS','VERIFIED','CANCELLED',1),
      (5,'unpaid','film','SUCCESS','FAILED','VERIFIED','USED',1),
      (6,'unverified','film','SUCCESS','SUCCESS','UNVERIFIED','USED',1),
      (7,'pending','film','PENDING','SUCCESS','VERIFIED','USED',1),
      (8,'othermovie','other','SUCCESS','SUCCESS','VERIFIED','USED',1),
      (9,'mixed','film','SUCCESS','SUCCESS','VERIFIED','UNUSED',1),
      (10,'mixed','film','FAILED','FAILED','VERIFIED','USED',1),
      (11,'history','history','SUCCESS','SUCCESS','VERIFIED','USED',1),
      (12,'multi','film','SUCCESS','SUCCESS','VERIFIED','USED',2)
    ) cases(n,actor,film,booking,payment,verification,ticket,seats)
    LOOP
        SELECT id INTO uid FROM users WHERE email=v.actor||'@uc14.invalid';
        SELECT id INTO mid FROM movies WHERE public_id=md5('uc14/movie/'||v.film)::uuid;
        starts=TIMESTAMPTZ '2026-01-01T12:00:00Z'+make_interval(hours=>v.n*3);
        INSERT INTO showtimes(public_id,movie_id,room_id,start_time,end_time,occupied_until,cleaning_minutes,
            pricing_category,layout_version,capacity_snapshot,status)
        VALUES(md5('uc14/show/'||v.n)::uuid,mid,rid,starts,starts+interval '90 minutes',starts+interval '105 minutes',15,'WEEKDAY',1,2,'COMPLETED') RETURNING id INTO sh;
        INSERT INTO seat_holds(user_id,showtime_id,status,created_at,expires_at)
        VALUES(uid,sh,CASE WHEN v.booking='SUCCESS' THEN 'CONSUMED' ELSE 'EXPIRED' END,starts-interval '2 hours',starts-interval '1 hour') RETURNING id INTO h;
        INSERT INTO quotes(hold_id,showtime_id,pricing_version,subtotal,total_amount,snapshot,created_at,expires_at)
        VALUES(h,sh,1,100000*v.seats,100000*v.seats,'{}',starts-interval '2 hours',starts-interval '1 hour') RETURNING id INTO q;
        INSERT INTO bookings(user_id,hold_id,quote_id,quote_snapshot,subtotal,total_amount,status,ticket_issuance_status,created_at,expires_at)
        VALUES(uid,h,q,'{}',100000*v.seats,100000*v.seats,v.booking,'READY',starts-interval '2 hours',starts-interval '1 hour') RETURNING id INTO b;
        INSERT INTO payments(booking_id,gateway,transaction_ref,amount,status,provider_outcome,verification_status,expires_at)
        VALUES(b,'MOCK_GATEWAY','UC14-'||v.n,100000*v.seats,v.payment,CASE WHEN v.payment='SUCCESS' THEN 'SUCCESS' ELSE 'FAILED' END,v.verification,starts-interval '1 hour');
        FOR s IN SELECT * FROM seats WHERE room_id=rid ORDER BY id LIMIT v.seats LOOP
            INSERT INTO showtime_seats(showtime_id,seat_id,status) VALUES(sh,s.id,'SOLD') RETURNING id INTO inv;
            INSERT INTO booking_items(booking_id,showtime_seat_id,price,unit_price) VALUES(b,inv,100000,100000) RETURNING id INTO item;
            INSERT INTO tickets(booking_item_id,qr_code,status,issued_at,used_at)
            VALUES(item,'UC14-TEST-QR-'||item,v.ticket,starts-interval '30 minutes',CASE WHEN v.ticket='USED' THEN starts ELSE NULL END);
        END LOOP;
    END LOOP;
END $$;

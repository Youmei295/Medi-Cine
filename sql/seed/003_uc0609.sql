-- Development role accounts, permissions and room layout for UC06-09.
INSERT INTO system_settings(key,value) VALUES
    ('room_formats','["2D","3D","IMAX"]') ON CONFLICT DO NOTHING;

INSERT INTO users(public_id,email,password_hash,full_name,role)
SELECT md5('uc0609/user/'||v.name)::uuid, v.name||'@uc0609.example.invalid',
    '$argon2id$v=19$m=19456,t=2,p=1$PGKcmAo/DauZ4oBWhCiphw$yhUxWzX/k4/xU3NK1/eiYUKudghJYV3qkxEyQWmYOKI',v.name,v.role
FROM (VALUES ('customer','CUSTOMER'),('staff','STAFF'),('admin','ADMIN'),('admin-limited','ADMIN')) v(name,role)
ON CONFLICT DO NOTHING;
INSERT INTO user_permissions(user_id,permission)
SELECT id,'SHOWTIME_CANCEL' FROM users WHERE public_id=md5('uc0609/user/admin')::uuid ON CONFLICT DO NOTHING;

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

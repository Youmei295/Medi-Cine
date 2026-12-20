-- Development role accounts and permissions for UC06-09.
-- The 2x3 aisle test room lives in sql/fixtures/003_uc0609_catalogue.sql, so it never shows in the demo.
INSERT INTO system_settings(key,value) VALUES
    ('room_formats','["2D","3D","IMAX"]') ON CONFLICT DO NOTHING;

INSERT INTO users(public_id,email,password_hash,full_name,role)
SELECT md5('uc0609/user/'||v.name)::uuid, v.name||'@uc0609.example.invalid',
    '$argon2id$v=19$m=19456,t=2,p=1$PGKcmAo/DauZ4oBWhCiphw$yhUxWzX/k4/xU3NK1/eiYUKudghJYV3qkxEyQWmYOKI',v.name,v.role
FROM (VALUES ('customer','CUSTOMER'),('staff','STAFF'),('admin','ADMIN'),('admin-limited','ADMIN')) v(name,role)
ON CONFLICT DO NOTHING;
INSERT INTO user_permissions(user_id,permission)
SELECT id,'SHOWTIME_CANCEL' FROM users WHERE public_id=md5('uc0609/user/admin')::uuid ON CONFLICT DO NOTHING;

INSERT INTO price_rules(seat_type_id,category,price)
SELECT id,'WEEKDAY',100000 FROM seat_types WHERE name='REGULAR' ON CONFLICT DO NOTHING;

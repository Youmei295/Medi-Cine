-- TEST ONLY. SQLx loads this after be02.sql in an isolated database.
-- Match the public aliases used by the contract and the BE-01 fixture.
ALTER TABLE users ALTER COLUMN public_id TYPE text USING
    CASE WHEN public_id = be02_demo.id(full_name) THEN full_name ELSE public_id::text END;
ALTER TABLE movies ALTER COLUMN public_id TYPE text USING
    CASE WHEN public_id = be02_demo.id('mov_demo_01') THEN 'mov_demo_01' ELSE public_id::text END;
ALTER TABLE rooms ALTER COLUMN public_id TYPE text USING
    CASE WHEN public_id = be02_demo.id('rom_demo_01') THEN 'rom_demo_01' ELSE public_id::text END;
ALTER TABLE showtimes ALTER COLUMN public_id TYPE text USING
    CASE WHEN public_id = be02_demo.id('shw_demo_01') THEN 'shw_demo_01' ELSE public_id::text END;
ALTER TABLE seats ALTER COLUMN public_id TYPE text USING
    CASE public_id
        WHEN be02_demo.id('seat_a01') THEN 'seat_a01'
        WHEN be02_demo.id('seat_a02') THEN 'seat_a02'
        ELSE public_id::text
    END;
ALTER TABLE seat_holds ALTER COLUMN public_id TYPE text USING public_id::text;
ALTER TABLE quotes ALTER COLUMN public_id TYPE text USING public_id::text;
ALTER TABLE bookings ALTER COLUMN public_id TYPE text USING public_id::text;

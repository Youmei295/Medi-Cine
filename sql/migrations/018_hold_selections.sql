-- Retain the original selection after the authoritative allocation is freed or sold.
CREATE TABLE seat_hold_selections (
  hold_id          BIGINT NOT NULL REFERENCES seat_holds (id) ON DELETE RESTRICT,
  showtime_seat_id BIGINT NOT NULL REFERENCES showtime_seats (id) ON DELETE RESTRICT,
  PRIMARY KEY (hold_id, showtime_seat_id)
);

INSERT INTO seat_hold_selections (hold_id, showtime_seat_id)
SELECT held_hold_id, id FROM showtime_seats WHERE held_hold_id IS NOT NULL
UNION
SELECT b.hold_id, bi.showtime_seat_id
FROM booking_items bi JOIN bookings b ON b.id = bi.booking_id;

-- Retain each selected price rule version for atomic quote revalidation.
ALTER TABLE quotes ADD COLUMN seat_price_versions INTEGER[];

-- Bind new payment attempts to the merchant that issued their checkout.
ALTER TABLE payments ADD COLUMN provider_merchant_code TEXT;

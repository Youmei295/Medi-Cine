-- Apply with the old API stopped, then start the matching API and frontend.
-- The migration runner wraps this file and its version marker in one transaction.
-- On failure fix the cause and rerun. To revert after success, stop writes, map
-- both DRAFT and MAINTENANCE to INACTIVE, restore the 011 check and ACTIVE default,
-- and remove this migration's version marker in the same transaction.
-- Existing inactive rooms remain unavailable until an admin explicitly reopens them.
ALTER TABLE rooms DROP CONSTRAINT ck_rooms_status;
UPDATE rooms SET status = 'MAINTENANCE', version = version + 1 WHERE status = 'INACTIVE';
ALTER TABLE rooms
  ALTER COLUMN status SET DEFAULT 'DRAFT',
  ADD CONSTRAINT ck_rooms_status CHECK (status IN ('DRAFT', 'ACTIVE', 'MAINTENANCE'));

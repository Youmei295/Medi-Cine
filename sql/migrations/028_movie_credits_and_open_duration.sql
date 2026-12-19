-- UC07/UC01: directors and cast on the movie page, and coming-soon movies whose length is not announced yet.
-- A movie that is showing always has a length: end times and room cleaning are computed from it.
ALTER TABLE movies
  ADD COLUMN directors VARCHAR(120)[] NOT NULL DEFAULT '{}',
  ADD COLUMN cast_members VARCHAR(120)[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT ck_movies_directors CHECK (cardinality(directors) <= 10 AND array_position(directors, NULL) IS NULL),
  ADD CONSTRAINT ck_movies_cast_members CHECK (cardinality(cast_members) <= 30 AND array_position(cast_members, NULL) IS NULL);

ALTER TABLE movies ALTER COLUMN duration_min DROP NOT NULL;
ALTER TABLE movies
  ADD CONSTRAINT ck_movies_showing_has_duration CHECK (duration_min IS NOT NULL OR status <> 'NOW_SHOWING');

-- Unknown lengths must still count as equal, or the same title could be stored twice.
DROP INDEX uq_movies_identity;
CREATE UNIQUE INDEX uq_movies_identity ON movies
  (lower(regexp_replace(btrim(title), '\s+', ' ', 'g')), COALESCE(duration_min, 0), age_rating);

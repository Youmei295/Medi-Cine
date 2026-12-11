-- Store optional widescreen artwork for public movie presentation.
ALTER TABLE movies
  ADD COLUMN backdrop_url VARCHAR(2048),
  ADD CONSTRAINT ck_movies_backdrop_url CHECK (
    backdrop_url IS NULL
    OR backdrop_url ~ '^https://'
    OR backdrop_url ~ '^/backdrops/[A-Za-z0-9][A-Za-z0-9_-]*[.](avif|jpe?g|png|webp)$'
  );

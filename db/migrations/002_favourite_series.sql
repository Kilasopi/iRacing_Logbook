CREATE TABLE IF NOT EXISTS personal.favourite_series (
  series_name TEXT PRIMARY KEY,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
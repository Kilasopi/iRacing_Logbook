CREATE TABLE IF NOT EXISTS personal.series_schedule (
    series_name TEXT NOT NULL,
    week_start DATE NOT NULL,
    week INTEGER NOT NULL,
    track TEXT NOT NULL,
    length_minutes  INTEGER,   -- timed races
    length_laps     INTEGER,   -- lap-count races
    car_classes TEXT[],
    category  TEXT NOT NULL,   -- 'sports_car', 'formula', 'oval', 'dirt_oval', 'dirt_road'
    start_times TIMESTAMPTZ[],
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (series_name, week_start)
);
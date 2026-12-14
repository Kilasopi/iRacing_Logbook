-- How often a series races, stored as a pattern instead of every start time.
-- Interval series (most of them): interval_minutes + offsets_minutes, e.g. every 120 min at {15}.
-- Fixed-day series (endurance, special formats): leave these null and use start_times.
-- cadence_text is the raw line from the PDF, so a series still shows something
-- when the parser can't read its cadence.
ALTER TABLE personal.series_schedule
    ADD COLUMN interval_minutes INTEGER,
    ADD COLUMN offsets_minutes  INTEGER[],
    ADD COLUMN cadence_text     TEXT;

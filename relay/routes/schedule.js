const express = require('express');
const { pool } = require('../db');

const router = express.Router();

const CATEGORIES = ['oval', 'sports_car', 'formula', 'dirt_oval', 'dirt_road', 'unranked'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// "2026-02-30" passes the pattern and JavaScript rolls it over to March 2, but Postgres
// rejects it, so check that the date survives a round trip unchanged.
function isValidDate(value) {
    if (!DATE_PATTERN.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const WEEK_COLUMNS = `
    s.series_name, s.category, s.week, s.week_start::text AS week_start, s.track,
    s.length_laps, s.length_minutes, s.car_classes, s.start_times,
    s.interval_minutes, s.offsets_minutes, s.cadence_text,
    (f.series_name IS NOT NULL) AS is_favourite`;

// The next race at or after `from`. Interval series race whenever the minutes since
// 00:00 GMT, modulo interval_minutes, equal one of the offsets (see scheduleRefresh.js).
// Fixed-day series list their start times. Null when the cadence wasn't parsed.
function nextRaceAt(row, from) {
    if (row.start_times) {
        // When this week's races are all done, the next one is in the following week's row
        const times = [...row.start_times, ...(row.next_week_start_times ?? [])];
        const next = times.map((t) => new Date(t)).find((t) => t >= from);
        return next ? next.toISOString() : null;
    }
    if (!row.interval_minutes || !row.offsets_minutes?.length) return null;

    const dayStart = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
    const minutesIntoDay = Math.ceil((from.getTime() - dayStart) / 60000);
    let best = null;
    for (const offset of row.offsets_minutes) {
        const n = Math.ceil((minutesIntoDay - offset) / row.interval_minutes);
        const minutes = n * row.interval_minutes + offset;
        if (best === null || minutes < best) best = minutes;
    }
    return new Date(dayStart + best * 60000).toISOString();
}

// GET /api/schedule?date=YYYY-MM-DD&category=oval&favourites=true
// The week each series is running on `date` (default today, GMT): its latest week that
// started on or before that date and no more than 6 days earlier.
router.get('/', async (req, res) => {
    try {
        const { date, category, favourites } = req.query;
        if (date !== undefined && !isValidDate(date)) {
            return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
        }
        if (category !== undefined && !CATEGORIES.includes(category)) {
            return res.status(400).json({ error: `category must be one of: ${CATEGORIES.join(', ')}` });
        }
        if (favourites !== undefined && !['true', 'false'].includes(favourites)) {
            return res.status(400).json({ error: 'favourites must be true or false' });
        }

        const today = new Date().toISOString().slice(0, 10);
        const day = date ?? today;

        const { rows } = await pool.query(
            `SELECT * FROM (
                SELECT DISTINCT ON (s.series_name) ${WEEK_COLUMNS},
                    (SELECT n.start_times
                     FROM personal.series_schedule n
                     WHERE n.series_name = s.series_name AND n.week_start > s.week_start
                     ORDER BY n.week_start
                     LIMIT 1) AS next_week_start_times
                FROM personal.series_schedule s
                LEFT JOIN personal.favourite_series f ON f.series_name = s.series_name
                WHERE s.week_start <= $1::date
                  AND s.week_start > $1::date - 7
                  AND ($2::text IS NULL OR s.category = $2)
                  AND (NOT $3::boolean OR f.series_name IS NOT NULL)
                ORDER BY s.series_name, s.week_start DESC
            ) current_weeks
            ORDER BY category, series_name`,
            [day, category ?? null, favourites === 'true']
        );

        // Next race from now for today, or from the start of a future day
        const from = new Date(Math.max(Date.now(), Date.parse(`${day}T00:00:00Z`)));
        res.json(rows.map(({ next_week_start_times, ...row }) => ({
            ...row,
            next_race_at: nextRaceAt({ ...row, next_week_start_times }, from),
        })));
    } catch (err) {
        console.error('Failed to load schedule:', err.message);
        res.status(500).json({ error: 'Failed to load schedule' });
    }
});

// GET /api/schedule/series: every series name and category, e.g. for a favourites picker
router.get('/series', async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT DISTINCT ON (s.series_name)
                s.series_name, s.category, (f.series_name IS NOT NULL) AS is_favourite
            FROM personal.series_schedule s
            LEFT JOIN personal.favourite_series f ON f.series_name = s.series_name
            ORDER BY s.series_name, s.week_start DESC`
        );
        rows.sort((a, b) => a.category.localeCompare(b.category) || a.series_name.localeCompare(b.series_name));
        res.json(rows);
    } catch (err) {
        console.error('Failed to list series:', err.message);
        res.status(500).json({ error: 'Failed to list series' });
    }
});

// GET /api/schedule/series/:seriesName: every week of one series, in order
router.get('/series/:seriesName', async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT ${WEEK_COLUMNS}
            FROM personal.series_schedule s
            LEFT JOIN personal.favourite_series f ON f.series_name = s.series_name
            WHERE s.series_name = $1
            ORDER BY s.week_start`,
            [req.params.seriesName]
        );
        if (rows.length === 0) return res.status(404).json({ error: 'Series not found' });
        res.json(rows);
    } catch (err) {
        console.error('Failed to load series:', err.message);
        res.status(500).json({ error: 'Failed to load series' });
    }
});

module.exports = router;

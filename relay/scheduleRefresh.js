const { pool } = require('./db');
const { fetchScheduleEvents } = require('./iRacingScheduleScraper');

const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000; // refresh once a day
const CHECK_EVERY_MS = 60 * 60 * 1000;        // look at the age every hour (also retries failures)
const MIN_SERIES = 20;                         // fewer than this means the PDF or the parser broke

// One row per series per week, shaped like personal.series_schedule
function toRows(series) {
    const rows = new Map();
    for (const s of series) {
        for (const e of s.events) {
            const key = `${s.name}|${e.weekStart}`;
            if (rows.has(key)) console.warn(`Schedule: duplicate week ${key}, keeping the last one`);
            rows.set(key, {
                series_name: s.name,
                category: s.category,
                week_start: e.weekStart,
                week: e.week,
                track: e.track,
                length_minutes: e.lengthMinutes,
                length_laps: e.lengthLaps,
                car_classes: s.carClasses,
                start_times: e.startTimes,
                interval_minutes: s.intervalMinutes,
                offsets_minutes: s.offsetsMinutes,
                cadence_text: s.cadenceText,
            });
        }
    }
    return [...rows.values()];
}

// Upserts every week, then removes future weeks the PDF no longer lists (a dropped series,
// or a week the preliminary schedule changed). Past weeks are kept. Run it inside a
// transaction: now() is the same for every statement there, so rows this run didn't touch
// are exactly the ones with an older updated_at.
async function saveSchedule(client, series) {
    const rows = toRows(series);

    const { rowCount: upserted } = await client.query(
        `INSERT INTO personal.series_schedule (
            series_name, category, week_start, week, track,
            length_minutes, length_laps, car_classes, start_times,
            interval_minutes, offsets_minutes, cadence_text, updated_at
        )
        SELECT
            series_name, category, week_start, week, track,
            length_minutes, length_laps, car_classes, start_times,
            interval_minutes, offsets_minutes, cadence_text, now()
        FROM jsonb_to_recordset($1::jsonb) AS r(
            series_name text, category text, week_start date, week int, track text,
            length_minutes int, length_laps int, car_classes text[], start_times timestamptz[],
            interval_minutes int, offsets_minutes int[], cadence_text text
        )
        ON CONFLICT (series_name, week_start) DO UPDATE SET
            category = EXCLUDED.category,
            week = EXCLUDED.week,
            track = EXCLUDED.track,
            length_minutes = EXCLUDED.length_minutes,
            length_laps = EXCLUDED.length_laps,
            car_classes = EXCLUDED.car_classes,
            start_times = EXCLUDED.start_times,
            interval_minutes = EXCLUDED.interval_minutes,
            offsets_minutes = EXCLUDED.offsets_minutes,
            cadence_text = EXCLUDED.cadence_text,
            updated_at = now()`,
        [JSON.stringify(rows)]
    );

    const { rowCount: removed } = await client.query(
        `DELETE FROM personal.series_schedule
        WHERE updated_at < now() AND week_start >= CURRENT_DATE`
    );

    return { series: series.length, upserted, removed };
}

let running = false;

async function refreshSchedule() {
    if (running) return; // a slow fetch shouldn't overlap the next check
    running = true;
    try {
        const series = await fetchScheduleEvents();
        if (series.length < MIN_SERIES) {
            throw new Error(`only ${series.length} series parsed, keeping the existing schedule`);
        }

        const client = await pool.connect();
        let result;
        try {
            await client.query('BEGIN');
            result = await saveSchedule(client, series);
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }

        const unparsed = series
            .filter((s) => s.intervalMinutes == null && !s.events.some((e) => e.startTimes))
            .map((s) => s.name);
        console.log(
            `Schedule refreshed: ${result.series} series, ${result.upserted} weeks saved, ` +
            `${result.removed} stale weeks removed` +
            (unparsed.length ? `. Cadence not parsed (text only): ${unparsed.join('; ')}` : '')
        );
    } catch (err) {
        console.error('Schedule refresh failed:', err.message);
    } finally {
        running = false;
    }
}

async function refreshIfStale() {
    try {
        const { rows } = await pool.query(`SELECT max(updated_at) AS last FROM personal.series_schedule`);
        const last = rows[0].last;
        if (!last || Date.now() - last.getTime() >= REFRESH_AFTER_MS) {
            await refreshSchedule();
        }
    } catch (err) {
        console.error('Schedule refresh check failed:', err.message);
    }
}

// Checks on startup and then hourly, but only downloads the PDF when the saved schedule
// is over a day old, so nodemon restarts don't fetch it again. SCHEDULE_REFRESH=off disables it.
function startScheduleRefresh() {
    if (process.env.SCHEDULE_REFRESH === 'off') {
        console.log('Schedule refresh is off (SCHEDULE_REFRESH=off)');
        return;
    }
    refreshIfStale();
    setInterval(refreshIfStale, CHECK_EVERY_MS).unref();
}

module.exports = { startScheduleRefresh, refreshSchedule, saveSchedule };

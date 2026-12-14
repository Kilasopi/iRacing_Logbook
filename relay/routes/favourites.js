const express = require('express');
const { pool } = require('../db');

const router = express.Router();

// GET /api/favourites: every favourite series, alphabetical
router.get('/', async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT series_name, added_at
            FROM personal.favourite_series
            ORDER BY series_name`
        );
        res.json(rows);
    } catch (err) {
        console.error('Failed to list favourites:', err.message);
        res.status(500).json({ error: 'Failed to list favourites' });
    }
});

// POST /api/favourites { series_name }: 201 if added, 200 if it was already a favourite
router.post('/', async (req, res) => {
    try {
        const seriesName = typeof req.body?.series_name === 'string' ? req.body.series_name.trim() : '';
        if (!seriesName) {
            return res.status(400).json({ error: 'series_name is required' });
        }

        const { rows } = await pool.query(
            `INSERT INTO personal.favourite_series (series_name)
            VALUES ($1)
            ON CONFLICT (series_name) DO NOTHING
            RETURNING series_name, added_at`,
            [seriesName]
        );
        if (rows[0]) return res.status(201).json(rows[0]);

        // ON CONFLICT DO NOTHING returns no row, so read back the existing one
        const { rows: existing } = await pool.query(
            `SELECT series_name, added_at
            FROM personal.favourite_series
            WHERE series_name = $1`,
            [seriesName]
        );
        res.status(200).json(existing[0]);
    } catch (err) {
        console.error('Failed to add favourite:', err.message);
        res.status(500).json({ error: 'Failed to add favourite' });
    }
});

// DELETE /api/favourites/:seriesName: 204 if removed, 404 if it wasn't a favourite
router.delete('/:seriesName', async (req, res) => {
    try {
        const { rowCount } = await pool.query(
            `DELETE FROM personal.favourite_series
            WHERE series_name = $1`,
            [req.params.seriesName]
        );
        if (rowCount === 0) return res.status(404).json({ error: 'Not a favourite' });
        res.status(204).end();
    } catch (err) {
        console.error('Failed to remove favourite:', err.message);
        res.status(500).json({ error: 'Failed to remove favourite' });
    }
});

module.exports = router;

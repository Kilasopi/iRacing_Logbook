const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { pool } = require('./db');

const router = express.Router();

router.post('/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) {
            return res.status(400).json({ error: 'Username and password are required' });
        }

        const { rows: users } = await pool.query(
            `SELECT id, username, password_hash
            FROM public.users
            WHERE username = $1`,
            [username]
        );
        if (!users[0] || users[0].password_hash == null) {
            return res.status(401).json({ error: 'Invalid username or password' });
        }

        const valid = await bcrypt.compare(password, users[0].password_hash);

        if (!valid) return res.status(401).json({ error: 'Invalid username or password' });

        const token = jwt.sign({ userId: users[0].id }, process.env.JWT_SECRET, { expiresIn: '30d' });
        res.json({ token, user: { id: users[0].id, username: users[0].username } });
    } catch (err) {
        console.error('Failed to log in:', err.message);
        res.status(500).json({ error: 'Failed to log in' });
    }
});

function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.slice(7); // strip "Bearer " off the front

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        req.userId = payload.userId;
        next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
}

module.exports = { authRouter: router, requireAuth };

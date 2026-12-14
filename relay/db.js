const { Pool } = require('pg');

// Managed providers (Neon, etc.) put sslmode in the connection string and need an
// explicit ssl option. Local Docker Postgres has no TLS, so only turn it on when asked.
const useSsl = /sslmode=(require|verify-full)/.test(process.env.DATABASE_URL || '');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
});

module.exports = { pool };

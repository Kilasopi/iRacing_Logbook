require('dotenv').config({ path: __dirname + '/../.env' });
const express = require('express');
const cors = require('cors');

const { authRouter, requireAuth } = require('./auth');
const favouritesRouter = require('./routes/favourites');

const app = express();
app.use(cors());
app.use(express.json());

app.use('/api/auth', authRouter);
app.use('/api/favourites', requireAuth, favouritesRouter);

const PORT = process.env.PORT || 4200;
app.listen(PORT, () => console.log(`Relay listening on http://localhost:${PORT}`));
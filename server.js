const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 10000;
const DATABASE_URL = process.env.DATABASE_URL;
const SYNC_PIN = process.env.SYNC_PIN;

if (!DATABASE_URL) {
  console.warn('DATABASE_URL is not set. Cloud sync will be unavailable until configured.');
}

const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 30000,
    })
  : null;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function authorized(req) {
  return !SYNC_PIN || req.get('x-sync-pin') === SYNC_PIN;
}

function requireAuth(req, res, next) {
  if (!authorized(req)) return res.status(401).json({ error: 'Invalid sync key' });
  if (!pool) return res.status(503).json({ error: 'Cloud sync is not configured' });
  next();
}

async function getState() {
  const result = await pool.query(
    'SELECT progress, formulas FROM app_state WHERE id = $1',
    ['default']
  );
  if (!result.rows.length) return { progress: {}, formulas: [], empty: true };
  return {
    progress: result.rows[0].progress || {},
    formulas: Array.isArray(result.rows[0].formulas) ? result.rows[0].formulas : [],
    empty: false,
  };
}

app.get('/api/sync', requireAuth, async (req, res) => {
  try {
    res.json(await getState());
  } catch (error) {
    console.error('GET /api/sync failed:', error.message);
    res.status(503).json({ error: 'Cloud sync unavailable' });
  }
});

app.post('/api/sync', requireAuth, async (req, res) => {
  const progress = req.body && req.body.progress;
  const formulas = req.body && req.body.formulas;
  if (!progress || typeof progress !== 'object' || Array.isArray(progress) || !Array.isArray(formulas)) {
    return res.status(400).json({ error: 'progress must be an object and formulas must be an array' });
  }

  try {
    await pool.query(
      `INSERT INTO app_state (id, progress, formulas, updated_at)
       VALUES ($1, $2::jsonb, $3::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET
         progress = EXCLUDED.progress,
         formulas = EXCLUDED.formulas,
         updated_at = NOW()`,
      ['default', JSON.stringify(progress), JSON.stringify(formulas)]
    );
    res.json({ ok: true });
  } catch (error) {
    console.error('POST /api/sync failed:', error.message);
    res.status(503).json({ error: 'Cloud sync unavailable' });
  }
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function start() {
  if (pool) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_state (
        id TEXT PRIMARY KEY,
        progress JSONB,
        formulas JSONB,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    console.log('Neon app_state table is ready.');
  }
  app.listen(PORT, '0.0.0.0', () => console.log(`Syllabus Tracker listening on port ${PORT}`));
}

start().catch((error) => {
  console.error('Startup failed:', error);
  process.exit(1);
});

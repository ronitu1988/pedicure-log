const { Pool, types } = require('pg');
types.setTypeParser(20, v => parseInt(v, 10)); // COUNT() etc. come back as numbers

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }
const local = /localhost|127\.0\.0\.1/.test(url);
const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5, idleTimeoutMillis: 10000 });
// Neon closes idle connections when it scales to zero; don't crash on that.
pool.on('error', e => console.error('Idle DB connection dropped:', e.message));

// Lets queries keep using ? placeholders
const pg = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
const q = async (sql, params = [], c = pool) => (await c.query(pg(sql), params)).rows;
const one = async (sql, params = [], c = pool) => (await q(sql, params, c))[0];

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn({ q: (s, p) => q(s, p, c), one: (s, p) => one(s, p, c) });
    await c.query('COMMIT');
    return r;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); }
}

const init = () => pool.query(`
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('superadmin','owner','admin','user')),
  active INTEGER NOT NULL DEFAULT 1, created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS businesses (
  id SERIAL PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, license_number TEXT NOT NULL, timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles'
);
CREATE TABLE IF NOT EXISTS user_businesses (
  user_id INTEGER NOT NULL REFERENCES users(id), business_id INTEGER NOT NULL REFERENCES businesses(id),
  PRIMARY KEY (user_id, business_id)
);
CREATE TABLE IF NOT EXISTS stations (
  id SERIAL PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id),
  user_id INTEGER NOT NULL REFERENCES users(id), label TEXT NOT NULL, token TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS sheets (
  id SERIAL PRIMARY KEY, station_id INTEGER NOT NULL REFERENCES stations(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','full')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS entries (
  id SERIAL PRIMARY KEY, sheet_id INTEGER NOT NULL REFERENCES sheets(id),
  station_id INTEGER NOT NULL REFERENCES stations(id), user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('after_client','end_of_day','weekly')),
  initials TEXT NOT NULL, scanned_at TEXT NOT NULL, local_date TEXT NOT NULL, local_time TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entries_sheet ON entries(sheet_id);
CREATE INDEX IF NOT EXISTS idx_entries_station_date ON entries(station_id, local_date);
`);

module.exports = { pool, q, one, tx, init };

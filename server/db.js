const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(process.env.DB_PATH || path.join(__dirname, '..', 'data.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('superadmin','owner','admin','user')),
  active INTEGER NOT NULL DEFAULT 1, created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, license_number TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Los_Angeles'
);
-- Admins and users are linked to the businesses they work in (owners use businesses.owner_id)
CREATE TABLE IF NOT EXISTS user_businesses (
  user_id INTEGER NOT NULL REFERENCES users(id), business_id INTEGER NOT NULL REFERENCES businesses(id),
  PRIMARY KEY (user_id, business_id)
);
CREATE TABLE IF NOT EXISTS stations (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id),
  user_id INTEGER NOT NULL REFERENCES users(id), label TEXT NOT NULL, token TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS sheets (
  id INTEGER PRIMARY KEY, station_id INTEGER NOT NULL REFERENCES stations(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','full')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY, sheet_id INTEGER NOT NULL REFERENCES sheets(id),
  station_id INTEGER NOT NULL REFERENCES stations(id), user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('after_client','end_of_day','weekly')),
  initials TEXT NOT NULL, scanned_at TEXT NOT NULL, local_date TEXT NOT NULL, local_time TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entries_sheet ON entries(sheet_id);
CREATE INDEX IF NOT EXISTS idx_entries_station_date ON entries(station_id, local_date);
`);
module.exports = db;

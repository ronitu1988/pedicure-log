require('dotenv').config();
const express = require('express'), cookieParser = require('cookie-parser'), bcrypt = require('bcryptjs');
const crypto = require('crypto'), path = require('path'), QRCode = require('qrcode');
const db = require('./db');
const { sign, requireAuth, businessIds, inq } = require('./auth');
const { localParts } = require('./util');
const { renderSheet, CAP } = require('./pdf');

const app = express();
app.use(express.json());
app.use(cookieParser());

// First run: create the SuperAdmin
if (!db.prepare('SELECT 1 FROM users').get() && process.env.SUPERADMIN_EMAIL && process.env.SUPERADMIN_PASSWORD) {
  db.prepare(`INSERT INTO users(email,password_hash,first_name,last_name,role) VALUES(?,?,?,?,'superadmin')`)
    .run(process.env.SUPERADMIN_EMAIL.toLowerCase(), bcrypt.hashSync(process.env.SUPERADMIN_PASSWORD, 10), 'Super', 'Admin');
}

const wrap = fn => (req, res) => { try { fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); } };
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const needRole = (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : bad(res, 'Not allowed', 403);

// ---------- auth ----------
app.post('/api/login', wrap((req, res) => {
  const { email, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get(String(email || '').toLowerCase().trim());
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return bad(res, 'Wrong email or password', 401);
  res.cookie('token', sign(u), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 864e5 });
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => { res.clearCookie('token'); res.json({ ok: true }); });
app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.user }));

// ---------- businesses ----------
app.get('/api/businesses', requireAuth, wrap((req, res) => {
  const ids = businessIds(req.user);
  res.json(db.prepare(`SELECT * FROM businesses WHERE id IN (${inq(ids)}) ORDER BY name`).all(...ids));
}));
app.post('/api/businesses', requireAuth, needRole('owner', 'superadmin'), wrap((req, res) => {
  const { name, license_number, timezone, owner_id } = req.body || {};
  if (!name || !license_number) return bad(res, 'Business name and license number are required');
  const ownerId = req.user.role === 'owner' ? req.user.id : owner_id;
  if (!db.prepare(`SELECT 1 FROM users WHERE id=? AND role='owner'`).get(ownerId)) return bad(res, 'Choose an owner for this business');
  const r = db.prepare('INSERT INTO businesses(owner_id,name,license_number,timezone) VALUES(?,?,?,?)')
    .run(ownerId, name.trim(), license_number.trim(), timezone || 'America/Los_Angeles');
  res.json({ id: r.lastInsertRowid });
}));

// ---------- users ----------
const CAN_CREATE = { superadmin: ['owner', 'admin', 'user'], owner: ['admin', 'user'], admin: ['user'] };
app.get('/api/users', requireAuth, needRole('superadmin', 'owner', 'admin'), wrap((req, res) => {
  const u = req.user, ids = businessIds(u);
  const cols = 'u.id,u.email,u.first_name,u.last_name,u.role,u.active';
  res.json(u.role === 'superadmin' ? db.prepare(`SELECT ${cols} FROM users u ORDER BY u.role,u.first_name`).all()
    : db.prepare(`SELECT DISTINCT ${cols} FROM users u LEFT JOIN user_businesses ub ON ub.user_id=u.id
        WHERE ub.business_id IN (${inq(ids)}) OR u.created_by=? ORDER BY u.role,u.first_name`).all(...ids, u.id));
}));
app.post('/api/users', requireAuth, needRole('superadmin', 'owner', 'admin'), wrap((req, res) => {
  const { email, password, first_name, last_name, role, business_ids = [] } = req.body || {};
  if (!(CAN_CREATE[req.user.role] || []).includes(role)) return bad(res, `You can't create a ${role}`, 403);
  if (!email || !first_name || !last_name || String(password || '').length < 8) return bad(res, 'Name, email and a password of 8+ characters are required');
  const mine = businessIds(req.user);
  if (role !== 'owner') {
    if (!business_ids.length || !business_ids.every(b => mine.includes(+b))) return bad(res, 'Pick at least one of your businesses');
  }
  try {
    const tx = db.transaction(() => {
      const r = db.prepare('INSERT INTO users(email,password_hash,first_name,last_name,role,created_by) VALUES(?,?,?,?,?,?)')
        .run(email.toLowerCase().trim(), bcrypt.hashSync(password, 10), first_name.trim(), last_name.trim(), role, req.user.id);
      if (role !== 'owner') business_ids.forEach(b => db.prepare('INSERT INTO user_businesses VALUES(?,?)').run(r.lastInsertRowid, +b));
      return r.lastInsertRowid;
    });
    res.json({ id: tx() });
  } catch (e) { bad(res, String(e.message).includes('UNIQUE') ? 'That email is already used' : 'Could not create user'); }
}));

// ---------- stations ----------
const stationRows = (u, extra = '', ...args) => {
  const ids = businessIds(u);
  const where = u.role === 'user' ? 'st.user_id=?' : `st.business_id IN (${inq(ids)})`;
  return db.prepare(`SELECT st.*, b.name AS business_name, u.first_name, u.last_name FROM stations st
    JOIN businesses b ON b.id=st.business_id JOIN users u ON u.id=st.user_id WHERE ${where} ${extra} ORDER BY b.name, st.label`)
    .all(...(u.role === 'user' ? [u.id] : ids), ...args);
};
app.get('/api/stations', requireAuth, wrap((req, res) => res.json(stationRows(req.user))));
app.post('/api/stations', requireAuth, wrap((req, res) => {
  const { business_id, label, user_id } = req.body || {};
  if (!label || !businessIds(req.user).includes(+business_id)) return bad(res, 'Pick a business and enter a station name, e.g. "2 of 6"');
  let owner = req.user.id;
  if (user_id && req.user.role !== 'user') {
    if (!db.prepare('SELECT 1 FROM user_businesses WHERE user_id=? AND business_id=?').get(+user_id, +business_id)) return bad(res, 'That tech is not in this business');
    owner = +user_id;
  }
  const token = crypto.randomBytes(12).toString('base64url');
  const r = db.prepare('INSERT INTO stations(business_id,user_id,label,token) VALUES(?,?,?,?)').run(+business_id, owner, label.trim(), token);
  res.json({ id: r.lastInsertRowid });
}));
app.get('/api/stations/:id/qr', requireAuth, wrap(async (req, res) => {
  const st = stationRows(req.user, 'AND st.id=?', +req.params.id)[0];
  if (!st) return bad(res, 'Station not found', 404);
  const url = `${process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`}/s/${st.token}`;
  res.json({ url, label: st.label, business: st.business_name, dataUrl: await QRCode.toDataURL(url, { width: 360, margin: 2 }) });
}));

// ---------- scanning ----------
function stationByToken(req, res) {
  const st = db.prepare(`SELECT st.*, b.name AS business_name, b.timezone FROM stations st JOIN businesses b ON b.id=st.business_id WHERE st.token=?`).get(req.params.token);
  if (!st || !businessIds(req.user).includes(st.business_id)) { bad(res, 'This station is not available to your account', 404); return null; }
  return st;
}
app.get('/api/scan/:token', requireAuth, wrap((req, res) => {
  const st = stationByToken(req, res); if (!st) return;
  const lp = localParts(st.timezone);
  const today = db.prepare('SELECT kind, local_time FROM entries WHERE station_id=? AND local_date=? ORDER BY id').all(st.id, lp.date);
  res.json({ label: st.label, business: st.business_name, today: lp.date, isSaturday: lp.weekday === 'Sat',
    afterClient: today.filter(e => e.kind === 'after_client').length,
    lastTime: today.length ? today[today.length - 1].local_time : null,
    endOfDayDone: today.some(e => e.kind === 'end_of_day'), weeklyDone: today.some(e => e.kind === 'weekly') });
}));
app.post('/api/scan/:token', requireAuth, wrap((req, res) => {
  const st = stationByToken(req, res); if (!st) return;
  const kind = (req.body || {}).kind || 'after_client';
  if (!['after_client', 'end_of_day', 'weekly'].includes(kind)) return bad(res, 'Unknown entry type');
  const now = new Date(), lp = localParts(st.timezone, now);
  if (kind === 'weekly' && lp.weekday !== 'Sat') return bad(res, 'Weekly cleaning is logged on Saturday');
  if (kind !== 'after_client' && db.prepare('SELECT 1 FROM entries WHERE station_id=? AND local_date=? AND kind=?').get(st.id, lp.date, kind))
    return bad(res, 'Already confirmed for today', 409);
  const last = db.prepare('SELECT scanned_at FROM entries WHERE station_id=? ORDER BY id DESC LIMIT 1').get(st.id);
  if (kind === 'after_client' && !req.body.force && last && now - new Date(last.scanned_at) < 60000)
    return bad(res, 'Logged less than a minute ago. Tap again to log another.', 409);

  const initials = (req.user.first_name[0] + req.user.last_name[0]).toUpperCase();
  db.transaction(() => {
    let sheet = db.prepare(`SELECT * FROM sheets WHERE station_id=? AND status='open'`).get(st.id);
    if (!sheet) sheet = { id: db.prepare('INSERT INTO sheets(station_id) VALUES(?)').run(st.id).lastInsertRowid };
    db.prepare('INSERT INTO entries(sheet_id,station_id,user_id,kind,initials,scanned_at,local_date,local_time) VALUES(?,?,?,?,?,?,?,?)')
      .run(sheet.id, st.id, req.user.id, kind, initials, now.toISOString(), lp.date, lp.time);
    if (db.prepare('SELECT COUNT(*) c FROM entries WHERE sheet_id=?').get(sheet.id).c >= CAP)
      db.prepare(`UPDATE sheets SET status='full' WHERE id=?`).run(sheet.id);
  })();
  res.json({ ok: true, time: lp.time });
}));

// ---------- sheets ----------
function loadSheet(req, res) {
  const sh = db.prepare('SELECT * FROM sheets WHERE id=?').get(+req.params.id);
  const st = sh && db.prepare('SELECT * FROM stations WHERE id=?').get(sh.station_id);
  const ok = st && (req.user.role === 'user' ? st.user_id === req.user.id : businessIds(req.user).includes(st.business_id));
  if (!ok) { bad(res, 'Sheet not found', 404); return null; }
  return { sheet: sh, station: st, business: db.prepare('SELECT * FROM businesses WHERE id=?').get(st.business_id),
    tech: db.prepare('SELECT first_name,last_name FROM users WHERE id=?').get(st.user_id),
    entries: db.prepare('SELECT * FROM entries WHERE sheet_id=? ORDER BY id').all(sh.id) };
}
app.get('/api/sheets', requireAuth, wrap((req, res) => {
  const u = req.user, ids = businessIds(u);
  const where = u.role === 'user' ? 'st.user_id=?' : `st.business_id IN (${inq(ids)})`;
  res.json(db.prepare(`SELECT sh.id, sh.status, st.label, b.name AS business_name, u.id AS tech_id, u.first_name, u.last_name,
      (SELECT COUNT(*) FROM entries e WHERE e.sheet_id=sh.id) AS n,
      (SELECT MIN(local_date) FROM entries e WHERE e.sheet_id=sh.id) AS first_date,
      (SELECT MAX(local_date) FROM entries e WHERE e.sheet_id=sh.id) AS last_date
    FROM sheets sh JOIN stations st ON st.id=sh.station_id JOIN businesses b ON b.id=st.business_id JOIN users u ON u.id=st.user_id
    WHERE ${where} ORDER BY u.first_name, u.last_name, sh.id DESC`).all(...(u.role === 'user' ? [u.id] : ids)));
}));
app.get('/api/sheets/:id/pdf', requireAuth, wrap((req, res) => {
  const d = loadSheet(req, res); if (!d) return;
  res.type('application/pdf').set('Content-Disposition', `inline; filename="log-${d.station.label.replace(/\W+/g, '-')}-${d.sheet.id}.pdf"`);
  renderSheet(res, d);
}));

// ---------- static ----------
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/s/:token', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.listen(process.env.PORT || 3000, () => console.log('Pedicure log running on port', process.env.PORT || 3000));

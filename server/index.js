require('dotenv').config();
const express = require('express'), cookieParser = require('cookie-parser'), bcrypt = require('bcryptjs');
const crypto = require('crypto'), path = require('path'), QRCode = require('qrcode');
const { q, one, tx, init } = require('./db');
const { sign, requireAuth, businessIds, inq } = require('./auth');
const { localParts } = require('./util');
const { renderSheet, CAP } = require('./pdf');

const app = express();
app.use(express.json());
app.use(cookieParser());

const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => {
  console.error(e); if (!res.headersSent) res.status(500).json({ error: 'Server error' });
});
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const needRole = (...roles) => (req, res, next) => roles.includes(req.user.role) ? next() : bad(res, 'Not allowed', 403);

// ---------- auth ----------
app.post('/api/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  const u = await one('SELECT * FROM users WHERE email=? AND active=1', [String(email || '').toLowerCase().trim()]);
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return bad(res, 'Wrong email or password', 401);
  res.cookie('token', sign(u), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 864e5 });
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => { res.clearCookie('token'); res.json({ ok: true }); });
app.get('/api/me', requireAuth, (req, res) => res.json({ user: req.user }));

// ---------- businesses ----------
app.get('/api/businesses', requireAuth, wrap(async (req, res) => {
  const ids = await businessIds(req.user);
  res.json(await q(`SELECT * FROM businesses WHERE id IN (${inq(ids)}) ORDER BY name`, ids));
}));
app.post('/api/businesses', requireAuth, needRole('owner', 'superadmin'), wrap(async (req, res) => {
  const { name, license_number, timezone, owner_id } = req.body || {};
  if (!name || !license_number) return bad(res, 'Business name and license number are required');
  const ownerId = req.user.role === 'owner' ? req.user.id : +owner_id || null;
  if (!(await one(`SELECT 1 AS x FROM users WHERE id=? AND role='owner'`, [ownerId]))) return bad(res, 'Choose an owner for this business');
  const r = await one('INSERT INTO businesses(owner_id,name,license_number,timezone) VALUES(?,?,?,?) RETURNING id',
    [ownerId, name.trim(), license_number.trim(), timezone || 'America/Los_Angeles']);
  res.json({ id: r.id });
}));

// ---------- users ----------
const CAN_CREATE = { superadmin: ['owner', 'admin', 'user'], owner: ['admin', 'user'], admin: ['user'] };
app.get('/api/users', requireAuth, needRole('superadmin', 'owner', 'admin'), wrap(async (req, res) => {
  const u = req.user, ids = await businessIds(u);
  const cols = 'u.id,u.email,u.first_name,u.last_name,u.role,u.active';
  res.json(u.role === 'superadmin' ? await q(`SELECT ${cols} FROM users u ORDER BY u.role,u.first_name`)
    : await q(`SELECT DISTINCT ${cols} FROM users u LEFT JOIN user_businesses ub ON ub.user_id=u.id
        WHERE ub.business_id IN (${inq(ids)}) OR u.created_by=? ORDER BY u.role,u.first_name`, [...ids, u.id]));
}));
app.post('/api/users', requireAuth, needRole('superadmin', 'owner', 'admin'), wrap(async (req, res) => {
  const { email, password, first_name, last_name, role, business_ids = [] } = req.body || {};
  if (!(CAN_CREATE[req.user.role] || []).includes(role)) return bad(res, `You can't create a ${role}`, 403);
  if (!email || !first_name || !last_name || String(password || '').length < 8) return bad(res, 'Name, email and a password of 8+ characters are required');
  const mine = await businessIds(req.user);
  if (role !== 'owner' && (!business_ids.length || !business_ids.every(b => mine.includes(+b)))) return bad(res, 'Pick at least one of your businesses');
  try {
    const id = await tx(async t => {
      const r = await t.one('INSERT INTO users(email,password_hash,first_name,last_name,role,created_by) VALUES(?,?,?,?,?,?) RETURNING id',
        [email.toLowerCase().trim(), bcrypt.hashSync(password, 10), first_name.trim(), last_name.trim(), role, req.user.id]);
      if (role !== 'owner') for (const b of business_ids) await t.q('INSERT INTO user_businesses(user_id,business_id) VALUES(?,?)', [r.id, +b]);
      return r.id;
    });
    res.json({ id });
  } catch (e) { bad(res, e.code === '23505' ? 'That email is already used' : 'Could not create user'); }
}));

// ---------- stations ----------
async function stationRows(u, extra = '', args = []) {
  const ids = await businessIds(u);
  const where = u.role === 'user' ? 'st.user_id=?' : `st.business_id IN (${inq(ids)})`;
  return q(`SELECT st.*, b.name AS business_name, u.first_name, u.last_name FROM stations st
    JOIN businesses b ON b.id=st.business_id JOIN users u ON u.id=st.user_id WHERE ${where} ${extra} ORDER BY b.name, st.label`,
    [...(u.role === 'user' ? [u.id] : ids), ...args]);
}
app.get('/api/stations', requireAuth, wrap(async (req, res) => res.json(await stationRows(req.user))));
app.post('/api/stations', requireAuth, wrap(async (req, res) => {
  const { business_id, label, user_id } = req.body || {};
  if (!label || !(await businessIds(req.user)).includes(+business_id)) return bad(res, 'Pick a business and enter a station name, e.g. "2 of 6"');
  let owner = req.user.id;
  if (user_id && req.user.role !== 'user') {
    if (!(await one('SELECT 1 AS x FROM user_businesses WHERE user_id=? AND business_id=?', [+user_id, +business_id]))) return bad(res, 'That tech is not in this business');
    owner = +user_id;
  }
  const r = await one('INSERT INTO stations(business_id,user_id,label,token) VALUES(?,?,?,?) RETURNING id',
    [+business_id, owner, label.trim(), crypto.randomBytes(12).toString('base64url')]);
  res.json({ id: r.id });
}));
app.get('/api/stations/:id/qr', requireAuth, wrap(async (req, res) => {
  const st = (await stationRows(req.user, 'AND st.id=?', [+req.params.id]))[0];
  if (!st) return bad(res, 'Station not found', 404);
  const url = `${process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`}/s/${st.token}`;
  res.json({ url, label: st.label, business: st.business_name, dataUrl: await QRCode.toDataURL(url, { width: 360, margin: 2 }) });
}));

// ---------- scanning ----------
async function stationByToken(req, res) {
  const st = await one(`SELECT st.*, b.name AS business_name, b.timezone FROM stations st JOIN businesses b ON b.id=st.business_id WHERE st.token=?`, [req.params.token]);
  if (!st || !(await businessIds(req.user)).includes(st.business_id)) { bad(res, 'This station is not available to your account', 404); return null; }
  return st;
}
app.get('/api/scan/:token', requireAuth, wrap(async (req, res) => {
  const st = await stationByToken(req, res); if (!st) return;
  const lp = localParts(st.timezone);
  const today = await q('SELECT kind, local_time FROM entries WHERE station_id=? AND local_date=? ORDER BY id', [st.id, lp.date]);
  res.json({ label: st.label, business: st.business_name, today: lp.date, isSaturday: lp.weekday === 'Sat',
    afterClient: today.filter(e => e.kind === 'after_client').length,
    lastTime: today.length ? today[today.length - 1].local_time : null,
    endOfDayDone: today.some(e => e.kind === 'end_of_day'), weeklyDone: today.some(e => e.kind === 'weekly') });
}));
app.post('/api/scan/:token', requireAuth, wrap(async (req, res) => {
  const st = await stationByToken(req, res); if (!st) return;
  const body = req.body || {}, kind = body.kind || 'after_client';
  if (!['after_client', 'end_of_day', 'weekly'].includes(kind)) return bad(res, 'Unknown entry type');
  const now = new Date(), lp = localParts(st.timezone, now);
  if (kind === 'weekly' && lp.weekday !== 'Sat') return bad(res, 'Weekly cleaning is logged on Saturday');
  if (kind !== 'after_client' && await one('SELECT 1 AS x FROM entries WHERE station_id=? AND local_date=? AND kind=?', [st.id, lp.date, kind]))
    return bad(res, 'Already confirmed for today', 409);
  const last = await one('SELECT scanned_at FROM entries WHERE station_id=? ORDER BY id DESC LIMIT 1', [st.id]);
  if (kind === 'after_client' && !body.force && last && now - new Date(last.scanned_at) < 60000)
    return bad(res, 'Logged less than a minute ago. Tap again to log another.', 409);

  const initials = (req.user.first_name[0] + req.user.last_name[0]).toUpperCase();
  await tx(async t => {
    await t.q('SELECT id FROM stations WHERE id=? FOR UPDATE', [st.id]); // serialize scans per station
    let sheet = await t.one(`SELECT id FROM sheets WHERE station_id=? AND status='open'`, [st.id]);
    if (!sheet) sheet = await t.one('INSERT INTO sheets(station_id) VALUES(?) RETURNING id', [st.id]);
    await t.q('INSERT INTO entries(sheet_id,station_id,user_id,kind,initials,scanned_at,local_date,local_time) VALUES(?,?,?,?,?,?,?,?)',
      [sheet.id, st.id, req.user.id, kind, initials, now.toISOString(), lp.date, lp.time]);
    const c = await t.one('SELECT COUNT(*)::int AS c FROM entries WHERE sheet_id=?', [sheet.id]);
    if (c.c >= CAP) await t.q(`UPDATE sheets SET status='full' WHERE id=?`, [sheet.id]);
  });
  res.json({ ok: true, time: lp.time });
}));

// ---------- sheets ----------
async function loadSheet(req, res) {
  const sh = await one('SELECT * FROM sheets WHERE id=?', [+req.params.id]);
  const st = sh && await one('SELECT * FROM stations WHERE id=?', [sh.station_id]);
  const ok = st && (req.user.role === 'user' ? st.user_id === req.user.id : (await businessIds(req.user)).includes(st.business_id));
  if (!ok) { bad(res, 'Sheet not found', 404); return null; }
  return { sheet: sh, station: st, business: await one('SELECT * FROM businesses WHERE id=?', [st.business_id]),
    tech: await one('SELECT first_name,last_name FROM users WHERE id=?', [st.user_id]),
    entries: await q('SELECT * FROM entries WHERE sheet_id=? ORDER BY id', [sh.id]) };
}
app.get('/api/sheets', requireAuth, wrap(async (req, res) => {
  const u = req.user, ids = await businessIds(u);
  const where = u.role === 'user' ? 'st.user_id=?' : `st.business_id IN (${inq(ids)})`;
  res.json(await q(`SELECT sh.id, sh.status, st.label, b.name AS business_name, u.id AS tech_id, u.first_name, u.last_name,
      (SELECT COUNT(*) FROM entries e WHERE e.sheet_id=sh.id) AS n,
      (SELECT MIN(local_date) FROM entries e WHERE e.sheet_id=sh.id) AS first_date,
      (SELECT MAX(local_date) FROM entries e WHERE e.sheet_id=sh.id) AS last_date
    FROM sheets sh JOIN stations st ON st.id=sh.station_id JOIN businesses b ON b.id=st.business_id JOIN users u ON u.id=st.user_id
    WHERE ${where} ORDER BY u.first_name, u.last_name, sh.id DESC`, u.role === 'user' ? [u.id] : ids));
}));
app.get('/api/sheets/:id/pdf', requireAuth, wrap(async (req, res) => {
  const d = await loadSheet(req, res); if (!d) return;
  res.type('application/pdf').set('Content-Disposition', `inline; filename="log-${d.station.label.replace(/\W+/g, '-')}-${d.sheet.id}.pdf"`);
  renderSheet(res, d);
}));

// ---------- static ----------
app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/s/:token', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

(async () => {
  await init();
  if (!(await one('SELECT 1 AS x FROM users LIMIT 1')) && process.env.SUPERADMIN_EMAIL && process.env.SUPERADMIN_PASSWORD) {
    await q(`INSERT INTO users(email,password_hash,first_name,last_name,role) VALUES(?,?,?,?,'superadmin')`,
      [process.env.SUPERADMIN_EMAIL.toLowerCase(), bcrypt.hashSync(process.env.SUPERADMIN_PASSWORD, 10), 'Super', 'Admin']);
    console.log('Created SuperAdmin', process.env.SUPERADMIN_EMAIL);
  }
  app.listen(process.env.PORT || 3000, () => console.log('Pedicure log running on port', process.env.PORT || 3000));
})().catch(e => { console.error('Startup failed:', e); process.exit(1); });

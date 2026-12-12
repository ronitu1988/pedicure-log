const jwt = require('jsonwebtoken');
const db = require('./db');
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const sign = u => jwt.sign({ id: u.id }, SECRET, { expiresIn: '30d' });
function requireAuth(req, res, next) {
  try {
    const { id } = jwt.verify(req.cookies.token, SECRET);
    const u = db.prepare('SELECT id,email,first_name,last_name,role FROM users WHERE id=? AND active=1').get(id);
    if (!u) throw new Error('no user');
    req.user = u; next();
  } catch { res.status(401).json({ error: 'Not logged in' }); }
}
// Every permission check in the app comes down to "which businesses can this person see?"
function businessIds(u) {
  const q = u.role === 'superadmin' ? db.prepare('SELECT id FROM businesses').all()
    : u.role === 'owner' ? db.prepare('SELECT id FROM businesses WHERE owner_id=?').all(u.id)
    : db.prepare('SELECT business_id AS id FROM user_businesses WHERE user_id=?').all(u.id);
  return q.map(r => r.id);
}
const inq = ids => ids.map(() => '?').join(',') || 'NULL';
module.exports = { sign, requireAuth, businessIds, inq };

const jwt = require('jsonwebtoken');
const { q, one } = require('./db');
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const sign = u => jwt.sign({ id: u.id }, SECRET, { expiresIn: '30d' });

async function requireAuth(req, res, next) {
  let u = null;
  try {
    const { id } = jwt.verify(req.cookies.token, SECRET);
    u = await one('SELECT id,email,first_name,last_name,role FROM users WHERE id=? AND active=1', [id]);
  } catch { /* fall through */ }
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  req.user = u; next();
}
// Every permission check comes down to "which businesses can this person see?"
async function businessIds(u) {
  const rows = u.role === 'superadmin' ? await q('SELECT id FROM businesses')
    : u.role === 'owner' ? await q('SELECT id FROM businesses WHERE owner_id=?', [u.id])
    : await q('SELECT business_id AS id FROM user_businesses WHERE user_id=?', [u.id]);
  return rows.map(r => r.id);
}
const inq = ids => ids.map(() => '?').join(',') || 'NULL';
module.exports = { sign, requireAuth, businessIds, inq };

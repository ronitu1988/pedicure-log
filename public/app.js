const app = document.getElementById('app');
let me = null, tab = 'sheets';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function api(url, method = 'GET', body) {
  const r = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong'), { status: r.status });
  return j;
}
const form = f => Object.fromEntries(new FormData(f));
const msg = (el, text, ok) => { el.innerHTML = text ? `<div class="msg ${ok ? 'ok' : 'err'}">${esc(text)}</div>` : ''; };

async function boot() {
  try { me = (await api('/me')).user; } catch { me = null; }
  const m = location.pathname.match(/^\/s\/(.+)$/);
  if (!me) return loginView();
  m ? scanView(m[1]) : dashView();
}

function loginView() {
  app.innerHTML = `<main><h1>Pedicure cleaning log</h1><p>Log in to record cleanings.</p>
    <form id="f"><label>Email</label><input name="email" type="email" autocomplete="username" required>
    <label>Password</label><input name="password" type="password" autocomplete="current-password" required>
    <div id="m"></div><button>Log in</button></form></main>`;
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    try { await api('/login', 'POST', form(e.target)); boot(); } catch (er) { msg(document.getElementById('m'), er.message); }
  };
}

const topbar = () => `<header class="top"><strong>${esc(me.first_name)} ${esc(me.last_name)} (${me.role})</strong><button id="out">Log out</button></header>`;
function bindOut() { document.getElementById('out').onclick = async () => { await api('/logout', 'POST'); location.href = '/'; }; }

// ----- scan screen (opened from a station QR code) -----
async function scanView(token, note) {
  let s;
  try { s = await api('/scan/' + token); } catch (e) { app.innerHTML = topbar() + `<main><div class="msg err">${esc(e.message)}</div><a href="/">Go to my sheets</a></main>`; return bindOut(); }
  app.innerHTML = topbar() + `<main><h1>Chair/Tub ${esc(s.label)}</h1><p>${esc(s.business)}<br>Today: ${s.afterClient} cleaning${s.afterClient === 1 ? '' : 's'} logged${s.lastTime ? ', last at ' + esc(s.lastTime) : ''}</p>
    <div id="m">${note ? `<div class="msg ok">${esc(note)}</div>` : ''}</div>
    <button class="big" data-k="after_client">Log cleaning after client</button>
    <button class="alt" data-k="end_of_day" ${s.endOfDayDone ? 'disabled' : ''}>${s.endOfDayDone ? 'End of day confirmed' : 'Confirm end-of-day cleaning'}</button>
    ${s.isSaturday ? `<button class="alt" data-k="weekly" ${s.weeklyDone ? 'disabled' : ''}>${s.weeklyDone ? 'Weekly cleaning confirmed' : 'Confirm weekly cleaning'}</button>` : ''}
    <p><a href="/">My sheets</a></p></main>`;
  bindOut();
  app.querySelectorAll('button[data-k]').forEach(b => b.onclick = async () => {
    const send = force => api('/scan/' + token, 'POST', { kind: b.dataset.k, force });
    try { const r = await send(false); scanView(token, `Logged at ${r.time}`); }
    catch (e) {
      if (e.status === 409 && b.dataset.k === 'after_client') { if (confirm(e.message)) { const r = await send(true); scanView(token, `Logged at ${r.time}`); } }
      else msg(document.getElementById('m'), e.message);
    }
  });
}

// ----- dashboard -----
function dashView() {
  const tabs = [['sheets', 'Sheets'], ['stations', 'Stations & QR']];
  if (me.role !== 'user') tabs.push(['team', 'Team']);
  if (me.role === 'owner' || me.role === 'superadmin') tabs.push(['biz', 'Businesses']);
  app.innerHTML = topbar() + `<main><nav>${tabs.map(([k, l]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</nav><div id="v"></div></main>`;
  bindOut();
  app.querySelectorAll('nav button').forEach(b => b.onclick = () => { tab = b.dataset.t; dashView(); });
  ({ sheets: sheetsTab, stations: stationsTab, team: teamTab, biz: bizTab })[tab](document.getElementById('v'));
}

async function sheetsTab(v) {
  const rows = await api('/sheets');
  if (!rows.length) return v.innerHTML = '<div class="empty">No sheets yet. A sheet starts with the first scan of a station QR code.</div>';
  let html = '', last = null;
  rows.forEach(r => {
    const who = `${r.first_name} ${r.last_name}`;
    if (me.role !== 'user' && who !== last) { html += `<div class="group">${esc(who)}</div>`; last = who; }
    html += `<div class="row"><div><strong>Chair/Tub ${esc(r.label)}</strong> · ${esc(r.business_name)}<small>${r.n} entries · ${r.first_date || ''} to ${r.last_date || ''} · ${r.status === 'full' ? 'Full' : 'In use'}</small></div>
      <a href="/api/sheets/${r.id}/pdf" target="_blank" rel="noopener">View PDF</a></div>`;
  });
  v.innerHTML = html;
}

async function stationsTab(v) {
  const [sts, biz] = await Promise.all([api('/stations'), api('/businesses')]);
  v.innerHTML = `<div id="list">${sts.length ? sts.map(s => `<div class="row"><div><strong>${esc(s.label)}</strong> · ${esc(s.business_name)}<small>${esc(s.first_name)} ${esc(s.last_name)}</small></div><button data-q="${s.id}">Show QR</button></div>`).join('') : '<div class="empty">No stations yet. Add one below, then print its QR code and stick it on the chair.</div>'}</div>
    <div id="qr"></div><h2>Add a station</h2>
    <form id="f"><label>Business</label><select name="business_id">${biz.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
    <label>Chair/tub label</label><input name="label" placeholder="2 of 6" required><div id="m"></div><button>Create station</button></form>`;
  v.querySelectorAll('[data-q]').forEach(b => b.onclick = async () => {
    const q = await api(`/stations/${b.dataset.q}/qr`);
    document.getElementById('qr').innerHTML = `<div class="card qr"><h2>${esc(q.business)} · Chair/Tub ${esc(q.label)}</h2><img src="${q.dataUrl}" alt="QR code"><p>${esc(q.url)}</p><button class="noprint" onclick="window.print()">Print</button></div>`;
    document.getElementById('qr').scrollIntoView();
  });
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    try { await api('/stations', 'POST', form(e.target)); stationsTab(v); } catch (er) { msg(document.getElementById('m'), er.message); }
  };
}

async function teamTab(v) {
  const [users, biz] = await Promise.all([api('/users'), api('/businesses')]);
  const roles = { superadmin: ['owner', 'admin', 'user'], owner: ['admin', 'user'], admin: ['user'] }[me.role];
  v.innerHTML = users.map(u => `<div class="row"><div><strong>${esc(u.first_name)} ${esc(u.last_name)}</strong><small>${esc(u.email)} · ${u.role}</small></div></div>`).join('') +
    `<h2>Add a team member</h2><form id="f"><label>First name</label><input name="first_name" required><label>Last name</label><input name="last_name" required>
    <label>Email</label><input name="email" type="email" required><label>Temporary password (8+ characters)</label><input name="password" minlength="8" required>
    <label>Role</label><select name="role">${roles.map(r => `<option>${r}</option>`).join('')}</select>
    <label>Businesses (not needed for owners)</label><select name="business_ids" multiple size="${Math.min(4, biz.length || 1)}">${biz.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
    <div id="m"></div><button>Create account</button></form>`;
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    const d = form(e.target); d.business_ids = [...e.target.business_ids.selectedOptions].map(o => +o.value);
    try { await api('/users', 'POST', d); teamTab(v); } catch (er) { msg(document.getElementById('m'), er.message); }
  };
}

async function bizTab(v) {
  const biz = await api('/businesses');
  const owners = me.role === 'superadmin' ? (await api('/users')).filter(u => u.role === 'owner') : [];
  v.innerHTML = (biz.length ? biz.map(b => `<div class="row"><div><strong>${esc(b.name)}</strong><small>License ${esc(b.license_number)} · ${esc(b.timezone)}</small></div></div>`).join('') : '<div class="empty">No businesses yet.</div>') +
    `<h2>Add a business</h2><form id="f"><label>Name of establishment</label><input name="name" required>
    <label>License number</label><input name="license_number" required><label>Time zone</label><input name="timezone" value="America/Los_Angeles">
    ${me.role === 'superadmin' ? `<label>Owner</label><select name="owner_id">${owners.map(o => `<option value="${o.id}">${esc(o.first_name)} ${esc(o.last_name)}</option>`).join('')}</select>` : ''}
    <div id="m"></div><button>Create business</button></form>`;
  document.getElementById('f').onsubmit = async e => {
    e.preventDefault();
    try { await api('/businesses', 'POST', form(e.target)); bizTab(v); } catch (er) { msg(document.getElementById('m'), er.message); }
  };
}
boot();

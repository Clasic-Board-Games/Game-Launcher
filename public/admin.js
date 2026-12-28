// Admin panel: families, accounts, game usage, who's on, live server load. No build step.
import { initLinks, loadConnections, familyLinks, pickCell, friendsCell, drawBar, changeLog, linksClick, linksChange } from './admin-links.js';

const $view = document.getElementById('view');
const $nav = document.getElementById('nav');
const $dialog = document.getElementById('dialog');
const $toasts = document.getElementById('toasts');
const $live = document.getElementById('liveDot');

const S = { colors: [], families: [], users: [], filters: { q: '', family: '', status: '' }, timer: null, updSel: null, updAttention: 0 };

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = (name) => esc((name || '?').trim().charAt(0).toUpperCase());
const av = (u, size = 30) => `<span class="av" aria-hidden="true" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px;background:${esc(u.color)}">${initial(u.name)}</span>`;
const n = (v) => Number(v || 0).toLocaleString('en-US');
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const roleLabel = { parent: 'Parent', player: 'Player', kid: 'Kid', guest: 'Guest' };
const statusLabel = { online: 'Online', away: 'Away', lobby: 'In a lobby', playing: 'Playing', watching: 'Watching', offline: 'Offline' };

function bytes(v) {
  if (v == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let x = v;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return `${x >= 10 || i === 0 ? Math.round(x) : x.toFixed(1)} ${u[i]}`;
}
function ago(ms) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return new Date(ms).toLocaleDateString();
}
function duration(sec) {
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

async function api(method, url, body) {
  const res = await fetch('/api/admin' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: res.status });
  return data;
}
function toast(text, error = false) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.textContent = text;
  $toasts.append(el);
  setTimeout(() => el.remove(), 4500);
}
const presenceBadge = (p) => {
  const st = p?.status || 'offline';
  return `<span class="row" style="gap:6px"><span class="dot ${st}"></span><span>${esc(statusLabel[st] || st)}${p?.gameName ? ` · ${esc(p.gameName)}` : ''}</span></span>`;
};
function meter(label, used, total, text) {
  const p = Math.max(0, Math.min(100, total ? (100 * used) / total : used));
  return `<div class="meter"><div class="meter-top"><span>${esc(label)}</span><span class="num">${text ?? `${Math.round(p)}%`}</span></div>
    <div class="bar ${p >= 90 ? 'hot' : p >= 70 ? 'warn' : ''}"><span style="width:${p.toFixed(1)}%"></span></div></div>`;
}
function spark(values, { max, color = '#0F766E', fill = '#0F766E22' } = {}) {
  if (values.length < 2) return '<svg class="spark"></svg>';
  const top = max ?? Math.max(1, ...values);
  const W = 300; const H = 64;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, H - 4 - (Math.min(v, top) / top) * (H - 8)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="${line} L${W} ${H} L0 ${H} Z" fill="${fill}"/><path d="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}

// ---------- navigation ----------
const ICONS = {
  overview: '<path d="M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z" fill="currentColor"/>',
  live: '<circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4M3.5 3.5a12 12 0 0 0 0 17M20.5 3.5a12 12 0 0 1 0 17" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/>',
  users: '<circle cx="9" cy="8" r="4" fill="currentColor"/><path d="M1 21a8 8 0 0 1 16 0z" fill="currentColor"/><circle cx="18" cy="7" r="3" fill="currentColor" opacity=".6"/><path d="M17 13a6 6 0 0 1 6 8h-4a10 10 0 0 0-2-8z" fill="currentColor" opacity=".6"/>',
  families: '<path d="M12 3 2 11h3v9h5v-6h4v6h5v-9h3z" fill="currentColor"/>',
  games: '<rect x="2" y="7" width="20" height="11" rx="5" fill="currentColor"/><path d="M7 10v5M4.5 12.5h5" stroke="#1F2340" stroke-width="2"/><circle cx="16" cy="11" r="1.4" fill="#1F2340"/><circle cx="18.5" cy="13.5" r="1.4" fill="#1F2340"/>',
  updates: '<path d="M20 12a8 8 0 1 1-2.3-5.6" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M20 3v5h-5" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
 casino: '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3" stroke="currentColor" stroke-width="2"/>',
  server: '<rect x="3" y="3" width="18" height="7" rx="2" fill="currentColor"/><rect x="3" y="14" width="18" height="7" rx="2" fill="currentColor"/><circle cx="7" cy="6.5" r="1.3" fill="#1F2340"/><circle cx="7" cy="17.5" r="1.3" fill="#1F2340"/>',
};
const PAGES = [
  ['overview', 'Overview', '/admin'],
  ['live', 'Live now', '/admin/live'],
  ['users', 'Players', '/admin/users'],
  ['families', 'Families', '/admin/families'],
  ['games', 'Games', '/admin/games'],
  ['casino', 'Casino chips', '/admin/casino'],
  ['server', 'Server load', '/admin/server'],
  ['updates', 'Updates', '/admin/updates'],
];
const pageFns = { overview: pageOverview, live: pageLive, users: pageUsers, families: pageFamilies, games: pageGames, casino: pageCasino, server: pageServer, updates: pageUpdates };
let current = 'overview';
let onlineCount = null;

function renderNav() {
  $nav.innerHTML = PAGES.map(([id, label, href]) => `<a href="${href}" data-page="${id}"${id === current ? ' class="on" aria-current="page"' : ''}>
    <svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${label}${id === 'live' && onlineCount ? `<span class="count">${onlineCount}</span>` : ''}${id === 'updates' && S.updAttention ? `<span class="count">${S.updAttention}</span>` : ''}</a>`).join('');
}
function pageFromPath() {
  const seg = location.pathname.replace(/^\/admin\/?/, '').split('/')[0];
  return pageFns[seg] ? seg : 'overview';
}
function go(href) { history.pushState(null, '', href); route(); }
window.addEventListener('popstate', () => route());
$nav.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-page]');
  if (!a) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

async function route({ quiet = false } = {}) {
  current = pageFromPath();
  renderNav();
  if (current !== 'users') drawBar(false);
  clearInterval(S.timer);
  try {
    await pageFns[current]({ quiet });
    $live.classList.remove('off');
  } catch (e) {
    if (e.status === 401 || e.status === 403) return denied(e.status);
    if (e.status === 423) return lockScreen();
    $live.classList.add('off');
    if (!quiet) $view.innerHTML = `<div class="card"><h2>Couldn’t load this page</h2><p class="muted">${esc(e.message)}</p></div>`;
  }
  // Live pages refresh themselves (paused while a dialog is open).
  const every = { overview: 15000, live: 5000, server: 5000, games: 30000, updates: 5000 }[current];
  if (every) S.timer = setInterval(() => { if ($dialog.hidden && !document.hidden) route({ quiet: true }); }, every);
}

// ---------- lock screen ----------
let lockMode = 'account';
async function lockScreen(message) {
  clearInterval(S.timer);
  closeDialog();
  try { lockMode = (await api('GET', '/status')).mode; } catch { /* keep the last mode */ }
  document.body.classList.add('locked');
  $view.innerHTML = `<form class="card denied lock" id="unlockForm" novalidate>
    <div class="lock-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="30" height="30"><rect x="4" y="10" width="16" height="11" rx="3" fill="currentColor"/><path d="M8 10V7a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="2.4" fill="none"/></svg></div>
    <h1>Admin panel is locked</h1>
    <p class="muted">${lockMode === 'shared' ? 'Enter the admin password.' : 'Enter your account password to unlock it.'} It stays unlocked for 4 hours on this device, or until you lock it or sign out.</p>
    <label class="field" style="text-align:left">Password<input type="password" name="password" autocomplete="${lockMode === 'shared' ? 'off' : 'current-password'}" required></label>
    ${message ? `<p class="lock-err">${esc(message)}</p>` : ''}
    <button class="btn primary" type="submit" style="justify-content:center">Unlock</button>
    <a class="tiny" href="/">Back to games</a></form>`;
  const form = document.getElementById('unlockForm');
  form.password.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button'); btn.disabled = true;
    try {
      await api('POST', '/unlock', { password: form.password.value });
      document.body.classList.remove('locked');
      route();
    } catch (err) {
      if (err.status === 401 || err.status === 429) return lockScreen(err.message);
      toast(err.message, true); btn.disabled = false;
    }
  };
}
document.getElementById('lockBtn').onclick = async () => {
  try { await api('POST', '/lock'); } catch { /* already locked */ }
  lockScreen();
};

function denied(status) {
  document.querySelector('.side').hidden = true;
  $view.innerHTML = `<div class="card denied"><h1>${status === 401 ? 'Sign in first' : 'Admins only'}</h1>
    <p class="muted">${status === 401 ? 'Sign in to the game site with an admin account, then come back here.' : 'This account isn’t a site admin. The first parent account is admin automatically; others can be added from the Players page or with ADMIN_EMAILS on the server.'}</p>
    <a class="btn primary" href="/">Go to the game site</a></div>`;
}

const head = (title, sub, actions = '') => `<div class="head"><div><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div><span class="spacer"></span>${actions}</div>`;

// ---------- Overview ----------
async function pageOverview() {
  const d = await api('GET', '/overview');
  const t = d.totals;
  onlineCount = t.online; renderNav();
  const l = d.load;
  $view.innerHTML = `${head('Overview', 'Everything across every family on this server.')}
  <div class="grid g4">
    <div class="card stat accent"><div class="label">Online now</div><div class="value num">${n(t.online)}</div><div class="sub">${n(t.playing)} playing · ${n(t.rooms)} open room${t.rooms === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="label">Players</div><div class="value num">${n(t.users)}</div><div class="sub">${n(t.active7d)} active this week${t.pending ? ` · <b>${n(t.pending)} waiting</b>` : ''}</div></div>
    <div class="card stat"><div class="label">Games played</div><div class="value num">${n(t.plays7d)}</div><div class="sub">this week · ${n(t.playsToday)} today · ${n(t.playsAllTime)} all time</div></div>
    <div class="card stat"><div class="label">Families</div><div class="value num">${n(t.families)}</div><div class="sub">${n(t.launches7d)} game launches this week</div></div>
  </div>
  <div class="grid g21" style="margin-top:16px">
    <div class="card">
      <div class="row"><h2>Last 14 days</h2><span class="spacer"></span>
        <div class="legend"><span><i style="background:#0F766E"></i>Games finished</span><span><i style="background:#F5C46B"></i>Games opened</span><span><i style="background:#1F2340"></i>Active players</span></div></div>
      ${activityChart(d.days)}
    </div>
    <div class="card">
      <div class="row"><h2>Server</h2><span class="spacer"></span><a class="tiny" href="/admin/server" data-go>Details →</a></div>
      <div class="grid" style="gap:14px">
        ${meter('CPU', l.cpu, 100)}
        ${meter('Memory', l.memUsed, l.memTotal, `${bytes(l.memUsed)} / ${bytes(l.memTotal)}`)}
        ${l.disk ? meter('Disk', l.disk.used, l.disk.total, `${bytes(l.disk.used)} / ${bytes(l.disk.total)}`) : ''}
        <div class="muted tiny">Load average ${l.load1} on ${l.cpus} core${l.cpus === 1 ? '' : 's'}</div>
      </div>
    </div>
  </div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><h2>Most played (30 days)</h2>
      ${d.topGames.length ? d.topGames.map((g) => `<div class="hbar"><span>${esc(g.name)}</span><div class="bar"><span style="width:${pct(g.plays, d.topGames[0].plays)}%"></span></div><span class="num">${n(g.plays)}</span></div>`).join('') : '<div class="empty">No finished games yet.</div>'}
    </div>
    <div class="card"><h2>Recent games</h2>
      ${d.recent.length ? `<div class="table-wrap"><table><tbody>${d.recent.map((m) => `<tr>
        <td><b>${esc(m.game)}</b><div class="tiny muted">${esc(m.family)} · ${m.minutes} min${m.ranked ? '' : ' · casual'}</div></td>
        <td><div class="avs">${m.players.map((p) => av(p, 26)).join('')}</div></td>
        <td class="tiny">${m.players.find((p) => p.winner) ? `🏆 ${esc(m.players.find((p) => p.winner).name)}` : ''}</td>
        <td class="tiny muted" style="text-align:right">${ago(m.endedAt)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nothing played yet.</div>'}
    </div>
  </div>`;
}

function activityChart(days) {
  const W = 700; const H = 190; const padB = 22; const padT = 10;
  const max = Math.max(1, ...days.map((d) => Math.max(d.plays + d.launches, d.active)));
  const slot = W / days.length; const bw = Math.min(26, slot * 0.55);
  const y = (v) => H - padB - (v / max) * (H - padB - padT);
  let bars = ''; let labels = '';
  days.forEach((d, i) => {
    const x = i * slot + (slot - bw) / 2;
    const yp = y(d.plays); const yl = y(d.plays + d.launches);
    bars += `<rect x="${x}" y="${yp}" width="${bw}" height="${H - padB - yp}" rx="3" fill="#0F766E"><title>${d.day}: ${d.plays} finished</title></rect>`;
    if (d.launches) bars += `<rect x="${x}" y="${yl}" width="${bw}" height="${yp - yl}" rx="3" fill="#F5C46B"><title>${d.day}: ${d.launches} opened</title></rect>`;
    if (i % 2 === (days.length - 1) % 2) labels += `<text x="${i * slot + slot / 2}" y="${H - 5}" text-anchor="middle" font-size="11" fill="#5F6483">${d.day.slice(5).replace('-', '/')}</text>`;
  });
  const line = days.map((d, i) => `${i ? 'L' : 'M'}${(i * slot + slot / 2).toFixed(1)} ${y(d.active).toFixed(1)}`).join(' ');
  const dots = days.map((d, i) => `<circle cx="${i * slot + slot / 2}" cy="${y(d.active)}" r="3.5" fill="#1F2340"><title>${d.day}: ${d.active} active</title></circle>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Games and active players per day">
    <line x1="0" x2="${W}" y1="${H - padB}" y2="${H - padB}" stroke="#EADFCB"/>${bars}<path d="${line}" fill="none" stroke="#1F2340" stroke-width="2"/>${dots}${labels}</svg>`;
}

// ---------- Live ----------
async function pageLive() {
  const d = await api('GET', '/live');
  onlineCount = d.people.length; renderNav();
  $view.innerHTML = `${head('Live now', 'Who’s on the site right now and every open room. Refreshes every 5 seconds.')}
  <div class="grid g2">
    <div class="card"><h2>${n(d.people.length)} online</h2>
      ${d.people.length ? `<div class="table-wrap"><table><thead><tr><th>Player</th><th>Family</th><th>Doing</th><th>Devices</th></tr></thead><tbody>
      ${d.people.map((p) => `<tr><td><div class="who">${av(p)}<b>${esc(p.name)}</b></div></td><td>${esc(p.family)}</td><td>${presenceBadge(p.presence)}${p.presence.roomCode ? ` <span class="code">${esc(p.presence.roomCode)}</span>` : ''}</td><td class="num">${p.devices}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">Nobody is online.</div>'}
    </div>
    <div class="card"><h2>${n(d.rooms.length)} room${d.rooms.length === 1 ? '' : 's'} in the launcher</h2>
      ${d.rooms.length ? `<div class="table-wrap"><table><thead><tr><th>Room</th><th>Game</th><th>Status</th><th>Seats</th><th>Last move</th></tr></thead><tbody>
      ${d.rooms.map((r) => `<tr><td><span class="code">${esc(r.code)}</span><div class="tiny muted">${esc(r.family || '')}</div></td><td>${esc(r.game)}</td>
        <td><span class="badge ${r.status === 'playing' ? 'amber' : r.status === 'lobby' ? 'teal' : ''}">${esc(r.status)}</span></td>
        <td><div class="avs">${r.seats.map((s) => av(s, 26)).join('')}</div></td><td class="tiny muted">${ago(r.lastActivity)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No open rooms. External games (Skyline, Iron Horizon, Low Tide, Tantrum) keep their own tables; people playing them show as “Playing” on the left.</div>'}
    </div>
  </div>`;
}

// ---------- Users ----------
async function loadUsers() {
  const [u, f] = await Promise.all([api('GET', '/users'), api('GET', '/families')]);
  S.users = u.users; S.colors = u.colors; S.families = f.families; S.library = f.library;
  await loadConnections();
}
async function pageUsers({ quiet } = {}) {
  if (!quiet) await loadUsers();
  const q = new URLSearchParams(location.search);
  if (q.has('family')) S.filters.family = q.get('family');
  renderUsers();
}
function renderUsers() {
  const f = S.filters;
  const list = S.users.filter((u) => {
    if (f.q && !`${u.name} ${u.email || ''} ${u.family.name}`.toLowerCase().includes(f.q.toLowerCase())) return false;
    if (f.family && String(u.family.id) !== f.family) return false;
    if (f.status === 'online' && u.presence.status === 'offline') return false;
    if (f.status === 'pending' && u.status !== 'pending') return false;
    if (f.status === 'off' && !u.disabled) return false;
    if (f.status === 'admin' && !u.admin) return false;
    return true;
  });
  $view.innerHTML = `${head('Players', `${n(S.users.length)} accounts in ${n(S.families.length)} famil${S.families.length === 1 ? 'y' : 'ies'}. Click someone to edit them. Tick two or more to make them friends.`, '<button class="btn primary" data-act="add-user">+ Add a player</button>')}
  <div class="filters">
    <input type="search" id="fq" placeholder="Search name, email, family" value="${esc(f.q)}">
    <select id="ff"><option value="">All families</option>${S.families.map((x) => `<option value="${x.id}"${String(x.id) === f.family ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
    <select id="fs">${[['', 'Everyone'], ['online', 'Online now'], ['pending', 'Waiting for approval'], ['off', 'Switched off'], ['admin', 'Admins']].map(([v, l]) => `<option value="${v}"${v === f.status ? ' selected' : ''}>${l}</option>`).join('')}</select>
  </div>
  <div class="card table-wrap">${list.length ? `<table><thead><tr><th><span class="sr">Pick</span></th><th>Player</th><th>Friends</th><th>Family</th><th>Type</th><th>Status</th><th>Now</th><th>Games</th><th>Active days (30)</th><th>Last seen</th></tr></thead><tbody>
  ${list.map((u) => `<tr class="click${S.sel.has(u.id) ? ' sel' : ''}" data-user="${u.id}">
    ${pickCell(u)}<td><div class="who">${av(u)}<div><b>${esc(u.name)}</b>${u.admin ? ' <span class="badge ink">Admin</span>' : ''}<div class="tiny muted">${esc(u.email || (u.hasPin ? 'PIN sign-in' : ''))}</div></div></div></td>${friendsCell(u)}
    <td>${esc(u.family.name)}</td><td>${roleLabel[u.role]}</td>
    <td>${u.disabled ? '<span class="badge rose">Switched off</span>' : u.status === 'pending' ? '<span class="badge amber">Waiting</span>' : '<span class="badge green">Active</span>'}</td>
    <td>${presenceBadge(u.presence)}</td><td class="num">${n(u.plays)}</td><td class="num">${n(u.activeDays30)}</td><td class="tiny muted">${u.presence.status !== 'offline' ? 'now' : ago(u.lastSeen || u.lastSignIn)}</td></tr>`).join('')}
  </tbody></table>` : '<div class="empty">No one matches.</div>'}</div>${changeLog()}`;
  drawBar(true);
  const fq = document.getElementById('fq');
  fq.oninput = () => { f.q = fq.value; const pos = fq.selectionStart; renderUsers(); const el = document.getElementById('fq'); el.focus(); el.setSelectionRange(pos, pos); };
  document.getElementById('ff').onchange = (e) => { f.family = e.target.value; history.replaceState(null, '', f.family ? `/admin/users?family=${f.family}` : '/admin/users'); renderUsers(); };
  document.getElementById('fs').onchange = (e) => { f.status = e.target.value; renderUsers(); };
}

// ---------- casino chips ----------
// Paper Moon play chips: every wallet, what it owes the bank, and admin grants (reason required, logged).
async function pageCasino() {
  const d = await api('GET', '/casino');
  S.casino = d;
  renderCasino();
}
function renderCasino() {
  const d = S.casino; const t = d.totals;
  const q = (S.casinoQ || '').toLowerCase();
  const list = d.wallets.filter((w) => !q || `${w.name} ${w.family}`.toLowerCase().includes(q));
  $view.innerHTML = `${head('Casino chips', 'Paper Moon play chips. Add chips to anyone’s wallet. Every grant needs a reason and is logged below.', '<button class="btn primary" data-act="grant">+ Add chips</button>')}
  <div class="grid g4">
    <div class="card stat accent"><div class="label">Chips in wallets</div><div class="value num">${n(t.chips)}</div><div class="sub">across ${n(t.wallets)} wallet${t.wallets === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="label">Owed to the bank</div><div class="value num">${n(t.owed)}</div><div class="sub">${n(t.loaners)} player${t.loaners === 1 ? '' : 's'} with a loan out</div></div>
    <div class="card stat"><div class="label">Admin grants, 7 days</div><div class="value num">${n(t.grants7d)}</div><div class="sub">${n(t.grantCount7d)} grant${t.grantCount7d === 1 ? '' : 's'}</div></div>
    <div class="card stat"><div class="label">Free chips, 24 h</div><div class="value num">${n(t.free24h)}</div><div class="sub">welcome, top-ups, rescues and streaks</div></div>
  </div>
  <div class="grid g21" style="margin-top:16px">
    <div class="card"><div class="row" style="margin-bottom:10px"><h2 style="margin:0">Wallets</h2><span class="spacer"></span><input type="search" id="cq" placeholder="Search name or family" value="${esc(S.casinoQ || '')}" style="max-width:240px"></div>
      <div class="table-wrap">${list.length ? `<table><thead><tr><th>Player</th><th style="text-align:right">Wallet</th><th style="text-align:right">Loan owed</th><th>Last grant</th><th></th></tr></thead><tbody>
      ${list.map((w) => `<tr><td><div class="who">${av(w)}<div><b>${esc(w.name)}</b>${w.allowed ? '' : ' <span class="badge">Casino off</span>'}${w.disabled ? ' <span class="badge rose">Switched off</span>' : ''}<div class="tiny muted">${esc(w.family)}</div></div></div></td>
        <td class="num" style="text-align:right;font-weight:800">${w.chips == null ? '<span class="muted tiny">not opened yet</span>' : n(w.chips)}</td>
        <td class="num" style="text-align:right">${w.owed ? `<b style="color:var(--rose)">${n(w.owed)}</b>` : '<span class="muted">none</span>'}</td>
        <td class="tiny muted">${w.lastGrant ? ago(w.lastGrant) : 'never'}</td>
        <td style="text-align:right">${w.allowed && !w.disabled ? `<button class="btn small" style="background:var(--teal-soft);color:var(--teal);white-space:nowrap" data-act="grant" data-id="${w.id}">Add chips</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">No one matches.</div>'}</div></div>
    <div class="card"><h2 style="margin-bottom:4px">Audit log</h2><p class="tiny muted" style="margin:0 0 6px">Every admin grant, newest first. Entries can’t be edited or deleted.</p>
      ${d.grants.length ? d.grants.map((g) => `<div style="padding:10px 0;border-bottom:1px solid var(--line-2)"><div><b>${esc(g.userName || 'Deleted account')}</b> <span class="muted">got</span> <b style="color:var(--green)">+${n(g.amount)}</b></div>
        <div>“${esc(g.reason)}”</div><div class="tiny muted">by ${esc(g.adminName || 'a removed admin')} · ${new Date(g.at).toLocaleString()} · wallet ${n(g.before)} → ${n(g.after)}</div></div>`).join('') : '<div class="empty">No grants yet.</div>'}
    </div>
  </div>`;
  const cq = document.getElementById('cq');
  cq.oninput = () => { S.casinoQ = cq.value; const pos = cq.selectionStart; renderCasino(); const el = document.getElementById('cq'); el.focus(); el.setSelectionRange(pos, pos); };
  $view.querySelectorAll('[data-act="grant"]').forEach((b) => { b.onclick = () => grantDialog(b.dataset.id ? Number(b.dataset.id) : null); });
}
function grantDialog(userId) {
  const people = S.casino.wallets.filter((w) => w.allowed && !w.disabled);
  if (!people.length) return toast('Nobody can use the casino yet.', true);
  const pick = userId ?? people[0].id;
  const amounts = [1000, 5000, 10000, 25000, 50000];
  const reasons = ['Make up for a bug', 'Birthday bonus', 'Contest prize', 'Family night winner'];
  openDialog(`<h2>Add chips</h2>
    <label class="field">Player<select name="userId" id="gWho">${people.map((w) => `<option value="${w.id}"${w.id === pick ? ' selected' : ''}>${esc(w.name)} · ${esc(w.family)}</option>`).join('')}</select></label>
    <div class="field"><b class="tiny">Amount</b><div class="row" style="gap:6px">${amounts.map((a) => `<button type="button" class="btn small" data-amt="${a}">${n(a)}</button>`).join('')}</div>
      <input name="amount" id="gAmt" type="number" min="1" max="${S.casino.grantMax}" step="1" value="5000" required aria-label="Chips to add"></div>
    <label class="field">Reason (required; admins only, in the audit log)<input name="reason" id="gWhy" maxlength="200" required placeholder="e.g. Lost chips when the table crashed"></label>
    <div class="row" style="gap:6px;margin-top:-6px">${reasons.map((r) => `<button type="button" class="btn small" data-why="${esc(r)}">${esc(r)}</button>`).join('')}</div>
    <div class="card" style="padding:12px 14px;background:var(--cream)"><div class="row"><span id="gNowL"></span><span class="spacer"></span><b class="num" id="gNow"></b></div>
      <div class="row"><span>After this grant</span><span class="spacer"></span><b class="num" style="color:var(--green)" id="gAfter"></b></div>
      <div class="tiny muted" style="margin-top:6px">Chips go to the wallet, not toward a loan. Silent: nobody is told, the player included, and it isn’t in their chip history. Only admins see it here.</div></div>
    <div class="row"><span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit" id="gGo">Add chips</button></div>`,
  async (v) => {
    if (!String(v.reason || '').trim()) throw new Error('Add a reason. It goes in the audit log.');
    const who = people.find((w) => w.id === Number(v.userId));
    const r = await api('POST', '/casino/grant', { userId: Number(v.userId), amount: Number(v.amount), reason: v.reason });
    closeDialog();
    toast(`Added ${n(r.amount)} chips to ${who ? who.name : 'their'}’s wallet.`);
    await pageCasino();
  },
  (form) => {
    const who = form.querySelector('#gWho'); const amt = form.querySelector('#gAmt'); const why = form.querySelector('#gWhy');
    const upd = () => {
      const w = people.find((x) => x.id === Number(who.value)); const a = Math.max(0, Math.trunc(Number(amt.value) || 0));
      form.querySelector('#gNowL').textContent = `${w.name}’s wallet now`;
      form.querySelector('#gNow').textContent = w.chips == null ? 'not opened yet' : n(w.chips);
      form.querySelector('#gAfter').textContent = n((w.chips ?? 10000) + a);
      form.querySelector('#gGo').textContent = `Add ${n(a)} chips to ${w.name}`;
    };
    form.querySelectorAll('[data-amt]').forEach((b) => { b.onclick = () => { amt.value = b.dataset.amt; upd(); }; });
    form.querySelectorAll('[data-why]').forEach((b) => { b.onclick = () => { why.value = b.dataset.why; upd(); }; });
    who.onchange = upd; amt.oninput = upd; why.oninput = upd;
    upd();
  });
}

function swatches(selected) {
  return `<div class="swatches">${S.colors.map((c) => `<label><input type="radio" name="color" value="${c}"${c === selected ? ' checked' : ''}><span style="background:${c}"></span></label>`).join('')}</div>`;
}
function openDialog(html, onSubmit, bind) {
  $dialog.innerHTML = `<form class="dialog" novalidate>${html}</form>`;
  $dialog.hidden = false;
  const form = $dialog.querySelector('form');
  form.querySelector('input:not([type=radio]):not([type=checkbox]), select')?.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    if (btn) btn.disabled = true;
    try { await onSubmit(Object.fromEntries(new FormData(form)), form, e.submitter); } catch (err) { toast(err.message, true); } finally { if (btn) btn.disabled = false; }
  };
  form.querySelectorAll('[data-close]').forEach((b) => { b.onclick = closeDialog; });
  bind?.(form);
}
function closeDialog() { $dialog.hidden = true; $dialog.innerHTML = ''; }
$dialog.addEventListener('click', (e) => { if (e.target === $dialog) closeDialog(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$dialog.hidden) closeDialog(); });

function addUserDialog(familyId) {
  if (!S.families.length) return toast('Make a family first.', true);
  openDialog(`<h2>Add a player</h2>
    <div class="grid g2">
      <label class="field">Name<input name="name" maxlength="30" required></label>
      <label class="field">Family<select name="familyId">${S.families.map((f) => `<option value="${f.id}"${f.id === familyId ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}</select></label>
    </div>
    <label class="field">Account type<select name="role" id="roleSel">
      <option value="parent">Parent (email + password, can manage the family)</option>
      <option value="player" selected>Player (email + password)</option>
      <option value="kid">Kid (signs in with family code + PIN)</option>
      <option value="guest">Guest (email + password)</option></select></label>
    <div id="pwFields" class="grid g2">
      <label class="field">Email<input name="email" type="email" autocomplete="off"></label>
      <label class="field">Password<input name="password" type="text" autocomplete="new-password" placeholder="8+ characters"></label>
    </div>
    <label class="field" id="pinField" hidden>4-digit PIN<input name="pin" inputmode="numeric" maxlength="4" pattern="\\d{4}"></label>
    <div class="field"><b class="tiny">Colour</b>${swatches(S.colors[Math.floor(Math.random() * S.colors.length)])}</div>
    <p class="tiny muted">They’re active right away (no parent approval). Tell them their email and password, or for a kid, the family code and PIN.</p>
    <div class="row"><span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Add player</button></div>`,
  async (v) => {
    const r = await api('POST', '/users', v);
    closeDialog();
    toast(`${r.user.name} added to ${r.user.family.name}.`);
    await loadUsers();
    route({ quiet: current === 'users' });
  },
  (form) => {
    const sel = form.querySelector('#roleSel');
    const sync = () => { const kid = sel.value === 'kid'; form.querySelector('#pwFields').hidden = kid; form.querySelector('#pinField').hidden = !kid; };
    sel.onchange = sync; sync();
  });
}

function editUserDialog(id) {
  const u = S.users.find((x) => x.id === id);
  if (!u) return;
  openDialog(`<div class="row">${av(u, 44)}<div><h2>${esc(u.name)}</h2><div class="tiny muted">Joined ${new Date(u.createdAt).toLocaleDateString()} · ${n(u.plays)} games played · last signed in ${ago(u.lastSignIn)}</div></div></div>
    <div class="grid g2">
      <label class="field">Name<input name="name" maxlength="30" value="${esc(u.name)}"></label>
      <label class="field">Family<select name="familyId">${S.families.map((f) => `<option value="${f.id}"${f.id === u.family.id ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}</select></label>
      <label class="field">Account type<select name="role">${Object.entries(roleLabel).map(([k, l]) => `<option value="${k}"${k === u.role ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Email<input name="email" type="email" value="${esc(u.email || '')}" autocomplete="off"></label>
      <label class="field">New password<input name="password" type="text" autocomplete="new-password" placeholder="${u.hasPassword ? 'Leave blank to keep' : 'Not set'}"></label>
      <label class="field">New PIN<input name="pin" inputmode="numeric" maxlength="4" placeholder="${u.hasPin ? 'Leave blank to keep' : 'Not set'}"></label>
    </div>
    <div class="field"><b class="tiny">Colour</b>${swatches(u.color)}</div>
    <div class="hr"></div>
    <label class="check"><input type="checkbox" name="admin"${u.admin ? ' checked' : ''}> Site admin (can open this panel)</label>
    ${u.status === 'pending' ? '<label class="check"><input type="checkbox" name="approve"> Approve (they’re waiting for a parent)</label>' : ''}
    <label class="check"><input type="checkbox" name="disabled"${u.disabled ? ' checked' : ''}> Switched off (can’t sign in, signed out everywhere)</label>
    <p class="tiny muted">Moving someone to another family signs them out. Their old results stay on the old family’s leaderboards.</p>
    <div class="row">
      <button type="button" class="btn danger small" data-act="delete-user">Delete</button>
      <button type="button" class="btn small" data-act="signout-user">Sign out everywhere</button>
      <span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>`,
  async (v) => {
    const body = {};
    if (v.name !== u.name) body.name = v.name;
    if (Number(v.familyId) !== u.family.id) body.familyId = Number(v.familyId);
    if (v.role !== u.role) body.role = v.role;
    if ((v.email || '') !== (u.email || '')) body.email = v.email;
    if (v.password) body.password = v.password;
    if (v.pin) body.pin = v.pin;
    if (v.color && v.color !== u.color) body.color = v.color;
    if (!!v.admin !== u.admin) body.admin = !!v.admin;
    if (!!v.disabled !== u.disabled) body.disabled = !!v.disabled;
    if (v.approve) body.status = 'active';
    if (Object.keys(body).length) await api('PATCH', `/users/${u.id}`, body);
    closeDialog();
    toast(Object.keys(body).length ? `Saved ${v.name || u.name}.` : 'Nothing changed.');
    await loadUsers(); renderUsers();
  },
  (form) => {
    form.querySelector('[data-act=delete-user]').onclick = async () => {
      if (!confirmInline(form, `Delete ${u.name}? This can’t be undone.`, 'delete-user')) return;
      try { await api('DELETE', `/users/${u.id}`); closeDialog(); toast(`${u.name} deleted.`); await loadUsers(); renderUsers(); } catch (e) { toast(e.message, true); }
    };
    form.querySelector('[data-act=signout-user]').onclick = async () => {
      try { await api('POST', `/users/${u.id}/sign-out`); toast(`${u.name} is signed out everywhere.`); } catch (e) { toast(e.message, true); }
    };
  });
}

// Two-tap confirm instead of a browser dialog: first tap arms the button, second does it.
function confirmInline(form, text, act) {
  const btn = form.querySelector(`[data-act=${act}]`);
  if (btn.dataset.armed) return true;
  btn.dataset.armed = '1';
  btn.textContent = 'Tap again to confirm';
  toast(text);
  setTimeout(() => { if (btn.isConnected) { delete btn.dataset.armed; btn.textContent = 'Delete'; } }, 4000);
  return false;
}

// ---------- Families ----------
async function pageFamilies() {
  await loadUsers();
  renderFamilies();
}
function renderFamilies() {
  $view.innerHTML = `${head('Families', 'Every family, including ones you add later, gets every game on the server, now and in the future. Families share the same tables, rank against each other on the Rankings page, and can add friends across families. Link two families and everyone in both is friends right away. Each family keeps its own family code and family leaderboard.', '<button class="btn" data-act="add-family">+ New family</button><button class="btn primary" data-link-act="link">Link families</button>')}
  <div class="grid g2">${S.families.map((f) => {
    const members = S.users.filter((u) => u.family.id === f.id);
    return `<div class="card fam">
      <div class="fam-top"><div class="fam-crest">${initial(f.name.replace(/^the\s+/i, ''))}</div>
        <div><h2>${esc(f.name)}</h2><div class="tiny muted">Family code <span class="code">${esc(f.code)}</span> · since ${new Date(f.createdAt).toLocaleDateString()}</div></div></div>
      <div class="fam-stats"><div><b class="num">${n(f.members)}</b><span>members</span></div><div><b class="num">${n(f.online)}</b><span>online</span></div><div><b class="num">${n(f.plays)}</b><span>games played</span></div><div><b>${f.lastPlayed ? ago(f.lastPlayed) : '—'}</b><span>last game</span></div></div>
      <div class="fam-library">✓ All ${n(S.library?.gamesAvailable ?? 0)} games available${S.library?.gamesComingSoon ? ` · ${n(S.library.gamesComingSoon)} coming soon` : ''}<span class="tiny muted"> · new games show up for every family automatically</span></div>
      ${members.length ? `<div class="row" style="gap:6px">${members.slice(0, 12).map((m) => `<span title="${esc(m.name)}">${av(m, 30)}</span>`).join('')}${members.length > 12 ? `<span class="tiny muted">+${members.length - 12}</span>` : ''}</div>` : '<div class="tiny muted">No one in this family yet.</div>'}
      ${f.pending ? `<div><span class="badge amber">${f.pending} waiting for approval</span></div>` : ''}
      ${familyLinks(f)}
      <div class="row">
        <button class="btn small teal" data-link-act="link" data-id="${f.id}" aria-label="Link ${esc(f.name)} to a family">Link</button>
        <button class="btn small primary" data-act="family-add" data-id="${f.id}">+ Add a player</button>
        <button class="btn small" data-act="family-invite" data-id="${f.id}">Invite link</button>
        <a class="btn small" href="/admin/users?family=${f.id}" data-go>See players</a>
        <span class="spacer"></span>
        <button class="btn small" data-act="family-edit" data-id="${f.id}">Edit</button>
      </div></div>`;
  }).join('') || '<div class="card empty">No families yet.</div>'}</div>${changeLog()}`;
}

function familyDialog(f) {
  openDialog(`<h2>${f ? 'Edit family' : 'New family'}</h2>
    <label class="field">Family name<input name="name" maxlength="60" value="${esc(f?.name || '')}" placeholder="The Hardy family" required></label>
    ${f ? `<label class="check"><input type="checkbox" name="newCode"> Make a new family code (the old code <span class="code">${esc(f.code)}</span> stops working)</label>`
    : '<p class="tiny muted">You’ll get a family code for kid sign-in. Then add players to it straight away, or send invite links.</p>'}
    <div class="row">${f ? '<button type="button" class="btn danger small" data-act="delete-family">Delete</button>' : ''}<span class="spacer"></span>
      <button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">${f ? 'Save' : 'Create family'}</button></div>`,
  async (v) => {
    if (f) await api('PATCH', `/families/${f.id}`, { name: v.name, newCode: !!v.newCode });
    else {
      const r = await api('POST', '/families', { name: v.name });
      toast(`${r.family.name} made. Family code ${r.family.code}.`);
    }
    closeDialog(); pageFamilies();
  },
  (form) => {
    const del = form.querySelector('[data-act=delete-family]');
    if (del) del.onclick = async () => {
      if (!confirmInline(form, `Delete ${f.name}? Only empty families with no games can be deleted.`, 'delete-family')) return;
      try { await api('DELETE', `/families/${f.id}`); closeDialog(); toast(`${f.name} deleted.`); pageFamilies(); } catch (e) { toast(e.message, true); }
    };
  });
}

function inviteDialog(f) {
  openDialog(`<h2>Invite someone to ${esc(f.name)}</h2>
    <div class="grid g2"><label class="field">Their name<input name="name" maxlength="30" required></label>
    <label class="field">Account type<select name="role"><option value="player">Player</option><option value="parent">Parent</option><option value="kid">Kid</option><option value="guest">Guest</option></select></label></div>
    <div id="inviteOut"></div>
    <div class="row"><span class="spacer"></span><button type="button" class="btn" data-close>Close</button><button class="btn primary" type="submit">Make link</button></div>`,
  async (v, form) => {
    const r = await api('POST', `/families/${f.id}/invites`, v);
    const url = location.origin + r.path;
    form.querySelector('#inviteOut').innerHTML = `<label class="field">Send them this link (works for 7 days, once)<input readonly value="${esc(url)}" onclick="this.select()"></label>`;
    navigator.clipboard?.writeText(url).then(() => toast('Link copied.')).catch(() => {});
  });
}

// ---------- Games ----------
async function pageGames() {
  const d = await api('GET', '/games');
  const health = (g) => {
    const h = g.health;
    if (!h) return '';
    if (h.inLauncher) return '<span class="badge teal">Runs in launcher</span>';
    if (h.up) return `<span class="badge green">Up · ${h.ms} ms</span>`;
    return `<span class="badge rose" title="${esc(h.url || '')}">${esc(h.error || `Down (${h.status})`)}</span>`;
  };
  $view.innerHTML = `${head('Games', 'Plays come from finished games each game reports. External games also count every time someone opens them.')}
  <div class="card table-wrap">${d.games.length ? `<table><thead><tr><th>Game</th><th>Server</th><th>On now</th><th>Plays (7 d)</th><th>Opened (7 d)</th><th>All plays</th><th>Players (30 d)</th><th>Avg length</th><th>Last played</th></tr></thead><tbody>
  ${d.games.map((g) => `<tr><td><div class="who">${g.icon || g.cover ? `<img src="${esc(g.icon || g.cover)}" alt="" width="34" height="34" style="border-radius:9px;object-fit:cover;background:#F3EADB">` : `<span class="av" style="width:34px;height:34px;border-radius:9px;background:#1F2340;color:#F59E0B">${initial(g.name)}</span>`}<div><b>${esc(g.name)}</b>
    <div class="tiny muted">${g.kind === 'external' ? 'Own container' : 'Launcher plug-in'} · v${esc(g.version || '?')} · ${esc(g.status)}${g.playable ? '' : ' · not set up'}</div></div></div></td>
    <td>${health(g)}</td><td class="num">${g.onNow ? `<b>${n(g.onNow)}</b>` : '0'}</td><td class="num">${n(g.plays7d)}</td><td class="num">${g.kind === 'external' ? n(g.launches7d) : '—'}</td><td class="num">${n(g.plays)}</td><td class="num">${n(g.players30d)}</td>
    <td class="num">${g.avgMinutes ? `${g.avgMinutes} min` : '—'}</td><td class="tiny muted">${ago(g.lastPlayed)}</td></tr>`).join('')}
  </tbody></table>` : '<div class="empty">No games loaded.</div>'}</div>`;
}

// ---------- Server load ----------
async function pageServer() {
  const d = await api('GET', '/load');
  const h = d.host; const l = d.launcher; const hist = d.history;
  const memPct = pct(h.memory.used, h.memory.total);
  $view.innerHTML = `${head('Server load', `${esc(h.hostname)} · ${esc(h.platform)} · up ${duration(h.uptimeSeconds)}. CPU, memory and load are for the whole server (every game container included). Refreshes every 5 seconds; the graphs cover the last hour.`)}
  <div class="grid g4">
    <div class="card stat"><div class="label">CPU</div><div class="value num">${h.cpu}%</div><div class="sub">${h.cpus} core${h.cpus === 1 ? '' : 's'}${h.cpuModel ? ` · ${esc(h.cpuModel)}` : ''}</div>${spark(hist.map((x) => x.cpu), { max: 100 })}</div>
    <div class="card stat"><div class="label">Memory</div><div class="value num">${memPct}%</div><div class="sub">${bytes(h.memory.used)} of ${bytes(h.memory.total)}</div>${spark(hist.map((x) => x.mem), { max: 100, color: '#1D4ED8', fill: '#1D4ED822' })}</div>
    <div class="card stat"><div class="label">Load average</div><div class="value num">${h.load[0]}</div><div class="sub">${h.load.join(' · ')} (1, 5, 15 min)</div>${spark(hist.map((x) => x.load1), { max: Math.max(h.cpus, ...hist.map((x) => x.load1)), color: '#B45309', fill: '#F59E0B22' })}</div>
    <div class="card stat"><div class="label">Connections</div><div class="value num">${n(l.sockets)}</div><div class="sub">live sockets · ${n(l.rooms)} room${l.rooms === 1 ? '' : 's'}</div>${spark(hist.map((x) => x.sockets), { color: '#7C3AED', fill: '#7C3AED22' })}</div>
  </div>
  <div class="grid g3" style="margin-top:16px">
    <div class="card"><h2>Server</h2><div class="grid" style="gap:14px">
      ${meter('CPU', h.cpu, 100)}
      ${meter('Memory', h.memory.used, h.memory.total, `${bytes(h.memory.used)} / ${bytes(h.memory.total)}`)}
      ${h.disk ? meter('Disk (database volume)', h.disk.used, h.disk.total, `${bytes(h.disk.used)} / ${bytes(h.disk.total)}`) : '<div class="muted tiny">Disk size not available.</div>'}
      ${meter('Load vs cores', h.load[0], h.cpus, `${h.load[0]} / ${h.cpus}`)}
    </div></div>
    <div class="card"><h2>Launcher</h2>
      <table><tbody>
        <tr><td>CPU</td><td class="num" style="text-align:right">${l.cpu}% of one core</td></tr>
        <tr><td>Memory</td><td class="num" style="text-align:right">${bytes(l.rss)}${l.container?.limit ? ` of ${bytes(l.container.limit)} limit` : ''}</td></tr>
        ${l.container ? `<tr><td>Container memory</td><td class="num" style="text-align:right">${bytes(l.container.used)}</td></tr>` : ''}
        <tr><td>Response lag</td><td class="num" style="text-align:right">${l.eventLoopLagMs} ms${l.eventLoopLagMs > 50 ? ' <span class="badge amber">busy</span>' : ''}</td></tr>
        <tr><td>Up for</td><td class="num" style="text-align:right">${duration(l.uptimeSeconds)}</td></tr>
        <tr><td>Node</td><td class="num" style="text-align:right">${esc(l.node)}</td></tr>
      </tbody></table>
      <div class="tiny muted" style="margin-top:8px">Launcher CPU, last hour</div>${spark(hist.map((x) => x.launcherCpu), { color: '#0F766E' })}
    </div>
    <div class="card"><h2>Game servers</h2>
      <table><tbody>${d.games.map((g) => `<tr><td><b>${esc(g.name)}</b><div class="tiny muted">${g.kind === 'external' ? 'Own container' : 'Inside the launcher'}</div></td>
        <td style="text-align:right">${g.inLauncher ? '<span class="badge teal">With launcher</span>' : g.up ? `<span class="badge green">Up · ${g.ms} ms</span>` : `<span class="badge rose">${esc(g.error || `Down (${g.status})`)}</span>`}</td></tr>`).join('') || '<tr><td class="muted">No games loaded.</td></tr>'}</tbody></table>
      <p class="tiny muted">Each game container is checked over the server’s internal network every 15 seconds or so. Per-container CPU and memory need <code>docker stats</code> on the server.</p>
    </div>
  </div>`;
}

// ---------- Updates (auto-update from main, docs/AUTO_UPDATE.md) ----------
const UPD_STATUS = {
  ok: ['Up to date', 'green'], building: ['Building', 'teal'], installing: ['Installing', 'teal'], swapping: ['Swapping', 'teal'],
  waiting: ['Waiting for players', 'amber'], 'waiting-launcher': ['Waits for launcher', 'amber'], failed: ['Rolled back', 'rose'],
  error: ['Failed', 'rose'], held: ['Held back', 'amber'], paused: ['Paused · update waiting', ''], off: ['Off', ''], new: ['New game', 'teal'],
};
const UPD_STEPS = [['fetch', 'Change found on main'], ['build', 'Build the new version (the current one keeps running)'], ['wait', 'Wait for empty tables'], ['swap', 'Restart with it'], ['health', 'Check it answers']];
const sha7 = (s) => (s ? esc(String(s).slice(0, 7)) : '—');
function updBadge(t) {
  const [label, cls] = UPD_STATUS[t.status] || [t.status, ''];
  const text = t.status === 'waiting' && t.playing ? `Waiting · ${t.playing} playing` : t.paused && t.status === 'ok' ? 'Up to date · paused' : label;
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}
function repoLink(t) {
  const m = /github\.com[/:]([^/]+\/[^/.]+)/i.exec(t.repo || '');
  return m ? `<a href="https://github.com/${esc(m[1])}/commits/${esc(t.ref || 'main')}" target="_blank" rel="noopener">${esc(m[1])}</a>` : esc(t.repo || 'no source');
}
async function pageUpdates() {
  const d = await api('GET', '/updates');
  if (!d.available) {
    S.updAttention = 0;
    $view.innerHTML = `${head('Updates', 'Auto-update follows main of the launcher and every game and puts new versions live by itself.')}
    <div class="card" style="max-width:720px"><h2>Auto-update isn’t running</h2><p class="muted">${esc(d.error)}</p>
    <p>On the server, in the launcher folder:</p><pre class="logbox">git pull
./scripts/setup.sh</pre><p class="tiny muted">setup.sh fills in UPDATER_SECRET and the other settings, adds <code>updater</code> to COMPOSE_PROFILES and starts it. Details: docs/AUTO_UPDATE.md.</p></div>`;
    return;
  }
  const ts = d.targets;
  const on = ts.filter((t) => t.enabled);
  const count = (fn) => on.filter(fn).length;
  const attention = count((t) => ['failed', 'error', 'held'].includes(t.status));
  if (S.updAttention !== attention) { S.updAttention = attention; renderNav(); }
  if (!S.updSel || !ts.some((t) => t.id === S.updSel)) S.updSel = (on.find((t) => t.status !== 'ok') || ts[0])?.id;
  const sel = ts.find((t) => t.id === S.updSel);
  const actions = `<button class="btn" data-act="upd" data-action="${d.paused ? 'resume' : 'pause'}"><span class="switch${d.paused ? '' : ' on'}" aria-hidden="true"><i></i></span>${d.paused ? 'Auto-update paused' : 'Auto-update on'}</button>
    <button class="btn" data-act="upd" data-action="check">Check now</button>`;
  $view.innerHTML = `${head('Updates', `Watching main on ${on.length} repo${on.length === 1 ? '' : 's'}. Checked ${ago(d.lastCheck)}, every ${Math.round(d.pollSeconds / 60) || 1} min. Updates wait for players to finish (up to ${d.maxWaitMinutes} min, then ${d.quietHour}:00 ${esc(d.timeZone)}).`, actions)}
  ${d.paused ? '<div class="card notice">Auto-update is paused for the whole site. New commits on main are listed below, but nothing changes until you turn it back on or press Update now.</div>' : ''}
  ${d.lastError ? `<div class="card notice rose">Last check failed: ${esc(d.lastError)}</div>` : ''}
  <div class="grid g4">
    <div class="card stat accent"><div class="label">Up to date</div><div class="value num">${count((t) => t.status === 'ok')} of ${on.length}</div></div>
    <div class="card stat"><div class="label">Updating</div><div class="value num">${count((t) => ['building', 'installing', 'swapping'].includes(t.status))}</div></div>
    <div class="card stat"><div class="label">Waiting for players</div><div class="value num">${count((t) => t.status === 'waiting')}</div></div>
    <div class="card stat"><div class="label">Needs a look</div><div class="value num"${attention ? ' style="color:var(--rose)"' : ''}>${attention}</div></div>
  </div>
  <div class="grid g21" style="margin-top:16px;align-items:start">
    <div class="card table-wrap"><table><thead><tr><th>Game</th><th>Running</th><th>On main</th><th>Status</th><th>Changed</th></tr></thead><tbody>
    ${ts.map((t) => `<tr class="click${t.id === S.updSel ? ' sel' : ''}" data-upd="${esc(t.id)}" tabindex="0"><td><b>${esc(t.name)}</b><div class="tiny muted">${t.kind === 'launcher' ? 'the site itself' : esc((t.repo || '').replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''))}</div></td>
      <td class="mono">${sha7(t.running)}</td><td class="mono"${t.behind ? ' style="color:var(--teal);font-weight:800"' : ''}>${sha7(t.main)}</td>
      <td>${updBadge(t)}</td><td class="tiny muted">${ago(t.changedAt)}</td></tr>`).join('')}
    </tbody></table></div>
    ${sel ? updDetail(sel) : ''}
  </div>`;
}
function updDetail(t) {
  const at = UPD_STEPS.findIndex(([k]) => k === t.step);
  const done = (i) => t.status === 'ok' || (at >= 0 && i < at);
  const failedStep = ['failed'].includes(t.status) ? 4 : -1;
  const steps = t.status === 'off' ? '' : `<ol class="steps">${UPD_STEPS.map(([, label], i) => {
    const cls = i === failedStep ? 'fail' : done(i) ? 'done' : i === at ? 'now' : '';
    return `<li class="${cls}"><span>${i === failedStep ? '!' : done(i) ? '✓' : i + 1}</span>${esc(label)}</li>`;
  }).join('')}</ol>`;
  const canRollback = t.history.some((h) => h.result === 'updated' && h.from);
  const buttons = t.status === 'off' ? '' : `<div class="row">
    ${t.waiting ? `<button class="btn primary" data-act="upd" data-action="swap-now" data-target="${esc(t.id)}" data-confirm="Swap now? Anyone playing ${esc(t.name)} loses the game in progress.">Swap now${t.playing ? ` (ends ${t.playing} player${t.playing === 1 ? '' : 's'}’ game)` : ''}</button>`
      : `<button class="btn primary" data-act="upd" data-action="update" data-target="${esc(t.id)}"${t.busy ? ' disabled' : ''}>${t.behind ? 'Update now' : 'Rebuild'}</button>`}
    ${canRollback ? `<button class="btn" data-act="upd" data-action="rollback" data-target="${esc(t.id)}" data-confirm="Go back to the version before the last update? It stays there until main changes again."${t.busy ? ' disabled' : ''}>Roll back</button>` : ''}
    <button class="btn" data-act="upd" data-action="${t.paused ? 'resume' : 'pause'}" data-target="${esc(t.id)}">${t.paused ? 'Resume' : 'Pause'} this ${t.kind === 'launcher' ? 'one' : 'game'}</button></div>`;
  const hist = t.history.length ? `<table class="hist"><tbody>${t.history.slice(0, 6).map((h) => `<tr><td class="tiny muted">${ago(h.at)}</td><td class="mono">${sha7(h.from)} → ${sha7(h.to)}</td><td>${esc(h.result)}${h.subjects?.length ? `<div class="tiny muted">${esc(h.subjects.slice(0, 2).join(' · '))}</div>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="tiny muted">No updates yet.</p>';
  return `<div class="card upd-detail">
    <div class="tiny muted">${repoLink(t)} · ${esc(t.ref || 'main')}</div>
    <h2>${esc(t.name)}</h2>
    <p style="margin:0">${updBadge(t)} ${esc(t.message || '')}</p>
    ${t.error ? `<p class="lock-err" style="margin:0">${esc(t.error)}</p>` : ''}
    ${t.checkError ? `<p class="tiny" style="color:var(--rose);margin:0">Can’t reach the repo: ${esc(t.checkError)}</p>` : ''}
    ${steps}
    ${t.log.length ? `<pre class="logbox">${esc(t.log.slice(-14).join('\n'))}</pre>` : ''}
    ${buttons}
    <h3>History</h3>${hist}
  </div>`;
}

document.addEventListener('keydown', (e) => {
  const upd = e.key === 'Enter' && e.target.closest?.('tr[data-upd]');
  if (upd) { S.updSel = upd.dataset.upd; pageUpdates().catch(() => {}); }
});

// ---------- clicks ----------
document.addEventListener('change', linksChange);
document.addEventListener('click', (e) => {
  if (linksClick(e)) return;
  const link = e.target.closest('a[data-go]');
  if (link) { e.preventDefault(); go(link.getAttribute('href')); return; }
  const upd = e.target.closest('tr[data-upd]');
  if (upd) { S.updSel = upd.dataset.upd; pageUpdates().catch(() => {}); return; }
  const row = e.target.closest('tr[data-user]');
  if (row) { editUserDialog(Number(row.dataset.user)); return; }
  const b = e.target.closest('button[data-act]');
  if (!b || b.closest('form')) return;
  const fam = () => S.families.find((f) => f.id === Number(b.dataset.id));
  ({
    'add-user': () => addUserDialog(),
    'add-family': () => familyDialog(null),
    'family-edit': () => familyDialog(fam()),
    'family-add': () => addUserDialog(fam()?.id),
    'family-invite': () => inviteDialog(fam()),
    upd: async () => {
      if (b.dataset.confirm && !confirm(b.dataset.confirm)) return;
      b.disabled = true;
      try {
        const r = await api('POST', '/updates/action', { action: b.dataset.action, target: b.dataset.target || null });
        toast(r.note || { check: 'Checking main now.', update: 'Update started.', 'swap-now': 'Swapping now.', rollback: 'Rolling back.', pause: 'Paused.', resume: 'Auto-update back on.' }[b.dataset.action] || 'Done.');
      } catch (err) { toast(err.message, true); }
      setTimeout(() => pageUpdates().catch(() => {}), 600);
    },
  })[b.dataset.act]?.();
});

// After a link or friend change: fetch again and redraw the page underneath.
async function reload() {
  await loadUsers();
  if (current === 'users') renderUsers(); else if (current === 'families') renderFamilies();
}
initLinks({ S, api, esc, av, n, ago, toast, openDialog, closeDialog, reload });
route();

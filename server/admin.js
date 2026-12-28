'use strict';
// Admin panel API (/api/admin): every family, every account, game usage, who's on
// right now and live server load. Only site admins (users.site_admin = 1) get in.
// The first parent account becomes admin automatically; ADMIN_EMAILS in .env adds more.
// See docs/ADMIN.md.
const express = require('express');
const auth = require('./auth');
const { tx, ensureAdmin } = require('./db');
const { COLORS } = require('./api');
const { adminLinkRoutes } = require('./admin-links');

const crypto = require('node:crypto');

const ROLES = ['parent', 'player', 'kid', 'guest'];
const UNLOCK_COOKIE = 'fgl_admin';
const UNLOCK_HOURS = 4;
const DAY = 864e5;
const INVITE_DAYS = 7;

/** YYYY-MM-DD in the server's local time zone. */
function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function createAdmin({ db, games, io, rooms, friends, load, updates = null, casino = null, secureCookies = false, adminPassword = process.env.ADMIN_PASSWORD || '' }) {
  // The panel is password protected on top of the admin account: an admin unlocks it
  // with ADMIN_PASSWORD from .env when that is set, otherwise with their own password.
  // An unlock lasts UNLOCK_HOURS, belongs to that one sign-in session, and ends on sign-out.
  db.exec(`CREATE TABLE IF NOT EXISTS admin_unlocks (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_token TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`);
  const mode = adminPassword ? 'shared' : 'account';
  const failures = new Map();
  const LOCK_MS = 10 * 60 * 1000;
  const tooMany = (id) => { const f = failures.get(id); if (!f || Date.now() - f.first > LOCK_MS) { failures.delete(id); return false; } return f.count >= 5; };
  const failed = (id) => { const f = failures.get(id); if (!f || Date.now() - f.first > LOCK_MS) failures.set(id, { first: Date.now(), count: 1 }); else f.count += 1; };
  const sameSecret = (a, b) => {
    const x = crypto.createHash('sha256').update(String(a)).digest();
    const y = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(x, y);
  };
  const cookieHeader = (value, maxAge) => [`${UNLOCK_COOKIE}=${value}`, 'Path=/api/admin', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`, ...(secureCookies ? ['Secure'] : [])].join('; ');
  const sessionToken = (req) => auth.parseCookies(req.headers.cookie)[auth.COOKIE];
  function unlockOf(req) {
    const token = auth.parseCookies(req.headers.cookie)[UNLOCK_COOKIE];
    if (!token || !req.user) return null;
    return db.prepare('SELECT * FROM admin_unlocks WHERE token = ? AND user_id = ? AND session_token = ? AND expires_at > ?')
      .get(token, req.user.id, sessionToken(req) || '', Date.now()) || null;
  }

  // Daily active players: one row per player per day they open the site.
  const markActive = db.prepare('INSERT OR IGNORE INTO user_activity (user_id, day) VALUES (?, ?)');
  io.on('connection', (socket) => {
    const u = socket.data.user;
    if (u) markActive.run(u.id, dayKey(Date.now()));
  });

  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.use(auth.requireAdmin);

  // ---- Lock / unlock (the only routes that work while locked) -------------
  api.get('/status', (req, res) => {
    const u = unlockOf(req);
    res.json({ unlocked: !!u, expiresAt: u?.expires_at || null, mode, name: req.user.name });
  });

  api.post('/unlock', (req, res) => {
    if (tooMany(req.user.id)) return res.status(429).json({ error: 'Too many tries. Wait 10 minutes and try again.' });
    const password = String(req.body?.password || '');
    const ok = mode === 'shared' ? sameSecret(password, adminPassword) : auth.checkSecret(password, req.user.password_hash);
    if (!ok) { failed(req.user.id); return res.status(401).json({ error: 'That password is not right.', locked: true }); }
    failures.delete(req.user.id);
    const token = auth.randomToken();
    const now = Date.now();
    db.prepare('DELETE FROM admin_unlocks WHERE expires_at < ? OR (user_id = ? AND session_token = ?)').run(now, req.user.id, sessionToken(req));
    db.prepare('INSERT INTO admin_unlocks (token, user_id, session_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(token, req.user.id, sessionToken(req), now, now + UNLOCK_HOURS * 3600e3);
    res.setHeader('Set-Cookie', cookieHeader(token, UNLOCK_HOURS * 3600));
    res.json({ unlocked: true, expiresAt: now + UNLOCK_HOURS * 3600e3 });
  });

  api.post('/lock', (req, res) => {
    const token = auth.parseCookies(req.headers.cookie)[UNLOCK_COOKIE];
    if (token) db.prepare('DELETE FROM admin_unlocks WHERE token = ?').run(token);
    res.setHeader('Set-Cookie', cookieHeader('', 0));
    res.json({ unlocked: false });
  });

  // Everything else needs an unlocked panel.
  api.use((req, res, next) => {
    if (unlockOf(req)) return next();
    res.status(423).json({ error: 'The admin panel is locked. Enter the admin password.', locked: true });
  });

  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const clean = (s, max = 60) => String(s ?? '').trim().slice(0, max);
  const validColor = (c) => (COLORS.includes(c) ? c : COLORS[Math.floor(Math.random() * COLORS.length)]);
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const validPin = (p) => /^\d{4}$/.test(String(p ?? ''));
  const gameName = (id) => games.get(id)?.manifest.name || (id === 'other-game' ? 'Games not in the launcher' : id);
  const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  const familyRow = (id) => db.prepare('SELECT * FROM families WHERE id = ?').get(Number(id));

  function makeFamilyCode(name) {
    const word = (name.replace(/^the\s+/i, '').split(/\s+/)[0] || 'FAMILY').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8) || 'FAMILY';
    let code;
    do code = `${word}-${auth.randomCode(4)}`; while (db.prepare('SELECT 1 FROM families WHERE code = ?').get(code));
    return code;
  }

  /** Every socket's user, for "online now". */
  function onlineIds() {
    const ids = new Set();
    for (const s of io.sockets.sockets.values()) if (s.data.user) ids.add(s.data.user.id);
    return ids;
  }

  function presence(id) {
    const p = friends ? friends.rawPresence(id) : { status: 'offline' };
    const out = { status: p.status };
    if (p.gameId) { out.gameId = p.gameId; out.gameName = gameName(p.gameId); }
    if (p.roomCode) out.roomCode = p.roomCode;
    return out;
  }

  function adminUser(u, extra = {}) {
    return {
      ...auth.publicUser(u), email: u.email, admin: !!u.site_admin, disabled: !!u.disabled,
      hasPin: !!u.pin_hash, hasPassword: !!u.password_hash, ...extra,
    };
  }

  // ---- Overview ---------------------------------------------------------
  api.get('/overview', (_req, res) => {
    const now = Date.now();
    const count = (sql, ...a) => db.prepare(sql).get(...a).n;
    const online = onlineIds();
    let playing = 0;
    for (const id of online) if (['playing', 'watching'].includes(presence(id).status)) playing += 1;

    // The last 14 days: games finished, external games opened, and players active.
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now - i * DAY); d.setHours(0, 0, 0, 0);
      days.push({ day: dayKey(d.getTime()), from: d.getTime(), to: d.getTime() + DAY });
    }
    const since = days[0].from;
    const matchDays = {}; const launchDays = {}; const activeDays = {};
    for (const r of db.prepare('SELECT ended_at AS at FROM matches WHERE ended_at >= ?').all(since)) matchDays[dayKey(r.at)] = (matchDays[dayKey(r.at)] || 0) + 1;
    for (const r of db.prepare('SELECT at FROM game_launches WHERE at >= ?').all(since)) launchDays[dayKey(r.at)] = (launchDays[dayKey(r.at)] || 0) + 1;
    for (const r of db.prepare('SELECT day, COUNT(*) AS n FROM user_activity WHERE day >= ? GROUP BY day').all(days[0].day)) activeDays[r.day] = r.n;

    const topGames = db.prepare(`SELECT game_id, COUNT(*) AS n FROM matches WHERE ended_at >= ? GROUP BY game_id ORDER BY n DESC LIMIT 6`).all(now - 30 * DAY)
      .map((r) => ({ gameId: r.game_id, name: gameName(r.game_id), plays: r.n }));

    const recent = db.prepare(`SELECT m.*, f.name AS family FROM matches m JOIN families f ON f.id = m.family_id ORDER BY m.ended_at DESC LIMIT 8`).all()
      .map((m) => ({
        id: m.id, gameId: m.game_id, game: gameName(m.game_id), family: m.family, ranked: !!m.ranked, endedAt: m.ended_at,
        minutes: Math.max(1, Math.round((m.ended_at - m.started_at) / 60000)),
        players: db.prepare(`SELECT u.name, u.color, mp.is_winner FROM match_players mp JOIN users u ON u.id = mp.user_id WHERE mp.match_id = ? ORDER BY mp.place`).all(m.id)
          .map((p) => ({ name: p.name, color: p.color, winner: !!p.is_winner })),
      }));

    res.json({
      totals: {
        families: count('SELECT COUNT(*) AS n FROM families'),
        users: count(`SELECT COUNT(*) AS n FROM users WHERE status = 'active' AND disabled = 0`),
        pending: count(`SELECT COUNT(*) AS n FROM users WHERE status = 'pending'`),
        disabled: count('SELECT COUNT(*) AS n FROM users WHERE disabled = 1'),
        online: online.size,
        playing,
        rooms: rooms.size,
        playsToday: count('SELECT COUNT(*) AS n FROM matches WHERE ended_at >= ?', days.at(-1).from),
        plays7d: count('SELECT COUNT(*) AS n FROM matches WHERE ended_at >= ?', now - 7 * DAY),
        launches7d: count('SELECT COUNT(*) AS n FROM game_launches WHERE at >= ?', now - 7 * DAY),
        active7d: count('SELECT COUNT(DISTINCT user_id) AS n FROM user_activity WHERE day >= ?', dayKey(now - 6 * DAY)),
        playsAllTime: count('SELECT COUNT(*) AS n FROM matches'),
      },
      days: days.map((d) => ({ day: d.day, plays: matchDays[d.day] || 0, launches: launchDays[d.day] || 0, active: activeDays[d.day] || 0 })),
      topGames,
      recent,
      load: summaryLoad(),
    });
  });

  function summaryLoad() {
    const l = load.current();
    return { cpu: l.host.cpu, memUsed: l.host.memory.used, memTotal: l.host.memory.total, load1: l.host.load[0], cpus: l.host.cpus, disk: l.host.disk };
  }

  // ---- Live: who's on, rooms in progress ---------------------------------
  api.get('/live', (_req, res) => {
    const ids = [...onlineIds()];
    const people = ids.map((id) => {
      const u = userRow(id);
      if (!u) return null;
      const f = familyRow(u.family_id);
      const sockets = [...(io.sockets.adapter.rooms.get(`user:${id}`) || [])].length;
      return { ...auth.publicUser(u), family: f?.name, presence: presence(id), devices: sockets };
    }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    const roomList = [...rooms.values()].map((r) => ({
      code: r.code, gameId: r.gameId, game: gameName(r.gameId), status: r.status, ranked: r.ranked,
      family: familyRow(r.familyId)?.name, lastActivity: r.lastActivity || null,
      seats: r.seats.map((s) => ({ userId: s.userId, name: s.name, color: s.color, bot: !!s.bot })),
    }));
    res.json({ people, rooms: roomList });
  });

  // ---- Server load -------------------------------------------------------
  api.get('/load', async (_req, res) => {
    const l = load.current();
    const health = await load.gameHealth();
    l.games = [...games.values()].map((g) => ({ id: g.manifest.id, name: g.manifest.name, kind: g.manifest.kind, ...health[g.manifest.id] }));
    res.json(l);
  });

  // ---- Games -------------------------------------------------------------
  api.get('/games', async (_req, res) => {
    const now = Date.now();
    const health = await load.gameHealth();
    const live = {};
    for (const id of onlineIds()) {
      const p = presence(id);
      if (p.gameId && ['playing', 'watching', 'lobby'].includes(p.status)) live[p.gameId] = (live[p.gameId] || 0) + 1;
    }
    const list = [...games.values()].map((g) => {
      const m = g.manifest;
      const q = (sql, ...a) => db.prepare(sql).get(m.id, ...a);
      return {
        id: m.id, name: m.name, icon: m.icon || null, cover: m.cover?.image || null, kind: m.kind, status: m.status, playable: !!m.playable, version: m.version,
        players: m.players, ranking: m.ranking?.type,
        plays: q('SELECT COUNT(*) AS n FROM matches WHERE game_id = ?').n,
        plays7d: q('SELECT COUNT(*) AS n FROM matches WHERE game_id = ? AND ended_at >= ?', now - 7 * DAY).n,
        launches7d: q('SELECT COUNT(*) AS n FROM game_launches WHERE game_id = ? AND at >= ?', now - 7 * DAY).n,
        players30d: q(`SELECT COUNT(DISTINCT mp.user_id) AS n FROM match_players mp JOIN matches mt ON mt.id = mp.match_id WHERE mt.game_id = ? AND mt.ended_at >= ?`, now - 30 * DAY).n,
        lastPlayed: q('SELECT MAX(ended_at) AS n FROM matches WHERE game_id = ?').n,
        avgMinutes: Math.round(q('SELECT AVG(ended_at - started_at) AS n FROM matches WHERE game_id = ?').n / 60000) || null,
        onNow: live[m.id] || 0,
        health: health[m.id] || null,
      };
    });
    list.sort((a, b) => b.plays7d - a.plays7d || b.plays - a.plays || a.name.localeCompare(b.name));
    res.json({ games: list });
  });

  // ---- Updates (auto-update from main, docs/AUTO_UPDATE.md) ----------------
  if (updates) updates.adminRoutes(api);

  // ---- Families ----------------------------------------------------------
  function familyList() {
    const online = onlineIds();
    return db.prepare('SELECT * FROM families ORDER BY created_at').all().map((f) => {
      const members = db.prepare('SELECT id, status, disabled FROM users WHERE family_id = ?').all(f.id);
      return {
        id: f.id, name: f.name, code: f.code, createdAt: f.created_at,
        members: members.filter((m) => m.status === 'active' && !m.disabled).length,
        pending: members.filter((m) => m.status === 'pending').length,
        online: members.filter((m) => online.has(m.id)).length,
        // Games any member played, including tables shared with other families.
        plays: db.prepare(`SELECT COUNT(DISTINCT m.id) AS n FROM matches m JOIN match_players mp ON mp.match_id = m.id
          JOIN users u ON u.id = mp.user_id WHERE u.family_id = ?`).get(f.id).n,
        lastPlayed: db.prepare(`SELECT MAX(m.ended_at) AS n FROM matches m JOIN match_players mp ON mp.match_id = m.id
          JOIN users u ON u.id = mp.user_id WHERE u.family_id = ?`).get(f.id).n,
      };
    });
  }

  // The library is the same for every family (nothing is gated per family), so this is one list.
  const libraryCounts = () => {
    const all = [...games.values()].map((g) => g.manifest);
    return { gamesAvailable: all.filter((m) => m.playable).length, gamesComingSoon: all.filter((m) => !m.playable).length };
  };
  api.get('/families', (_req, res) => res.json({ families: familyList(), colors: COLORS, library: libraryCounts() }));

  api.post('/families', (req, res) => {
    const name = clean(req.body.name);
    if (!name) return bad(res, 'Give the family a name.');
    const r = db.prepare('INSERT INTO families (name, code, created_at) VALUES (?, ?, ?)').run(name, makeFamilyCode(name), Date.now());
    res.json({ family: familyList().find((f) => f.id === Number(r.lastInsertRowid)) });
  });

  api.patch('/families/:id', (req, res) => {
    const f = familyRow(req.params.id);
    if (!f) return bad(res, 'No such family.', 404);
    if (req.body.name !== undefined) {
      const name = clean(req.body.name);
      if (!name) return bad(res, 'Name cannot be empty.');
      db.prepare('UPDATE families SET name = ? WHERE id = ?').run(name, f.id);
    }
    if (req.body.newCode) db.prepare('UPDATE families SET code = ? WHERE id = ?').run(makeFamilyCode(clean(req.body.name) || f.name), f.id);
    res.json({ family: familyList().find((x) => x.id === f.id) });
  });

  api.delete('/families/:id', (req, res) => {
    const f = familyRow(req.params.id);
    if (!f) return bad(res, 'No such family.', 404);
    if (db.prepare('SELECT 1 FROM users WHERE family_id = ? LIMIT 1').get(f.id)) return bad(res, 'Move or remove everyone in this family first.');
    if (db.prepare('SELECT 1 FROM matches WHERE family_id = ? LIMIT 1').get(f.id)) return bad(res, 'This family has game history, so it can’t be deleted.');
    tx(db, () => {
      db.prepare('DELETE FROM invites WHERE family_id = ?').run(f.id);
      db.prepare('UPDATE reports SET family_id = NULL WHERE family_id = ?').run(f.id);
      db.prepare('DELETE FROM families WHERE id = ?').run(f.id);
    });
    res.json({ ok: true });
  });

  // An invite link into any family (the person picks their own email and password).
  api.post('/families/:id/invites', (req, res) => {
    const f = familyRow(req.params.id);
    if (!f) return bad(res, 'No such family.', 404);
    const name = clean(req.body.name, 30);
    if (!name) return bad(res, 'Who are you inviting?');
    const role = ROLES.includes(req.body.role) ? req.body.role : 'player';
    const token = auth.randomToken(18);
    const now = Date.now();
    db.prepare(`INSERT INTO invites (token, family_id, name, contact, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(token, f.id, name, null, role, req.user.id, now, now + INVITE_DAYS * DAY);
    res.json({ token, path: `/join/${token}` });
  });

  // ---- Family links and friends, no approval needed (server/admin-links.js) ---
  adminLinkRoutes(api, { db, friends });

  // ---- Users -------------------------------------------------------------
  api.get('/users', (_req, res) => {
    const online = onlineIds();
    const rows = db.prepare(`SELECT u.*, f.name AS family_name,
        (SELECT at FROM last_seen WHERE user_id = u.id) AS last_seen,
        (SELECT MAX(created_at) FROM sessions WHERE user_id = u.id) AS last_sign_in,
        (SELECT COUNT(*) FROM match_players WHERE user_id = u.id) AS plays,
        (SELECT COUNT(*) FROM user_activity WHERE user_id = u.id AND day >= ?) AS active_days
      FROM users u JOIN families f ON f.id = u.family_id ORDER BY f.created_at, u.family_id, u.created_at`).all(dayKey(Date.now() - 29 * DAY));
    res.json({
      users: rows.map((u) => adminUser(u, {
        family: { id: u.family_id, name: u.family_name },
        lastSeen: online.has(u.id) ? Date.now() : u.last_seen, lastSignIn: u.last_sign_in, plays: u.plays, activeDays30: u.active_days,
        presence: online.has(u.id) ? presence(u.id) : { status: 'offline' },
      })),
      colors: COLORS,
    });
  });

  // Make an account straight into a family: email + password for grown-ups, PIN for kids.
  api.post('/users', (req, res) => {
    const f = familyRow(req.body.familyId);
    if (!f) return bad(res, 'Pick a family.');
    const name = clean(req.body.name, 30);
    if (!name) return bad(res, 'Pick a name.');
    const role = ROLES.includes(req.body.role) ? req.body.role : 'player';
    let email = null; let passwordHash = null; let pinHash = null;
    if (role === 'kid') {
      if (!validPin(req.body.pin)) return bad(res, 'Kid accounts sign in with a 4-digit PIN.');
      pinHash = auth.hashSecret(req.body.pin);
    } else {
      email = clean(req.body.email, 120).toLowerCase();
      if (!validEmail(email)) return bad(res, 'Enter a valid email.');
      if (String(req.body.password || '').length < 8) return bad(res, 'Password must be at least 8 characters.');
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return bad(res, 'That email already has an account.');
      passwordHash = auth.hashSecret(req.body.password);
      if (req.body.pin) {
        if (!validPin(req.body.pin)) return bad(res, 'A PIN is 4 digits.');
        pinHash = auth.hashSecret(req.body.pin);
      }
    }
    const r = db.prepare(`INSERT INTO users (family_id, name, color, role, email, password_hash, pin_hash, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`).run(f.id, name, validColor(req.body.color), role, email, passwordHash, pinHash, Date.now());
    const u = userRow(Number(r.lastInsertRowid));
    res.json({ user: adminUser(u, { family: { id: f.id, name: f.name } }) });
  });

  function endSessions(userId) {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    io.in(`user:${userId}`).disconnectSockets(true);
  }

  api.patch('/users/:id', (req, res) => {
    const u = userRow(req.params.id);
    if (!u) return bad(res, 'No such account.', 404);
    const b = req.body || {};
    const self = u.id === req.user.id;
    const sets = [];
    const set = (col, v) => sets.push([col, v]);
    if (b.name !== undefined) { const n = clean(b.name, 30); if (!n) return bad(res, 'Name cannot be empty.'); set('name', n); }
    if (b.color !== undefined) set('color', validColor(b.color));
    if (b.familyId !== undefined && Number(b.familyId) !== u.family_id) {
      if (!familyRow(b.familyId)) return bad(res, 'No such family.');
      set('family_id', Number(b.familyId));
    }
    const role = b.role !== undefined ? b.role : u.role;
    if (b.role !== undefined) {
      if (!ROLES.includes(b.role)) return bad(res, 'Unknown account type.');
      if (self && b.role !== 'parent' && u.role === 'parent') return bad(res, 'You can’t change your own account type here.');
      set('role', b.role);
    }
    let email = u.email;
    if (b.email !== undefined) {
      email = clean(b.email, 120).toLowerCase() || null;
      if (email && !validEmail(email)) return bad(res, 'Enter a valid email.');
      if (email && db.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').get(email, u.id)) return bad(res, 'That email already has an account.');
      set('email', email);
    }
    if (b.password !== undefined) {
      if (String(b.password).length < 8) return bad(res, 'Password must be at least 8 characters.');
      set('password_hash', auth.hashSecret(b.password));
    }
    let pin = u.pin_hash;
    if (b.pin !== undefined) {
      if (!validPin(b.pin)) return bad(res, 'A PIN is 4 digits.');
      pin = auth.hashSecret(b.pin); set('pin_hash', pin);
    }
    if (role === 'kid' && !pin) return bad(res, 'Set a 4-digit PIN for a kid account.');
    if (role !== 'kid' && !email) return bad(res, 'Grown-up accounts need an email to sign in.');
    if (role !== 'kid' && !u.password_hash && b.password === undefined) return bad(res, 'Set a password for this account too.');
    if (b.status !== undefined) {
      if (!['active', 'pending'].includes(b.status)) return bad(res, 'Unknown status.');
      set('status', b.status);
    }
    if (b.admin !== undefined) {
      if (self && !b.admin) return bad(res, 'You can’t remove your own admin access.');
      if (b.admin && !email) return bad(res, 'An admin needs an email and password to sign in.');
      set('site_admin', b.admin ? 1 : 0);
    }
    if (b.disabled !== undefined) {
      if (self && b.disabled) return bad(res, 'You can’t switch off your own account.');
      set('disabled', b.disabled ? 1 : 0);
    }
    if (sets.length) {
      db.prepare(`UPDATE users SET ${sets.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...sets.map(([, v]) => v), u.id);
    }
    const after = userRow(u.id);
    // Moved, switched off, demoted or new password: sign them out everywhere so it takes effect now.
    if (!self && (b.disabled || b.password !== undefined || b.status === 'pending' || after.family_id !== u.family_id)) endSessions(u.id);
    if (after.family_id !== u.family_id) friends?.touch([u.id]);
    res.json({ user: adminUser(after, { family: { id: after.family_id, name: familyRow(after.family_id).name } }) });
  });

  api.post('/users/:id/sign-out', (req, res) => {
    const u = userRow(req.params.id);
    if (!u) return bad(res, 'No such account.', 404);
    if (u.id === req.user.id) return bad(res, 'Use Sign out on your own profile.');
    endSessions(u.id);
    res.json({ ok: true });
  });

  // Only accounts that never finished a game can be deleted (results keep their players).
  api.delete('/users/:id', (req, res) => {
    const u = userRow(req.params.id);
    if (!u) return bad(res, 'No such account.', 404);
    if (u.id === req.user.id) return bad(res, 'You can’t delete your own account.');
    if (db.prepare('SELECT 1 FROM match_players WHERE user_id = ? LIMIT 1').get(u.id)) return bad(res, 'This player has game history. Switch the account off instead.');
    endSessions(u.id);
    tx(db, () => {
      db.prepare('UPDATE invites SET invited_by = NULL WHERE invited_by = ?').run(u.id);
      db.prepare('DELETE FROM invites WHERE used_by = ?').run(u.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
      ensureAdmin(db);
    });
    res.json({ ok: true });
  });

  // ---- Casino chips (Paper Moon) --------------------------------------------
  // Every wallet with what it owes the bank, plus the admin grant audit log. Grants add play chips
  // to a wallet (never to a loan) and need a reason; the log can't be edited or deleted.
  api.get('/casino', (_req, res) => {
    if (!casino) return bad(res, 'The casino chip bank is not set up.', 404);
    const wallets = db.prepare(`SELECT u.id, u.name, u.color, u.role, u.casino_enabled, u.disabled, f.name AS family_name,
        w.chips, w.loan_owed, (SELECT MAX(at) FROM casino_grants WHERE user_id = u.id) AS last_grant
      FROM users u JOIN families f ON f.id = u.family_id LEFT JOIN casino_wallets w ON w.user_id = u.id
      WHERE u.status = 'active' ORDER BY (w.chips IS NULL), w.chips DESC, u.name`).all()
      .map((r) => ({ id: r.id, name: r.name, color: r.color, family: r.family_name, chips: r.chips, owed: r.loan_owed || 0,
        lastGrant: r.last_grant, allowed: r.role !== 'kid' || !!r.casino_enabled, disabled: !!r.disabled }));
    const week = Date.now() - 7 * DAY;
    const g7 = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS chips FROM casino_grants WHERE at > ?').get(week);
    const free = db.prepare(`SELECT COALESCE(SUM(delta), 0) AS chips FROM casino_ledger WHERE reason IN ('topup', 'rescue', 'streak', 'welcome') AND at > ?`).get(Date.now() - DAY);
    const tot = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(chips), 0) AS chips, COALESCE(SUM(loan_owed), 0) AS owed, SUM(loan_owed > 0) AS loaners FROM casino_wallets').get();
    res.json({
      totals: { chips: tot.chips, wallets: tot.n, owed: tot.owed, loaners: tot.loaners || 0, grants7d: g7.chips, grantCount7d: g7.n, free24h: free.chips },
      wallets, grants: casino.grants(100), grantMax: require('./casino').GRANT_MAX,
    });
  });

  api.post('/casino/grant', (req, res) => {
    if (!casino) return bad(res, 'The casino chip bank is not set up.', 404);
    const u = userRow(req.body?.userId);
    if (!u) return bad(res, 'No such account.', 404);
    if (u.status !== 'active' || u.disabled) return bad(res, 'That account is switched off or not set up yet.');
    if (u.role === 'kid' && !u.casino_enabled) return bad(res, `A parent needs to switch the casino on for ${u.name} first.`);
    const r = casino.grant(req.user.id, u.id, req.body.amount, req.body.reason);
    if (!r.ok) return bad(res, r.error);
    res.json(r);
  });

  api.use((_req, res) => bad(res, 'Not found.', 404));
  return api;
}

module.exports = { createAdmin, dayKey, UNLOCK_COOKIE };

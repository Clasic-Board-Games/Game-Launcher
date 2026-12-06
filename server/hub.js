'use strict';
// Family Hub sign-in (docs/FAMILY_HUB.md).
//
// A family's Family Hub (their family organizer) can sign its kids in here, so a kid who opens
// 🎲 Family Games on their computer is in without the family code or a PIN.
//
// 1. A parent connects the launcher to their hub once (Family page → Family Hub). The launcher
//    reads the hub's public keys from <hub>/api/windows/games/jwks.json and keeps them.
// 2. The hub signs short ES256 passes:
//      scope "login"  - one kid, about a minute, used once. POST /api/hub/login (or open
//                       /hub-login#t=<pass>) signs that kid in with a normal session.
//      scope "manage" - the hub itself (Settings → Kids computers): list players, link a hub
//                       kid to a player, read the game library for the kids' Games tile.
// 3. Each hub kid is linked to one launcher player (hub_players). A kid who isn't linked yet
//    gets a new kid player made for them the first time (name and colour from the hub).
//
// The hub can never sign in a parent, and a switched-off or pending account stays out.
const crypto = require('node:crypto');
const express = require('express');
const auth = require('./auth');
const { publicManifest } = require('./games');
const { tx } = require('./db');

const COLORS = ['#1D4ED8', '#B4235A', '#0F766E', '#7C3AED', '#B45309', '#334155', '#BE123C', '#15803D'];
const MAX_PASS_SECONDS = 180;   // a pass may live at most this long
const SKEW = 30;                // clocks may differ by this much
const KEYS_REFRESH_MS = 6 * 3600 * 1000;

function createHub({ db, games, getRooms = () => null, tokens, secureCookies = false, log = console, fetchImpl = globalThis.fetch }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hub_connections (
      family_id INTEGER PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
      hub_url TEXT NOT NULL UNIQUE,
      jwks TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      connected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      connected_at INTEGER NOT NULL,
      refreshed_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hub_players (
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      hub_user_id TEXT NOT NULL,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      made_by_hub INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (family_id, hub_user_id)
    );
    CREATE TABLE IF NOT EXISTS hub_used_passes (
      jti TEXT PRIMARY KEY,
      exp INTEGER NOT NULL
    );`);

  const audience = tokens?.issuer || process.env.LAUNCHER_ISSUER || 'family-game-launcher';
  const clean = (s, max = 60) => String(s ?? '').trim().slice(0, max);
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const keysCache = new Map(); // hub_url -> Map(kid -> KeyObject)

  // ---------- helpers ----------

  /** An https origin (http only for this computer, for testing). */
  function hubOrigin(raw) {
    let u;
    try { u = new URL(clean(raw, 300).replace(/\/+$/, '')); } catch { return null; }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    if (u.username || u.password) return null;
    return u.origin;
  }

  /** RFC 7638 thumbprint, shown to the parent on both sides so they can check it matches. */
  function thumbprint(jwk) {
    const canon = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
    const hex = crypto.createHash('sha256').update(canon).digest('hex').toUpperCase();
    return hex.match(/../g).slice(0, 8).join(':');
  }

  function parseKeys(jwks) {
    const out = new Map();
    for (const k of Array.isArray(jwks?.keys) ? jwks.keys : []) {
      if (k?.kty !== 'EC' || k.crv !== 'P-256' || !k.kid || k.d) continue;   // never accept a private key
      try { out.set(String(k.kid), crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: k.x, y: k.y }, format: 'jwk' })); } catch { /* skip */ }
    }
    return out;
  }

  async function fetchKeys(origin) {
    const res = await fetchImpl(`${origin}/api/windows/games/jwks.json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`The hub answered ${res.status}. Check the address, and that Family Games is turned on in its Settings → Kids computers.`);
    const jwks = await res.json();
    const keys = parseKeys(jwks);
    if (!keys.size) throw new Error('That address didn’t give Family Hub sign-in keys.');
    return { jwks, keys };
  }

  const connectionByUrl = (url) => db.prepare('SELECT * FROM hub_connections WHERE hub_url = ?').get(url);
  const connectionFor = (familyId) => db.prepare('SELECT * FROM hub_connections WHERE family_id = ?').get(familyId);

  function keysFor(conn) {
    let k = keysCache.get(conn.hub_url);
    if (!k) { k = parseKeys(JSON.parse(conn.jwks)); keysCache.set(conn.hub_url, k); }
    return k;
  }

  /** The hub may have made a new key since: fetch its keys again (at most every few minutes when asked). */
  const lastRefresh = new Map();
  async function refreshKeys(conn, force = false) {
    const since = Date.now() - (lastRefresh.get(conn.hub_url) || conn.refreshed_at);
    if (!force && since < 5 * 60 * 1000) return null;
    lastRefresh.set(conn.hub_url, Date.now());
    try {
      const { jwks, keys } = await fetchKeys(conn.hub_url);
      db.prepare('UPDATE hub_connections SET jwks = ?, refreshed_at = ? WHERE family_id = ?').run(JSON.stringify(jwks), Date.now(), conn.family_id);
      keysCache.set(conn.hub_url, keys);
      return keys;
    } catch (e) {
      log.warn?.(`Family Hub keys for ${conn.hub_url}: ${e.message}`);
      return null;
    }
  }

  function decode(token) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) throw new Error('bad pass');
    try {
      return { parts, header: JSON.parse(Buffer.from(parts[0], 'base64url')), claims: JSON.parse(Buffer.from(parts[1], 'base64url')) };
    } catch { throw new Error('bad pass'); }
  }

  /** Check a pass from a connected hub. Returns { conn, claims } or throws. */
  async function verifyPass(token, scope) {
    const { parts, header, claims } = decode(token);
    if (header.alg !== 'ES256' || !header.kid) throw new Error('bad pass');
    const conn = connectionByUrl(String(claims.iss || ''));
    if (!conn) throw new Error('This Family Hub isn’t connected to the game launcher.');
    let key = keysFor(conn).get(String(header.kid));
    if (!key) key = (await refreshKeys(conn))?.get(String(header.kid));
    if (!key) throw new Error('unknown key');
    const ok = crypto.verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new Error('bad signature');
    const now = Math.floor(Date.now() / 1000);
    if (claims.aud !== audience) throw new Error('wrong audience');
    if (claims.scope !== scope) throw new Error('wrong scope');
    if (!(claims.exp > now - SKEW)) throw new Error('expired');
    if (!(claims.iat <= now + SKEW) || claims.exp - claims.iat > MAX_PASS_SECONDS) throw new Error('bad lifetime');
    if (Date.now() - conn.refreshed_at > KEYS_REFRESH_MS) void refreshKeys(conn, true);
    return { conn, claims };
  }

  /** Login passes work once. */
  function spend(jti, exp) {
    if (!jti || typeof jti !== 'string' || jti.length > 100) throw new Error('bad pass');
    db.prepare('DELETE FROM hub_used_passes WHERE exp < ?').run(Math.floor(Date.now() / 1000) - SKEW);
    try { db.prepare('INSERT INTO hub_used_passes (jti, exp) VALUES (?, ?)').run(jti, exp); } catch { throw new Error('This sign-in was already used.'); }
  }

  /** Nearest launcher colour to the hub's colour. */
  function nearestColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return COLORS[0];
    const rgb = (h) => [0, 2, 4].map((i) => parseInt(h.replace('#', '').slice(i, i + 2), 16));
    const [r, g, b] = rgb(m[1]);
    let best = COLORS[0]; let bestD = Infinity;
    for (const c of COLORS) {
      const [cr, cg, cb] = rgb(c);
      const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  }

  /** A name nobody else in the family has ("Brigham", else "Brigham 2"). */
  function freeName(familyId, wanted, exceptId = 0) {
    const base = clean(wanted, 30) || 'Player';
    const taken = (n) => !!db.prepare('SELECT 1 FROM users WHERE family_id = ? AND lower(name) = lower(?) AND id != ?').get(familyId, n, exceptId);
    if (!taken(base)) return base;
    for (let i = 2; i < 100; i++) if (!taken(`${base.slice(0, 26)} ${i}`)) return `${base.slice(0, 26)} ${i}`;
    return `${base.slice(0, 22)} ${crypto.randomBytes(3).toString('hex')}`;
  }

  function makePlayer(familyId, hubUserId, name, color) {
    return tx(db, () => {
      const u = db.prepare(`INSERT INTO users (family_id, name, color, role, status, created_at) VALUES (?, ?, ?, 'kid', 'active', ?)`)
        .run(familyId, freeName(familyId, name), nearestColor(color), Date.now());
      const id = Number(u.lastInsertRowid);
      db.prepare('INSERT INTO hub_players (family_id, hub_user_id, user_id, made_by_hub, created_at) VALUES (?, ?, ?, 1, ?)').run(familyId, hubUserId, id, Date.now());
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    });
  }

  const linkFor = (familyId, hubUserId) => db.prepare('SELECT * FROM hub_players WHERE family_id = ? AND hub_user_id = ?').get(familyId, hubUserId);

  // ---------- routes ----------
  const router = express.Router();
  router.use(express.json({ limit: '20kb' }));

  // The parent's side (Family page).
  router.get('/link', auth.requireParent, (req, res) => {
    const c = connectionFor(req.user.family_id);
    res.json({ connected: !!c, hubUrl: c?.hub_url ?? null, fingerprint: c?.fingerprint ?? null, connectedAt: c?.connected_at ?? null,
      linkedPlayers: c ? db.prepare('SELECT COUNT(*) AS n FROM hub_players WHERE family_id = ?').get(req.user.family_id).n : 0 });
  });

  router.post('/link', auth.requireParent, async (req, res) => {
    const origin = hubOrigin(req.body?.hubUrl);
    if (!origin) return bad(res, 'Enter your Family Hub’s address, like https://yourfamily.thefamilyhub.online');
    const other = connectionByUrl(origin);
    if (other && other.family_id !== req.user.family_id) return bad(res, 'That Family Hub is already connected to another family here.', 409);
    let got;
    try { got = await fetchKeys(origin); } catch (e) { return bad(res, `Couldn’t reach that Family Hub: ${e.message}`, 502); }
    const fingerprint = thumbprint([...Object.values(got.jwks.keys)].find((k) => k.kty === 'EC'));
    db.prepare(`INSERT INTO hub_connections (family_id, hub_url, jwks, fingerprint, connected_by, connected_at, refreshed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(family_id) DO UPDATE SET hub_url = excluded.hub_url, jwks = excluded.jwks, fingerprint = excluded.fingerprint,
        connected_by = excluded.connected_by, connected_at = excluded.connected_at, refreshed_at = excluded.refreshed_at`)
      .run(req.user.family_id, origin, JSON.stringify(got.jwks), fingerprint, req.user.id, Date.now(), Date.now());
    keysCache.set(origin, got.keys);
    res.json({ connected: true, hubUrl: origin, fingerprint });
  });

  router.delete('/link', auth.requireParent, (req, res) => {
    const c = connectionFor(req.user.family_id);
    if (c) keysCache.delete(c.hub_url);
    db.prepare('DELETE FROM hub_connections WHERE family_id = ?').run(req.user.family_id);
    res.json({ connected: false });   // the links stay, so reconnecting picks up where it left off
  });

  // A kid's sign-in pass.
  router.post('/login', async (req, res) => {
    let conn; let claims;
    try {
      ({ conn, claims } = await verifyPass(req.body?.token, 'login'));
      spend(claims.jti, claims.exp);
    } catch (e) {
      return bad(res, /already used|isn’t connected/.test(e.message) ? e.message : 'This sign-in link didn’t work. Open Family Games again from your computer.', 401);
    }
    const hubUserId = clean(claims.sub, 64);
    if (!hubUserId) return bad(res, 'bad pass', 401);
    if (claims.role === 'parent' || claims.role === 'admin') return bad(res, 'Family Hub can’t sign in a parent. Sign in with your email and password.', 403);
    const link = linkFor(conn.family_id, hubUserId);
    let user = link && db.prepare('SELECT * FROM users WHERE id = ?').get(link.user_id);
    if (link && !user) db.prepare('DELETE FROM hub_players WHERE family_id = ? AND hub_user_id = ?').run(conn.family_id, hubUserId);
    if (!user) user = makePlayer(conn.family_id, hubUserId, claims.name, claims.color);
    if (user.role === 'parent') return bad(res, 'Family Hub can’t sign in a parent. Sign in with your email and password.', 403);
    if (user.disabled) return bad(res, 'This account is switched off. Ask a parent.', 403);
    if (user.status !== 'active') return bad(res, 'A parent still needs to approve your account.', 403);
    // Players the hub made keep the hub's name and colour.
    if (link?.made_by_hub) {
      const name = freeName(conn.family_id, claims.name || user.name, user.id);
      const color = nearestColor(claims.color || user.color);
      if (name !== user.name || color !== user.color) {
        db.prepare('UPDATE users SET name = ?, color = ? WHERE id = ?').run(name, color, user.id);
        user = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
      }
    }
    auth.setSessionCookie(res, auth.createSession(db, user.id), secureCookies);
    res.json({ user: auth.publicUser(user) });
  });

  // The hub's side (Settings → Kids computers). Authorization: Bearer <manage pass>.
  const manage = express.Router();
  manage.use(async (req, res, next) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    try {
      const { conn } = await verifyPass(m?.[1], 'manage');
      req.hub = conn;
      next();
    } catch (e) {
      bad(res, e.message === 'unknown key' || e.message === 'bad signature' ? 'The game launcher doesn’t recognise this Family Hub’s key. Connect it again on the launcher’s Family page.' : e.message, 401);
    }
  });

  manage.get('/status', (req, res) => {
    const f = db.prepare('SELECT name FROM families WHERE id = ?').get(req.hub.family_id);
    res.json({ ok: true, family: f?.name ?? null, fingerprint: req.hub.fingerprint, games: [...games.values()].filter((g) => g.manifest.playable).length });
  });

  manage.get('/players', (req, res) => {
    const links = new Map(db.prepare('SELECT user_id, hub_user_id FROM hub_players WHERE family_id = ?').all(req.hub.family_id).map((r) => [r.user_id, r.hub_user_id]));
    const players = db.prepare(`SELECT * FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0 ORDER BY name`).all(req.hub.family_id)
      .map((u) => ({ id: u.id, name: u.name, color: u.color, role: u.role, linkable: u.role !== 'parent', hubUserId: links.get(u.id) ?? null }));
    res.json({ players });
  });

  /** Link a hub kid: { userId } (an existing player), { userId: "new", name, color }, or { userId: null } to unlink. */
  manage.put('/links/:hubUserId', (req, res) => {
    const hubUserId = clean(req.params.hubUserId, 64);
    const fam = req.hub.family_id;
    const want = req.body?.userId;
    if (want === null) {
      db.prepare('DELETE FROM hub_players WHERE family_id = ? AND hub_user_id = ?').run(fam, hubUserId);
      return res.json({ hubUserId, userId: null });
    }
    if (want === 'new') {
      db.prepare('DELETE FROM hub_players WHERE family_id = ? AND hub_user_id = ?').run(fam, hubUserId);
      const u = makePlayer(fam, hubUserId, req.body?.name, req.body?.color);
      return res.json({ hubUserId, userId: u.id, player: auth.publicUser(u) });
    }
    const u = db.prepare('SELECT * FROM users WHERE id = ? AND family_id = ?').get(Number(want), fam);
    if (!u || u.status !== 'active' || u.disabled) return bad(res, 'No such player in this family.', 404);
    if (u.role === 'parent') return bad(res, 'A parent’s account can’t be signed in from Family Hub.', 403);
    tx(db, () => {
      db.prepare('DELETE FROM hub_players WHERE family_id = ? AND (hub_user_id = ? OR user_id = ?)').run(fam, hubUserId, u.id);
      db.prepare('INSERT INTO hub_players (family_id, hub_user_id, user_id, made_by_hub, created_at) VALUES (?, ?, ?, 0, ?)').run(fam, hubUserId, u.id, Date.now());
    });
    res.json({ hubUserId, userId: u.id, player: auth.publicUser(u) });
  });

  /** The library for the kids' 🎲 Games tile: each game's own name, art and text, plus tables waiting for players. */
  manage.get('/catalog', (req, res) => {
    const order = { live: 0, beta: 1, 'coming-soon': 2 };
    const list = [...games.values()].map((g) => publicManifest(g.manifest))
      .sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.name.localeCompare(b.name))
      .map((m) => ({
        id: m.id, name: m.name, status: m.status, playable: !!m.playable, tagline: m.tagline ?? '', category: m.category ?? '',
        players: m.players, durationMinutes: m.durationMinutes ?? null,
        icon: m.icon ?? null, banner: m.banner ?? null, cover: m.cover ?? null,
        play: m.kind === 'external' ? `/game/${m.id}/play` : `/game/${m.id}`,
      }));
    const open = [];
    for (const room of getRooms()?.values?.() ?? []) {
      if (room.familyId !== req.hub.family_id || room.status !== 'lobby') continue;
      const g = games.get(room.gameId);
      const host = room.seats.find((s) => s.userId === room.hostId) || room.seats[0];
      open.push({ code: room.code, gameId: room.gameId, gameName: g?.manifest.name ?? room.gameId, host: host?.name ?? null,
        seats: room.seats.length, maxPlayers: g?.manifest.players.max ?? null, join: `/room/${room.code}` });
    }
    res.json({ games: list, rooms: open });
  });

  router.use('/manage', manage);

  /** /hub-login#t=<pass>&next=/game/low-tide/play : the page the kids' Games window opens. The pass stays in the fragment (never logged). */
  function loginPage(_req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Signing in…</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d14;color:#fff;font:16px/1.5 system-ui,sans-serif}
main{text-align:center;padding:24px;max-width:460px}p{color:#aab}</style></head><body><main><h1 id="h">Signing in…</h1><p id="p"></p></main>
<script>
(async () => {
  const q = new URLSearchParams(location.hash.slice(1));
  const t = q.get('t') || '';
  let next = q.get('next') || '/';
  if (!/^\\/(?!\\/)[\\w\\-./?=&%#]*$/.test(next)) next = '/';
  history.replaceState(null, '', location.pathname);
  try {
    const r = await fetch('/api/hub/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: t }), credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Sign-in didn’t work.');
    location.replace(next);
  } catch (e) {
    document.getElementById('h').textContent = 'Couldn’t sign you in';
    document.getElementById('p').textContent = e.message;
  }
})();
</script></body></html>`);
  }

  return { router, loginPage, verifyPass, thumbprint, nearestColor };
}

module.exports = { createHub };

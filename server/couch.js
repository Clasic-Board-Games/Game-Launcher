'use strict';
// Couch play: TV mode, scan-to-join guest passes, the "What's next?" vote and watch reactions.
// See docs/COUCH.md.
//
// Decisions (Cade, 2026-12-17):
// - TV mode first for party and card games: games opt in with "tv": true in their manifest.
// - A TV pairs once: it shows a code, a parent scans it and names the TV. The TV gets its own
//   sign-in (cookie fgl_tv) that can only show tables. It never sees profiles, chat or the casino bank.
// - Party games ("walkIn": true, Cade 2026-12-24): the host picks per table how people get in, starting on
//   "Walk right in"; everyone joins before the game starts and nobody joins during it. A kid's table starts
//   on "Ask me first", and only a parent can open it up.
// - Everywhere else the table host or any parent (of the host's family) lets each guest in. A guest pass is a name and
//   a colour, lasts until 3 AM, and never counts on ladders.
// - A dropped player's seat waits 5 minutes before a bot covers (each game's server does this).
// - Watchers react with six fixed reactions; they only join voice if the host adds them to the party.
//
// HTTP (all under /api):
//   POST /tv/start                    -> { code, poll }          a TV asks for a pairing code (no sign-in)
//   GET  /tv/poll?p=                  -> { status }              'waiting' | 'paired' (sets the TV cookie) | 'expired'
//   POST /tv/pair { code, name, kidsCanHost }                  a parent pairs the TV showing that code
//   GET  /tv/devices                  -> { tvs }                 this family's TVs
//   PUT  /tv/devices/:id { name?, kidsCanHost? }  DELETE /tv/devices/:id   (parents)
//   POST /tv/devices/:id/show { gameId, tableId?, watch? }      put my table (or one I may watch) on that TV
//   POST /tv/devices/:id/clear                                   back to the TV's home screen
//   GET  /tv/state                    -> what the TV shows (TV cookie). An idle TV picks up a party table by itself
//   POST /tables/code { gameId, tableId? } -> { code, url }      a join code for the table I sit at
//   POST /tables/code/settings { code, entry?: 'open' | 'ask', locked? }   the host or a parent (walkIn games)
//   GET  /j/:code                     -> { gameId, gameName, hostName, door, ... }   public: what a code opens
//   POST /guest/ask { code, name, color } -> { id, secret }      someone without an account asks to sit down;
//                                     { status: 'approved', next } (and the session) when the table lets people walk in
//   POST /guest/remove { userId, gameId, tableId }               the host or a parent ends a guest's pass
//   GET  /guest/ask/:id?s=            -> { status, next? }       'waiting' | 'approved' (sets the session) | 'declined'
//   POST /guest/answer { id, answer: 'in' | 'no' }               the host or a parent answers
//   GET  /qr.svg?d=                   -> a QR code picture (only for this site's own join and pair links)
// Socket (signed-in players):
//   vote:cast { voteId, option }  vote:go { voteId, option? }  watch:react { gameId, tableId, r }
//   server -> client: guest:ask, guest:gone, vote:open, vote:update, vote:done, watch:reaction
const express = require('express');
const crypto = require('node:crypto');
const qrcode = require('qrcode-generator');
const auth = require('./auth');
const { tx } = require('./db');
const { lobbyPerson } = require('./avatar');

const PAIR_MS = 5 * 60 * 1000;
const TV_COOKIE = 'fgl_tv';
const TV_ONLINE_MS = 30 * 1000;
const JOIN_CODE_MS = 12 * 3600 * 1000;
const ASK_MS = 10 * 60 * 1000;
const MAX_ASKS = 20; // people waiting for one table
const MAX_PASSES = 60; // guest passes one code can hand out
const DEVICE_COOKIE = 'fgl_scan'; // tells a scanned phone apart, so a removed guest can't scan straight back in
const BAD_CODES = 30; // wrong codes one address may try in BAD_CODE_MS
const BAD_CODE_MS = 10 * 60 * 1000;
const VOTE_MS = 30 * 1000;
const FOLLOW_MS = 5 * 60 * 1000;
const REACTIONS = ['love', 'cheer', 'fire', 'ha', 'wow', 'gg'];
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function code(len) {
  const b = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[b[i] % CODE_ALPHABET.length];
  return s;
}
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** The next 3 AM (server time) at least an hour away: when a guest pass ends. */
function guestPassEnd(now = Date.now()) {
  const d = new Date(now);
  d.setHours(3, 0, 0, 0);
  if (d.getTime() <= now + 3600 * 1000) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function createCouch({ db, games, tokens, io, friends, secureCookies = false, log = console }) {
  db.exec(`CREATE TABLE IF NOT EXISTS tv_devices (
    id INTEGER PRIMARY KEY,
    family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kids_can_host INTEGER NOT NULL DEFAULT 1,
    secret_hash TEXT NOT NULL UNIQUE,
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    last_seen INTEGER
  )`);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('guest_until')) db.exec('ALTER TABLE users ADD COLUMN guest_until INTEGER');

  const pairings = new Map(); // code -> { code, poll, expiresAt, secret? }
  const showing = new Map(); // tv id -> { gameId, tableId, watch, by, since }
  const stopped = new Map(); // tv id -> table key somebody took off that TV, so it doesn't come straight back
  const joinCodes = new Map(); // code -> { code, gameId, tableId, hostId, familyId, expiresAt, entry, locked, passes: guest id -> device, blocked: devices, seen: who has sat there }
  const asks = new Map(); // id -> guest request
  const votes = new Map(); // table key -> vote
  const follows = new Map(); // host id -> { gameId, voters, until }
  const lastReact = new Map();
  const badCodes = new Map(); // address -> { n, until }

  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));
  const bad = (res, msg, status = 400) => res.status(status).json({ error: msg });
  const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  const tableKey = (gameId, tableId) => `${gameId}\n${tableId}`;
  const gameOk = (id) => { const g = games.get(String(id || '')); return g && g.manifest.kind === 'external' && g.manifest.playable ? g : null; };
  const isCasino = (g) => !!g?.manifest.casino || g?.manifest.id === 'paper-moon';
  const userById = (id) => db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0`).get(Number(id));
  const parentsOf = (familyId) => db.prepare(`SELECT id FROM users WHERE family_id = ? AND role = 'parent' AND status = 'active' AND disabled = 0`).all(familyId).map((r) => r.id);
  const setCookie = (res, name, value, maxAgeSec) => {
    const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (secureCookies) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  };
  const howToPlay = (g) => (Array.isArray(g?.manifest.howToPlay?.steps) ? g.manifest.howToPlay.steps : []);

  // ---------------------------------------------------------------- TVs
  function tvFromReq(req) {
    const secret = auth.parseCookies(req.headers.cookie)[TV_COOKIE];
    if (!secret) return null;
    const tv = db.prepare('SELECT * FROM tv_devices WHERE secret_hash = ?').get(sha(secret));
    if (tv) db.prepare('UPDATE tv_devices SET last_seen = ? WHERE id = ?').run(Date.now(), tv.id);
    return tv || null;
  }
  const tvUser = (tv) => ({ id: `tv-${tv.id}`, name: `${tv.name} TV`.slice(0, 24), family_id: tv.family_id, role: 'tv', color: '#1F2340' });
  const publicTv = (tv) => ({
    id: tv.id, name: tv.name, kidsCanHost: !!tv.kids_can_host, online: !!tv.last_seen && Date.now() - tv.last_seen < TV_ONLINE_MS,
    showing: showing.get(tv.id) ? { gameId: showing.get(tv.id).gameId, gameName: games.get(showing.get(tv.id).gameId)?.manifest.name || '' } : null,
  });

  router.post('/tv/start', (_req, res) => {
    for (const [c, p] of pairings) if (p.expiresAt < Date.now()) pairings.delete(c);
    if (pairings.size > 500) return bad(res, 'Too many TVs are pairing right now. Try again in a minute.', 429);
    let c;
    do c = code(4); while (pairings.has(c));
    const p = { code: c, poll: auth.randomToken(18), expiresAt: Date.now() + PAIR_MS };
    pairings.set(c, p);
    res.json({ code: c, poll: p.poll, expiresAt: p.expiresAt, pairUrl: `/tv/pair?code=${c}` });
  });

  router.get('/tv/poll', (req, res) => {
    const p = [...pairings.values()].find((x) => x.poll === String(req.query.p || ''));
    if (!p || p.expiresAt < Date.now()) return res.json({ status: 'expired' });
    if (!p.secret) return res.json({ status: 'waiting', expiresAt: p.expiresAt });
    setCookie(res, TV_COOKIE, p.secret, 10 * 365 * 86400);
    pairings.delete(p.code);
    res.json({ status: 'paired' });
  });

  router.post('/tv/pair', auth.requireParent, (req, res) => {
    const c = clean(req.body?.code, 12).toUpperCase().replace(/^TV-?/, '').replace(/[^A-Z0-9]/g, '');
    const p = pairings.get(c);
    if (!p || p.expiresAt < Date.now()) return bad(res, "That code isn't on any TV right now. Check the code on the TV, or reload the TV page for a new one.", 404);
    if (p.secret) return bad(res, 'That TV is already paired.', 409);
    const name = clean(req.body?.name, 30) || 'Living room';
    const secret = auth.randomToken(32);
    const r = db.prepare('INSERT INTO tv_devices (family_id, name, kids_can_host, secret_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.user.family_id, name, req.body?.kidsCanHost === false ? 0 : 1, sha(secret), req.user.id, Date.now());
    p.secret = secret;
    res.json({ tv: publicTv(db.prepare('SELECT * FROM tv_devices WHERE id = ?').get(Number(r.lastInsertRowid))) });
  });

  router.get('/tv/devices', auth.requireUser, (req, res) => {
    if (req.user.role === 'guest') return res.json({ tvs: [] });
    res.json({ tvs: db.prepare('SELECT * FROM tv_devices WHERE family_id = ? ORDER BY name').all(req.user.family_id).map(publicTv) });
  });
  const familyTv = (req) => db.prepare('SELECT * FROM tv_devices WHERE id = ? AND family_id = ?').get(Number(req.params.id), req.user.family_id);
  router.put('/tv/devices/:id', auth.requireParent, (req, res) => {
    const tv = familyTv(req);
    if (!tv) return bad(res, 'No such TV.', 404);
    const name = req.body?.name != null ? clean(req.body.name, 30) || tv.name : tv.name;
    const kids = typeof req.body?.kidsCanHost === 'boolean' ? (req.body.kidsCanHost ? 1 : 0) : tv.kids_can_host;
    db.prepare('UPDATE tv_devices SET name = ?, kids_can_host = ? WHERE id = ?').run(name, kids, tv.id);
    res.json({ tv: publicTv({ ...tv, name, kids_can_host: kids }) });
  });
  router.delete('/tv/devices/:id', auth.requireParent, (req, res) => {
    const tv = familyTv(req);
    if (!tv) return bad(res, 'No such TV.', 404);
    db.prepare('DELETE FROM tv_devices WHERE id = ?').run(tv.id);
    showing.delete(tv.id);
    res.json({ ok: true });
  });

  router.post('/tv/devices/:id/show', auth.requireUser, (req, res) => {
    const tv = familyTv(req);
    if (!tv) return bad(res, 'No such TV.', 404);
    if (req.user.role === 'guest') return bad(res, 'Guests can\'t use the TV.', 403);
    if (req.user.role === 'kid' && !tv.kids_can_host) return bad(res, 'Ask a parent: kids can\'t host on this TV.', 403);
    const g = gameOk(req.body?.gameId);
    if (!g) return bad(res, 'No such game.', 404);
    if (!g.manifest.tv) return bad(res, `${g.manifest.name} doesn't have a TV view yet.`, 409);
    const watch = !!req.body?.watch;
    const tableId = clean(req.body?.tableId, 80) || friends.tableOf(req.user.id, g.manifest.id)?.id;
    if (!tableId) return bad(res, 'Sit down at a table first, then put it on the TV.', 409);
    const seated = friends.peopleAt(g.manifest.id, tableId).some((p) => p.user.id === req.user.id);
    if (!seated && !(watch && friends.canWatchTable(req.user, g.manifest.id, tableId))) return bad(res, 'You can only show a table you sit at, or one you may watch.', 403);
    stopped.delete(tv.id);
    showing.set(tv.id, { gameId: g.manifest.id, tableId, watch: !seated, by: req.user.id, since: Date.now() });
    const jc = seated ? joinCodeFor(req.user, g.manifest.id, tableId) : null;
    res.json({ ok: true, tv: publicTv(tv), joinCode: jc?.code || null });
  });
  router.post('/tv/devices/:id/clear', auth.requireUser, (req, res) => {
    const tv = familyTv(req);
    if (!tv) return bad(res, 'No such TV.', 404);
    if (req.user.role === 'guest') return bad(res, 'Guests can\'t use the TV.', 403);
    const was = showing.get(tv.id);
    if (was) stopped.set(tv.id, tableKey(was.gameId, was.tableId));
    showing.delete(tv.id);
    res.json({ ok: true });
  });

  /**
   * A TV with nothing on it picks up a party table (walkIn games) that someone in its family is hosting and hasn't
   * started, so the join QR shows up without anyone tapping TV. Not one somebody just took off this TV, and not one
   * that another of the family's TVs is showing.
   */
  function pickUpTable(tv) {
    const now = showing.get(tv.id);
    if (now && friends.peopleAt(now.gameId, now.tableId).length) return;
    const family = db.prepare(`SELECT * FROM users WHERE family_id = ? AND role != 'guest' AND status = 'active' AND disabled = 0`).all(tv.family_id);
    const taken = new Set([...showing].filter(([id]) => id !== tv.id).map(([, s]) => tableKey(s.gameId, s.tableId)));
    for (const g of games.values()) {
      if (!g.manifest.walkIn || !g.manifest.tv || !gameOk(g.manifest.id)) continue;
      for (const u of family) {
        if (u.role === 'kid' && !tv.kids_can_host) continue;
        const t = friends.tableOf(u.id, g.manifest.id);
        if (!t?.host || t.status === 'playing') continue;
        const key = tableKey(g.manifest.id, t.id);
        if (taken.has(key) || stopped.get(tv.id) === key) continue;
        showing.set(tv.id, { gameId: g.manifest.id, tableId: t.id, watch: false, by: u.id, since: Date.now() });
        joinCodeFor(u, g.manifest.id, t.id);
        return;
      }
    }
  }

  router.get('/tv/state', (req, res) => {
    const tv = tvFromReq(req);
    if (!tv) return res.status(401).json({ error: 'This TV isn\'t paired.', paired: false });
    pickUpTable(tv);
    const fam = db.prepare('SELECT name FROM families WHERE id = ?').get(tv.family_id);
    const out = { paired: true, tv: { id: tv.id, name: tv.name, family: fam?.name || '' }, show: null };
    const s = showing.get(tv.id);
    const g = s && gameOk(s.gameId);
    if (s && g) {
      const people = friends.peopleAt(s.gameId, s.tableId);
      if (!people.length && Date.now() - s.since > 10 * 60 * 1000) showing.delete(tv.id); // everyone left a while ago
      const status = people.find((p) => p.status === 'playing')?.status || people.find((p) => p.status === 'over')?.status || (people.length ? 'waiting' : 'gone');
      const jc = [...joinCodes.values()].find((j) => j.gameId === s.gameId && j.tableId === s.tableId && j.expiresAt > Date.now());
      const v = votes.get(tableKey(s.gameId, s.tableId));
      out.show = {
        gameId: s.gameId, gameName: g.manifest.name, tableId: s.tableId, watch: s.watch, status,
        // The TV watches the table from a spectator seat: it never sees anyone's hand.
        url: `${g.manifest.external.url}/#lt=${encodeURIComponent(tokens.issue(tvUser(tv), g.manifest.id))}&watch=${encodeURIComponent(s.tableId)}&tv=1`,
        joinCode: jc?.code || null,
        door: jc && g.manifest.walkIn ? { entry: jc.entry, locked: jc.locked } : null,
        people: people.map((p) => ({ ...lobbyPerson(p.user), host: p.host, guest: p.user.role === 'guest' })),
        maxPlayers: g.manifest.players.max,
        rules: howToPlay(g).slice(0, 3),
        vote: v && !v.done ? publicVote(v) : null,
      };
    }
    res.json(out);
  });

  /** Lets the sync API accept a TV's token: the TV is a spectator with no account. */
  function tvPlayer(sub) {
    const m = /^tv-(\d+)$/.exec(String(sub || ''));
    if (!m) return null;
    const tv = db.prepare('SELECT * FROM tv_devices WHERE id = ?').get(Number(m[1]));
    return tv ? { ...tvUser(tv), isTv: true } : null;
  }

  // ---------------------------------------------------------------- join codes and guest passes
  function joinCodeFor(user, gameId, tableId) {
    for (const j of joinCodes.values()) {
      if (j.expiresAt < Date.now()) joinCodes.delete(j.code);
      else if (j.gameId === gameId && j.tableId === tableId) return j;
    }
    let c;
    do c = code(5); while (joinCodes.has(c));
    const j = { code: c, gameId, tableId, hostId: user.id, familyId: user.family_id, expiresAt: Date.now() + JOIN_CODE_MS,
      entry: walkIn(gameId) && user.role !== 'kid' ? 'open' : 'ask', locked: false, passes: new Map(), blocked: new Set(), seen: new Set() };
    for (const p of friends.peopleAt(gameId, tableId)) j.seen.add(p.user.id);
    joinCodes.set(c, j);
    return j;
  }
  const walkIn = (gameId) => !!games.get(gameId)?.manifest.walkIn;
  const liveCode = (c) => { const j = joinCodes.get(String(c || '').toUpperCase()); return j && j.expiresAt > Date.now() ? j : null; };
  /** liveCode for someone with no account: an address that keeps guessing wrong codes has to wait. */
  function publicCode(req, res, c, gone) {
    const now = Date.now();
    const seen = badCodes.get(req.ip);
    if (seen && seen.until > now && seen.n >= BAD_CODES) { bad(res, 'Too many wrong codes. Wait a few minutes and try again.', 429); return null; }
    const j = liveCode(c);
    if (j) return j;
    if (seen && seen.until > now) seen.n++; else badCodes.set(req.ip, { n: 1, until: now + BAD_CODE_MS });
    bad(res, gone, 404);
    return null;
  }
  /** Can someone scan in right now? 'open', or why not: 'locked', 'playing' (a game is on), 'empty' (nobody at the table). */
  function door(j) {
    if (!walkIn(j.gameId)) return 'open';
    const people = friends.peopleAt(j.gameId, j.tableId);
    if (!people.length) return 'empty';
    if (people.some((p) => p.status === 'playing')) return 'playing';
    return j.locked ? 'locked' : 'open';
  }
  const DOOR_TEXT = {
    locked: 'The host locked the room.',
    playing: 'A game is on right now. You can join when it ends.',
    empty: 'Nobody is at that table right now.',
  };
  /** The host (whoever shared the table or hosts it now) or a parent of that family. Never a guest. */
  function canManage(user, j) {
    if (user.role === 'guest') return false;
    if (user.id === j.hostId || (user.role === 'parent' && user.family_id === j.familyId)) return true;
    return friends.peopleAt(j.gameId, j.tableId).some((p) => p.host && p.user.id === user.id);
  }
  const deviceOf = (req) => auth.parseCookies(req.headers.cookie)[DEVICE_COOKIE] || null;
  const nextFor = (j) => `/game/${j.gameId}/play?join=${encodeURIComponent(j.tableId)}${walkIn(j.gameId) ? '&scan=1' : ''}`;

  router.post('/tables/code', auth.requireUser, (req, res) => {
    if (req.user.role === 'guest') return bad(res, 'Guests can\'t share a table.', 403);
    const g = gameOk(req.body?.gameId);
    if (!g) return bad(res, 'No such game.', 404);
    if (isCasino(g)) return bad(res, 'Casino tables can\'t be shared with a code.', 409);
    const tableId = clean(req.body?.tableId, 80) || friends.tableOf(req.user.id, g.manifest.id)?.id;
    if (!tableId || !friends.peopleAt(g.manifest.id, tableId).some((p) => p.user.id === req.user.id)) return bad(res, 'Sit down at a table first.', 409);
    const j = joinCodeFor(req.user, g.manifest.id, tableId);
    res.json({ code: j.code, url: `/j/${j.code}`, gameName: g.manifest.name, ...codeSettings(req.user, j) });
  });
  const codeSettings = (user, j) => ({ walkIn: walkIn(j.gameId), entry: j.entry, locked: j.locked, canManage: canManage(user, j), canOpen: user.role !== 'kid' });

  router.post('/tables/code/settings', auth.requireUser, (req, res) => {
    const j = liveCode(req.body?.code);
    if (!j) return bad(res, 'That code has ended.', 404);
    if (!walkIn(j.gameId)) return bad(res, 'This game always asks the host first.', 409);
    if (!canManage(req.user, j)) return bad(res, 'Only the host or a parent can change that.', 403);
    const { entry, locked } = req.body;
    if (entry != null && !['open', 'ask'].includes(entry)) return bad(res, 'Pick how people get in.');
    if (entry === 'open' && req.user.role === 'kid') return bad(res, 'Ask a parent to let people walk right in.', 403);
    if (entry) j.entry = entry;
    if (typeof locked === 'boolean') j.locked = locked;
    res.json(codeSettings(req.user, j));
  });

  router.get('/j/:code', (req, res) => {
    const j = publicCode(req, res, req.params.code, 'That code has ended. Ask for the code on the TV or the host\'s screen.');
    if (!j) return;
    // Someone who was at the table (their phone died, they closed the tab) gets back in during a game: their seat is waiting.
    const back = !!req.user && j.seen.has(req.user.id);
    const g = games.get(j.gameId);
    const host = db.prepare('SELECT name, color FROM users WHERE id = ?').get(j.hostId);
    const people = friends.peopleAt(j.gameId, j.tableId);
    const fam = db.prepare('SELECT name FROM families WHERE id = ?').get(j.familyId);
    res.json({ code: j.code, gameId: j.gameId, tableId: j.tableId, gameName: g?.manifest.name || '', hostName: host?.name || '', familyName: fam?.name || '', playing: people.length, icon: g?.manifest.icon || null, entry: j.entry, door: back ? 'open' : door(j), back, next: nextFor(j) });
  });

  router.post('/guest/ask', (req, res) => {
    const j = publicCode(req, res, req.body?.code, 'That code has ended.');
    if (!j) return;
    const at = door(j);
    if (at !== 'open') return bad(res, DOOR_TEXT[at], 409);
    let device = deviceOf(req);
    if (device && j.blocked.has(device)) return bad(res, 'The host removed this phone from the table.', 403);
    if (j.passes.size >= MAX_PASSES) return bad(res, 'This code has let in as many guests as it can. Ask the host to open a new table.', 429);
    const name = clean(req.body?.name, 12).replace(/[^\p{L}\p{N} '.-]/gu, '');
    if (!name) return bad(res, 'Type your first name.');
    const color = /^#[0-9a-fA-F]{6}$/.test(req.body?.color || '') ? req.body.color : '#7C3AED';
    const newDevice = !device;
    if (newDevice) device = auth.randomToken(12);
    // Added after the session cookie, which replaces any cookie set before it.
    const markDevice = () => { if (newDevice) setCookie(res, DEVICE_COOKIE, device, 86400); };
    if (j.entry === 'open') {
      const pass = givePass(j, { name, color, device });
      auth.setSessionCookie(res, pass.token, secureCookies);
      markDevice();
      return res.json({ status: 'approved', next: nextFor(j) });
    }
    const pending = [...asks.values()].filter((a) => a.code === j.code && a.status === 'waiting').length;
    if (pending >= MAX_ASKS) return bad(res, 'Lots of people are asking right now. Try again in a moment.', 429);
    const a = { id: auth.randomToken(9), secret: auth.randomToken(18), code: j.code, name, color, device, status: 'waiting', createdAt: Date.now() };
    asks.set(a.id, a);
    for (const uid of approversFor(j)) io.to(`user:${uid}`).emit('guest:ask', publicAsk(a, j));
    markDevice();
    res.json({ id: a.id, secret: a.secret });
  });
  /** Make a guest: a throwaway player in the host's family, signed in until 3 AM. */
  function givePass(j, { name, color, device }) {
    const until = guestPassEnd();
    const token = auth.randomToken();
    const userId = tx(db, () => {
      const r = db.prepare(`INSERT INTO users (family_id, name, color, role, status, created_at, guest_until) VALUES (?, ?, ?, 'guest', 'active', ?, ?)`)
        .run(j.familyId, name, color, Date.now(), until);
      const id = Number(r.lastInsertRowid);
      db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(token, id, Date.now(), until);
      return id;
    });
    j.passes.set(userId, device);
    return { token, userId };
  }
  const endPass = (id) => {
    db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  };
  const approversFor = (j) => [...new Set([j.hostId, ...parentsOf(j.familyId)])];
  const publicAsk = (a, j) => ({ id: a.id, name: a.name, color: a.color, gameId: j.gameId, gameName: games.get(j.gameId)?.manifest.name || '', tableId: j.tableId, at: a.createdAt });

  router.get('/guest/ask/:id', (req, res) => {
    const a = asks.get(String(req.params.id));
    if (!a || a.secret !== String(req.query.s || '') || Date.now() - a.createdAt > ASK_MS) return res.json({ status: 'expired' });
    if (a.status === 'approved' && a.session) {
      const j = joinCodes.get(a.code);
      auth.setSessionCookie(res, a.session, secureCookies);
      // The cookie keeps the pass until it ends at 3 AM (sessions.expires_at says so too).
      a.session = null;
      return res.json({ status: 'approved', next: j ? nextFor(j) : '/' });
    }
    const j = joinCodes.get(a.code);
    res.json({ status: a.status === 'approved' ? 'used' : a.status, ...(a.status === 'waiting' && j ? { door: door(j) } : {}) });
  });

  router.post('/guest/answer', auth.requireUser, (req, res) => {
    const a = asks.get(String(req.body?.id || ''));
    if (!a || a.status !== 'waiting') return bad(res, 'That request is gone.', 404);
    const j = joinCodes.get(a.code);
    if (!j) return bad(res, 'That table\'s code has ended.', 404);
    if (!canManage(req.user, j)) return bad(res, 'Only the host or a parent can let guests in.', 403);
    if (req.body?.answer !== 'in') {
      a.status = 'declined';
    } else {
      const at = door(j);
      if (at === 'playing') return bad(res, `A game is on. You can let ${a.name} in when it ends.`, 409);
      if (at === 'empty') return bad(res, DOOR_TEXT.empty, 409);
      const pass = givePass(j, a);
      a.status = 'approved'; a.session = pass.token; a.userId = pass.userId; a.by = req.user.id;
    }
    for (const uid of approversFor(j)) io.to(`user:${uid}`).emit('guest:gone', { id: a.id, status: a.status, by: req.user.name });
    res.json({ ok: true, status: a.status });
  });

  // The host removed a guest in the game (the game tells the launcher): their pass ends and that phone can't use this code again.
  router.post('/guest/remove', auth.requireUser, (req, res) => {
    const j = [...joinCodes.values()].find((x) => x.gameId === String(req.body?.gameId || '') && x.tableId === String(req.body?.tableId || ''));
    const id = Number(req.body?.userId);
    if (!j || !j.passes.has(id)) return bad(res, 'That isn\'t a guest at this table.', 404);
    if (!canManage(req.user, j)) return bad(res, 'Only the host or a parent can remove a guest.', 403);
    if (j.passes.get(id)) j.blocked.add(j.passes.get(id));
    endPass(id);
    io.in(`user:${id}`).disconnectSockets(true);
    res.json({ ok: true });
  });

  /** Guest passes end at 3 AM: switch the account off and end its sessions. */
  function expireGuests(now = Date.now()) {
    const gone = db.prepare(`SELECT id FROM users WHERE role = 'guest' AND guest_until IS NOT NULL AND guest_until < ? AND disabled = 0`).all(now);
    for (const g of gone) endPass(g.id);
    for (const [ip, b] of badCodes) if (b.until < now) badCodes.delete(ip);
    for (const [id, a] of asks) if (now - a.createdAt > ASK_MS) asks.delete(id);
    return gone.length;
  }
  const sweeper = setInterval(() => { try { expireGuests(); } catch (e) { log.warn(`[couch] guest sweep: ${e.message}`); } }, 10 * 60 * 1000);
  sweeper.unref();

  router.get('/qr.svg', (req, res) => {
    const d = String(req.query.d || '');
    // Only this site's own links (the front page, join codes and TV pairing), never arbitrary text.
    if (!/^\/(j\/[A-Z0-9]{5}|tv\/pair\?code=[A-Z0-9]{4})?$/.test(d)) return bad(res, 'Not a link this site makes.');
    const origin = `${req.protocol}://${req.get('host')}`;
    const qr = qrcode(0, 'M');
    qr.addData(origin + d);
    qr.make();
    const svg = qr.createSvgTag({ cellSize: 8, margin: 1, scalable: true });
    res.type('image/svg+xml').set('Cache-Control', 'private, max-age=600').send(svg);
  });

  // ---------------------------------------------------------------- "What's next?" vote
  function suggestions(currentGame, people) {
    const n = Math.max(1, people.length);
    const kidOrGuest = people.some((p) => ['kid', 'guest'].includes(p.user.role));
    const ids = people.map((p) => p.user.id);
    const recent = new Map();
    if (ids.length) {
      const rows = db.prepare(`SELECT m.game_id, MAX(m.ended_at) AS at FROM matches m JOIN match_players mp ON mp.match_id = m.id
        WHERE mp.user_id IN (${ids.map(() => '?').join(',')}) AND m.ended_at > ? GROUP BY m.game_id`).all(...ids, Date.now() - 12 * 3600 * 1000);
      for (const r of rows) recent.set(r.game_id, r.at);
    }
    const fits = [...games.values()].map((g) => g.manifest).filter((m) => m.kind === 'external' && m.playable && m.status !== 'coming-soon'
      && m.id !== currentGame && m.players.max >= n && !(kidOrGuest && (m.casino || m.id === 'paper-moon')) && m.showcase !== false);
    // Not played tonight first, then party and TV games, then by name.
    fits.sort((a, b) => (recent.has(a.id) ? 1 : 0) - (recent.has(b.id) ? 1 : 0) || (b.tv ? 1 : 0) - (a.tv ? 1 : 0) || a.name.localeCompare(b.name));
    const pick = [];
    const seed = crypto.randomBytes(1)[0];
    const pool = fits.slice(0, 6);
    while (pick.length < 2 && pool.length) pick.push(pool.splice((seed + pick.length) % pool.length, 1)[0]);
    const cur = games.get(currentGame)?.manifest;
    const opts = pick.map((m) => ({ id: m.id, gameId: m.id, name: m.name, sub: `${m.category || 'Game'} · ${m.players.min} to ${m.players.max}`, why: recent.has(m.id) ? 'Played earlier tonight' : 'Not played tonight' }));
    if (cur) opts.push({ id: 'again', gameId: cur.id, name: `${cur.name} again`, sub: 'Rematch · same table', why: 'Stay put and go again' });
    return opts;
  }
  function publicVote(v) {
    const tally = {};
    for (const o of v.options) tally[o.id] = 0;
    for (const opt of v.ballots.values()) tally[opt] = (tally[opt] || 0) + 1;
    return { id: v.id, gameId: v.gameId, tableId: v.tableId, options: v.options.map((o) => ({ ...o, votes: tally[o.id] || 0 })), endsAt: v.endsAt, hostId: v.hostId, voters: v.voters.length, voted: v.ballots.size, done: v.done || null };
  }
  const voteRoom = (v) => v.voters.map((id) => `user:${id}`);
  function startVote(gameId, tableId) {
    const key = tableKey(gameId, tableId);
    const old = votes.get(key);
    if (old && (!old.done || Date.now() - old.startedAt < 2 * 60 * 1000)) return old;
    const people = friends.peopleAt(gameId, tableId);
    if (!people.length) return null;
    const host = people.find((p) => p.host)?.user || people[0].user;
    const v = { id: auth.randomToken(8), key, gameId, tableId, hostId: host.id, voters: people.map((p) => p.user.id), ballots: new Map(),
      options: suggestions(gameId, people), startedAt: Date.now(), endsAt: Date.now() + VOTE_MS, done: null };
    votes.set(key, v);
    v.timer = setTimeout(() => finishVote(v, null), VOTE_MS + 500);
    v.timer.unref?.();
    for (const r of voteRoom(v)) io.to(r).emit('vote:open', publicVote(v));
    return v;
  }
  function finishVote(v, forced) {
    if (v.done) return;
    clearTimeout(v.timer);
    const pub = publicVote(v);
    let win = forced && v.options.find((o) => o.id === forced);
    if (!win) {
      const best = Math.max(...pub.options.map((o) => o.votes));
      const top = pub.options.filter((o) => o.votes === best);
      // Ties go to the host's vote, then to the first option.
      win = top.find((o) => o.id === v.ballots.get(v.hostId)) || top[0];
    }
    v.done = { option: win.id, gameId: win.gameId, name: win.name, again: win.id === 'again' };
    if (!v.done.again) follows.set(v.hostId, { gameId: win.gameId, voters: v.voters.filter((id) => id !== v.hostId), until: Date.now() + FOLLOW_MS });
    for (const r of voteRoom(v)) io.to(r).emit('vote:done', { ...publicVote(v), done: v.done });
  }

  /** friends.js calls this whenever someone's table changes (sat down, game started, game over). */
  function onTable({ user, gameId, before, table }) {
    if (table && gameId) for (const j of joinCodes.values()) if (j.gameId === gameId && j.tableId === table.id) j.seen.add(user.id);
    if (table && gameId && before && before.id === table.id && before.status === 'playing' && table.status === 'over') {
      if (games.get(gameId)?.manifest.kind === 'external' && !isCasino(games.get(gameId))) startVote(gameId, table.id);
    }
    // The host went to the picked game and sat down: invite everyone who voted.
    const f = follows.get(user.id);
    if (f && table && gameId === f.gameId && (!before || before.id !== table.id)) {
      if (f.until < Date.now()) { follows.delete(user.id); return; }
      follows.delete(user.id);
      for (const id of f.voters) {
        const r = friends.sendInvite(user, id, { gameId, tableId: table.id, note: "What's next? pick" });
        if (r.error) log.warn(`[couch] follow invite: ${r.error}`);
      }
    }
  }

  // ---------------------------------------------------------------- sockets
  io.on('connection', (socket) => {
    const me = socket.data.user;
    if (!me) return;
    const ok = (ack, data) => typeof ack === 'function' && ack({ ok: true, ...data });
    const err = (ack, message) => typeof ack === 'function' && ack({ ok: false, error: message });
    socket.on('vote:cast', ({ voteId, option } = {}, ack) => {
      const v = [...votes.values()].find((x) => x.id === voteId);
      if (!v || v.done) return err(ack, 'That vote has ended.');
      if (!v.voters.includes(me.id)) return err(ack, 'You weren\'t at that table.');
      if (!v.options.some((o) => o.id === option)) return err(ack, 'Not one of the choices.');
      v.ballots.set(me.id, option);
      for (const r of voteRoom(v)) io.to(r).emit('vote:update', publicVote(v));
      if (v.ballots.size >= v.voters.length && !v.ballots.has(v.hostId)) { /* the host still decides */ }
      ok(ack, { vote: publicVote(v) });
    });
    socket.on('vote:go', ({ voteId, option } = {}, ack) => {
      const v = [...votes.values()].find((x) => x.id === voteId);
      if (!v || v.done) return err(ack, 'That vote has ended.');
      if (v.hostId !== me.id) return err(ack, 'The host picks.');
      finishVote(v, option || null);
      ok(ack, { vote: publicVote(v) });
    });
    socket.on('vote:get', (_ = {}, ack) => {
      const v = [...votes.values()].find((x) => !x.done && x.voters.includes(me.id));
      ok(ack, { vote: v ? publicVote(v) : null });
    });
    socket.on('watch:react', ({ gameId, tableId, r } = {}, ack) => {
      if (!REACTIONS.includes(r)) return err(ack, 'Pick one of the reactions.');
      const t = clean(tableId, 80);
      const at = friends.peopleAt(String(gameId || ''), t);
      if (!at.some((p) => p.user.id === me.id) && !friends.canWatchTable(me, String(gameId || ''), t)) return err(ack, 'You aren\'t watching that table.');
      const now = Date.now();
      if (now - (lastReact.get(me.id) || 0) < 1200) return err(ack, 'One at a time.');
      lastReact.set(me.id, now);
      for (const p of at) io.to(`user:${p.user.id}`).emit('watch:reaction', { gameId, tableId: t, r, from: { id: me.id, name: me.name, color: me.color } });
      ok(ack);
    });
  });

  return { router, tvPlayer, onTable, startVote, expireGuests, joinCodeFor, votes, showing, joinCodes, asks, REACTIONS };
}

module.exports = { createCouch, guestPassEnd, REACTIONS };

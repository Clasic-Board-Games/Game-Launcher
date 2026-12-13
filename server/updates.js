'use strict';
// The launcher's side of auto-update (docs/AUTO_UPDATE.md).
//
// The updater container (updater/) follows main of the launcher and every game. It
// talks to the launcher over the internal Docker network only (Caddy refuses
// /api/internal/* from the internet), always with UPDATER_SECRET:
//
//   GET  /api/internal/activity   who is playing what, so an update waits for empty tables
//   POST /api/internal/updates    { waiting: { gameId, name } }  an update is ready: tell its players
//                                 { updated: { gameId, from, to, subjects, first } }  it went live
//
// The admin panel's Updates page goes the other way through /api/admin/updates, which
// passes status and button presses on to the updater (http://updater:8080).
// The library shows "New" for a week after a game is first installed and "Updated" for
// three days after an update, with the commit titles as "What's new".
const express = require('express');
const crypto = require('node:crypto');

const DAY = 864e5;
const NEW_DAYS = 7;
const UPDATED_DAYS = 3;

function createUpdates({ db, games, getIo, getRooms, secret = process.env.UPDATER_SECRET || '', updaterUrl = process.env.UPDATER_URL || 'http://updater:8080', fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  db.exec(`CREATE TABLE IF NOT EXISTS game_updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id TEXT NOT NULL,
    first INTEGER NOT NULL DEFAULT 0,
    commit_from TEXT,
    commit_to TEXT,
    subjects TEXT NOT NULL DEFAULT '[]',
    at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS game_updates_game ON game_updates (game_id, at)');

  const sameSecret = (a) => {
    if (!secret) return false;
    const x = crypto.createHash('sha256').update(String(a || '')).digest();
    const y = crypto.createHash('sha256').update(secret).digest();
    return crypto.timingSafeEqual(x, y);
  };

  /** Players in each game right now. External games: from the launcher's game frame. Plug-ins: rooms in progress. */
  function activity() {
    const io = getIo(); const rooms = getRooms();
    const out = {};
    const add = (id, key, userId) => {
      if (!out[id]) out[id] = { playing: 0, users: new Set(), tables: 0 };
      if (key === 'table') out[id].tables += 1;
      else if (!out[id].users.has(userId)) { out[id].users.add(userId); out[id].playing += 1; }
    };
    let pluginPlaying = 0;
    for (const r of rooms?.values() || []) {
      if (r.status !== 'playing') continue;
      pluginPlaying += 1;
      add(r.gameId, 'table');
      for (const s of r.seats) if (!s.bot && s.userId) add(r.gameId, 'user', s.userId);
    }
    for (const s of io?.sockets.sockets.values() || []) {
      const p = s.data.presence;
      const u = s.data.user;
      if (!u || !p || p.where !== 'game' || !p.gameId) continue;
      if (games.get(p.gameId)?.manifest.kind !== 'external') continue;
      if (p.table && p.table.status === 'waiting') continue; // a lobby: nothing to lose
      add(p.gameId, 'user', u.id);
    }
    const gamesOut = {};
    for (const [id, v] of Object.entries(out)) gamesOut[id] = { playing: v.playing, tables: v.tables };
    return { at: now(), pluginPlaying, games: gamesOut };
  }

  /** Sockets of everyone with this game open (in its frame, or in a room of it). */
  function socketsInGame(gameId) {
    const io = getIo(); const rooms = getRooms();
    const out = [];
    for (const s of io?.sockets.sockets.values() || []) {
      const p = s.data.presence;
      const room = s.data.roomCode ? rooms?.get(s.data.roomCode) : null;
      if ((p?.where === 'game' && p.gameId === gameId) || room?.gameId === gameId) out.push(s);
    }
    return out;
  }

  // ---- internal API (the updater) --------------------------------------
  const internal = express.Router();
  internal.use(express.json({ limit: '50kb' }));
  internal.use((req, res, next) => {
    if (!sameSecret(req.headers['x-updater-secret'])) return res.status(404).json({ error: 'Not found' });
    next();
  });
  internal.get('/activity', (_req, res) => res.json(activity()));
  internal.post('/updates', (req, res) => {
    const b = req.body || {};
    const name = (id) => games.get(id)?.manifest.name || id;
    if (b.waiting?.gameId) {
      const id = String(b.waiting.gameId);
      for (const s of socketsInGame(id)) s.emit('launcher:update-waiting', { gameId: id, name: name(id) });
    }
    if (b.updated?.gameId) {
      const u = b.updated;
      const subjects = Array.isArray(u.subjects) ? u.subjects.map((x) => String(x).slice(0, 140)).slice(0, 12) : [];
      db.prepare('INSERT INTO game_updates (game_id, first, commit_from, commit_to, subjects, at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(String(u.gameId), u.first ? 1 : 0, u.from ? String(u.from) : null, u.to ? String(u.to) : null, JSON.stringify(subjects), now());
    }
    res.json({ ok: true });
  });

  /** What the library shows on a game card: "New" or "Updated", with what changed. */
  function recentFor(gameId) {
    const rows = db.prepare('SELECT * FROM game_updates WHERE game_id = ? AND at >= ? ORDER BY at DESC').all(gameId, now() - NEW_DAYS * DAY);
    if (!rows.length) return null;
    const first = rows.find((r) => r.first);
    const latest = rows[0];
    const whatsNew = cleanSubjects(JSON.parse(latest.subjects || '[]')).slice(0, 3);
    if (first) return { kind: 'new', at: first.at, whatsNew: [] };
    if (latest.at >= now() - UPDATED_DAYS * DAY) return { kind: 'updated', at: latest.at, whatsNew };
    return null;
  }

  // ---- admin API (the Updates page) -------------------------------------
  async function callUpdater(method, path, body) {
    if (!secret) throw Object.assign(new Error('Auto-update is not set up on this server: UPDATER_SECRET is empty. Run ./scripts/setup.sh.'), { status: 503, setup: true });
    let res;
    try {
      res = await fetchImpl(updaterUrl + path, {
        method, headers: { 'x-updater-secret': secret, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw Object.assign(new Error('The updater isn’t running. Add "updater" to COMPOSE_PROFILES (or run ./scripts/setup.sh) and start it.'), { status: 503, setup: true });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `The updater answered ${res.status}`), { status: res.status === 401 ? 503 : 400 });
    return data;
  }

  function adminRoutes(api) {
    api.get('/updates', async (_req, res) => {
      try { res.json({ available: true, ...(await callUpdater('GET', '/status')) }); } catch (e) { res.json({ available: false, error: e.message }); }
    });
    api.post('/updates/action', async (req, res) => {
      const action = String(req.body?.action || '');
      if (!['check', 'update', 'swap-now', 'rollback', 'pause', 'resume'].includes(action)) return res.status(400).json({ error: 'Unknown action.' });
      try { res.json(await callUpdater('POST', '/action', { action, target: req.body?.target ? String(req.body.target) : null })); } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
    });
  }

  return { internal, adminRoutes, recentFor, activity };
}

/** Commit titles worth showing players: no merge commits or bot noise, PR numbers dropped. */
function cleanSubjects(list) {
  return list
    .filter((s) => !/^(merge|revert "merge|bump |chore|ci|wip)\b/i.test(s))
    .map((s) => s.replace(/\s*\(#\d+\)\s*$/, '').trim())
    .filter(Boolean);
}

module.exports = { createUpdates, cleanSubjects };

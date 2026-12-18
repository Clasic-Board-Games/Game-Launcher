'use strict';
// Car screens: offline games on a family's car media player (BackseatCinema). docs/CAR_GAMES.md.
//
// Parent (Family page → Car screens), signed in:
//   GET    /api/cars                 this family's cars, and the games a car gets
//   POST   /api/cars/code            a pairing code (6 letters and numbers, 10 minutes, used once)
//   DELETE /api/cars/:id             disconnect a car (its token stops working)
// The car, with the token it got from pairing (Authorization: Bearer <token>):
//   POST   /api/car/pair             { code, name } → { token, carId, family }   (no token yet)
//   GET    /api/car/catalog          the family's players (with Family Hub ids) and the car games, with files
//   GET    /api/car/files/:game/:version/<path>
//   POST   /api/car/results          one finished game; idempotent on its matchId
//
// Car games count for history, casual wins and losses, XP, quests and badges. They never change ranks and
// never pay casino chips (nobody online can check them).
const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const auth = require('./auth');
const { tx } = require('./db');
const { loadBuilds, refreshAll, FILE_PATH } = require('./car-builds');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_MINUTES = 10;
const MAX_CARS = 10;
const REFRESH_MS = 6 * 3600 * 1000;
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function createCars({ db, games, progress = null, dataDir, buildDirs = null, refresh = true, log = console, now = () => Date.now() }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cars (
      id INTEGER PRIMARY KEY,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL,
      last_seen INTEGER
    );
    CREATE TABLE IF NOT EXISTS car_pair_codes (
      code TEXT PRIMARY KEY,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS car_results (
      car_id INTEGER NOT NULL,
      match_id TEXT NOT NULL,
      local_match_id INTEGER REFERENCES matches(id) ON DELETE SET NULL,
      reply TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      PRIMARY KEY (car_id, match_id)
    );`);
  db.exec(`CREATE TABLE IF NOT EXISTS hub_players (
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      hub_user_id TEXT NOT NULL,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      made_by_hub INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (family_id, hub_user_id)
    )`);

  const fetched = path.join(dataDir, 'car-games');
  const dirs = buildDirs || [fetched, ...String(process.env.CAR_GAMES_DIR || '').split(path.delimiter).filter(Boolean)];
  let builds = new Map();
  const reload = () => {
    // Only games this launcher has: a car result is filed under the game.
    builds = new Map([...loadBuilds(dirs, { log })].filter(([id]) => games.has(id)));
    return builds;
  };
  reload();
  let timer = null;
  if (refresh) {
    const go = () => refreshAll(fetched, { log }).then((done) => { if (done.length) log.log?.(`[cars] car builds: ${done.join(', ')}`); reload(); }).catch((e) => log.warn(`[cars] ${e.message}`));
    setTimeout(go, 5000).unref?.();
    timer = setInterval(go, REFRESH_MS);
    timer.unref?.();
  }

  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const router = express.Router();
  router.use(['/cars', '/car'], express.json({ limit: '256kb' }));

  // ---------- the parent's side ----------
  router.get('/cars', auth.requireParent, (req, res) => {
    const cars = db.prepare('SELECT id, name, created_at, last_seen FROM cars WHERE family_id = ? ORDER BY id').all(req.user.family_id);
    const counts = db.prepare('SELECT car_id, COUNT(*) AS n FROM car_results WHERE car_id IN (SELECT id FROM cars WHERE family_id = ?) GROUP BY car_id').all(req.user.family_id);
    const n = new Map(counts.map((c) => [c.car_id, c.n]));
    res.json({
      cars: cars.map((c) => ({ id: c.id, name: c.name, createdAt: c.created_at, lastSeen: c.last_seen, games: n.get(c.id) || 0 })),
      games: [...builds.values()].map((b) => ({ id: b.id, name: b.name })),
    });
  });

  router.post('/cars/code', auth.requireParent, (req, res) => {
    const have = db.prepare('SELECT COUNT(*) AS n FROM cars WHERE family_id = ?').get(req.user.family_id).n;
    if (have >= MAX_CARS) return bad(res, `A family can have ${MAX_CARS} car screens. Disconnect one first.`, 409);
    db.prepare('DELETE FROM car_pair_codes WHERE expires_at < ? OR family_id = ?').run(now(), req.user.family_id);
    let code;
    do code = Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
    while (db.prepare('SELECT 1 FROM car_pair_codes WHERE code = ?').get(code));
    const expiresAt = now() + CODE_MINUTES * 60000;
    db.prepare('INSERT INTO car_pair_codes (code, family_id, created_by, expires_at) VALUES (?, ?, ?, ?)').run(code, req.user.family_id, req.user.id, expiresAt);
    res.json({ code, expiresAt, address: `${req.protocol}://${req.get('host')}` });
  });

  router.delete('/cars/:id', auth.requireParent, (req, res) => {
    const r = db.prepare('DELETE FROM cars WHERE id = ? AND family_id = ?').run(Number(req.params.id), req.user.family_id);
    if (!r.changes) return bad(res, 'No such car.', 404);
    res.json({ ok: true });
  });

  // ---------- the car's side ----------
  const tries = new Map(); // ip -> { n, until }: pairing guesses
  router.post('/car/pair', (req, res) => {
    const ip = req.ip || '';
    const t = tries.get(ip);
    if (t && t.until > now() && t.n >= 10) return bad(res, 'Too many tries. Wait a few minutes.', 429);
    const code = String(req.body?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const row = code && db.prepare('SELECT * FROM car_pair_codes WHERE code = ?').get(code);
    if (!row || row.expires_at < now()) {
      tries.set(ip, { n: (t && t.until > now() ? t.n : 0) + 1, until: now() + 10 * 60000 });
      return bad(res, 'That code didn’t work. Make a new one on the game site’s Family page.', 400);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const name = String(req.body?.name || 'Car').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) || 'Car';
    const car = tx(db, () => {
      db.prepare('DELETE FROM car_pair_codes WHERE code = ?').run(code);
      return db.prepare('INSERT INTO cars (family_id, name, token_hash, created_by, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)')
        .run(row.family_id, name, hash(token), row.created_by, now(), now());
    });
    const fam = db.prepare('SELECT name FROM families WHERE id = ?').get(row.family_id);
    res.json({ token, carId: Number(car.lastInsertRowid), family: { name: fam?.name || '' } });
  });

  function car(req, res, next) {
    const h = req.headers.authorization || '';
    const c = h.startsWith('Bearer ') && db.prepare('SELECT * FROM cars WHERE token_hash = ?').get(hash(h.slice(7)));
    if (!c) return bad(res, 'This car isn’t connected. Pair it again from the Family page.', 401);
    db.prepare('UPDATE cars SET last_seen = ? WHERE id = ?').run(now(), c.id);
    req.car = c;
    next();
  }

  const familyPlayers = (familyId) => db.prepare(`SELECT u.id, u.name, u.color, u.role, h.hub_user_id FROM users u
      LEFT JOIN hub_players h ON h.user_id = u.id AND h.family_id = u.family_id
      WHERE u.family_id = ? AND u.status = 'active' AND NOT u.disabled AND u.role != 'guest' ORDER BY (u.role = 'kid') DESC, u.id`).all(familyId);

  router.get('/car/catalog', car, (req, res) => {
    const fam = db.prepare('SELECT name FROM families WHERE id = ?').get(req.car.family_id);
    res.json({
      family: { name: fam?.name || '' },
      players: familyPlayers(req.car.family_id).map((u) => ({ id: u.id, name: u.name, color: u.color, role: u.role, hubUserId: u.hub_user_id || null })),
      games: [...builds.values()].map((b) => ({
        id: b.id, name: b.name, version: b.version, blurb: b.blurb, color: b.color, icon: b.icon,
        minPlayers: b.minPlayers, maxPlayers: b.maxPlayers, bots: b.bots, minutes: b.minutes, files: b.files,
      })),
    });
  });

  router.get(/^\/car\/files\/([a-z0-9-]+)\/([a-f0-9]{16})\/(.+)$/, car, (req, res) => {
    const [game, version, file] = [req.params[0], req.params[1], req.params[2]];
    const b = builds.get(game);
    if (!b || b.version !== version) return bad(res, 'That version of the game isn’t here any more. Sync again.', 404);
    if (!FILE_PATH.test(file) || !b.files.some((f) => f.path === file)) return bad(res, 'No such file.', 404);
    res.sendFile(path.join(b.folder, file), { dotfiles: 'deny', headers: { 'Cache-Control': 'no-store' } });
  });

  router.post('/car/results', car, (req, res) => {
    const r = req.body || {};
    if (r.schema !== 1 || typeof r.matchId !== 'string' || !/^[a-z0-9]{16,40}$/.test(r.matchId) || !Array.isArray(r.seats) || !r.seats.length || r.seats.length > 6) {
      return bad(res, 'Result is missing schema 1, matchId or seats.', 422);
    }
    const g = games.get(String(r.game || ''));
    if (!g) return bad(res, `This game site doesn’t have the game "${String(r.game).slice(0, 40)}".`, 422);
    const seen = db.prepare('SELECT reply FROM car_results WHERE car_id = ? AND match_id = ?').get(req.car.id, r.matchId);
    if (seen) return res.status(200).json(JSON.parse(seen.reply));

    // Who played: the car's family only. By the player id the catalog gave, else the Family Hub id, else the name.
    const fam = familyPlayers(req.car.family_id);
    const byId = new Map(fam.map((u) => [u.id, u]));
    const byHub = new Map(fam.filter((u) => u.hub_user_id).map((u) => [String(u.hub_user_id).toLowerCase(), u]));
    const byName = new Map(fam.map((u) => [u.name.toLowerCase(), u]));
    const humans = [];
    for (const s of r.seats) {
      if (!s || s.bot) continue;
      const u = byId.get(Number(s.playerId)) || byHub.get(String(s.kid || '').toLowerCase()) || byName.get(String(s.name || '').toLowerCase());
      if (!u || humans.some((h) => h.user.id === u.id)) continue;
      humans.push({ user: u, seat: s, place: Math.max(1, Math.min(6, Number(s.place) || 1)) });
    }
    const endedAt = Math.min(now(), Date.parse(r.endedAt) || now());
    const startedAt = Math.min(endedAt, Date.parse(r.startedAt) || endedAt);
    const bestPlace = humans.length ? Math.min(...humans.map((h) => h.place)) : 1;
    const reason = String(r.endReason || '').slice(0, 160);
    const reply = tx(db, () => {
      let localId = null;
      if (humans.length) {
        const summary = {
          matchId: r.matchId, ladder: null, car: req.car.name, text: `In the car${reason ? ` · ${reason}` : ''}`, rounds: Number.isInteger(r.rounds) ? r.rounds : undefined,
          seats: r.seats.map((s, i) => ({ seat: i, playerId: humans.find((h) => h.seat === s)?.user.id ?? null, name: String(s.name || '').slice(0, 40), bot: !!s.bot, botLevel: s.botLevel ?? null, place: s.place })),
        };
        const m = db.prepare('INSERT INTO matches (family_id, game_id, room_code, ranked, options, summary, started_at, ended_at) VALUES (?, ?, NULL, 0, ?, ?, ?, ?)')
          .run(req.car.family_id, g.manifest.id, JSON.stringify({ car: true }), JSON.stringify(summary), startedAt, endedAt);
        localId = Number(m.lastInsertRowid);
        const insert = db.prepare('INSERT INTO match_players (match_id, user_id, place, is_winner, stats, score_before, score_after) VALUES (?, ?, ?, ?, ?, NULL, NULL)');
        const casual = db.prepare(`INSERT INTO casual_records (user_id, game_id, wins, losses) VALUES (?, ?, ?, ?)
          ON CONFLICT (user_id, game_id) DO UPDATE SET wins = wins + excluded.wins, losses = losses + excluded.losses`);
        for (const h of humans) {
          const stats = { car: 1 };
          if (h.seat.stats && typeof h.seat.stats === 'object') {
            for (const [k, v] of Object.entries(h.seat.stats).slice(0, 30)) if (/^[A-Za-z0-9_]{1,40}$/.test(k) && Number.isFinite(v)) stats[k] = v;
          }
          insert.run(localId, h.user.id, h.place, h.place === bestPlace ? 1 : 0, JSON.stringify(stats));
          casual.run(h.user.id, g.manifest.id, h.place === bestPlace ? 1 : 0, h.place === bestPlace ? 0 : 1);
        }
      }
      const out = { matchId: r.matchId, recorded: humans.map((h) => ({ playerId: String(h.user.id), name: h.user.name, place: h.place })) };
      db.prepare('INSERT INTO car_results (car_id, match_id, local_match_id, reply, received_at) VALUES (?, ?, ?, ?, ?)')
        .run(req.car.id, r.matchId, localId, JSON.stringify(out), now());
      return out;
    });
    // XP, quests and badges (docs/PROGRESS.md). Its own transaction; never fails the result.
    if (progress && humans.length) {
      try {
        const bots = r.seats.filter((s) => s && s.bot).length;
        const got = progress.recordMatch({ gameId: g.manifest.id, ref: `car:${req.car.id}:${r.matchId}`, startedAt, endedAt,
          players: humans.map((h) => ({ userId: h.user.id, place: h.place, leftEarly: false, bots })) });
        const xp = Object.entries(got).map(([uid, v]) => ({ playerId: String(uid), gained: v.gained, level: v.level, levelsReached: v.levelsReached }));
        if (xp.length) {
          reply.xp = xp;
          db.prepare('UPDATE car_results SET reply = ? WHERE car_id = ? AND match_id = ?').run(JSON.stringify(reply), req.car.id, r.matchId);
        }
      } catch (e) { log.error('[cars] could not record XP', e); }
    }
    res.status(201).json(reply);
  });

  return { router, reload, builds: () => builds, stop: () => clearInterval(timer) };
}

module.exports = { createCars };

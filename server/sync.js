'use strict';
// The sync API for external games: games that run on their own server and site
// (Skyline Syndicate is the first). Mounted at /api/v1. The full contract, shared
// with the game, is docs/LAUNCHER_SYNC.md.
//
//   game browser  → launcher   Bearer <player token>: token refresh, me, settings, stats, leaderboards
//   game server   → launcher   HMAC-signed: match results (idempotent on matchId), reports
const crypto = require('node:crypto');
const express = require('express');
const { tx } = require('./db');
const skill = require('./skill');
const ranks = require('./ranks');
const { avatarUrl } = require('./avatar');
const { createCasino, casinoAllowed, isCasinoGame } = require('./casino');

const SIGNATURE_WINDOW_S = 300;
// Audio & video settings every game uses (set on the launcher's Audio & video page).
const SHARED_DEFAULTS = {
  micVolume: 80, speakerVolume: 70, gameVolume: 80,
  noiseSuppression: true, echoCancellation: true, autoGainControl: true,
  pushToTalk: false, pttKey: 'Space', joinMuted: false, joinCamera: false,
  // Turn alerts (public/turn-alerts.js): the launcher plays them, games only report whose turn it is.
  turnSounds: true, turnVolume: 70, turnPack: 'chime', turnOthers: 'off',
  turnNames: false, turnVibrate: true, turnBlink: true, turnNudge: 15,
};
const MAX_SETTINGS_BYTES = 16 * 1024;

const envKey = (id) => id.toUpperCase().replace(/-/g, '_');

/** The HMAC secret a game server signs with: GAME_RESULT_SECRET_<ID>, or GAME_RESULT_SECRET for all games. */
function resultSecret(gameId) {
  return process.env[`GAME_RESULT_SECRET_${envKey(gameId)}`] || process.env.GAME_RESULT_SECRET || '';
}

function signatureOk(header, rawBody, secret) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(header || ''));
  if (!m || !secret) return false;
  if (Math.abs(Date.now() / 1000 - Number(m[1])) > SIGNATURE_WINDOW_S) return false;
  const want = crypto.createHmac('sha256', secret).update(`${m[1]}.${rawBody}`).digest();
  return crypto.timingSafeEqual(want, Buffer.from(m[2], 'hex'));
}

function createSyncApi({ getIo = () => null, db, games, tokens, casino = createCasino({ db }), progress = null, feed = null, log = console, tvPlayer = () => null, cupMatch = () => null }) {
  const api = express.Router();
  const external = () => [...games.values()].filter((g) => g.manifest.kind === 'external');

  // ---- CORS: game pages on their own origin call the bearer endpoints. No cookies are used here.
  const allowedOrigins = () => new Set([
    ...external().map((g) => g.manifest.external.origin).filter(Boolean),
    ...String(process.env.GAME_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean),
  ]);
  api.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins().has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  api.use(express.json({ limit: '256kb', verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }));

  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const gameOf = (id) => { const g = games.get(String(id || '')); return g && g.manifest.kind === 'external' ? g : null; };

  // Public keys that verify player tokens. Point the game's LAUNCHER_JWKS_URL here.
  api.get('/jwks.json', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=300'); res.json(tokens.jwks()); });

  // ---- Player token (Bearer) -------------------------------------------------
  function player(req, res, next) {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) return bad(res, 'Sign in again.', 401);
    let claims;
    try { claims = tokens.verify(h.slice(7)); } catch { return bad(res, 'Sign in again.', 401); }
    // A paired TV (docs/COUCH.md) watches tables with its own token: no account, nothing saved.
    const tv = /^tv-\d+$/.test(String(claims.sub)) ? tvPlayer(claims.sub) : null;
    if (tv && gameOf(claims.aud)) { req.player = tv; req.tokenGame = claims.aud; return next(); }
    const user = db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active'`).get(Number(claims.sub));
    if (!user || user.disabled || !gameOf(claims.aud)) return bad(res, 'Sign in again.', 401);
    if (isCasinoGame(gameOf(claims.aud).manifest) && !casinoAllowed(user)) return bad(res, 'A parent needs to switch the casino on for you.', 403);
    req.player = user; req.tokenGame = claims.aud;
    next();
  }

  api.post('/games/:game/token', player, (req, res) => {
    if (req.params.game !== req.tokenGame) return bad(res, 'That token is for another game.', 403);
    res.json({ token: tokens.issue(req.player, req.tokenGame), expiresIn: tokens.ttlSeconds });
  });

  api.get('/me', player, (req, res) => {
    const me = { id: String(req.player.id), displayName: req.player.name, color: req.player.color, role: req.player.role, avatar: avatarUrl(req.player) };
    // Site-wide level and the looks the player picked in the Locker (docs/PROGRESS.md). Games may draw them.
    if (progress) {
      try { Object.assign(me, progress.gameLook(req.player.id, req.tokenGame)); } catch (e) { log.warn('[sync] progress look', e.message); }
    }
    res.json(me);
  });

  // What other players at the table have on (levels, titles, avatars, cosmetics), for drawing their pieces.
  // ?ids=1,2,3 (up to 20). Players the launcher doesn't know are left out. docs/LAUNCHER_SYNC.md "Levels and cosmetics".
  api.get('/looks', player, (req, res) => {
    const ids = [...new Set(String(req.query.ids || '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x)))].slice(0, 20);
    const looks = {};
    for (const id of ids) {
      const u = db.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'").get(Number(id));
      if (!u) continue;
      const one = { id: String(u.id), displayName: u.name, color: u.color, avatar: avatarUrl(u) };
      if (progress) { try { Object.assign(one, progress.gameLook(u.id, req.tokenGame)); } catch (e) { log.warn('[sync] looks', e.message); } }
      looks[id] = one;
    }
    res.json({ looks });
  });

  // Rank badges for the people at a table (docs/RANKS.md): this game's ladder, plus the overall one.
  // ?ids=1,2,3 (up to 50). Guests and players the launcher doesn't know are left out.
  api.get('/ranks', player, (req, res) => {
    const g = gameOf(req.tokenGame);
    const out = {};
    if (ranks.usesRanks(g.manifest)) {
      const mine = ranks.ranksOn(db, g.manifest.id);
      const all = ranks.ranksOn(db, skill.OVERALL);
      const known = db.prepare("SELECT id FROM users WHERE id = ? AND status = 'active' AND role != 'guest'");
      for (const id of new Set(String(req.query.ids || '').split(',').slice(0, 50).map((x) => x.trim()).filter((x) => /^\d+$/.test(x)))) {
        if (known.get(Number(id))) out[id] = { ...(mine.get(Number(id)) || ranks.unranked()), overall: all.get(Number(id)) || ranks.unranked() };
      }
    }
    res.json({ enabled: ranks.usesRanks(g.manifest), ranks: out });
  });

  // Settings: `shared` is used by every game (mic, camera, volume); `game` belongs to one game.
  // A token can only read and write its own game's settings. Unknown keys are kept as they are.
  const readScope = (userId, scope) => {
    const row = db.prepare('SELECT data FROM user_settings WHERE user_id = ? AND scope = ?').get(userId, scope);
    return row ? JSON.parse(row.data) : {};
  };
  const writeScope = (userId, scope, data) => db.prepare(`INSERT INTO user_settings (user_id, scope, data, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, scope) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(userId, scope, JSON.stringify(data), Date.now());
  const settingsFor = (userId, game) => ({ shared: { ...SHARED_DEFAULTS, ...readScope(userId, 'shared') }, game: game ? readScope(userId, game) : {} });
  const plainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const settingsGame = (req, res) => {
    const game = String(req.query.game || req.tokenGame);
    if (game !== req.tokenGame) { bad(res, 'That token is for another game.', 403); return null; }
    return game;
  };

  api.get('/me/settings', player, (req, res) => {
    const game = settingsGame(req, res);
    if (game) res.json(settingsFor(req.player.id, game));
  });

  api.put('/me/settings', player, (req, res) => {
    const game = settingsGame(req, res);
    if (!game) return;
    const { shared, game: g } = req.body || {};
    if ((shared !== undefined && !plainObject(shared)) || (g !== undefined && !plainObject(g))) return bad(res, 'shared and game must be objects.');
    if (req.player.isTv) return res.json(settingsFor(req.player.id, game)); // a TV keeps nothing
    const next = { shared: { ...readScope(req.player.id, 'shared'), ...(shared || {}) }, game: { ...readScope(req.player.id, game), ...(g || {}) } };
    if (JSON.stringify(next).length > MAX_SETTINGS_BYTES) return bad(res, 'Settings are too large.', 413);
    tx(db, () => {
      if (shared) writeScope(req.player.id, 'shared', next.shared);
      if (g) writeScope(req.player.id, game, next.game);
    });
    res.json(settingsFor(req.player.id, game));
  });

  api.get('/me/stats', player, (req, res) => {
    const g = gameOf(req.query.game || req.tokenGame);
    if (!g) return bad(res, 'No such game.', 404);
    const id = g.manifest.id;
    const ladders = {};
    for (const l of g.manifest.ranking.ladders || []) {
      const s = skill.summary(db, req.player.id, `${id}:${l.key}`);
      if (s) ladders[l.key] = s;
    }
    const casual = db.prepare('SELECT wins, losses FROM casual_records WHERE user_id = ? AND game_id = ?').get(req.player.id, id) || { wins: 0, losses: 0 };
    const recent = db.prepare(`SELECT m.summary, m.ranked, m.ended_at, mp.place, mp.stats, mp.score_before, mp.score_after
      FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ? AND m.game_id = ? ORDER BY m.ended_at DESC LIMIT 25`)
      .all(req.player.id, id).map((r) => {
        const sum = JSON.parse(r.summary); const st = JSON.parse(r.stats);
        return {
          matchId: sum.matchId || null, ladder: r.ranked ? sum.ladder || null : null, place: r.place, players: sum.seats?.length || null,
          cash: st.finalCash ?? null, delta: r.ranked && r.score_after != null && r.score_before != null ? Math.round(r.score_after - r.score_before) : null,
          at: new Date(r.ended_at).toISOString(),
        };
      });
    res.json({ ladders, overall: skill.summary(db, req.player.id, skill.OVERALL), casual: { wins: casual.wins, losses: casual.losses }, recent });
  });

  // /leaderboards/<game>/<ladder>, or /leaderboards/all/overall for the overall rank. Everyone on the
  // site by default (rows carry familyName); ?scope=family limits it to the caller's family.
  // ?ids=1,2,3 returns only those players, with their position on the whole board (a table's lobby shows it).
  api.get('/leaderboards/:game/:ladder', player, (req, res) => {
    const { game, ladder } = req.params;
    const fam = req.query.scope === 'family' ? req.player.family_id : null;
    if (ladder === 'overall') return res.json(ranks.overallBoard(db, fam));
    const g = gameOf(game);
    if (!g || !(g.manifest.ranking.ladders || []).some((l) => l.key === ladder)) return bad(res, 'No such leaderboard.', 404);
    if (!req.query.ids) return res.json(skill.board(db, `${game}:${ladder}`, fam));
    const ids = new Set(String(req.query.ids).split(',').slice(0, 50));
    res.json(skill.board(db, `${game}:${ladder}`, fam, Infinity).filter((r) => ids.has(r.playerId)));
  });

  // ---- Signed calls from game servers ----------------------------------------
  function signed(req, res, next) {
    const named = req.headers['x-skyline-game'] || req.headers['x-game-id'] || req.body?.game;
    // A call that doesn't name its game is accepted only while there is exactly one external game.
    const g = named ? gameOf(named) : (external().length === 1 ? external()[0] : null);
    if (!g) return bad(res, 'Unknown game.', 401);
    if (!signatureOk(req.headers['x-skyline-signature'] || req.headers['x-game-signature'], req.rawBody || '', resultSecret(g.manifest.id))) {
      return bad(res, 'Bad signature.', 401);
    }
    req.game = g;
    next();
  }

  // A new tier also goes in the family feed, and the first time in any game it pays a frame and Moon Points.
  function announceRanks(g, ratings) {
    const io = getIo();
    const { id, name } = g.manifest;
    for (const r of ratings) {
      if (!r.rank) continue;
      const userId = Number(r.playerId);
      const { after, change } = r.rank;
      let reward = null;
      try {
        const reached = [after, ranks.rankOf(db, userId, skill.OVERALL)].flatMap(ranks.tiersUpTo);
        reward = progress?.awardTiers(userId, reached) || null;
        if (change === 'tier-up') {
          feed?.post({ userId, kind: 'rank', ref: `rank:${userId}:${id}:${after.tier}:${ranks.currentSeason(db) ?? 1}`,
            data: { gameId: id, game: name, tier: after.tier[0].toUpperCase() + after.tier.slice(1), icon: after.badge, still: after.still } });
        }
      } catch (e) { log.error('[sync] could not reward a rank', e); }
      io?.to(`user:${userId}`).emit('rank:update', { gameId: id, game: name, ...r.rank, reward });
    }
  }

  api.post('/matches', signed, (req, res) => {
    const r = req.body;
    const g = req.game;
    const id = g.manifest.id;
    if (r?.schema !== 1 || typeof r.matchId !== 'string' || !r.matchId || r.matchId.length > 100 || !Array.isArray(r.seats) || !r.seats.length) {
      return bad(res, 'Result is missing schema 1, matchId or seats.', 422);
    }
    if (r.game && r.game !== id) return bad(res, 'Result is for a different game.', 422);
    const ladders = g.manifest.ranking.ladders || [];
    if (r.ranked && !ladders.some((l) => l.key === r.ladder)) return bad(res, `Unknown ladder "${r.ladder}".`, 422);
    const key = `${id}:${r.matchId}`;
    const seen = db.prepare('SELECT reply FROM external_results WHERE match_key = ?').get(key);
    if (seen) return res.status(200).json(JSON.parse(seen.reply));

    // Human seats that are players on this site (any family). Unknown ids (for example a dev sign-in) are kept in the
    // summary but don't get a record.
    const humans = [];
    for (const s of r.seats) {
      if (s.bot || s.playerId == null) continue;
      const user = /^\d+$/.test(String(s.playerId)) && db.prepare('SELECT * FROM users WHERE id = ?').get(Number(s.playerId));
      if (!user) { log.warn(`[sync] ${id} match ${r.matchId}: unknown player ${s.playerId}, not recorded`); continue; }
      if (humans.some((h) => h.user.id === user.id)) return bad(res, `Player ${s.playerId} is in two seats.`, 422);
      humans.push({ user, seat: s, place: Math.max(1, Number(s.place) || 1) });
    }
    // Tables can mix families. The match is filed under the first seated player's family; each
    // player's own stats and ranks count wherever they played.
    const familyId = humans[0]?.user.family_id ?? null;

    // Team games ("teams" in the manifest) say which team each seat is on.
    const teamOf = (s) => (g.manifest.teams && Number.isInteger(s.team) && s.team >= 0 && s.team < 16 ? s.team : null);
    if (g.manifest.teams && r.ranked && r.seats.some((s) => teamOf(s) == null)) return bad(res, 'Every seat in a ranked team game needs its team.', 422);
    // Rating order: people who left early count as last.
    const lastPlace = Math.max(0, ...humans.map((h) => h.place)) + 1;
    // Guest passes (docs/COUCH.md) play, but never count on ladders.
    const rated = humans.filter((h) => h.user.role !== 'guest').map((h) => ({ userId: h.user.id, place: h.seat.leftEarly ? lastPlace : h.place,
      ...(teamOf(h.seat) != null ? { team: teamOf(h.seat), leftEarly: !!h.seat.leftEarly } : {}) }));
    const bestPlace = Math.min(...humans.map((h) => h.place));
    // Two people on the same team against computers isn't a ranked game: nobody was playing against them.
    const rateIt = !!r.ranked && rated.length >= 2 && (!g.manifest.teams || new Set(rated.map((x) => x.team)).size >= 2);
    const endedAt = Date.parse(r.endedAt) || Date.now();
    const startedAt = Date.parse(r.startedAt) || endedAt;

    const reply = tx(db, () => {
      const ratings = new Map();
      let moves = [];
      if (rateIt) {
        for (const x of skill.rateMatch(db, `${id}:${r.ladder}`, rated)) ratings.set(x.userId, { playerId: String(x.userId), ladder: r.ladder, before: x.before, after: x.after });
        for (const x of skill.rateMatch(db, skill.OVERALL, rated)) Object.assign(ratings.get(x.userId), { overallBefore: x.before, overallAfter: x.after });
        if (ranks.usesRanks(g.manifest)) {
          moves = ranks.applyMatch(db, id, rated);
          ranks.applyMatch(db, skill.OVERALL, rated);
          for (const m of moves) Object.assign(ratings.get(m.userId), { rank: { before: m.before, after: m.after, delta: m.delta, change: m.change } });
        }
      } else {
        const up = db.prepare(`INSERT INTO casual_records (user_id, game_id, wins, losses) VALUES (?, ?, ?, ?)
          ON CONFLICT (user_id, game_id) DO UPDATE SET wins = wins + excluded.wins, losses = losses + excluded.losses`);
        for (const h of humans) up.run(h.user.id, id, h.place === bestPlace ? 1 : 0, h.place === bestPlace ? 0 : 1);
      }
      let localId = null;
      if (humans.length) {
        const summary = {
          matchId: r.matchId, ladder: r.ranked ? r.ladder : null, text: r.endReason ? String(r.endReason).slice(0, 200) : undefined,
          tableName: r.tableName, rounds: r.rounds,
          seats: r.seats.map((s) => ({ seat: s.seat, playerId: s.playerId ?? null, name: s.displayName, bot: !!s.bot, botLevel: s.botLevel ?? null, place: s.place, finalCash: s.finalCash, ...(teamOf(s) != null ? { team: s.team } : {}) })),
        };
        const m = db.prepare(`INSERT INTO matches (family_id, game_id, room_code, ranked, options, summary, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(familyId, id, null, rateIt ? 1 : 0, JSON.stringify(r.rules || {}), JSON.stringify(summary), startedAt, endedAt);
        localId = Number(m.lastInsertRowid);
        const primary = g.manifest.ranking.primaryLadder;
        const insert = db.prepare(`INSERT INTO match_players (match_id, user_id, place, is_winner, stats, score_before, score_after) VALUES (?, ?, ?, ?, ?, ?, ?)`);
        const score = db.prepare(`INSERT INTO ratings (game_id, user_id, score, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (game_id, user_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at`);
        for (const h of humans) {
          const x = ratings.get(h.user.id);
          // Built-in seat numbers plus any numeric stats the game reports (seat.stats). The manifest picks what is shown.
          const extra = {};
          if (h.seat.stats && typeof h.seat.stats === 'object') {
            for (const [k, v] of Object.entries(h.seat.stats).slice(0, 50)) if (/^[A-Za-z0-9_]{1,40}$/.test(k) && Number.isFinite(v)) extra[k] = v;
          }
          const stats = { ...extra, finalCash: h.seat.finalCash, timedOutTurns: h.seat.timedOutTurns, leftEarly: !!h.seat.leftEarly };
          // Ladder games keep ladder points here (null while placing), so a match's change is what the player saw.
          const [before, after] = x?.rank ? [x.rank.before.total, x.rank.after.total] : [x?.before ?? null, x?.after ?? null];
          insert.run(localId, h.user.id, h.place, h.place === bestPlace ? 1 : 0, JSON.stringify(stats), before, after);
          // The launcher's own game page and profile cards show the primary ladder.
          if (x && r.ladder === primary) score.run(id, h.user.id, x.after, Date.now());
        }
      }
      // Paper Moon Casino chips for winning any other game: +250 ranked, +50 beating bots.
      const chipBonuses = [];
      if (!isCasinoGame(g.manifest)) {
        const vsBots = r.seats.some((s) => s.bot);
        for (const h of humans) {
          if (h.place !== bestPlace) continue;
          const chips = casino.creditWin(h.user.id, { ranked: rateIt, vsBots, gameName: g.manifest.name, ref: key });
          if (chips) chipBonuses.push({ playerId: String(h.user.id), chips });
        }
      }
      const out = { matchId: r.matchId, ratings: [...ratings.values()], ...(chipBonuses.length ? { chipBonuses } : {}) };
      db.prepare('INSERT INTO external_results (match_key, game_id, local_match_id, reply, received_at) VALUES (?, ?, ?, ?, ?)')
        .run(key, id, localId, JSON.stringify(out), Date.now());
      return out;
    });
    // Everyone who played sees their badge move, on the launcher page around the game (public/ranks.js).
    announceRanks(g, reply.ratings);
    // Site-wide XP, quests and badges (docs/PROGRESS.md). Its own transaction; never fails the result.
    let xp;
    if (progress && humans.length) {
      try {
        const got = progress.recordMatch({
          gameId: id, ref: key, startedAt, endedAt,
          // The cup match a team game was played for (tournaments.js); everyone else's cups are matched by who played.
          cupMatch: g.manifest.teams && /^\d+$/.test(String(r.cupMatch ?? '')) ? Number(r.cupMatch) : null,
          players: humans.filter((h) => h.user.role !== 'guest').map((h) => ({ userId: h.user.id, place: h.place, leftEarly: !!h.seat.leftEarly, bots: r.seats.filter((s) => s.bot).length })),
        });
        xp = Object.entries(got).map(([uid, v]) => ({ playerId: String(uid), gained: v.gained, level: v.level, levelsReached: v.levelsReached, breakdown: v.breakdown }));
      } catch (e) { log.error('[sync] could not record XP', e); }
    }
    if (xp && xp.length) {
      // Keep it with the stored reply so a retry of the same result gets the same answer.
      const full = { ...reply, xp };
      db.prepare('UPDATE external_results SET reply = ? WHERE match_key = ?').run(JSON.stringify(full), key);
      return res.status(201).json(full);
    }
    res.status(201).json(reply);
  });

  // A team game asks who plays in a cup match, and for the bracket to show around it (docs/LAUNCHER_SYNC.md "Team cups").
  api.post('/cup-match', signed, (req, res) => {
    const id = String(req.body?.matchId ?? '');
    const out = /^\d{1,15}$/.test(id) ? cupMatch(req.game.manifest.id, Number(id)) : null;
    if (!out) return bad(res, 'That cup match isn’t for this game.', 404);
    res.json(out);
  });

  api.post('/reports', signed, (req, res) => {
    const b = req.body || {};
    const num = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : null);
    const from = num(b.from?.id ?? b.from);
    const fam = from != null ? db.prepare('SELECT family_id FROM users WHERE id = ?').get(from)?.family_id ?? null : null;
    db.prepare('INSERT INTO reports (game_id, family_id, from_user, about_user, body, received_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.game.manifest.id, fam, from, num(b.about?.id ?? b.about), JSON.stringify(b).slice(0, 32 * 1024), Date.now());
    res.status(202).json({ ok: true });
  });

  // ---- Casino chip bank (signed calls from the casino's game server) ---------
  // The casino server reads and moves chips for players at its tables. All calls are POST so the
  // body is signed. See docs/LAUNCHER_SYNC.md "Casino chip bank".
  function casinoGame(req, res, next) {
    if (!isCasinoGame(req.game.manifest)) return bad(res, 'Only the casino can use the chip bank.', 403);
    next();
  }
  const casinoPlayer = (res, id) => {
    const u = /^\d+$/.test(String(id ?? '')) ? db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) : null;
    if (!u) { bad(res, 'Unknown player.', 404); return null; }
    if (!casinoAllowed(u) || u.disabled || u.status !== 'active') { bad(res, 'That player can’t use the casino.', 403); return null; }
    return u;
  };

  // { playerIds: [...], checkin?: true } -> { wallets: { <id>: summary + checkin } }. Players who can't use the
  // casino (kids without the parent switch) come back as { allowed: false }.
  api.post('/casino/wallets', signed, casinoGame, (req, res) => {
    const ids = Array.isArray(req.body?.playerIds) ? req.body.playerIds.slice(0, 50) : [];
    const wallets = {};
    for (const id of ids) {
      const u = /^\d+$/.test(String(id)) ? db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) : null;
      if (!u || !casinoAllowed(u) || u.disabled || u.status !== 'active') { wallets[id] = { allowed: false }; continue; }
      const checkin = req.body.checkin ? casino.checkin(u.id) : null;
      wallets[id] = { allowed: true, ...casino.summary(u.id), checkin };
    }
    res.json({ wallets });
  });

  // { playerId, kind: 'topup' | 'rescue' }
  api.post('/casino/claim', signed, casinoGame, (req, res) => {
    const u = casinoPlayer(res, req.body?.playerId);
    if (!u) return;
    const r = casino.claim(u.id, String(req.body.kind || ''));
    res.status(r.ok ? 200 : 409).json({ ...r, wallet: casino.summary(u.id) });
  });

  // { ref, entries: [{ playerId, delta, note? }] }: one table round. Idempotent on ref.
  api.post('/casino/settle', signed, casinoGame, (req, res) => {
    const b = req.body || {};
    if (typeof b.ref !== 'string' || !b.ref || b.ref.length > 100 || !Array.isArray(b.entries) || b.entries.length > 50) {
      return bad(res, 'Settlement needs ref and entries.', 422);
    }
    const entries = [];
    for (const e of b.entries) {
      const u = /^\d+$/.test(String(e?.playerId ?? '')) ? db.prepare('SELECT * FROM users WHERE id = ?').get(Number(e.playerId)) : null;
      if (!u) { log.warn(`[casino] settle ${b.ref}: unknown player ${e?.playerId}, skipped`); continue; }
      if (!Number.isFinite(Number(e.delta))) return bad(res, 'Every entry needs a numeric delta.', 422);
      entries.push({ userId: u.id, delta: Number(e.delta), note: e.note, reason: 'table' });
    }
    try {
      const r = casino.settle(b.ref, entries, req.game.manifest.id);
      // 5 XP a round, at most 300 a day, never by bet size (docs/PROGRESS.md).
      if (progress && !r.duplicate && entries.length) {
        try { progress.recordCasinoRound(`${req.game.manifest.id}:${b.ref}`, entries.map((e) => e.userId)); } catch (e) { log.error('[casino] could not record XP', e); }
      }
      const balances = {};
      for (const [k, v] of Object.entries(r.balances)) balances[String(k)] = v;
      const loans = {};
      for (const [k, v] of Object.entries(r.loans || {})) loans[String(k)] = v;
      const repaid = {};
      for (const [k, v] of Object.entries(r.repaid || {})) repaid[String(k)] = v;
      res.status(r.duplicate ? 200 : 201).json({ ref: b.ref, balances, loans, repaid });
    } catch (e) {
      if (e.status) return bad(res, e.message, e.status);
      throw e;
    }
  });

  // { playerId, board: 'chips' | 'win', scope: 'family' | 'site' }
  api.post('/casino/leaderboard', signed, casinoGame, (req, res) => {
    const u = casinoPlayer(res, req.body?.playerId);
    if (!u) return;
    const board = req.body.board === 'win' ? 'win' : 'chips';
    res.json({ board, scope: req.body.scope === 'family' ? 'family' : 'site', familyName: db.prepare('SELECT name FROM families WHERE id = ?').get(u.family_id)?.name,
      rows: casino.leaderboard({ board, familyId: req.body.scope === 'family' ? u.family_id : null, limit: 50 }) });
  });

  // { playerId } -> the last 25 chip bank entries.
  api.post('/casino/history', signed, casinoGame, (req, res) => {
    const u = casinoPlayer(res, req.body?.playerId);
    if (!u) return;
    res.json({ entries: casino.history(u.id), loans: casino.loanHistory(u.id) });
  });

  // Paper Moon Bank. { playerId, action: 'borrow' | 'repay', amount } -> 200 { ok, ..., wallet } | 409 { ok: false, error, wallet }
  api.post('/casino/loan', signed, casinoGame, (req, res) => {
    const u = casinoPlayer(res, req.body?.playerId);
    if (!u) return;
    const action = req.body.action;
    if (action !== 'borrow' && action !== 'repay') return bad(res, 'action must be borrow or repay.', 422);
    const r = action === 'borrow' ? casino.borrow(u.id, req.body.amount) : casino.repay(u.id, req.body.amount);
    res.status(r.ok ? 200 : 409).json({ ...r, wallet: casino.summary(u.id) });
  });

  // The public loan board: everyone with a loan out, biggest first.
  api.post('/casino/loans', signed, casinoGame, (_req, res) => {
    res.json({ rows: casino.loanBoard() });
  });

  api.use((_req, res) => bad(res, 'Not found.', 404));
  return api;
}

module.exports = { SHARED_DEFAULTS, createSyncApi, signatureOk, resultSecret };

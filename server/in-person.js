'use strict';
// Games played in real life and logged by hand (docs/IN_PERSON.md). Someone enters who played and how it ended,
// as ranked or casual. A casual game saves at once. A ranked game waits until ONE other player says it's right
// (on their own phone, or with their PIN on the logger's phone); no answer in 24 hours saves it as casual.
// Ranked games move the same ranks as online games. The person who logged a game can undo it for 24 hours and
// parents can any time: that gives back the rank points and XP it moved.
//
//   GET    /in-person/setup             games people can log, who you can put at the table, badges
//   GET    /in-person                   your family's logged games (?filter=needs|waiting|ranked|casual)
//   GET    /in-person/waiting           how many need you
//   GET    /in-person/:id               one game
//   POST   /in-person                   log a game
//   PUT    /in-person/:id               fix it (whoever logged it, while it waits; a parent, to settle a disagreement)
//   DELETE /in-person/:id               drop it before it counts
//   POST   /in-person/:id/confirm       "that's right": { } as yourself, or { userId, pin } on the logger's phone
//   POST   /in-person/:id/issue         "something's off": { kind: 'score' | 'people' | 'casual' }
//   POST   /in-person/:id/casual        save a waiting game as casual now
//   POST   /in-person/:id/settle        a parent accepts a disputed game as it is
//   POST   /in-person/:id/undo          take a saved game back out; /restore puts it back (parents)
const express = require('express');
const auth = require('./auth');
const { tx } = require('./db');
const skill = require('./skill');
const ranks = require('./ranks');
const { createRankNews } = require('./rank-news');
const { linkBetween, tagFor, LINKED_SQL, linkedParams } = require('./relatives');
const { casinoAllowed, isCasinoGame } = require('./casino');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const CONFIRM_MS = DAY; // no answer after this: saved as casual
const UNDO_MS = DAY; // how long whoever logged it can undo
const XP_GAMES_A_DAY = 8; // logged games that earn XP, per player per day
const OTHER = 'other-game'; // matches.game_id for games the launcher doesn't have
const OTHER_RULES = { score: 'high', unit: 'points', rounds: true, endsAt: null, draws: true, players: { min: 1, max: 20 }, ladder: null, ranked: null, casualBecause: null };
const OTHER_MINUTES = 30;
const ISSUES = { score: 'A score is wrong', people: 'Someone is missing or wasn’t there', casual: 'We were playing casual' };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS in_person_games (
  id INTEGER PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  game_id TEXT,
  title TEXT NOT NULL,
  logged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  client_key TEXT,
  ranked INTEGER NOT NULL,
  status TEXT NOT NULL,
  input TEXT NOT NULL,
  played_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  confirm_by INTEGER,
  confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  saved_at INTEGER,
  why_casual TEXT,
  issue TEXT,
  issue_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  match_id INTEGER REFERENCES matches(id) ON DELETE SET NULL,
  run INTEGER NOT NULL DEFAULT 0,
  applied TEXT,
  undone_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  undone_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_in_person_key ON in_person_games(logged_by, client_key);
CREATE INDEX IF NOT EXISTS idx_in_person_status ON in_person_games(status, confirm_by);
CREATE TABLE IF NOT EXISTS in_person_players (
  log_id INTEGER NOT NULL REFERENCES in_person_games(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  place INTEGER NOT NULL,
  won INTEGER NOT NULL,
  score INTEGER,
  team INTEGER,
  xp_at INTEGER,
  PRIMARY KEY (log_id, seat)
);
CREATE INDEX IF NOT EXISTS idx_in_person_user ON in_person_players(user_id, log_id);
`;

const oops = (status, message) => Object.assign(new Error(message), { status });
const whole = (v) => { const n = typeof v === 'number' ? v : /^-?\d{1,9}$/.test(String(v ?? '').trim()) ? Number(v) : NaN; return Number.isInteger(n) && Math.abs(n) < 1e9 ? n : null; };

/**
 * Who finished where, from what was typed in. `players` is the number at the table; `input` has `how` and the
 * matching fields. Returns one { place, won, score, team } per player, or throws what's missing in plain words.
 */
function standings(rules, input, players) {
  const all = Array.from({ length: players }, (_, i) => i);
  const byPlace = (places, extra = () => ({})) => all.map((i) => ({ place: places[i], won: places[i] === 1, score: null, team: null, ...extra(i) }));
  const scored = rules.score === 'high' || rules.score === 'low';
  const how = scored && input.how !== 'order' ? (input.how === 'rounds' && rules.rounds ? 'rounds' : 'final') : scored ? 'order' : rules.score;
  if (how === 'final' || how === 'rounds') {
    let scores;
    if (how === 'final') scores = all.map((i) => whole(input.scores?.[i]));
    else {
      const rounds = Array.isArray(input.rounds) ? input.rounds.slice(0, 60) : [];
      if (!rounds.length) throw oops(400, 'Add at least one round.');
      scores = all.map((i) => rounds.reduce((a, r) => { const v = whole(r?.[i]); return a == null || v == null ? null : a + v; }, 0));
    }
    if (scores.some((v) => v == null)) throw oops(400, 'Fill in a whole number for every player.');
    const better = (a, b) => (rules.score === 'low' ? a < b : a > b);
    return { how, rows: byPlace(all.map((i) => 1 + scores.filter((v) => better(v, scores[i])).length), (i) => ({ score: scores[i] })) };
  }
  if (how === 'order') {
    const order = (Array.isArray(input.order) ? input.order : []).map(Number);
    if (!order.length) throw oops(400, 'Pick who finished first.');
    if (new Set(order).size !== order.length || order.some((i) => !all.includes(i))) throw oops(400, 'That finishing order doesn’t match who played.');
    // People who weren't placed share the next place.
    return { how, rows: byPlace(all.map((i) => (order.includes(i) ? order.indexOf(i) + 1 : order.length + 1))) };
  }
  if (how === 'winner') {
    if (input.draw) {
      if (!rules.draws) throw oops(400, 'This game can’t end in a draw.');
      return { how, draw: true, rows: byPlace(all.map(() => 1)) };
    }
    const w = whole(input.winner);
    if (!all.includes(w)) throw oops(400, 'Pick who won.');
    return { how, rows: byPlace(all.map((i) => (i === w ? 1 : 2))) };
  }
  if (how === 'teams') {
    const teams = all.map((i) => (Number(input.teams?.[i]) === 1 ? 1 : 0));
    if (new Set(teams).size !== 2) throw oops(400, 'Put players on both teams.');
    const w = whole(input.winner);
    if (w !== 0 && w !== 1) throw oops(400, 'Pick the team that won.');
    return { how, rows: byPlace(teams.map((t) => (t === w ? 1 : 2)), (i) => ({ team: teams[i] })) };
  }
  if (typeof input.together !== 'boolean') throw oops(400, 'Did you win or lose?');
  return { how, rows: byPlace(all.map(() => 1), () => ({ won: input.together })) };
}

function createInPerson({ db, games = new Map(), progress = null, feed = null, getIo = () => null, now = () => Date.now(), log = console }) {
  db.exec(SCHEMA);
  const rankNews = createRankNews({ db, progress, feed, getIo, log });
  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) || null;
  const byId = (id) => db.prepare('SELECT * FROM in_person_games WHERE id = ?').get(Number(id)) || null;
  const seats = (id) => db.prepare(`SELECT p.*, u.name AS user_name, u.color, u.role, u.family_id, u.pin_hash IS NOT NULL AS has_pin FROM in_person_players p
    LEFT JOIN users u ON u.id = p.user_id WHERE p.log_id = ? ORDER BY p.seat`).all(id);

  // ---- What can be logged, and by whom ----
  const loggable = (me) => [...games.values()].map((g) => g.manifest).filter((m) => m.inPerson && m.status !== 'coming-soon' && (!isCasinoGame(m) || casinoAllowed(me)));
  const canRank = (m) => !!m && ranks.usesRanks(m) && !m.inPerson.casualBecause;
  const rulesOf = (gameId) => (gameId ? games.get(gameId)?.manifest.inPerson || OTHER_RULES : OTHER_RULES);

  /** You, your family, your relatives and your friends. Guest passes aren't accounts anyone can pick. */
  function people(me) {
    return db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
      WHERE u.status = 'active' AND u.disabled = 0 AND u.role != 'guest' AND (u.id = ? OR u.family_id = ? OR u.id IN (
        SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END FROM friendships WHERE status = 'accepted' AND (user_a = ? OR user_b = ?)) OR ${LINKED_SQL})
      ORDER BY u.id != ?, u.family_id != ?, u.name COLLATE NOCASE`).all(me.id, me.family_id, me.id, me.id, me.id, ...linkedParams(me), me.id, me.family_id);
  }
  function setup(me) {
    const list = loggable(me);
    const folks = people(me);
    const ids = new Set(folks.map((u) => u.id));
    const badges = {};
    for (const m of list) {
      if (!canRank(m)) continue;
      badges[m.id] = Object.fromEntries([...ranks.ranksOn(db, m.id)].filter(([id]) => ids.has(id))
        .map(([id, r]) => [id, { placed: r.placed, label: r.label, icon: r.icon, still: r.still, placement: r.placement }]));
    }
    // Who you logged a game with last, so game night starts with the same table.
    const last = db.prepare(`SELECT id FROM in_person_games WHERE logged_by = ? ORDER BY id DESC LIMIT 1`).get(me.id);
    return {
      games: list.map((m) => ({ id: m.id, name: m.name, playsLike: m.playsLike || '', searchNames: m.searchNames || [], shelf: m.shelf, cover: m.cover, icon: m.icon || null, minutes: m.durationMinutes || OTHER_MINUTES,
        ...m.inPerson, canRank: canRank(m) })),
      other: OTHER_RULES,
      people: folks.map((u) => {
        const link = u.family_id !== me.family_id ? linkBetween(db, me.family_id, u.family_id) : null;
        return { id: u.id, name: u.name, color: u.color, kid: u.role === 'kid', tag: u.id === me.id ? 'You' : u.family_id === me.family_id ? (u.role === 'kid' ? 'Kid account' : 'Family') : link ? tagFor(link, me.family_id) || 'Relatives' : 'Friend' };
      }),
      badges,
      lastTable: last ? seats(last.id).map((s) => s.user_id).filter((id) => ids.has(id)) : [],
    };
  }

  /** Check what was sent and work out the result. Throws plain-word problems. */
  function parse(me, body = {}) {
    const gameId = body.gameId ? String(body.gameId) : null;
    const manifest = gameId ? loggable(me).find((m) => m.id === gameId) : null;
    if (gameId && !manifest) throw oops(404, 'That game can’t be logged here.');
    const title = manifest ? manifest.name : String(body.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!title) throw oops(400, 'What game was it?');
    const rules = rulesOf(gameId);

    const list = Array.isArray(body.players) ? body.players.slice(0, 21) : [];
    const known = new Map(people(me).map((u) => [u.id, u]));
    const names = new Set();
    const players = list.map((p) => {
      if (p?.id != null) {
        const u = known.get(Number(p.id));
        if (!u) throw oops(400, 'You can add your family, relatives and friends. Add anyone else as a guest.');
        return { id: u.id, name: u.name };
      }
      const name = String(p?.guest ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
      if (!name) throw oops(400, 'Every guest needs a name.');
      if (names.has(name.toLowerCase())) throw oops(400, `Two guests are called ${name}. Give one a different name.`);
      names.add(name.toLowerCase());
      return { id: null, name };
    });
    const accounts = players.filter((p) => p.id);
    if (new Set(accounts.map((p) => p.id)).size !== accounts.length) throw oops(400, 'Someone is in the game twice.');
    if (!accounts.length) throw oops(400, 'Add at least one person with an account.');
    const { min, max } = rules.players;
    if (players.length < min || players.length > max) throw oops(400, `${title} needs ${min === max ? min : `${min} to ${max}`} players.`);

    const when = ['today', 'yesterday', 'earlier'].includes(body.when) ? body.when : 'today';
    let playedAt = now();
    if (when === 'yesterday') playedAt -= DAY;
    if (when === 'earlier') {
      const t = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date ?? '')) ? Date.parse(`${body.date}T18:00:00Z`) : NaN;
      if (!Number.isFinite(t)) throw oops(400, 'Pick the day you played.');
      if (t > now() + DAY || t < now() - 3650 * DAY) throw oops(400, 'That day doesn’t look right.');
      playedAt = Math.min(now(), t);
    }

    const { how, rows, draw = false } = standings(rules, body, players.length);
    let ranked = !!body.ranked;
    if (ranked) {
      const why = !manifest ? 'Games that aren’t in the launcher are always casual.' : !canRank(manifest) ? rules.casualBecause || `${title} has no ranks.`
        : when === 'earlier' ? 'Ranked games have to be logged by the next day.'
        : accounts.length < 2 ? 'Ranked needs two or more people with accounts.'
        : how === 'teams' && new Set(rows.filter((_, i) => players[i].id).map((r) => r.team)).size < 2 ? 'Ranked needs someone with an account on each team.'
        : accounts.every((p) => p.id === me.id) ? 'Ranked needs another player to confirm.' : null;
      if (why) throw oops(400, why);
    }
    // Kept as typed, so the form can open again to fix a score.
    const input = { how, when, date: when === 'earlier' ? body.date : null, draw,
      ...(how === 'rounds' ? { rounds: body.rounds.slice(0, 60).map((r) => players.map((_, i) => whole(r[i]))) } : {}),
      ...(how === 'final' ? { scores: rows.map((r) => r.score) } : {}),
      ...(how === 'order' ? { order: body.order.map(Number) } : {}),
      ...(how === 'winner' && !draw ? { winner: Number(body.winner) } : {}),
      ...(how === 'teams' ? { teams: rows.map((r) => r.team), winner: Number(body.winner) } : {}),
      ...(how === 'together' ? { together: body.together } : {}) };
    return { gameId, title, players, rows, ranked, playedAt, input };
  }
  function savePlayers(id, p) {
    db.prepare('DELETE FROM in_person_players WHERE log_id = ?').run(id);
    const ins = db.prepare('INSERT INTO in_person_players (log_id, seat, user_id, name, place, won, score, team) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    p.players.forEach((x, i) => { const r = p.rows[i]; ins.run(id, i, x.id, x.name, r.place, r.won ? 1 : 0, r.score, r.team); });
  }

  // ---- Making a game count, and taking it back ----
  const ladderKeys = (m) => ({ skill: [`${m.id}:${m.inPerson.ladder || m.ranking.primaryLadder}`, skill.OVERALL], ranks: [m.id, skill.OVERALL] });
  const snap = (ids, keys) => Object.fromEntries(ids.map((id) => [id, {
    skill: Object.fromEntries(keys.skill.map((k) => [k, skill.snapshot(db, id, k)])), ranks: Object.fromEntries(keys.ranks.map((k) => [k, ranks.snapshot(db, id, k)])),
  }]));

  function summaryText(g, rows, input) {
    const fmt = (v) => (rulesOf(g.game_id).unit === 'dollars' ? `$${v.toLocaleString('en-US')}` : v.toLocaleString('en-US'));
    if (input.draw) return 'Draw';
    if (input.how === 'together') return input.together ? 'Won together' : 'Lost together';
    if (rows[0]?.score == null) return undefined;
    return [...rows].sort((a, b) => a.place - b.place).map((r) => fmt(r.score)).join(' to ');
  }

  /** Save the match, move ranks (ranked) and pay XP. The one place a logged game starts to count. */
  function count(g, { ranked, by = null, why = null }) {
    const manifest = g.game_id ? games.get(g.game_id)?.manifest || null : null;
    const rows = seats(g.id);
    const real = rows.filter((r) => r.user_id);
    const input = JSON.parse(g.input);
    const run = g.run + 1;
    const ref = `in-person:${g.id}:${run}`;
    const minutes = manifest?.durationMinutes || OTHER_MINUTES;
    const gameId = g.game_id || OTHER;
    ranked = ranked && canRank(manifest) && real.length >= 2;
    const feedBefore = feedTop();
    let moves = [];
    const applied = { ref, ranked, ids: real.map((r) => r.user_id), keys: null, before: null, after: null, counts: {}, feed: [] };
    tx(db, () => {
      const summary = { inPerson: true, logId: g.id, title: g.title, text: summaryText(g, rows, input), guests: rows.length - real.length || undefined };
      const m = db.prepare('INSERT INTO matches (family_id, game_id, room_code, ranked, options, summary, started_at, ended_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)')
        .run(g.family_id, gameId, ranked ? 1 : 0, JSON.stringify({ inPerson: true }), JSON.stringify(summary), g.played_at - minutes * 60e3, g.played_at);
      const matchId = Number(m.lastInsertRowid);
      if (ranked) {
        const keys = ladderKeys(manifest);
        const rated = real.map((r) => ({ userId: r.user_id, place: r.place, ...(r.team != null ? { team: r.team } : {}) }));
        applied.keys = keys;
        applied.before = snap(applied.ids, keys);
        const rating = new Map(skill.rateMatch(db, keys.skill[0], rated).map((x) => [x.userId, x.after]));
        skill.rateMatch(db, skill.OVERALL, rated);
        moves = ranks.applyMatch(db, manifest.id, rated);
        ranks.applyMatch(db, skill.OVERALL, rated);
        applied.after = snap(applied.ids, keys);
        if (keys.skill[0] === `${manifest.id}:${manifest.ranking.primaryLadder}`) {
          const score = db.prepare(`INSERT INTO ratings (game_id, user_id, score, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT (game_id, user_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at`);
          for (const [uid, v] of rating) score.run(manifest.id, uid, v, now());
        }
      } else if (manifest) {
        const casual = db.prepare(`INSERT INTO casual_records (user_id, game_id, wins, losses) VALUES (?, ?, ?, ?)
          ON CONFLICT (user_id, game_id) DO UPDATE SET wins = wins + excluded.wins, losses = losses + excluded.losses`);
        for (const r of real) casual.run(r.user_id, gameId, r.won ? 1 : 0, r.won ? 0 : 1);
      }
      const insert = db.prepare('INSERT INTO match_players (match_id, user_id, place, is_winner, stats, score_before, score_after) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const r of real) {
        const mv = moves.find((x) => x.userId === r.user_id);
        // Real-life scores stay out of the game's own stats and records: house rules differ from the online game.
        insert.run(matchId, r.user_id, r.place, r.won, JSON.stringify({ inPerson: 1, ...(r.score != null ? { inPersonScore: r.score } : {}) }), mv?.before.total ?? null, mv?.after.total ?? null);
      }
      db.prepare(`UPDATE in_person_games SET status = 'saved', ranked = ?, confirmed_by = ?, why_casual = ?, saved_at = COALESCE(saved_at, ?), confirm_by = NULL, issue = NULL, issue_by = NULL,
        match_id = ?, run = ?, applied = ?, undone_by = NULL, undone_at = NULL WHERE id = ?`).run(ranked ? 1 : 0, by, ranked ? null : why, now(), matchId, run, JSON.stringify(applied), g.id);
    });
    // Everything below is a bonus: a problem here never loses the saved game.
    try {
      const old = input.when === 'earlier';
      const today = progress ? progress.local(now()).day : null;
      const paid = db.prepare('SELECT xp_at FROM in_person_players WHERE user_id = ? AND xp_at > ? AND log_id != ?');
      const players = real.map((r) => ({ userId: r.user_id, place: r.place, won: !!r.won, bots: 0, leftEarly: false,
        noXp: !!progress && paid.all(r.user_id, now() - 2 * DAY, g.id).filter((x) => progress.local(x.xp_at).day === today).length >= XP_GAMES_A_DAY }));
      // XP, quests and streaks count on the day the game is logged.
      const got = progress?.recordMatch({ gameId, title: manifest ? null : g.title, ref, startedAt: now() - minutes * 60e3, endedAt: now(), inPerson: true, old, players }) || {};
      for (const [uid, r] of Object.entries(got)) {
        if (r.counts) applied.counts[uid] = r.counts;
        db.prepare('UPDATE in_person_players SET xp_at = ? WHERE log_id = ? AND user_id = ?').run(now(), g.id, Number(uid));
      }
      applied.xp = Object.fromEntries(Object.entries(got).map(([uid, r]) => [uid, r.gained]));
    } catch (e) { log.error('[in-person] could not record XP', e); }
    if (moves.length) rankNews(manifest, moves.map((mv) => ({ playerId: mv.userId, rank: mv })));
    applied.moves = Object.fromEntries(moves.map((mv) => [mv.userId, { delta: mv.delta, change: mv.change, after: mv.after }]));
    applied.feed = feedSince(feedBefore);
    db.prepare('UPDATE in_person_games SET applied = ? WHERE id = ?').run(JSON.stringify(applied), g.id);
    return byId(g.id);
  }
  // Posts made while a game was being counted come down with it if it's undone.
  const feedTop = () => (feed ? db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM feed_posts').get().n : 0);
  const feedSince = (id) => (feed ? db.prepare('SELECT id FROM feed_posts WHERE id > ?').all(id).map((r) => r.id) : []);

  function uncount(g, by) {
    const a = JSON.parse(g.applied);
    tx(db, () => {
      if (a.ranked) {
        for (const id of a.ids) {
          for (const k of a.keys.ranks) ranks.undoMatch(db, id, k, a.before[id].ranks[k], a.after[id].ranks[k]);
          for (const k of a.keys.skill) skill.undoMatch(db, id, k, a.before[id].skill[k], a.after[id].skill[k]);
          const main = `${g.game_id}:${games.get(g.game_id)?.manifest.ranking.primaryLadder}`;
          if (a.keys.skill[0] === main) {
            const r = skill.summary(db, id, main);
            if (r) db.prepare('UPDATE ratings SET score = ? WHERE game_id = ? AND user_id = ?').run(r.rating, g.game_id, id);
            else db.prepare('DELETE FROM ratings WHERE game_id = ? AND user_id = ?').run(g.game_id, id);
          }
        }
      } else if (g.game_id) {
        const off = db.prepare('UPDATE casual_records SET wins = MAX(0, wins - ?), losses = MAX(0, losses - ?) WHERE user_id = ? AND game_id = ?');
        for (const r of seats(g.id)) if (r.user_id) off.run(r.won ? 1 : 0, r.won ? 0 : 1, r.user_id, g.game_id);
      }
      progress?.undoMatch(a.ref, a.counts);
      for (const id of a.feed || []) db.prepare('DELETE FROM feed_posts WHERE id = ?').run(id);
      if (g.match_id) db.prepare('DELETE FROM matches WHERE id = ?').run(g.match_id);
      db.prepare(`UPDATE in_person_games SET status = 'undone', match_id = NULL, undone_by = ?, undone_at = ? WHERE id = ?`).run(by, now(), g.id);
    });
  }

  // ---- Who may do what ----
  const inIt = (g, u) => seats(g.id).some((s) => s.user_id === u.id);
  const isFamily = (g, u) => g.family_id === u.family_id || seats(g.id).some((s) => s.family_id === u.family_id);
  const isParent = (g, u) => u.role === 'parent' && isFamily(g, u);
  const canSee = (g, u) => u.role !== 'guest' && (g.logged_by === u.id || isFamily(g, u));
  const can = (g, u) => {
    const mine = g.logged_by === u.id;
    const open = g.status === 'waiting' || g.status === 'dispute';
    // The logger can't settle their own game: someone else has to agree.
    const settle = g.status === 'dispute' && isParent(g, u) && !mine;
    return {
      confirm: g.status === 'waiting' && !mine && inIt(g, u),
      pin: g.status === 'waiting' && mine,
      edit: (open && mine) || settle,
      settle,
      casual: (open && mine) || settle,
      drop: (open && mine) || settle,
      undo: g.status === 'saved' && ((mine && now() < g.saved_at + UNDO_MS) || isParent(g, u)),
      restore: g.status === 'undone' && isParent(g, u),
    };
  };
  const needsMe = (g, u) => { const c = can(g, u); return c.confirm || (g.status === 'dispute' && c.edit); };

  function view(g, me) {
    const m = g.game_id ? games.get(g.game_id)?.manifest : null;
    const a = g.applied && g.status === 'saved' ? JSON.parse(g.applied) : null;
    const name = (id) => (id ? user(id)?.name || null : null);
    const rules = rulesOf(g.game_id);
    return {
      id: g.id, gameId: g.game_id, title: g.title, cover: m?.cover || null, icon: m?.icon || null, unit: rules.unit, score: rules.score,
      ranked: !!g.ranked, status: g.status, playedAt: g.played_at, createdAt: g.created_at, confirmBy: g.confirm_by, savedAt: g.saved_at,
      loggedBy: g.logged_by ? { id: g.logged_by, name: name(g.logged_by) } : null, confirmedBy: name(g.confirmed_by), whyCasual: g.why_casual,
      issue: g.issue ? { kind: g.issue, text: ISSUES[g.issue], by: name(g.issue_by) } : null, undoneBy: name(g.undone_by),
      input: JSON.parse(g.input),
      players: seats(g.id).map((s) => ({
        id: s.user_id, name: s.user_name || s.name, color: s.color || '#565B7A', guest: !s.user_id, kid: s.role === 'kid', hasPin: !!s.has_pin,
        seat: s.seat, place: s.place, won: !!s.won, score: s.score, team: s.team,
        xp: a?.xp?.[s.user_id] ?? null, move: a?.moves?.[s.user_id] || null,
      })),
      can: can(g, me), needsMe: needsMe(g, me),
    };
  }

  // ---- Telling people ----
  function changed(g, kind) {
    const io = getIo();
    if (!io || !g) return;
    const ids = new Set([g.logged_by, ...seats(g.id).map((s) => s.user_id)].filter(Boolean));
    if (g.status === 'dispute') for (const id of parentsOf(g)) ids.add(id);
    for (const id of ids) {
      io.to(`user:${id}`).emit('in-person:update', { id: g.id, kind, title: g.title, by: g.logged_by ? user(g.logged_by)?.name : null, mine: g.logged_by === id, needsYou: needsMe(g, user(id)) });
    }
  }
  const parentsOf = (g) => {
    const fams = new Set([g.family_id, ...seats(g.id).map((s) => s.family_id).filter(Boolean)]);
    return [...fams].flatMap((f) => db.prepare(`SELECT id FROM users WHERE family_id = ? AND role = 'parent' AND status = 'active' AND disabled = 0`).all(f).map((r) => r.id));
  };

  /** Ranked games nobody answered in time become casual. Runs every minute and before anything is read. */
  function tick() {
    for (const g of db.prepare(`SELECT * FROM in_person_games WHERE status = 'waiting' AND confirm_by <= ?`).all(now())) {
      try { changed(count(g, { ranked: false, why: 'Nobody confirmed it in 24 hours' }), 'timeout'); } catch (e) { log.error('[in-person] could not save a waiting game', e); }
    }
  }
  const timer = setInterval(tick, 60e3);
  timer.unref();

  // ---- API ----
  const router = express.Router();
  router.use('/in-person', express.json({ limit: '50kb' }), auth.requireUser, (req, res, next) => {
    if (req.user.role === 'guest') return res.status(403).json({ error: 'Guests can’t log games. Ask someone with an account.' });
    tick();
    next();
  });
  // Every handler works on one game the player may see, and answers problems in plain words.
  const run = (fn) => (req, res, next) => {
    try { fn(req, res); } catch (e) { if (e.status) res.status(e.status).json({ error: e.message }); else next(e); }
  };
  const one = (fn) => run((req, res) => {
    const g = /^\d{1,15}$/.test(req.params.id) ? byId(req.params.id) : null;
    if (!g || !canSee(g, req.user)) throw oops(404, 'That game isn’t here any more.');
    fn(req, res, g, can(g, req.user));
  });
  const done = (res, g, me, kind, code = 200) => { changed(g, kind); res.status(code).json({ log: view(g, me) }); };
  const waitForYes = (id) => {
    db.prepare(`UPDATE in_person_games SET status = 'waiting', confirm_by = ?, issue = NULL, issue_by = NULL WHERE id = ?`).run(now() + CONFIRM_MS, id);
    return byId(id);
  };

  router.get('/in-person/setup', run((req, res) => res.json(setup(req.user))));

  const mineSql = `(g.logged_by = ? OR g.family_id = ? OR EXISTS (SELECT 1 FROM in_person_players p JOIN users u ON u.id = p.user_id WHERE p.log_id = g.id AND u.family_id = ?))`;
  const mineArgs = (u) => [u.id, u.family_id, u.family_id];
  const openGames = (u) => db.prepare(`SELECT g.* FROM in_person_games g WHERE g.status IN ('waiting', 'dispute') AND ${mineSql} ORDER BY g.id DESC`).all(...mineArgs(u));
  router.get('/in-person', run((req, res) => {
    const u = req.user;
    const open = openGames(u);
    const need = open.filter((g) => needsMe(g, u));
    const filter = String(req.query.filter || 'all');
    let rows;
    if (filter === 'needs') rows = need;
    else if (filter === 'waiting') rows = open.filter((g) => g.status === 'waiting');
    else {
      const only = filter === 'ranked' ? 'AND g.ranked = 1' : filter === 'casual' ? 'AND g.ranked = 0' : '';
      const before = /^\d{1,15}$/.test(String(req.query.before ?? '')) ? Number(req.query.before) : null;
      rows = db.prepare(`SELECT g.* FROM in_person_games g WHERE ${mineSql} ${only} ${before ? 'AND g.id < ?' : ''} ORDER BY g.id DESC LIMIT 40`).all(...mineArgs(u), ...(before ? [before] : []));
    }
    res.json({ games: rows.map((g) => view(g, u)), needs: need.length, waiting: open.filter((g) => g.status === 'waiting').length, more: rows.length === 40 });
  }));
  router.get('/in-person/waiting', run((req, res) => {
    const need = openGames(req.user).filter((g) => needsMe(g, req.user));
    res.json({ needs: need.length, ids: need.map((g) => g.id) });
  }));
  router.get('/in-person/:id', one((req, res, g) => res.json({ log: view(g, req.user) })));

  router.post('/in-person', run((req, res) => {
    // A key from the form, so a tap that's sent twice on a bad connection makes one game.
    const key = /^[A-Za-z0-9-]{8,60}$/.test(String(req.body?.key ?? '')) ? req.body.key : null;
    const twin = key && db.prepare('SELECT * FROM in_person_games WHERE logged_by = ? AND client_key = ?').get(req.user.id, key);
    if (twin) return res.json({ log: view(twin, req.user) });
    const p = parse(req.user, req.body);
    const id = tx(db, () => {
      const r = db.prepare(`INSERT INTO in_person_games (family_id, game_id, title, logged_by, client_key, ranked, status, input, played_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?)`)
        .run(req.user.family_id, p.gameId, p.title, req.user.id, key, p.ranked ? 1 : 0, JSON.stringify(p.input), p.playedAt, now());
      savePlayers(Number(r.lastInsertRowid), p);
      if (p.ranked) waitForYes(Number(r.lastInsertRowid));
      return Number(r.lastInsertRowid);
    });
    const g = p.ranked ? byId(id) : count(byId(id), { ranked: false });
    done(res, g, req.user, p.ranked ? 'confirm' : 'logged', 201);
  }));

  router.put('/in-person/:id', one((req, res, g, may) => {
    if (!may.edit) throw oops(409, 'This game can’t be changed any more.');
    const logger = user(g.logged_by) || req.user;
    // The game stays the same; who played, the scores and how it counts can change. The logger's people stay pickable
    // when a parent from the other family settles it.
    const p = parse(may.settle ? logger : req.user, { ...req.body, gameId: g.game_id, title: g.title });
    // "Today" and "Yesterday" mean the day it was first logged, however long the fix takes.
    const same = p.input.when === JSON.parse(g.input).when && p.input.when !== 'earlier';
    tx(db, () => {
      db.prepare('UPDATE in_person_games SET ranked = ?, input = ?, played_at = ? WHERE id = ?').run(p.ranked ? 1 : 0, JSON.stringify(p.input), same ? g.played_at : p.playedAt, g.id);
      savePlayers(g.id, p);
      if (p.ranked && !may.settle) waitForYes(g.id);
    });
    if (may.settle) return done(res, count(byId(g.id), { ranked: p.ranked, by: req.user.id }), req.user, 'settled');
    done(res, p.ranked ? byId(g.id) : count(byId(g.id), { ranked: false }), req.user, p.ranked ? 'confirm' : 'logged');
  }));
  router.delete('/in-person/:id', one((req, res, g, may) => {
    if (!may.drop) throw oops(409, 'This game already counts. Undo it instead.');
    changed({ ...g, status: 'dropped' }, 'dropped');
    db.prepare('DELETE FROM in_person_games WHERE id = ?').run(g.id);
    res.json({ ok: true });
  }));

  // Wrong PINs: 5 tries per player every 10 minutes.
  const misses = new Map();
  function checkPin(u, pin) {
    const f = misses.get(u.id);
    const live = f && now() - f.first < 10 * 60e3 ? f : { first: now(), n: 0 };
    if (live.n >= 5) throw oops(429, 'Too many tries. Wait 10 minutes and try again.');
    if (auth.checkSecret(String(pin ?? ''), u.pin_hash)) { misses.delete(u.id); return; }
    live.n += 1;
    misses.set(u.id, live);
    throw oops(401, `That isn’t ${u.name}’s PIN.`);
  }
  router.post('/in-person/:id/confirm', one((req, res, g, may) => {
    if (g.status === 'saved') return res.json({ log: view(g, req.user) }); // two people said yes at once
    let by = req.user;
    if (req.body?.userId != null) {
      const u = user(req.body.userId);
      if (!may.pin) throw oops(403, 'Only the phone that logged the game can take a PIN.');
      if (!u || u.id === g.logged_by || !inIt(g, u)) throw oops(400, 'Pick another player from this game.');
      if (!u.pin_hash) throw oops(400, `${u.name} has no PIN. They can confirm on their own phone.`);
      checkPin(u, req.body.pin);
      by = u;
    } else if (!may.confirm) throw oops(403, g.logged_by === req.user.id ? 'Another player has to say it’s right.' : 'Only someone who played can confirm this game.');
    done(res, count(g, { ranked: true, by: by.id }), req.user, 'confirmed');
  }));
  router.post('/in-person/:id/issue', one((req, res, g, may) => {
    const kind = String(req.body?.kind || '');
    if (!ISSUES[kind]) throw oops(400, 'Pick what’s off.');
    if (!may.confirm) throw oops(403, 'Only someone who played can do that.');
    db.prepare(`UPDATE in_person_games SET status = 'dispute', confirm_by = NULL, issue = ?, issue_by = ? WHERE id = ?`).run(kind, req.user.id, g.id);
    done(res, byId(g.id), req.user, 'issue');
  }));
  router.post('/in-person/:id/casual', one((req, res, g, may) => {
    if (!may.casual) throw oops(403, 'Only whoever logged it, or a parent settling it, can do that.');
    done(res, count(g, { ranked: false, by: may.settle ? req.user.id : null, why: may.settle ? `Settled by ${req.user.name}` : `${req.user.name} saved it as casual` }), req.user, may.settle ? 'settled' : 'logged');
  }));
  router.post('/in-person/:id/settle', one((req, res, g, may) => {
    if (!may.settle) throw oops(403, 'A parent who didn’t log the game settles it.');
    done(res, count(g, { ranked: true, by: req.user.id }), req.user, 'settled');
  }));
  router.post('/in-person/:id/undo', one((req, res, g, may) => {
    if (!may.undo) throw oops(403, g.status === 'saved' ? 'Whoever logged a game can undo it for 24 hours. After that, ask a parent.' : 'This game doesn’t count right now.');
    uncount(g, req.user.id);
    done(res, byId(g.id), req.user, 'undone');
  }));
  router.post('/in-person/:id/restore', one((req, res, g, may) => {
    if (!may.restore) throw oops(403, 'Only a parent can put a game back.');
    done(res, count(g, { ranked: !!g.ranked, by: g.confirmed_by, why: g.why_casual }), req.user, 'restored');
  }));

  return { router, tick, stop: () => clearInterval(timer) };
}

module.exports = { createInPerson, standings, OTHER, CONFIRM_MS, XP_GAMES_A_DAY };

'use strict';
// Tournaments (docs/TOURNAMENTS.md). Two kinds of cup:
//   online  a launcher game. Each match is played at a real table in that game; the game reports the
//           result and the bracket moves by itself. A match must be played within its window, else the
//           player who showed up goes through (neither: the higher seed).
//   table   any game played in person, on your own boards and cards. Players check in on their phones
//           with a code (or the QR on the TV), the organizer's tables get matches and timers, and both
//           players tap who won. If they disagree the organizer settles it; one answer with no reply
//           in 3 minutes stands. Guests without an account get a one-night pass the organizer approves.
// Formats: single elimination, double elimination, round robin, score race (highest total wins).
// Prizes: Gold/Silver/Bronze Cup trophies, Moon Points from the family's monthly event budget (admins
// set it; nobody pays to enter), XP and the Cup Champion title. Only adults and admins create cups.
const crypto = require('node:crypto');
const qrcode = require('qrcode-generator');
const express = require('express');
const auth = require('./auth');
const { tx } = require('./db');
const { linkedFamilyIds } = require('./relatives');
const B = require('./bracket');
const { scoreStat } = require('./feed');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cups (
  id INTEGER PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  mode TEXT NOT NULL,
  game_id TEXT,
  game_name TEXT NOT NULL,
  format TEXT NOT NULL,
  size INTEGER NOT NULL,
  access TEXT NOT NULL DEFAULT 'family',
  seeding TEXT NOT NULL DEFAULT 'rank',
  best_of INTEGER NOT NULL DEFAULT 1,
  final_best_of INTEGER NOT NULL DEFAULT 1,
  match_hours REAL NOT NULL DEFAULT 4,
  match_minutes INTEGER NOT NULL DEFAULT 20,
  score_rounds INTEGER NOT NULL DEFAULT 3,
  tables TEXT NOT NULL DEFAULT '[]',
  place_name TEXT,
  code TEXT UNIQUE,
  prizes TEXT NOT NULL DEFAULT '{}',
  reserved INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'signup',
  signup_closes INTEGER,
  starts_at INTEGER,
  started_at INTEGER,
  finished_at INTEGER,
  paused_at INTEGER,
  champion INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cup_entries (
  id INTEGER PRIMARY KEY,
  cup_id INTEGER NOT NULL REFERENCES cups(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  guest_name TEXT,
  guest_token TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'in',
  checked_in INTEGER,
  seed INTEGER,
  place INTEGER,
  joined_at INTEGER NOT NULL,
  UNIQUE (cup_id, user_id)
);
CREATE TABLE IF NOT EXISTS cup_matches (
  id INTEGER PRIMARY KEY,
  cup_id INTEGER NOT NULL REFERENCES cups(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  bracket TEXT NOT NULL,
  round INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  a INTEGER,
  b INTEGER,
  a_wins INTEGER NOT NULL DEFAULT 0,
  b_wins INTEGER NOT NULL DEFAULT 0,
  best_of INTEGER NOT NULL DEFAULT 1,
  winner INTEGER,
  loser INTEGER,
  draw INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  win_key TEXT, win_side TEXT, lose_key TEXT, lose_side TEXT,
  reset INTEGER NOT NULL DEFAULT 0,
  not_before INTEGER,
  deadline INTEGER,
  table_name TEXT,
  timer_ends INTEGER,
  timer_left INTEGER,
  reports TEXT NOT NULL DEFAULT '{}',
  showed TEXT NOT NULL DEFAULT '{}',
  games TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  ready_at INTEGER,
  done_at INTEGER,
  UNIQUE (cup_id, key)
);
CREATE TABLE IF NOT EXISTS cup_scores (
  cup_id INTEGER NOT NULL REFERENCES cups(id) ON DELETE CASCADE,
  entry_id INTEGER NOT NULL REFERENCES cup_entries(id) ON DELETE CASCADE,
  round INTEGER NOT NULL,
  score REAL NOT NULL,
  ref TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (cup_id, entry_id, round)
);
CREATE TABLE IF NOT EXISTS cup_seen (
  cup_id INTEGER NOT NULL REFERENCES cups(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  PRIMARY KEY (cup_id, ref)
);
CREATE TABLE IF NOT EXISTS cup_trophies (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cup_id INTEGER NOT NULL REFERENCES cups(id) ON DELETE CASCADE,
  tier INTEGER NOT NULL,
  place INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, cup_id)
);
CREATE TABLE IF NOT EXISTS cup_budget (
  family_id INTEGER PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
  monthly INTEGER NOT NULL
);
`;

const DEFAULT_BUDGET = 5000;
const DEFAULT_PRIZES = { first: 1000, second: 500, third: 250, everyone: 100, xp: 150, championXp: 250 };
const CONFIRM_MS = 3 * 60 * 1000;
const CODE_WORDS = ['MOON', 'STAR', 'DICE', 'CARD', 'KING', 'ROOK', 'TILE', 'PAWN', 'CUP', 'BELL', 'FOX', 'OWL', 'BEAR', 'FROG', 'COMET', 'SNOW'];
const MAX_SIZE = 32;
const TIER = { 1: 3, 2: 2, 3: 1 }; // place -> trophy tier (3 gold, 2 silver, 1 bronze)

const clean = (v, max = 60) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const showCode = (c) => (c ? c.replace(/^([A-Z]+)(\d+)$/, '$1 $2') : null);
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

function createTournaments({ db, games = new Map(), progress = null, feed = null, friends = () => null, now = () => Date.now(), log = console }) {
  db.exec(SCHEMA);
  let io = null;
  const user = (id) => (id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null);
  const cupRow = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(Number(id));
  const entries = (cupId) => db.prepare('SELECT * FROM cup_entries WHERE cup_id = ? ORDER BY COALESCE(seed, 999), joined_at, id').all(cupId);
  const entry = (id) => (id && id > 0 ? db.prepare('SELECT * FROM cup_entries WHERE id = ?').get(id) : null);
  const matches = (cupId) => db.prepare('SELECT * FROM cup_matches WHERE cup_id = ? ORDER BY CASE bracket WHEN \'W\' THEN 0 WHEN \'R\' THEN 0 WHEN \'L\' THEN 1 ELSE 2 END, round, slot').all(cupId);
  const matchByKey = (cupId, key) => db.prepare('SELECT * FROM cup_matches WHERE cup_id = ? AND key = ?').get(cupId, key);
  const matchById = (id) => db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(Number(id));
  const gameOf = (id) => games.get(id)?.manifest || null;

  // ---- Who may do what ----
  const canCreate = (u) => !!u && (u.site_admin || u.role === 'parent' || u.role === 'player');
  const familiesFor = (u) => [u.family_id, ...linkedFamilyIds(db, u.family_id)];
  function canSee(u, cup) {
    if (!u) return false;
    if (u.site_admin || u.family_id === cup.family_id) return true;
    if (db.prepare('SELECT 1 FROM cup_entries WHERE cup_id = ? AND user_id = ?').get(cup.id, u.id)) return true;
    return cup.access === 'relatives' && linkedFamilyIds(db, cup.family_id).includes(u.family_id);
  }
  const canManage = (u, cup) => !!u && (u.id === cup.created_by || u.site_admin || (u.role === 'parent' && u.family_id === cup.family_id));
  function mayJoin(u, cup) {
    if (!u) return false;
    if (u.family_id === cup.family_id) return true;
    return cup.access === 'relatives' && linkedFamilyIds(db, cup.family_id).includes(u.family_id);
  }

  // ---- Budget: Moon Points for prizes come from the family's monthly event budget ----
  function budget(familyId, at = now()) {
    const monthly = db.prepare('SELECT monthly FROM cup_budget WHERE family_id = ?').get(familyId)?.monthly ?? DEFAULT_BUDGET;
    const m = monthOf(at);
    const spent = db.prepare(`SELECT COALESCE(SUM(reserved), 0) AS n FROM cups WHERE family_id = ? AND status != 'cancelled' AND substr(datetime(created_at / 1000, 'unixepoch'), 1, 7) = ?`).get(familyId, m).n;
    return { monthly, spent, left: Math.max(0, monthly - spent), month: m };
  }
  function prizePool(p, size, format) {
    const thirds = format === 'single' ? 2 : 1;
    return p.first + p.second + p.third * (size >= 3 ? thirds : 0) + p.everyone * size;
  }

  // ---- Names and pictures ----
  function who(e) {
    if (!e) return null;
    if (e.user_id) {
      const u = user(e.user_id);
      return { entryId: e.id, userId: e.user_id, name: u?.name || 'Player', color: u?.color || '#64748B', guest: false, seed: e.seed, place: e.place, checkedIn: !!e.checked_in, status: e.status };
    }
    return { entryId: e.id, userId: null, name: e.guest_name || 'Guest', color: '#64748B', guest: true, seed: e.seed, place: e.place, checkedIn: !!e.checked_in, status: e.status };
  }

  // ---- Creating ----
  function newCode() {
    for (let i = 0; i < 200; i++) {
      const c = CODE_WORDS[crypto.randomInt(CODE_WORDS.length)] + String(crypto.randomInt(10, 100));
      if (!db.prepare(`SELECT 1 FROM cups WHERE code = ? AND status IN ('signup','running')`).get(c)) {
        db.prepare(`UPDATE cups SET code = NULL WHERE code = ?`).run(c);
        return c;
      }
    }
    return 'CUP' + crypto.randomInt(1000, 10000);
  }

  function create(u, body = {}) {
    if (!canCreate(u)) throw httpError(403, 'Only grown-ups and admins can start a tournament.');
    const mode = body.mode === 'table' ? 'table' : 'online';
    const format = B.FORMATS.includes(body.format) ? body.format : 'single';
    let gameId = null; let gameName = clean(body.gameName, 60);
    if (mode === 'online') {
      const g = gameOf(body.gameId);
      if (!g || !g.playable) throw httpError(422, 'Pick a launcher game.');
      if (g.category && /casino/i.test(g.category)) throw httpError(422, 'Casino tables can’t host a cup.');
      gameId = g.id; gameName = g.name;
      if (format === 'score' && !scoreStat(g)) throw httpError(422, `${g.name} doesn’t report a score, so a score race won’t work. Pick another format.`);
    } else if (!gameName) throw httpError(422, 'Say which game you are playing.');
    const name = clean(body.name, 60) || `${gameName} Cup`;
    const size = num(body.size, 2, MAX_SIZE, 8);
    const prizes = {};
    for (const [k, d] of Object.entries(DEFAULT_PRIZES)) prizes[k] = Math.round(num(body.prizes?.[k], 0, 10000, d));
    const pool = prizePool(prizes, size, format);
    const bud = budget(u.family_id);
    if (pool > bud.left) throw httpError(422, `Prizes would use ${pool.toLocaleString('en-US')} Moon Points but the family's event budget has ${bud.left.toLocaleString('en-US')} left this month. Lower the prizes or ask an admin to raise the budget.`);
    const tables = mode === 'table'
      ? (Array.isArray(body.tables) ? body.tables : String(body.tables || '').split(/[\n,]/)).map((t) => clean(t, 30)).filter(Boolean).slice(0, 16)
      : [];
    if (mode === 'table' && !tables.length) tables.push('Table 1', 'Table 2');
    const t = now();
    const startsAt = Number(body.startsAt) > t ? Number(body.startsAt) : null;
    const signupCloses = mode === 'online' ? (startsAt || null) : null;
    const r = db.prepare(`INSERT INTO cups (family_id, created_by, name, mode, game_id, game_name, format, size, access, seeding, best_of, final_best_of,
      match_hours, match_minutes, score_rounds, tables, place_name, code, prizes, reserved, status, signup_closes, starts_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'signup', ?, ?, ?)`).run(
      u.family_id, u.id, name, mode, gameId, gameName, format, size,
      body.access === 'family' ? 'family' : 'relatives',
      ['rank', 'random', 'manual'].includes(body.seeding) ? body.seeding : (mode === 'table' ? 'random' : 'rank'),
      mode === 'online' ? (Number(body.bestOf) === 3 ? 3 : 1) : 1,
      mode === 'online' ? (Number(body.finalBestOf) === 3 ? 3 : 1) : 1,
      num(body.matchHours, 0.5, 72, 4), Math.round(num(body.matchMinutes, 3, 180, 20)), Math.round(num(body.scoreRounds, 1, 10, 3)),
      JSON.stringify(tables), clean(body.placeName, 60) || null, mode === 'table' ? newCode() : null, JSON.stringify(prizes), pool,
      signupCloses, startsAt, t);
    const id = Number(r.lastInsertRowid);
    if (body.join !== false) join(u, cupRow(id), { checkIn: false });
    if (feed) feed.post({ userId: u.id, kind: 'cup-open', ref: `cup-open:${id}`, data: { cupId: id, name, game: gameName, mode, format, size } });
    changed(id);
    return id;
  }

  // ---- Sign-ups and check-in ----
  function join(u, cup, { checkIn = false } = {}) {
    if (!mayJoin(u, cup)) throw httpError(403, 'This cup is for another family.');
    if (cup.status !== 'signup' && !(cup.status === 'running' && cup.mode === 'table' && checkIn)) throw httpError(409, 'Sign-ups are closed.');
    const have = db.prepare('SELECT * FROM cup_entries WHERE cup_id = ? AND user_id = ?').get(cup.id, u.id);
    if (have) {
      if (have.status === 'out' && cup.status === 'signup') db.prepare(`UPDATE cup_entries SET status = 'in' WHERE id = ?`).run(have.id);
      if (checkIn && !have.checked_in) db.prepare('UPDATE cup_entries SET checked_in = ? WHERE id = ?').run(now(), have.id);
      changed(cup.id);
      return have.id;
    }
    const count = db.prepare(`SELECT COUNT(*) AS n FROM cup_entries WHERE cup_id = ? AND status = 'in'`).get(cup.id).n;
    // Once a table cup is running, late arrivals are alternates the organizer can swap in.
    const status = cup.status === 'running' ? 'alternate' : count >= cup.size ? 'alternate' : 'in';
    if (status === 'alternate' && cup.mode === 'online') throw httpError(409, 'The cup is full.');
    const r = db.prepare('INSERT INTO cup_entries (cup_id, user_id, status, checked_in, joined_at) VALUES (?, ?, ?, ?, ?)').run(cup.id, u.id, status, checkIn ? now() : null, now());
    changed(cup.id);
    return Number(r.lastInsertRowid);
  }
  function leave(u, cup) {
    if (cup.status !== 'signup') throw httpError(409, 'The cup has started.');
    db.prepare('DELETE FROM cup_entries WHERE cup_id = ? AND user_id = ?').run(cup.id, u.id);
    promoteAlternate(cup);
    changed(cup.id);
  }
  function promoteAlternate(cup) {
    if (cup.status !== 'signup') return;
    const count = db.prepare(`SELECT COUNT(*) AS n FROM cup_entries WHERE cup_id = ? AND status = 'in'`).get(cup.id).n;
    if (count >= cup.size) return;
    const alt = db.prepare(`SELECT id FROM cup_entries WHERE cup_id = ? AND status = 'alternate' ORDER BY joined_at LIMIT 1`).get(cup.id);
    if (alt) db.prepare(`UPDATE cup_entries SET status = 'in' WHERE id = ?`).run(alt.id);
  }
  function guestJoin(cup, name) {
    if (cup.mode !== 'table' || !['signup', 'running'].includes(cup.status)) throw httpError(409, 'Guest passes are only for tournaments at the table that haven’t finished.');
    const n = clean(name, 30);
    if (!n) throw httpError(422, 'Type your name.');
    const token = auth.randomToken(18);
    const r = db.prepare(`INSERT INTO cup_entries (cup_id, guest_name, guest_token, status, checked_in, joined_at) VALUES (?, ?, ?, 'pending', ?, ?)`).run(cup.id, n, token, now(), now());
    changed(cup.id);
    return { token, entryId: Number(r.lastInsertRowid) };
  }
  function approveGuest(cup, entryId, ok) {
    const e = entry(entryId);
    if (!e || e.cup_id !== cup.id || e.status !== 'pending') throw httpError(404, 'No guest waiting.');
    if (!ok) { db.prepare('DELETE FROM cup_entries WHERE id = ?').run(e.id); changed(cup.id); return; }
    const count = db.prepare(`SELECT COUNT(*) AS n FROM cup_entries WHERE cup_id = ? AND status = 'in'`).get(cup.id).n;
    db.prepare('UPDATE cup_entries SET status = ? WHERE id = ?').run(cup.status === 'signup' && count < cup.size ? 'in' : 'alternate', e.id);
    changed(cup.id);
  }
  const guestEntry = (token) => (token ? db.prepare('SELECT * FROM cup_entries WHERE guest_token = ?').get(String(token)) : null);

  // ---- Starting: seed the players and lay out the bracket ----
  function ratingOf(gameId, userId) {
    if (!gameId || !userId) return null;
    return db.prepare('SELECT score FROM ratings WHERE game_id = ? AND user_id = ?').get(gameId, userId)?.score ?? null;
  }
  function start(cup) {
    if (cup.status !== 'signup') throw httpError(409, 'Already started.');
    let list = entries(cup.id).filter((e) => e.status === 'in');
    if (cup.mode === 'table') {
      // Only the people who checked in play. Approved guests are checked in already.
      const here = list.filter((e) => e.checked_in);
      for (const e of list) if (!e.checked_in) db.prepare(`UPDATE cup_entries SET status = 'alternate' WHERE id = ?`).run(e.id);
      list = here;
    }
    if (list.length < 2) throw httpError(422, cup.mode === 'table' ? 'At least 2 players have to check in first.' : 'At least 2 players have to sign up first.');
    if (cup.seeding === 'random') list = shuffle(list);
    else if (cup.seeding === 'rank') {
      list = shuffle(list).map((e) => ({ e, r: ratingOf(cup.game_id, e.user_id) }))
        .sort((x, y) => (y.r ?? -Infinity) - (x.r ?? -Infinity)).map((x) => x.e);
    } // manual: the order the organizer set (seed, then join order)
    const t = now();
    tx(db, () => {
      list.forEach((e, i) => db.prepare('UPDATE cup_entries SET seed = ? WHERE id = ?').run(i + 1, e.id));
      const bySeed = new Map(list.map((e, i) => [i + 1, e.id]));
      const specs = B.build(cup.format, list.length);
      const lastW = Math.max(0, ...specs.filter((s) => s.bracket === 'W').map((s) => s.round));
      const ins = db.prepare(`INSERT INTO cup_matches (cup_id, key, bracket, round, slot, a, b, best_of, win_key, win_side, lose_key, lose_side, reset, not_before)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const side = (x) => (x == null ? null : x.empty ? -1 : bySeed.get(x.seed));
      for (const s of specs) {
        const final = (cup.format === 'single' && s.bracket === 'W' && s.round === lastW) || s.bracket === 'GF';
        const notBefore = cup.mode === 'online' && s.bracket === 'R' ? t + (s.round - 1) * cup.match_hours * 3600e3 : null;
        ins.run(cup.id, s.key, s.bracket, s.round, s.slot, side(s.a), side(s.b), final ? cup.final_best_of : cup.best_of,
          s.win?.key ?? null, s.win?.side ?? null, s.lose?.key ?? null, s.lose?.side ?? null, s.reset ? 1 : 0, notBefore);
      }
      db.prepare(`UPDATE cups SET status = 'running', started_at = ?, code = code WHERE id = ?`).run(t, cup.id);
      for (const m of matches(cup.id)) check(cupRow(cup.id), m);
    });
    assignTables(cupRow(cup.id));
    changed(cup.id);
  }
  function shuffle(a) {
    const x = a.slice();
    for (let i = x.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [x[i], x[j]] = [x[j], x[i]]; }
    return x;
  }

  // ---- The bracket moving ----
  /** A match whose two sides are known: a bye goes straight through, otherwise it is ready to play. */
  function check(cup, m) {
    m = matchById(m.id);
    if (m.status !== 'pending' || m.a == null || m.b == null) return;
    if (m.a === -1 || m.b === -1) {
      const w = m.a === -1 ? m.b : m.a;
      finish(cup, m, w, -1, w === -1 ? null : 'Bye');
      return;
    }
    const t = now();
    if (m.not_before && m.not_before > t) return; // a round robin round that hasn't opened yet
    const deadline = cup.mode === 'online' ? Math.max(t, m.not_before || 0) + cup.match_hours * 3600e3 : null;
    db.prepare(`UPDATE cup_matches SET status = 'ready', ready_at = ?, deadline = ? WHERE id = ?`).run(t, deadline, m.id);
    if (cup.mode === 'online') notifyReady(cup, matchById(m.id));
  }
  function place(cup, key, side, entryId) {
    const m = matchByKey(cup.id, key);
    if (!m) return;
    db.prepare(`UPDATE cup_matches SET ${side === 'a' ? 'a' : 'b'} = ? WHERE id = ?`).run(entryId, m.id);
    check(cup, m);
  }
  /** Close a match and send the winner (and in double elimination the loser) on. */
  function finish(cup, m, winner, loser, note = null, draw = false) {
    db.prepare(`UPDATE cup_matches SET status = 'done', winner = ?, loser = ?, draw = ?, note = COALESCE(?, note), timer_ends = NULL, timer_left = NULL, done_at = ? WHERE id = ?`)
      .run(winner, loser, draw ? 1 : 0, note, now(), m.id);
    if (m.reset && m.key === 'GF1' && !draw && winner === m.b && loser > 0) {
      // The losers-bracket champion beat the unbeaten player: one more match decides it.
      db.prepare(`INSERT OR IGNORE INTO cup_matches (cup_id, key, bracket, round, slot, a, b, best_of) VALUES (?, 'GF2', 'GF', 2, 0, ?, ?, ?)`).run(cup.id, m.a, m.b, m.best_of);
      check(cup, matchByKey(cup.id, 'GF2'));
    } else if (!draw) {
      if (m.win_key) place(cup, m.win_key, m.win_side, winner);
      if (m.lose_key) place(cup, m.lose_key, m.lose_side, loser == null ? -1 : loser);
    }
    if (cup.mode === 'table') assignTables(cupRow(cup.id));
    maybeDone(cupRow(cup.id));
  }
  function maybeDone(cup) {
    if (cup.status !== 'running' || cup.format === 'score') return;
    const open = db.prepare(`SELECT COUNT(*) AS n FROM cup_matches WHERE cup_id = ? AND status != 'done'`).get(cup.id).n;
    if (!open) finalize(cup);
  }

  /** One game's result inside a match (online best of 3 counts games). winner: entry id, or 0 for a draw. */
  function resolveGame(cup, m, winner, note) {
    if (m.status === 'done') return;
    const other = (x) => (x === m.a ? m.b : m.a);
    if (!winner) {
      if (cup.format === 'robin') return finish(cup, m, null, null, note || 'Draw', true);
      db.prepare(`UPDATE cup_matches SET note = ?, reports = '{}', status = 'ready' WHERE id = ?`).run('Draw: play it again', m.id);
      return;
    }
    if (m.best_of > 1) {
      const aw = m.a_wins + (winner === m.a ? 1 : 0);
      const bw = m.b_wins + (winner === m.b ? 1 : 0);
      const need = Math.ceil(m.best_of / 2);
      db.prepare('UPDATE cup_matches SET a_wins = ?, b_wins = ?, note = ? WHERE id = ?').run(aw, bw, `Games ${aw} to ${bw}`, m.id);
      if (aw < need && bw < need) return;
    } else {
      db.prepare('UPDATE cup_matches SET a_wins = ?, b_wins = ? WHERE id = ?').run(winner === m.a ? 1 : 0, winner === m.b ? 1 : 0, m.id);
    }
    finish(cup, matchById(m.id), winner, other(winner), note);
  }

  // ---- In person: tables and timers ----
  function assignTables(cup) {
    if (!cup || cup.mode !== 'table' || cup.status !== 'running') return;
    const tables = J(cup.tables, []);
    const live = matches(cup.id).filter((m) => (m.status === 'ready' || m.status === 'dispute') && m.table_name);
    const used = new Set(live.map((m) => m.table_name));
    const busy = new Set(live.flatMap((m) => [m.a, m.b]));
    const waiting = matches(cup.id).filter((m) => m.status === 'ready' && !m.table_name);
    for (const m of waiting) {
      const free = tables.find((t) => !used.has(t));
      if (!free) break;
      if (busy.has(m.a) || busy.has(m.b)) continue;
      used.add(free); busy.add(m.a); busy.add(m.b);
      const ms = cup.match_minutes * 60e3;
      if (cup.paused_at) db.prepare('UPDATE cup_matches SET table_name = ?, timer_left = ? WHERE id = ?').run(free, ms, m.id);
      else db.prepare('UPDATE cup_matches SET table_name = ?, timer_ends = ? WHERE id = ?').run(free, now() + ms, m.id);
      notifyReady(cup, matchById(m.id));
    }
  }
  function pause(cup, on) {
    const t = now();
    if (on && !cup.paused_at) {
      for (const m of matches(cup.id)) if (m.timer_ends) db.prepare('UPDATE cup_matches SET timer_left = ?, timer_ends = NULL WHERE id = ?').run(Math.max(0, m.timer_ends - t), m.id);
      db.prepare('UPDATE cups SET paused_at = ? WHERE id = ?').run(t, cup.id);
    } else if (!on && cup.paused_at) {
      for (const m of matches(cup.id)) if (m.timer_left != null && m.status !== 'done') db.prepare('UPDATE cup_matches SET timer_ends = ?, timer_left = NULL WHERE id = ?').run(t + m.timer_left, m.id);
      db.prepare('UPDATE cups SET paused_at = NULL WHERE id = ?').run(cup.id);
    }
    changed(cup.id);
  }
  function addTime(cup, m, minutes) {
    const ms = Math.round(num(minutes, -60, 120, 5) * 60e3);
    if (cup.mode === 'table') {
      if (m.timer_left != null) db.prepare('UPDATE cup_matches SET timer_left = MAX(0, timer_left + ?) WHERE id = ?').run(ms, m.id);
      else db.prepare('UPDATE cup_matches SET timer_ends = MAX(?, COALESCE(timer_ends, ?) + ?) WHERE id = ?').run(now(), now(), ms, m.id);
    } else {
      db.prepare('UPDATE cup_matches SET deadline = MAX(?, COALESCE(deadline, ?) + ?) WHERE id = ?').run(now(), now(), ms, m.id);
    }
    changed(cup.id);
  }

  /**
   * Someone says who won. In person both players answer: the same answer closes the match, different
   * answers go to the organizer. The organizer's answer always closes it. winner: entry id, or 0 = draw.
   */
  function report(cup, m, byEntry, winner, { manager = false } = {}) {
    if (cup.status !== 'running') throw httpError(409, 'The cup isn’t running.');
    if (!['ready', 'dispute'].includes(m.status)) throw httpError(409, 'That match isn’t being played.');
    winner = Number(winner) || 0;
    if (winner && winner !== m.a && winner !== m.b) throw httpError(422, 'Pick one of the two players.');
    if (!winner && cup.format !== 'robin') throw httpError(422, 'Someone has to win this one. Play a tiebreak if it’s even.');
    if (manager) { resolveGame(cup, m, winner, 'Settled by the organizer'); return changed(cup.id); }
    if (cup.mode === 'online') throw httpError(409, 'The game reports online results by itself.');
    if (byEntry !== m.a && byEntry !== m.b) throw httpError(403, 'Only the two players can report this match.');
    const reports = J(m.reports, {});
    reports[byEntry] = { winner, at: now() };
    const other = byEntry === m.a ? m.b : m.a;
    if (reports[other]) {
      if (reports[other].winner === winner) { db.prepare('UPDATE cup_matches SET reports = ? WHERE id = ?').run(JSON.stringify(reports), m.id); resolveGame(cup, matchById(m.id), winner, 'Both confirmed'); }
      else db.prepare(`UPDATE cup_matches SET reports = ?, status = 'dispute' WHERE id = ?`).run(JSON.stringify(reports), m.id);
    } else {
      db.prepare('UPDATE cup_matches SET reports = ? WHERE id = ?').run(JSON.stringify(reports), m.id);
      const opp = entry(other);
      // A guest with no phone, or someone who never checked in on one: the organizer is told to answer for them.
      void opp;
    }
    changed(cup.id);
  }

  /** Swap a player who left for someone else (an alternate or a late arrival), in matches not played yet. */
  function swap(cup, outId, inId) {
    const out = entry(outId); const inn = entry(inId);
    if (!out || !inn || out.cup_id !== cup.id || inn.cup_id !== cup.id) throw httpError(404, 'Pick two players from this cup.');
    if (!['alternate', 'pending'].includes(inn.status) && inn.status !== 'in') throw httpError(409, 'That player can’t come in.');
    if (cup.status === 'running') {
      const played = db.prepare(`SELECT COUNT(*) AS n FROM cup_matches WHERE cup_id = ? AND status = 'done' AND winner IS NOT NULL AND winner > 0 AND (a = ? OR b = ?) AND (a > 0 AND b > 0)`).get(cup.id, out.id, out.id).n;
      if (played) throw httpError(409, `${who(out).name} has already played a match, so they can’t be swapped now.`);
      db.prepare(`UPDATE cup_matches SET a = ? WHERE cup_id = ? AND a = ? AND status != 'done'`).run(inn.id, cup.id, out.id);
      db.prepare(`UPDATE cup_matches SET b = ? WHERE cup_id = ? AND b = ? AND status != 'done'`).run(inn.id, cup.id, out.id);
    }
    db.prepare(`UPDATE cup_entries SET status = 'in', seed = ?, checked_in = COALESCE(checked_in, ?) WHERE id = ?`).run(out.seed, now(), inn.id);
    db.prepare(`UPDATE cup_entries SET status = 'out', seed = NULL WHERE id = ?`).run(out.id);
    changed(cup.id);
  }

  // ---- Online: results come from the game ----
  /** progress.onMatch: every finished game. Moves any cup match those two players had in that game. */
  function onMatch(match) {
    const { gameId, ref, players = [], endedAt } = match;
    const ids = new Set(players.filter((p) => p.userId).map((p) => Number(p.userId)));
    if (ids.size < 1) return;
    const cups = db.prepare(`SELECT * FROM cups WHERE status = 'running' AND mode = 'online' AND game_id = ?`).all(gameId);
    for (const cup of cups) {
      if (db.prepare('SELECT 1 FROM cup_seen WHERE cup_id = ? AND ref = ?').get(cup.id, String(ref))) continue;
      const byUser = new Map(entries(cup.id).filter((e) => e.user_id).map((e) => [e.user_id, e]));
      let used = false;
      tx(db, () => {
        if (cup.format === 'score') { used = scoreFromGame(cup, match, byUser); return; }
        for (const m of matches(cup.id).filter((x) => x.status === 'ready' || x.status === 'dispute')) {
          const ea = entry(m.a); const eb = entry(m.b);
          if (!ea?.user_id || !eb?.user_id || !ids.has(ea.user_id) || !ids.has(eb.user_id)) continue;
          if ((Number(endedAt) || now()) < (m.ready_at || 0) - 60e3) continue;
          const pa = players.find((p) => Number(p.userId) === ea.user_id);
          const pb = players.find((p) => Number(p.userId) === eb.user_id);
          const placeOf = (p) => (p.leftEarly ? 999 : Number(p.place) || 1);
          const games = J(m.games, []);
          games.push({ ref: String(ref), at: now(), a: placeOf(pa), b: placeOf(pb) });
          db.prepare('UPDATE cup_matches SET games = ? WHERE id = ?').run(JSON.stringify(games), m.id);
          const w = placeOf(pa) < placeOf(pb) ? m.a : placeOf(pb) < placeOf(pa) ? m.b : 0;
          resolveGame(cup, matchById(m.id), w, w ? null : 'Draw');
          used = true;
        }
        if (used) db.prepare('INSERT OR IGNORE INTO cup_seen (cup_id, ref) VALUES (?, ?)').run(cup.id, String(ref));
      });
      if (used) changed(cup.id);
    }
  }
  function scoreRoundNow(cup, t = now()) {
    if (!cup.started_at) return 0;
    const r = Math.floor((t - cup.started_at) / (cup.match_hours * 3600e3)) + 1;
    return r > cup.score_rounds ? 0 : r;
  }
  function scoreFromGame(cup, match, byUser) {
    const g = gameOf(cup.game_id);
    const stat = scoreStat(g);
    if (!stat) return false;
    const r = scoreRoundNow(cup, Number(match.endedAt) || now());
    if (!r) return false;
    const stats = statsFor(match.ref);
    let used = false;
    for (const p of match.players) {
      const e = byUser.get(Number(p.userId));
      if (!e || e.status !== 'in' || p.leftEarly) continue;
      const v = Number(stats?.get(Number(p.userId))?.[stat.key]);
      if (!Number.isFinite(v)) continue;
      // The first finished game in each round counts.
      const ins = db.prepare('INSERT OR IGNORE INTO cup_scores (cup_id, entry_id, round, score, ref, at) VALUES (?, ?, ?, ?, ?, ?)').run(cup.id, e.id, r, v, String(match.ref), now());
      if (ins.changes) used = true;
    }
    if (used) db.prepare('INSERT OR IGNORE INTO cup_seen (cup_id, ref) VALUES (?, ?)').run(cup.id, String(match.ref));
    return used;
  }
  function statsFor(ref) {
    const s = String(ref || '');
    const matchId = s.startsWith('local:') ? Number(s.slice(6)) : db.prepare('SELECT local_match_id AS id FROM external_results WHERE match_key = ?').get(s)?.id;
    if (!matchId) return null;
    return new Map(db.prepare('SELECT user_id, stats FROM match_players WHERE match_id = ?').all(matchId).map((r) => [r.user_id, J(r.stats, {})]));
  }
  function setScore(cup, e, round, score) {
    if (cup.format !== 'score' || cup.status !== 'running') throw httpError(409, 'Scores are only for a running score race.');
    const r = Math.round(num(round, 1, cup.score_rounds, 1));
    const v = num(score, -100000, 1000000, NaN);
    if (!Number.isFinite(v)) throw httpError(422, 'Type a number.');
    db.prepare(`INSERT INTO cup_scores (cup_id, entry_id, round, score, ref, at) VALUES (?, ?, ?, ?, 'typed', ?)
      ON CONFLICT (cup_id, entry_id, round) DO UPDATE SET score = excluded.score, ref = 'typed', at = excluded.at`).run(cup.id, e.id, r, v, now());
    changed(cup.id);
  }
  /** "Play now": marks that you showed up, tells your opponent, and says where to go. */
  function play(u, cup, m) {
    const mine = entries(cup.id).find((e) => e.user_id === u.id);
    if (!mine || (m.a !== mine.id && m.b !== mine.id)) throw httpError(403, 'That isn’t your match.');
    if (m.status !== 'ready') throw httpError(409, 'That match isn’t ready.');
    const showed = J(m.showed, {});
    showed[mine.id] = showed[mine.id] || now();
    db.prepare('UPDATE cup_matches SET showed = ? WHERE id = ?').run(JSON.stringify(showed), m.id);
    const opp = entry(m.a === mine.id ? m.b : m.a);
    const g = gameOf(cup.game_id);
    let url = g?.kind === 'plugin' ? `/game/${cup.game_id}` : `/game/${cup.game_id}/play`;
    const pres = opp?.user_id ? friends()?.rawPresence(opp.user_id) : null;
    if (pres && pres.gameId === cup.game_id) {
      if (pres.roomCode) url = `/room/${pres.roomCode}`;
      else if (pres.tableId) url = `/game/${cup.game_id}/play?join=${encodeURIComponent(pres.tableId)}`;
    }
    if (opp?.user_id && io) io.to(`user:${opp.user_id}`).emit('cup:nudge', { cupId: cup.id, cup: cup.name, game: cup.game_name, from: u.name, matchId: m.id });
    changed(cup.id);
    return { url };
  }

  // ---- The ticker: windows closing, unanswered reports, round robin rounds opening ----
  function tick() {
    const t = now();
    for (const cup of db.prepare(`SELECT * FROM cups WHERE status IN ('signup','running')`).all()) {
      try {
        if (cup.status === 'signup') {
          if (cup.mode === 'online' && cup.starts_at && cup.starts_at <= t) {
            const n = db.prepare(`SELECT COUNT(*) AS n FROM cup_entries WHERE cup_id = ? AND status = 'in'`).get(cup.id).n;
            if (n >= 2) start(cup); else cancel(cup, 'Not enough players signed up');
          }
          continue;
        }
        let moved = false;
        tx(db, () => {
          for (const m of matches(cup.id)) {
            const c = cupRow(cup.id);
            if (m.status === 'pending' && m.not_before && m.not_before <= t && m.a != null && m.b != null) { check(c, m); moved = true; continue; }
            if (cup.mode === 'online' && m.status === 'ready' && m.deadline && m.deadline <= t) {
              // The window closed. Whoever showed up goes through; nobody: the higher seed.
              const showed = J(m.showed, {});
              const a = !!showed[m.a]; const b = !!showed[m.b];
              const ea = entry(m.a); const eb = entry(m.b);
              let w;
              if (a && !b) w = m.a; else if (b && !a) w = m.b;
              else if (m.a_wins !== m.b_wins) w = m.a_wins > m.b_wins ? m.a : m.b;
              else w = (ea?.seed ?? 99) <= (eb?.seed ?? 99) ? m.a : m.b;
              if (cup.format === 'robin' && !a && !b) finish(c, m, null, null, 'Not played', true);
              else finish(c, m, w, w === m.a ? m.b : m.a, a !== b ? 'No-show' : 'Window closed');
              moved = true;
            }
            if (cup.mode === 'table' && m.status === 'ready') {
              const rep = J(m.reports, {});
              const keys = Object.keys(rep);
              if (keys.length === 1 && rep[keys[0]].at + CONFIRM_MS <= t) { resolveGame(c, m, rep[keys[0]].winner, 'No answer in 3 minutes, so it stands'); moved = true; }
            }
          }
          const c = cupRow(cup.id);
          if (c.format === 'score' && c.mode === 'online' && c.started_at && t >= c.started_at + c.score_rounds * c.match_hours * 3600e3) { finalize(c); moved = true; }
        });
        if (moved) changed(cup.id);
      } catch (e) { log.error('[cups] tick failed for cup', cup.id, e); }
    }
  }

  // ---- The end: places, trophies, prizes, the feed ----
  function standings(cup) {
    const es = entries(cup.id).filter((e) => e.status === 'in');
    if (cup.format === 'score') {
      const rows = db.prepare('SELECT entry_id, round, score FROM cup_scores WHERE cup_id = ?').all(cup.id);
      return es.map((e) => {
        const mine = rows.filter((r) => r.entry_id === e.id);
        return { entryId: e.id, seed: e.seed, total: mine.reduce((a, r) => a + r.score, 0), rounds: Object.fromEntries(mine.map((r) => [r.round, r.score])), played: mine.length };
      }).sort((x, y) => y.total - x.total || y.played - x.played || (x.seed ?? 99) - (y.seed ?? 99));
    }
    const ms = matches(cup.id).filter((m) => m.status === 'done' && m.a > 0 && m.b > 0);
    return es.map((e) => {
      let w = 0; let l = 0; let d = 0;
      for (const m of ms) {
        if (m.a !== e.id && m.b !== e.id) continue;
        if (m.draw) d++; else if (m.winner === e.id) w++; else l++;
      }
      return { entryId: e.id, seed: e.seed, wins: w, losses: l, draws: d, points: w + d / 2 };
    }).sort((x, y) => y.points - x.points || y.wins - x.wins || headToHead(ms, x.entryId, y.entryId) || (x.seed ?? 99) - (y.seed ?? 99));
  }
  function headToHead(ms, x, y) {
    const m = ms.find((k) => !k.draw && ((k.a === x && k.b === y) || (k.a === y && k.b === x)));
    if (!m) return 0;
    return m.winner === x ? -1 : 1;
  }
  function placings(cup) {
    const out = new Map(); // entryId -> place
    if (cup.format === 'robin' || cup.format === 'score') {
      standings(cup).slice(0, 3).forEach((s, i) => out.set(s.entryId, i + 1));
      return out;
    }
    const ms = matches(cup.id);
    const real = (x) => x != null && x > 0;
    if (cup.format === 'single') {
      const last = Math.max(...ms.filter((m) => m.bracket === 'W').map((m) => m.round));
      const final = ms.find((m) => m.bracket === 'W' && m.round === last);
      if (real(final?.winner)) out.set(final.winner, 1);
      if (real(final?.loser)) out.set(final.loser, 2);
      for (const m of ms.filter((x) => x.bracket === 'W' && x.round === last - 1)) if (real(m.loser)) out.set(m.loser, 3);
    } else {
      const gf = ms.find((m) => m.key === 'GF2') || ms.find((m) => m.key === 'GF1');
      if (real(gf?.winner)) out.set(gf.winner, 1);
      if (real(gf?.loser)) out.set(gf.loser, 2);
      const lastL = Math.max(0, ...ms.filter((m) => m.bracket === 'L').map((m) => m.round));
      const lf = ms.find((m) => m.bracket === 'L' && m.round === lastL);
      if (real(lf?.loser)) out.set(lf.loser, 3);
    }
    return out;
  }
  function finalize(cup) {
    if (cup.status !== 'running') return;
    const places = placings(cup);
    const prizes = { ...DEFAULT_PRIZES, ...J(cup.prizes, {}) };
    const t = now();
    let paid = 0;
    const toPay = [];
    for (const e of entries(cup.id).filter((x) => x.status === 'in')) {
      const p = places.get(e.id) || null;
      db.prepare('UPDATE cup_entries SET place = ? WHERE id = ?').run(p, e.id);
      if (!e.user_id) continue;
      const pts = prizes.everyone + (p === 1 ? prizes.first : p === 2 ? prizes.second : p === 3 ? prizes.third : 0);
      const xp = prizes.xp + (p === 1 ? prizes.championXp : 0);
      if (p) db.prepare('INSERT OR IGNORE INTO cup_trophies (user_id, cup_id, tier, place, at) VALUES (?, ?, ?, ?, ?)').run(e.user_id, cup.id, TIER[p], p, t);
      paid += pts;
      toPay.push({ userId: e.user_id, pts, xp, place: p });
    }
    const champ = [...places].find(([, p]) => p === 1)?.[0] ?? null;
    db.prepare(`UPDATE cups SET status = 'done', finished_at = ?, champion = ?, reserved = ? WHERE id = ?`).run(t, champ, paid, cup.id);
    // Prizes, XP and the feed post happen after the bracket's own transaction.
    setImmediate(() => {
      for (const x of toPay) {
        try {
          progress?.award(x.userId, { xp: x.xp, points: x.pts, item: x.place === 1 ? 'title:cup-champion' : null, note: cup.name, ref: `cup:${cup.id}` });
        } catch (e) { log.error('[cups] prize failed', e); }
      }
      const ce = entry(champ);
      if (feed && ce) {
        const ppl = [...places].sort((a, b) => a[1] - b[1]).map(([id, p]) => ({ ...who(entry(id)), place: p }));
        try {
          feed.post({ userId: ce.user_id || null, familyId: cup.family_id, kind: cup.mode === 'table' ? 'table-cup' : 'cup', ref: `cup:${cup.id}:win`,
            data: { cupId: cup.id, name: cup.name, game: cup.game_name, winner: who(ce).name, players: entries(cup.id).filter((e) => e.status === 'in').length, place: cup.place_name, podium: ppl.slice(0, 3).map((p) => ({ name: p.name, userId: p.userId, place: p.place })), prize: prizes.first } });
        } catch (e) { log.error('[cups] feed post failed', e); }
      }
      if (io) for (const x of toPay) io.to(`user:${x.userId}`).emit('cup:done', { cupId: cup.id, name: cup.name, place: x.place });
    });
  }
  function cancel(cup, why = 'Cancelled') {
    db.prepare(`UPDATE cups SET status = 'cancelled', finished_at = ?, reserved = 0, place_name = COALESCE(place_name, ?) WHERE id = ?`).run(now(), null, cup.id);
    void why;
    changed(cup.id);
  }

  // ---- Notifications ----
  function notifyReady(cup, m) {
    if (!io) return;
    for (const id of [m.a, m.b]) {
      const e = entry(id);
      if (e?.user_id) io.to(`user:${e.user_id}`).emit('cup:ready', { cupId: cup.id, cup: cup.name, game: cup.game_name, mode: cup.mode, table: m.table_name || null, matchId: m.id });
    }
  }
  function changed(cupId) {
    if (io) io.to(`cup:${cupId}`).emit('cup:changed', { cupId: Number(cupId) });
  }

  // ---- What the pages read ----
  function view(cup, { u = null, guest = null } = {}) {
    const es = entries(cup.id);
    const byId = new Map(es.map((e) => [e.id, e]));
    const me = u ? es.find((e) => e.user_id === u.id) : guest;
    const ms = matches(cup.id);
    const totalW = Math.max(0, ...ms.filter((m) => m.bracket === 'W').map((m) => m.round));
    const side = (x) => (x == null ? null : x === -1 ? { bye: true } : who(byId.get(x)));
    const t = now();
    const mv = (m) => ({
      id: m.id, key: m.key, bracket: m.bracket, round: m.round, slot: m.slot, roundName: B.roundName(cup.format, m.bracket, m.round, totalW),
      a: side(m.a), b: side(m.b), aWins: m.a_wins, bWins: m.b_wins, bestOf: m.best_of, winner: m.winner, draw: !!m.draw,
      status: m.status, table: m.table_name, timerEnds: m.timer_ends, timerLeft: m.timer_left, deadline: m.deadline, notBefore: m.not_before,
      reports: Object.fromEntries(Object.entries(J(m.reports, {})).map(([k, v]) => [k, v.winner])), showed: Object.keys(J(m.showed, {})).map(Number),
      note: m.note, readyAt: m.ready_at, doneAt: m.done_at,
      mine: !!me && (m.a === me.id || m.b === me.id),
    });
    const mineOpen = me ? ms.filter((m) => (m.a === me.id || m.b === me.id) && ['ready', 'dispute', 'pending'].includes(m.status) && m.a !== -1 && m.b !== -1) : [];
    const next = mineOpen.find((m) => m.status !== 'pending') || mineOpen[0] || null;
    let opponent = null;
    if (next && cup.mode === 'online') {
      const oe = byId.get(next.a === me.id ? next.b : next.a);
      if (oe?.user_id) {
        const p = friends()?.rawPresence(oe.user_id);
        opponent = { userId: oe.user_id, status: p?.status || 'offline', here: p?.gameId === cup.game_id, tableId: p?.gameId === cup.game_id ? p.tableId || null : null, roomCode: p?.gameId === cup.game_id ? p.roomCode || null : null };
      }
    }
    const creator = user(cup.created_by);
    const g = cup.game_id ? gameOf(cup.game_id) : null;
    return {
      id: cup.id, name: cup.name, mode: cup.mode, gameId: cup.game_id, gameName: cup.game_name, gameIcon: g?.icon || null, gameColors: g?.cover?.colors || null,
      format: cup.format, size: cup.size, access: cup.access, seeding: cup.seeding, bestOf: cup.best_of, finalBestOf: cup.final_best_of,
      matchHours: cup.match_hours, matchMinutes: cup.match_minutes, scoreRounds: cup.score_rounds, tables: J(cup.tables, []), placeName: cup.place_name,
      code: canManage(u, cup) || me || (u && u.family_id === cup.family_id) ? showCode(cup.code) : null,
      prizes: { ...DEFAULT_PRIZES, ...J(cup.prizes, {}) }, status: cup.status, paused: !!cup.paused_at,
      signupCloses: cup.signup_closes, startsAt: cup.starts_at, startedAt: cup.started_at, finishedAt: cup.finished_at, createdAt: cup.created_at,
      organizer: creator ? { id: creator.id, name: creator.name } : null, familyId: cup.family_id,
      champion: cup.champion ? who(byId.get(cup.champion)) : null,
      entries: es.filter((e) => e.status !== 'out' && (e.status !== 'pending' || canManage(u, cup) || (guest && guest.id === e.id))).map(who),
      matches: ms.map(mv),
      standings: cup.format === 'robin' || cup.format === 'score' ? standings(cup).map((s) => ({ ...s, player: who(byId.get(s.entryId)) })) : null,
      scoreRound: cup.format === 'score' && cup.mode === 'online' ? scoreRoundNow(cup) : null,
      scoreStat: cup.format === 'score' && g ? scoreStat(g)?.label || null : null,
      me: me ? { entryId: me.id, status: me.status, checkedIn: !!me.checked_in, guest: !!guest, place: me.place } : null,
      myMatch: next ? mv(next) : null, opponent,
      canManage: canManage(u, cup), canJoin: !!u && !me && cup.status === 'signup' && mayJoin(u, cup),
      serverNow: t,
    };
  }
  function summaryOf(cup, u) {
    const es = entries(cup.id);
    const me = u ? es.find((e) => e.user_id === u.id) : null;
    const g = cup.game_id ? gameOf(cup.game_id) : null;
    const ms = cup.status === 'running' ? matches(cup.id) : [];
    const live = ms.filter((m) => m.status === 'ready' && (cup.mode === 'table' ? m.table_name : J(m.showed, {}) && Object.keys(J(m.showed, {})).length)).length;
    const open = ms.filter((m) => m.status !== 'done');
    const round = open.length ? B.roundName(cup.format, open[0].bracket, open[0].round, Math.max(0, ...ms.filter((m) => m.bracket === 'W').map((m) => m.round))) : null;
    return {
      id: cup.id, name: cup.name, mode: cup.mode, gameId: cup.game_id, gameName: cup.game_name, gameIcon: g?.icon || null, gameColors: g?.cover?.colors || null,
      format: cup.format, size: cup.size, status: cup.status, access: cup.access, seeding: cup.seeding, placeName: cup.place_name,
      players: es.filter((e) => e.status === 'in').map(who).slice(0, 12), count: es.filter((e) => e.status === 'in').length,
      checkedIn: es.filter((e) => e.status === 'in' && e.checked_in).length,
      startsAt: cup.starts_at, signupCloses: cup.signup_closes, startedAt: cup.started_at, finishedAt: cup.finished_at, matchHours: cup.match_hours,
      prizes: { ...DEFAULT_PRIZES, ...J(cup.prizes, {}) }, champion: cup.champion ? who(entry(cup.champion)) : null,
      joined: !!me && me.status !== 'out', round, live,
      relative: !!u && cup.family_id !== u.family_id,
    };
  }
  function listFor(u) {
    const fams = familiesFor(u);
    const rows = db.prepare(`SELECT * FROM cups WHERE (family_id IN (${fams.map(() => '?').join(',')}) OR id IN (SELECT cup_id FROM cup_entries WHERE user_id = ?))
      AND (status IN ('signup','running') OR finished_at > ?) ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'signup' THEN 1 ELSE 2 END, COALESCE(starts_at, created_at) DESC LIMIT 60`)
      .all(...fams, u.id, now() - 90 * 864e5).filter((c) => canSee(u, c));
    const trophies = trophiesOf(u.id);
    const champions = db.prepare(`SELECT c.id, c.name, c.game_name, c.mode, c.finished_at, e.user_id, e.guest_name FROM cups c JOIN cup_entries e ON e.id = c.champion
      WHERE c.family_id IN (${fams.map(() => '?').join(',')}) AND c.status = 'done' ORDER BY c.finished_at DESC LIMIT 6`).all(...fams)
      .map((c) => { const w = user(c.user_id); return { cupId: c.id, name: c.name, game: c.game_name, mode: c.mode, at: c.finished_at, winner: w ? { id: w.id, name: w.name, color: w.color } : { name: c.guest_name, color: '#64748B' } }; });
    return { cups: rows.map((c) => summaryOf(c, u)), canCreate: canCreate(u), budget: budget(u.family_id), trophies, champions, admin: !!u.site_admin };
  }
  function trophiesOf(userId) {
    return db.prepare(`SELECT t.cup_id, t.tier, t.place, t.at, c.name, c.game_name, c.mode FROM cup_trophies t JOIN cups c ON c.id = t.cup_id WHERE t.user_id = ? ORDER BY t.at DESC`)
      .all(userId).map((t) => ({ cupId: t.cup_id, tier: t.tier, place: t.place, at: t.at, name: t.name, game: t.game_name, mode: t.mode }));
  }

  // ---- Routes ----
  const router = express.Router();
  const wrap = (fn) => (req, res) => {
    try { const out = fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong.' }); if (!e.status) log.error('[cups]', e); }
  };
  function loadCup(req, { manage = false } = {}) {
    const cup = cupRow(req.params.id);
    if (!cup) throw httpError(404, 'No such tournament.');
    const guest = !req.user ? guestEntry(cookie(req, `cupg${cup.id}`)) : null;
    if (guest && guest.cup_id !== cup.id) throw httpError(404, 'No such tournament.');
    if (!guest && !canSee(req.user, cup)) throw httpError(req.user ? 404 : 401, req.user ? 'No such tournament.' : 'Please sign in.');
    if (manage && !canManage(req.user, cup)) throw httpError(403, 'Only the organizer or a parent can do that.');
    return { cup, guest };
  }
  const loadMatch = (cup, id) => { const m = matchById(id); if (!m || m.cup_id !== cup.id) throw httpError(404, 'No such match.'); return m; };

  router.get('/cups', auth.requireUser, wrap((req) => listFor(req.user)));
  router.post('/cups', auth.requireUser, wrap((req) => ({ id: create(req.user, req.body || {}) })));
  router.get('/cups/games', auth.requireUser, wrap(() => ({
    games: [...games.values()].map((g) => g.manifest).filter((g) => g.playable && !/casino/i.test(g.category || ''))
      .map((g) => ({ id: g.id, name: g.name, icon: g.icon || null, players: g.players, score: !!scoreStat(g) })),
  })));
  router.post('/cups/budget', auth.requireUser, wrap((req) => {
    if (!req.user.site_admin) throw httpError(403, 'Only an admin can change the prize budget.');
    const monthly = Math.round(num(req.body?.monthly, 0, 1000000, DEFAULT_BUDGET));
    db.prepare('INSERT INTO cup_budget (family_id, monthly) VALUES (?, ?) ON CONFLICT (family_id) DO UPDATE SET monthly = excluded.monthly').run(req.user.family_id, monthly);
    return { ok: true, budget: budget(req.user.family_id) };
  }));
  router.get('/cups/trophies/:userId', auth.requireUser, wrap((req) => ({ trophies: trophiesOf(Number(req.params.userId)) })));
  // Join code (the QR on the TV). Public: guests use it too.
  router.get('/cups/code/:code', wrap((req) => {
    const cup = db.prepare(`SELECT * FROM cups WHERE code = ? AND status IN ('signup','running')`).get(normCode(req.params.code));
    if (!cup) throw httpError(404, 'No tournament with that code is running.');
    const guest = guestEntry(cookie(req, `cupg${cup.id}`));
    return { id: cup.id, name: cup.name, game: cup.game_name, placeName: cup.place_name, status: cup.status, mode: cup.mode,
      signedIn: !!req.user, mayJoin: !!req.user && mayJoin(req.user, cup), guest: guest ? { entryId: guest.id, status: guest.status } : null };
  }));
  router.post('/cups/code/:code/checkin', auth.requireUser, wrap((req) => {
    const cup = db.prepare(`SELECT * FROM cups WHERE code = ? AND status IN ('signup','running')`).get(normCode(req.params.code));
    if (!cup) throw httpError(404, 'No tournament with that code is running.');
    join(req.user, cup, { checkIn: true });
    return { id: cup.id };
  }));
  router.post('/cups/code/:code/guest', wrap((req, res) => {
    const cup = db.prepare(`SELECT * FROM cups WHERE code = ? AND status IN ('signup','running')`).get(normCode(req.params.code));
    if (!cup) throw httpError(404, 'No tournament with that code is running.');
    const g = guestJoin(cup, req.body?.name);
    res.setHeader('Set-Cookie', `cupg${cup.id}=${g.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${18 * 3600}`);
    return { id: cup.id, entryId: g.entryId };
  }));

  // The QR code on the TV and the event desk: it opens /e/<code> on a phone.
  router.get('/cups/:id/qr.svg', (req, res) => {
    try {
      const { cup } = loadCup(req);
      if (!cup.code) return res.status(404).end();
      const qr = qrcode(0, 'M');
      qr.addData(`${req.protocol}://${req.get('host')}/e/${cup.code}`);
      qr.make();
      res.type('image/svg+xml').set('Cache-Control', 'private, max-age=300').send(qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true }));
    } catch (e) { res.status(e.status || 500).end(); }
  });
  router.get('/cups/:id', wrap((req) => { const { cup, guest } = loadCup(req); return view(cup, { u: req.user, guest }); }));
  router.post('/cups/:id/join', auth.requireUser, wrap((req) => { const { cup } = loadCup(req); join(req.user, cup, { checkIn: !!req.body?.checkIn }); return { ok: true }; }));
  router.post('/cups/:id/checkin', auth.requireUser, wrap((req) => { const { cup } = loadCup(req); join(req.user, cup, { checkIn: true }); return { ok: true }; }));
  router.post('/cups/:id/leave', auth.requireUser, wrap((req) => { const { cup } = loadCup(req); leave(req.user, cup); return { ok: true }; }));
  router.post('/cups/:id/start', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); start(cup); return { ok: true }; }));
  router.post('/cups/:id/cancel', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); if (cup.status === 'done') throw httpError(409, 'It already finished.'); cancel(cup); return { ok: true }; }));
  router.post('/cups/:id/finish', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    if (cup.status !== 'running') throw httpError(409, 'The cup isn’t running.');
    if (cup.format !== 'score' && cup.format !== 'robin') throw httpError(409, 'A bracket finishes when its final is played.');
    tx(db, () => {
      if (cup.format === 'robin') for (const m of matches(cup.id).filter((x) => x.status !== 'done')) db.prepare(`UPDATE cup_matches SET status = 'done', draw = 1, note = 'Not played', done_at = ? WHERE id = ?`).run(now(), m.id);
      finalize(cupRow(cup.id));
    });
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/seeds', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    if (cup.status !== 'signup') throw httpError(409, 'Seeds are set when the cup starts.');
    const order = (req.body?.order || []).map(Number);
    order.forEach((id, i) => db.prepare('UPDATE cup_entries SET seed = ? WHERE id = ? AND cup_id = ?').run(i + 1, id, cup.id));
    db.prepare(`UPDATE cups SET seeding = 'manual' WHERE id = ?`).run(cup.id);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/pause', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); pause(cup, !!req.body?.paused); return { ok: true }; }));
  router.post('/cups/:id/entries/:entryId/checkin', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    const e = entry(Number(req.params.entryId));
    if (!e || e.cup_id !== cup.id) throw httpError(404, 'No such player.');
    db.prepare('UPDATE cup_entries SET checked_in = ? WHERE id = ?').run(req.body?.here === false ? null : now(), e.id);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/entries/:entryId/approve', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); approveGuest(cup, Number(req.params.entryId), req.body?.ok !== false); return { ok: true }; }));
  router.post('/cups/:id/entries/:entryId/remove', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    if (cup.status !== 'signup') throw httpError(409, 'Swap players instead once it has started.');
    db.prepare('DELETE FROM cup_entries WHERE id = ? AND cup_id = ?').run(Number(req.params.entryId), cup.id);
    promoteAlternate(cup);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/swap', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); tx(db, () => swap(cup, Number(req.body?.out), Number(req.body?.in))); return { ok: true }; }));
  router.post('/cups/:id/matches/:mid/report', wrap((req) => {
    const { cup, guest } = loadCup(req);
    const m = loadMatch(cup, req.params.mid);
    const manager = !!req.user && canManage(req.user, cup) && (req.body?.asOrganizer || !entries(cup.id).some((e) => e.user_id === req.user.id && (e.id === m.a || e.id === m.b)));
    const mine = guest || (req.user ? entries(cup.id).find((e) => e.user_id === req.user.id) : null);
    tx(db, () => report(cup, m, mine?.id, req.body?.winner, { manager }));
    return view(cupRow(cup.id), { u: req.user, guest });
  }));
  router.post('/cups/:id/matches/:mid/play', auth.requireUser, wrap((req) => { const { cup } = loadCup(req); return play(req.user, cup, loadMatch(cup, req.params.mid)); }));
  router.post('/cups/:id/matches/:mid/time', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); addTime(cup, loadMatch(cup, req.params.mid), req.body?.minutes ?? 5); return { ok: true }; }));
  router.post('/cups/:id/scores', wrap((req) => {
    const { cup, guest } = loadCup(req);
    const e = entry(Number(req.body?.entryId));
    if (!e || e.cup_id !== cup.id) throw httpError(404, 'No such player.');
    const self = (guest && guest.id === e.id) || (req.user && e.user_id === req.user.id);
    if (!self && !canManage(req.user, cup)) throw httpError(403, 'You can only enter your own score.');
    if (cup.mode === 'online' && !canManage(req.user, cup)) throw httpError(409, 'Online scores come from the game.');
    setScore(cup, e, req.body?.round, req.body?.score);
    return { ok: true };
  }));

  const timer = setInterval(tick, 15e3);
  timer.unref?.();

  return {
    router, onMatch, tick, start, finalize, view, listFor, create, join, report, guestJoin, approveGuest, swap, play, pause, budget, standings, trophiesOf,
    setIo: (x) => {
      io = x;
      io.on('connection', (s) => {
        s.on('cup:watch', ({ id } = {}) => { const c = cupRow(id); if (c && canSee(s.data?.user, c)) s.join(`cup:${c.id}`); });
        s.on('cup:unwatch', ({ id } = {}) => s.leave(`cup:${Number(id)}`));
      });
    },
    stop: () => clearInterval(timer),
  };
}

function cookie(req, name) {
  const all = auth.parseCookies(req.headers.cookie || '');
  return all[name] || null;
}
function httpError(status, message) { return Object.assign(new Error(message), { status }); }

module.exports = { createTournaments, DEFAULT_PRIZES, DEFAULT_BUDGET };

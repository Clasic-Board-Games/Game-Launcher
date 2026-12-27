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
//   open    an open bracket for anything (cornhole, a cook-off, a spelling bee, a family vote): entries
//           are names, with or without an account, or teams. No size limit. More formats (Swiss, groups
//           then knockout, heats), scores or sets instead of just "who won", courts with a queue,
//           co-organizers, scorekeeper links that need no account, and a public view-only page at
//           /b/<code> that every open bracket has. Open brackets give no trophies or Moon Points.
//           Bowling brackets (win_mode 'bowl') are open brackets where each bowler has an average and
//           a handicap: people type the pins knocked down, the handicap is added, highest total wins.
//           With format 'score' everyone bowls round one on one score sheet, no byes. bowl_keep says
//           what the scores decide: 'pairs' = everyone has an opponent and the higher score moves on
//           (an odd bowler makes a group of 3), 'all' = totals add up, 'half' = the top half moves on.
// Team cups: an online cup for a team game ("teams" in its manifest). People sign up one by one; when it
// starts the teams are drawn by rank, highest with lowest, so they come out even. A team is its own entry
// (team_id = its own id); its players' entries point at it and wait in status 'team'. Someone left over
// plays with a computer partner. Trophies and prizes go to every player on the team.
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
const ranks = require('./ranks');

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
CREATE TABLE IF NOT EXISTS cup_helpers (
  id INTEGER PRIMARY KEY,
  cup_id INTEGER NOT NULL REFERENCES cups(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  name TEXT,
  token TEXT UNIQUE,
  courts TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cup_votes (
  match_id INTEGER NOT NULL REFERENCES cup_matches(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  side TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (match_id, user_id)
);
`;
// Columns added for open brackets (older databases get them on start).
const OPEN_COLUMNS = {
  cups: ['icon TEXT', "win_mode TEXT NOT NULL DEFAULT 'pick'", 'points_to INTEGER', 'sets_best_of INTEGER NOT NULL DEFAULT 3', 'team_size INTEGER NOT NULL DEFAULT 1',
    'group_size INTEGER NOT NULL DEFAULT 4', 'advance INTEGER NOT NULL DEFAULT 2', 'heat_size INTEGER NOT NULL DEFAULT 6', 'swiss_rounds INTEGER', 'stage TEXT',
    'signup_open INTEGER NOT NULL DEFAULT 0', 'announce TEXT', 'announce_at INTEGER', 'hcp_base INTEGER', 'hcp_pct INTEGER', "bowl_keep TEXT NOT NULL DEFAULT 'all'", 'bowl_round INTEGER NOT NULL DEFAULT 1', 'losers INTEGER NOT NULL DEFAULT 0'],
  cup_entries: ['members TEXT', 'grp INTEGER', 'avg INTEGER', 'hcp INTEGER', 'out_round INTEGER', 'lost_round INTEGER', 'team_id INTEGER'],
  cup_scores: ['pins INTEGER'],
  cup_matches: ['a_score REAL', 'b_score REAL', 'sets TEXT', 'grp INTEGER', 'heat TEXT', 'result TEXT', 'want_court TEXT', 'a_pins INTEGER', 'b_pins INTEGER'],
};

const DEFAULT_BUDGET = 5000;
const DEFAULT_PRIZES = { first: 1000, second: 500, third: 250, everyone: 100, xp: 150, championXp: 250 };
const CONFIRM_MS = 3 * 60 * 1000;
const CODE_WORDS = ['MOON', 'STAR', 'DICE', 'CARD', 'KING', 'ROOK', 'TILE', 'PAWN', 'CUP', 'BELL', 'FOX', 'OWL', 'BEAR', 'FROG', 'COMET', 'SNOW'];
const MAX_SIZE = 32;
const OPEN_MAX = 10000; // "no limit" in practice; a guard against a runaway paste
const WIN_MODES = ['pick', 'score', 'sets', 'vote', 'bowl'];
const HCP_BASE = 220; const HCP_PCT = 90; // handicap = 90% of (220 - average) unless the organizer changes it
const MAX_PINS = 300;
const OPEN_ICONS = ['bag', 'paddle', 'pot', 'abc', 'run', 'vote', 'cards', 'ball', 'trophy', 'spark', 'pin'];
const TIER = { 1: 3, 2: 2, 3: 1 }; // place -> trophy tier (3 gold, 2 silver, 1 bronze)

const clean = (v, max = 60) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
/** A whole number someone may leave empty: null when empty, an error when it's out of range. */
function optInt(v, lo, hi, label) {
  if (v == null || String(v).trim() === '') return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < lo || n > hi) throw httpError(422, `${label} has to be a number from ${lo} to ${hi}.`);
  return n;
}
const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const showCode = (c) => (c ? c.replace(/^([A-Z]+)(\d+)$/, '$1 $2') : null);
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);

function createTournaments({ db, games = new Map(), progress = null, feed = null, friends = () => null, now = () => Date.now(), log = console }) {
  db.exec(SCHEMA);
  for (const [table, cols] of Object.entries(OPEN_COLUMNS)) {
    const have = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    for (const ddl of cols) if (!have.includes(ddl.split(' ')[0])) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
  let io = null;
  let bulk = false; // while a bracket is laid out: skip table assignment and end checks until the end
  const user = (id) => (id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null);
  const cupRow = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(Number(id));
  const entries = (cupId) => db.prepare('SELECT * FROM cup_entries WHERE cup_id = ? ORDER BY COALESCE(seed, 1000000000), joined_at, id').all(cupId);
  const entry = (id) => (id && id > 0 ? db.prepare('SELECT * FROM cup_entries WHERE id = ?').get(id) : null);
  const matches = (cupId) => db.prepare('SELECT * FROM cup_matches WHERE cup_id = ? ORDER BY CASE bracket WHEN \'W\' THEN 0 WHEN \'R\' THEN 0 WHEN \'L\' THEN 1 ELSE 2 END, round, slot').all(cupId);
  const matchByKey = (cupId, key) => db.prepare('SELECT * FROM cup_matches WHERE cup_id = ? AND key = ?').get(cupId, key);
  const matchById = (id) => db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(Number(id));
  const gameOf = (id) => games.get(id)?.manifest || null;
  // ---- Team cups ----
  const isTeams = (cup) => cup.mode === 'online' && cup.team_size > 1;
  const isTeam = (e) => !!e && e.team_id === e.id;
  /** The players behind an entry: the people on a team, or just that person. */
  const playersOf = (e) => (!e ? [] : isTeam(e) ? db.prepare('SELECT * FROM cup_entries WHERE team_id = ? AND id != ? ORDER BY seed').all(e.id, e.id) : [e]);
  /** The user ids to tell, pay or look for behind an entry. */
  const usersOf = (e) => playersOf(e).map((p) => p.user_id).filter(Boolean);
  /** The entry someone plays as: their team once the teams are drawn. */
  const entryOf = (es, userId) => { const e = es.find((x) => x.user_id === userId); return e?.team_id ? es.find((x) => x.id === e.team_id) || e : e; };
  const fewest = (cup) => (isTeams(cup) ? cup.team_size + 1 : 2);

  // ---- Who may do what ----
  const canCreate = (u) => !!u && (u.site_admin || u.role === 'parent' || u.role === 'player');
  const familiesFor = (u) => [u.family_id, ...linkedFamilyIds(db, u.family_id)];
  function canSee(u, cup) {
    if (!u) return false;
    if (u.site_admin || u.family_id === cup.family_id) return true;
    if (db.prepare('SELECT 1 FROM cup_entries WHERE cup_id = ? AND user_id = ?').get(cup.id, u.id)) return true;
    return cup.access === 'relatives' && linkedFamilyIds(db, cup.family_id).includes(u.family_id);
  }
  const isCo = (u, cup) => !!u && !!db.prepare(`SELECT 1 FROM cup_helpers WHERE cup_id = ? AND user_id = ? AND role = 'co'`).get(cup.id, u.id);
  const canManage = (u, cup) => !!u && (u.id === cup.created_by || u.site_admin || (u.role === 'parent' && u.family_id === cup.family_id) || isCo(u, cup));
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
  function prizePool(p, size, format, team = 1) {
    const thirds = format === 'single' ? 2 : 1;
    return (p.first + p.second + p.third * (size / team >= 3 ? thirds : 0)) * team + p.everyone * size;
  }

  // ---- Names and pictures ----
  function who(e, cache = null) {
    if (!e) return null;
    const extra = e.members ? { members: e.members } : {};
    if (e.grp) extra.group = e.grp;
    if (isTeam(e)) extra.team = playersOf(e).map((p) => user(p.user_id)).filter(Boolean).map((u) => ({ userId: u.id, name: u.name, color: u.color }));
    if (e.user_id) {
      let u = cache?.get(e.user_id);
      if (!u) { u = user(e.user_id); cache?.set(e.user_id, u); }
      return { entryId: e.id, userId: e.user_id, name: u?.name || 'Player', color: u?.color || '#64748B', guest: false, seed: e.seed, place: e.place, checkedIn: !!e.checked_in, status: e.status, ...extra };
    }
    return { entryId: e.id, userId: null, name: e.guest_name || 'Guest', color: nameColor(e.guest_name), guest: true, seed: e.seed, place: e.place, checkedIn: !!e.checked_in, status: e.status, ...extra };
  }

  // ---- Creating ----
  function newCode(digits = 2) {
    for (let i = 0; i < 200; i++) {
      const c = CODE_WORDS[crypto.randomInt(CODE_WORDS.length)] + String(crypto.randomInt(10 ** (digits - 1), 10 ** digits));
      if (!db.prepare(`SELECT 1 FROM cups WHERE code = ? AND status IN ('signup','running')`).get(c)) {
        db.prepare(`UPDATE cups SET code = NULL WHERE code = ?`).run(c);
        return c;
      }
    }
    return 'CUP' + crypto.randomInt(1000, 10000);
  }

  function create(u, body = {}) {
    if (!canCreate(u)) throw httpError(403, 'Only grown-ups and admins can start a tournament.');
    if (body.mode === 'open') return createOpen(u, body);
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
    const team = (mode === 'online' && gameOf(gameId).teams?.size) || 1;
    if (team > 1 && size <= team) throw httpError(422, `${gameName} is played in teams of ${team}, so a cup needs more than ${team} spots.`);
    if (team > 1 && format === 'score') throw httpError(422, `${gameName} is played in teams, so a score race won’t work. Pick another format.`);
    const pool = prizePool(prizes, size, format, team);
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
    // Teams are always drawn by rank, so they come out even.
    if (team > 1) db.prepare(`UPDATE cups SET team_size = ?, seeding = 'rank' WHERE id = ?`).run(team, id);
    if (body.join !== false) join(u, cupRow(id), { checkIn: false });
    if (feed) feed.post({ userId: u.id, kind: 'cup-open', ref: `cup-open:${id}`, data: { cupId: id, name, game: gameName, mode, format, size } });
    changed(id);
    return id;
  }

  // ---- Open brackets: made for anything, any size ----
  /** "Name" or "Team name: member, member" per line (or an array of those, or of { name, members }). */
  function parseNames(input) {
    const lines = Array.isArray(input) ? input : String(input || '').split(/\r?\n/);
    const seen = new Set();
    const out = [];
    for (const raw of lines) {
      let name; let members = null;
      if (raw && typeof raw === 'object') { name = clean(raw.name, 60); members = clean(raw.members, 200) || null; }
      else {
        const line = String(raw || '').replace(/\t/g, ' ');
        const k = line.indexOf(':');
        if (k > 0 && k < line.length - 1) { name = clean(line.slice(0, k), 60); members = clean(line.slice(k + 1), 200) || null; }
        else name = clean(line, 60);
      }
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push({ name, members });
      if (out.length > OPEN_MAX) throw httpError(422, `That's more than ${OPEN_MAX.toLocaleString('en-US')} names. Split it into two brackets.`);
    }
    return out;
  }
  /**
   * Bowlers: "Name, average, handicap" per line (average and handicap optional; "+40" is a handicap),
   * or an array of { name, userId, avg, hcp }. An empty handicap is worked out from the average.
   */
  function parseBowlers(input) {
    const seen = new Set(); const out = [];
    for (const raw of Array.isArray(input) ? input : String(input || '').split(/\r?\n/)) {
      let name; let avg = null; let hcp = null; let userId = null;
      if (raw && typeof raw === 'object') { name = clean(raw.name, 60); avg = raw.avg; hcp = raw.hcp; userId = Number(raw.userId) || null; }
      else {
        const parts = String(raw || '').split(/[,\t]/).map((x) => x.trim().replace(/^"|"$/g, ''));
        const isNum = (x) => /^\+?\d+(\.\d+)?$/.test(x);
        const words = [];
        while (parts.length && (!words.length || !isNum(parts[0]))) words.push(parts.shift());
        name = words.filter(Boolean).join(', ');
        // "Ray 165" without a comma: a trailing number that could be an average is one.
        const tail = !parts.length && name.match(/^(.*\D)\s+(\d{2,3})$/);
        if (tail && Number(tail[2]) >= 60 && Number(tail[2]) <= MAX_PINS) { name = tail[1].trim(); parts.push(tail[2]); }
        name = clean(name, 60);
        const nums = parts.filter(Boolean);
        if (nums[0]?.startsWith('+')) hcp = nums[0]; else { avg = nums[0]; hcp = nums[1]; }
        if (!nums.some(isNum) && /^(name|bowler|player)s?\b/i.test(name) && /average|avg|handicap|hcp/i.test(name)) continue; // a header row
      }
      const key = userId ? `u${userId}` : name.toLowerCase();
      if ((!name && !userId) || seen.has(key)) continue;
      seen.add(key);
      out.push({ name, userId, members: null, avg: optInt(avg, 0, MAX_PINS, `${name || 'That'}: the average`), hcp: optInt(hcp, 0, MAX_PINS, `${name || 'That'}: the handicap`) });
      if (out.length > OPEN_MAX) throw httpError(422, `That's more than ${OPEN_MAX.toLocaleString('en-US')} names. Split it into two brackets.`);
    }
    return out;
  }
  const isBowl = (cup) => cup.mode === 'open' && cup.win_mode === 'bowl';
  const isBowlAll = (cup) => isBowl(cup) && cup.format === 'score'; // everyone bowls, no pairs
  const isPairs = (cup) => isBowlAll(cup) && cup.bowl_keep === 'pairs';
  const isCut = (cup) => isBowlAll(cup) && cup.bowl_keep !== 'all'; // one round at a time, some go out
  // ---- Paired up: groups are cup_matches with bracket 'B' and the 2 or 3 bowlers in heat ----
  // With a losers bracket (cups.losers), losing once drops you there (cup_entries.lost_round) and losing
  // again puts you out. Both brackets bowl in the same rounds; the last one left in each meet in the final.
  const WINNERS = 0; const LOSERS = 1; const FINAL = 2; // cup_matches.grp
  const groupsOf = (cup, rd) => matches(cup.id).filter((m) => m.bracket === 'B' && m.round === rd).sort((a, b) => a.grp - b.grp || a.slot - b.slot);
  /** Neighbours meet; an odd one joins the last pair, so nobody sits out. */
  const addGroup = (cup, rd, grp, slot, ids) => db.prepare(`INSERT INTO cup_matches (cup_id, key, bracket, round, grp, slot, best_of, heat, status, ready_at) VALUES (?, ?, 'B', ?, ?, ?, 1, ?, 'ready', ?)`)
    .run(cup.id, `B${rd}-${'WLF'[grp]}${slot}`, rd, grp, slot, JSON.stringify(ids), now());
  function makePairs(cup, ids, rd, grp = WINNERS) {
    const n = Math.max(1, Math.floor(ids.length / 2));
    for (let i = 0; i < n; i++) addGroup(cup, rd, grp, i, ids.slice(i * 2, i === n - 1 ? undefined : i * 2 + 2));
  }
  /** Who is winning a group. got: Map of entry id -> score. A tie on top needs a roll-off pick. */
  function groupResult(m, got) {
    const ids = J(m.heat, []);
    const scored = ids.filter((id) => got.has(id));
    const top = scored.length ? Math.max(...scored.map((id) => got.get(id))) : null;
    const best = scored.filter((id) => got.get(id) === top);
    const picked = m.note === 'Roll-off' && best.includes(m.winner) ? m.winner : null;
    const full = scored.length === ids.length;
    return { full, top, winner: best.length === 1 ? best[0] : picked, tied: full && best.length > 1 && !picked ? best : null, rolloff: !!picked && best.length > 1 };
  }
  const scoresIn = (cup, rd) => new Map(db.prepare('SELECT entry_id, score FROM cup_scores WHERE cup_id = ? AND round = ?').all(cup.id, rd).map((x) => [x.entry_id, x.score]));
  /** Late bowlers join the last group: a pair becomes 3, and a group of 3 splits into two pairs. */
  function lateToPairs(cup, ids) {
    for (const id of ids) {
      const gs = groupsOf(cup, 1); const last = gs[gs.length - 1];
      const heat = [...J(last.heat, []), id];
      db.prepare('UPDATE cup_matches SET heat = ?, winner = NULL, note = NULL WHERE id = ?').run(JSON.stringify(heat.length === 4 ? heat.slice(0, 2) : heat), last.id);
      if (heat.length === 4) addGroup(cup, 1, WINNERS, last.slot + 1, heat.slice(2));
    }
  }
  function rolloff(cup, m, winner) {
    if (!isPairs(cup) || cup.status !== 'running' || m.bracket !== 'B' || m.round !== cup.bowl_round) throw httpError(409, 'That matchup isn’t open.');
    const res = groupResult({ ...m, note: null }, scoresIn(cup, m.round));
    if (!res.tied?.includes(Number(winner))) throw httpError(422, 'Pick one of the tied bowlers.');
    db.prepare(`UPDATE cup_matches SET winner = ?, note = 'Roll-off' WHERE id = ?`).run(Number(winner), m.id);
  }
  function closePairs(cup, alive, got, rd) {
    const won = [[], []]; const dropped = []; const out = [];
    for (const m of groupsOf(cup, rd)) {
      const ids = J(m.heat, []);
      const res = groupResult(m, got);
      if (!res.winner && res.top != null) {
        const best = ids.filter((id) => got.get(id) === res.top);
        throw httpError(422, `${andList(best.map((id) => who(entry(id)).name))} are tied at ${res.top}. ${res.full ? 'Have a roll-off, then tap who won it.' : 'Type 0 for whoever didn’t bowl, then pick who won the roll-off.'}`);
      }
      const order = ids.slice().sort((a, b) => (b === res.winner) - (a === res.winner) || (got.get(b) ?? -1) - (got.get(a) ?? -1));
      db.prepare(`UPDATE cup_matches SET winner = ?, result = ?, status = 'done', done_at = ? WHERE id = ?`).run(res.winner, JSON.stringify(order), now(), m.id);
      if (res.winner) won[m.grp === LOSERS ? 1 : 0].push(res.winner);
      (cup.losers && m.grp === WINNERS ? dropped : out).push(...order.filter((id) => id !== res.winner));
    }
    for (const id of out) db.prepare('UPDATE cup_entries SET out_round = ? WHERE id = ?').run(rd, id);
    for (const id of dropped) db.prepare('UPDATE cup_entries SET lost_round = ? WHERE id = ?').run(rd, id);
    // Someone who had this round off (the only one left on their side) is still in.
    const bowled = new Set([...won[0], ...won[1], ...dropped, ...out]);
    for (const e of alive) if (!bowled.has(e.id)) won[e.lost_round ? 1 : 0].push(e.id);
    // Losers side: those already there meet the ones just dropping in, from the far end to avoid quick rematches.
    const fresh = dropped.reverse(); const losers = [];
    if (won[1].length) for (let k = 0; k < Math.max(won[1].length, fresh.length); k++) losers.push(...[won[1][k], fresh[k]].filter(Boolean));
    else losers.push(...fresh.reverse());
    const winners = won[0];
    if (winners.length + losers.length === 1) return finalize(cupRow(cup.id));
    db.prepare('UPDATE cups SET bowl_round = ?, score_rounds = ? WHERE id = ?').run(rd + 1, rd + 1, cup.id);
    if (winners.length === 1 && losers.length === 1) return addGroup(cup, rd + 1, FINAL, 0, [winners[0], losers[0]]);
    if (winners.length > 1) makePairs(cup, winners, rd + 1);
    if (losers.length > 1) makePairs(cup, losers, rd + 1, LOSERS);
  }
  const andList = (a) => (a.length < 3 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
  /** Everyone bowls: one bowler's pins for one round (empty clears it). */
  function setPins(cup, e, round, pins) {
    if (cup.status !== 'running') throw httpError(409, 'Scores open when the bracket starts.');
    if (e.status !== 'in') throw httpError(409, 'That bowler isn’t in the bracket.');
    const rd = Math.round(Number(round));
    if (isCut(cup) ? rd !== cup.bowl_round : !(rd >= 1 && rd <= cup.score_rounds)) throw httpError(409, 'That round isn’t open.');
    if (e.out_round) throw httpError(409, `${who(e).name} is already out.`);
    if (isPairs(cup) && !groupsOf(cup, rd).some((m) => J(m.heat, []).includes(e.id))) throw httpError(409, `${who(e).name} has this round off.`);
    const n = optInt(pins, 0, MAX_PINS, 'Pins');
    if (n == null) db.prepare('DELETE FROM cup_scores WHERE cup_id = ? AND entry_id = ? AND round = ?').run(cup.id, e.id, rd);
    else db.prepare(`INSERT INTO cup_scores (cup_id, entry_id, round, score, pins, ref, at) VALUES (?, ?, ?, ?, ?, 'typed', ?)
      ON CONFLICT (cup_id, entry_id, round) DO UPDATE SET score = excluded.score, pins = excluded.pins, at = excluded.at`).run(cup.id, e.id, rd, n + handicapOf(cup, e), n, now());
    // A changed score undoes a roll-off pick.
    if (isPairs(cup)) for (const m of groupsOf(cup, rd)) if (m.note && J(m.heat, []).includes(e.id)) db.prepare('UPDATE cup_matches SET winner = NULL, note = NULL WHERE id = ?').run(m.id);
    changed(cup.id);
  }
  /**
   * Top half moves on: the round is decided by that round's scores alone. Anyone tied with the last one
   * through goes through too, so a tie for the win just means the tied bowlers bowl again.
   */
  function closeRound(cup, { skipMissing = false } = {}) {
    if (!isCut(cup) || cup.status !== 'running') throw httpError(409, 'There is no round to close.');
    const rd = cup.bowl_round;
    const alive = entries(cup.id).filter((e) => e.status === 'in' && !e.out_round);
    const got = new Map(db.prepare('SELECT entry_id, score FROM cup_scores WHERE cup_id = ? AND round = ?').all(cup.id, rd).map((x) => [x.entry_id, x.score]));
    const bowling = isPairs(cup) ? new Set(groupsOf(cup, rd).flatMap((m) => J(m.heat, []))) : null;
    const missing = alive.filter((e) => !got.has(e.id) && (!bowling || bowling.has(e.id)));
    if (!got.size) throw httpError(422, 'Type the scores first.');
    if (missing.length && !skipMissing) throw httpError(422, `Still waiting for ${andList(missing.map((e) => who(e).name))}.`);
    if (isPairs(cup)) return closePairs(cup, alive, got, rd);
    const scores = alive.filter((e) => got.has(e.id)).map((e) => got.get(e.id)).sort((a, b) => b - a);
    const line = scores[Math.min(scores.length, Math.ceil(alive.length / 2)) - 1];
    const through = alive.filter((e) => got.has(e.id) && got.get(e.id) >= line);
    for (const e of alive) if (!through.includes(e)) db.prepare('UPDATE cup_entries SET out_round = ? WHERE id = ?').run(rd, e.id);
    if (through.length === 1) return finalize(cupRow(cup.id));
    db.prepare('UPDATE cups SET bowl_round = ?, score_rounds = ? WHERE id = ?').run(rd + 1, rd + 1, cup.id);
  }
  /** Undo closing a round, as long as nobody has a score in the new one. */
  function reopenRound(cup) {
    if (!isCut(cup) || cup.status !== 'running' || cup.bowl_round < 2) throw httpError(409, 'There is no round to go back to.');
    if (db.prepare('SELECT 1 FROM cup_scores WHERE cup_id = ? AND round = ?').get(cup.id, cup.bowl_round)) throw httpError(409, `Round ${cup.bowl_round} already has scores. Clear them first.`);
    for (const col of ['out_round', 'lost_round']) db.prepare(`UPDATE cup_entries SET ${col} = NULL WHERE cup_id = ? AND ${col} = ?`).run(cup.id, cup.bowl_round - 1);
    db.prepare(`DELETE FROM cup_matches WHERE cup_id = ? AND bracket = 'B' AND round = ?`).run(cup.id, cup.bowl_round);
    db.prepare(`UPDATE cup_matches SET status = 'ready', result = NULL, done_at = NULL, winner = CASE WHEN note IS NULL THEN NULL ELSE winner END WHERE cup_id = ? AND bracket = 'B' AND round = ?`).run(cup.id, cup.bowl_round - 1);
    db.prepare('UPDATE cups SET bowl_round = bowl_round - 1, score_rounds = bowl_round - 1 WHERE id = ?').run(cup.id);
  }
  /** One more game for everyone. It is also how a tie for first is settled: only the tied bowlers need to bowl it. */
  function addRound(cup) {
    if (!isBowlAll(cup) || isCut(cup) || cup.status !== 'running') throw httpError(409, 'You can’t add a round here.');
    if (cup.score_rounds >= 20) throw httpError(409, 'That’s plenty of rounds.');
    db.prepare('UPDATE cups SET score_rounds = score_rounds + 1 WHERE id = ?').run(cup.id);
  }
  function finishBowlAll(cup) {
    if (isCut(cup)) throw httpError(409, 'Close the round instead. The last bowler left wins.');
    const st = standings(cup);
    if (!st[0]?.played) throw httpError(422, 'Type the scores first.');
    const top = st.filter((x) => x.total === st[0].total);
    if (top.length > 1) throw httpError(409, `${andList(top.map((x) => who(entry(x.entryId)).name))} are tied for first at ${top[0].total}. Add a round, have just them bowl it, then finish.`);
  }
  /** Pins added to every game: what the organizer typed, else worked out from the average. */
  function handicapOf(cup, e) {
    if (!e) return 0;
    if (e.hcp != null) return e.hcp;
    if (e.avg == null) return 0;
    return Math.max(0, Math.floor(((cup.hcp_base - e.avg) * cup.hcp_pct) / 100));
  }
  /** Change a bowler's average or handicap. Finished games keep the handicap they were bowled with. */
  function setBowler(cup, e, body = {}) {
    if (!isBowl(cup)) throw httpError(409, 'Handicaps are for bowling brackets.');
    if (!['signup', 'running'].includes(cup.status)) throw httpError(409, 'This bracket is over.');
    const avg = 'avg' in body ? optInt(body.avg, 0, MAX_PINS, 'The average') : e.avg;
    const hcp = 'hcp' in body ? optInt(body.hcp, 0, MAX_PINS, 'The handicap') : e.hcp;
    db.prepare('UPDATE cup_entries SET avg = ?, hcp = ? WHERE id = ?').run(avg, hcp, e.id);
    // Everyone bowls: scores follow the handicap until their round is closed.
    if (isBowlAll(cup)) db.prepare('UPDATE cup_scores SET score = pins + ? WHERE cup_id = ? AND entry_id = ? AND round >= ? AND pins IS NOT NULL').run(handicapOf(cup, entry(e.id)), cup.id, e.id, isCut(cup) ? cup.bowl_round : 1);
    // Results waiting for the other side are worked out again with the new handicap.
    for (const m of matches(cup.id)) {
      if ((m.a !== e.id && m.b !== e.id) || !['ready', 'dispute'].includes(m.status)) continue;
      const next = {};
      for (const [k, rep] of Object.entries(J(m.reports, {}))) {
        try { next[k] = { ...resultFrom(cup, m, { scores: { a: rep.pins[0], b: rep.pins[1] }, winner: rep.winner }), at: rep.at }; } catch { /* a tie now: they send it again with the roll-off */ }
      }
      db.prepare('UPDATE cup_matches SET reports = ?, status = ? WHERE id = ?').run(JSON.stringify(next), Object.keys(next).length > 1 ? m.status : 'ready', m.id);
    }
  }
  function addOpenEntries(cup, list, { status = 'in', userIds = [] } = {}) {
    const have = db.prepare(`SELECT COUNT(*) AS n FROM cup_entries WHERE cup_id = ? AND status != 'out'`).get(cup.id).n;
    if (have + list.length + userIds.length > OPEN_MAX) throw httpError(422, `A bracket can hold up to ${OPEN_MAX.toLocaleString('en-US')} entries.`);
    const taken = new Set(entries(cup.id).map((e) => (e.guest_name || '').toLowerCase()).filter(Boolean));
    const ins = db.prepare('INSERT INTO cup_entries (cup_id, guest_name, members, status, checked_in, joined_at, avg, hcp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const t = now();
    let i = 0; const ids = [];
    for (const x of [...list, ...userIds.map((userId) => ({ userId }))]) {
      if (x.userId) {
        const fu = user(Number(x.userId));
        if (!fu || !mayJoin(fu, cup) || db.prepare('SELECT 1 FROM cup_entries WHERE cup_id = ? AND user_id = ?').get(cup.id, fu.id)) continue;
        ids.push(Number(db.prepare('INSERT INTO cup_entries (cup_id, user_id, status, checked_in, joined_at, avg, hcp) VALUES (?, ?, ?, ?, ?, ?, ?)').run(cup.id, fu.id, status, t, t + i++, x.avg ?? null, x.hcp ?? null).lastInsertRowid));
        continue;
      }
      if (taken.has(x.name.toLowerCase())) continue;
      taken.add(x.name.toLowerCase());
      ids.push(Number(ins.run(cup.id, x.name, x.members, status, t, t + i++, x.avg ?? null, x.hcp ?? null).lastInsertRowid));
    }
    return ids;
  }
  function createOpen(u, body) {
    const name = clean(body.name, 60);
    if (!name) throw httpError(422, 'Give the bracket a name.');
    const format = B.OPEN_FORMATS.includes(body.format) ? body.format : 'single';
    let winMode = WIN_MODES.includes(body.winMode) ? body.winMode : 'pick';
    if (format === 'heats' || (format === 'score' && winMode !== 'bowl')) winMode = 'pick'; // heats are placed in order, a leaderboard is scored
    if (winMode === 'vote' && !['single', 'double', 'robin', 'swiss'].includes(format)) throw httpError(422, 'A family vote works with single or double elimination, round robin or Swiss.');
    if (body.winMode === 'bowl' && body.format === 'heats') throw httpError(422, 'Bowling doesn’t use heats. Pick “Everyone bowls” instead.');
    const bowl = winMode === 'bowl';
    const list = bowl ? parseBowlers([...(Array.isArray(body.bowlers) ? body.bowlers : []), ...parseBowlers(body.names)]) : parseNames(body.names);
    const family = (Array.isArray(body.family) ? body.family : []).map(Number).filter(Boolean);
    const courts = winMode === 'vote' ? [] : (Array.isArray(body.courts) ? body.courts : String(body.courts || '').split(/[\n,]/)).map((t) => clean(t, 30)).filter(Boolean).slice(0, 64);
    const groupSize = Math.round(num(body.groupSize, 3, 8, 4));
    const heatSize = Math.round(num(body.heatSize, 2, 20, 6));
    const advance = Math.round(num(body.advance, 1, (format === 'heats' ? heatSize : groupSize) - 1, 2));
    const t = now();
    const r = db.prepare(`INSERT INTO cups (family_id, created_by, name, mode, game_id, game_name, format, size, access, seeding, match_hours, match_minutes, score_rounds,
      tables, place_name, code, prizes, reserved, status, starts_at, created_at, icon, win_mode, points_to, sets_best_of, team_size, group_size, advance, heat_size, swiss_rounds, signup_open, hcp_base, hcp_pct)
      VALUES (?, ?, ?, 'open', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 0, 'signup', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      u.family_id, u.id, name, clean(body.subject, 40) || name, format, OPEN_MAX, body.access === 'family' ? 'family' : 'relatives',
      body.seeding === 'random' ? 'random' : bowl && body.seeding === 'average' ? 'average' : 'manual', num(body.matchHours, 0.5, 72, 24), Math.round(num(body.matchMinutes, 0, 180, 15)), Math.round(num(body.scoreRounds, 1, 20, 3)),
      JSON.stringify(courts), clean(body.placeName, 60) || null, newCode(4), Number(body.startsAt) > t ? Number(body.startsAt) : null, t,
      OPEN_ICONS.includes(body.icon) ? body.icon : 'trophy', winMode, body.pointsTo ? Math.round(num(body.pointsTo, 1, 10000, 21)) : null,
      [3, 5, 7].includes(Number(body.setsBestOf)) ? Number(body.setsBestOf) : 3, bowl ? 1 : Math.round(num(body.teamSize, 1, 50, 1)), groupSize, advance, heatSize,
      body.swissRounds ? Math.round(num(body.swissRounds, 1, 20, 5)) : null, body.signupOpen ? 1 : 0,
      bowl ? optInt(body.hcpBase, 100, 300, 'The base average') ?? HCP_BASE : null, bowl ? optInt(body.hcpPct, 0, 100, 'The handicap percent') ?? HCP_PCT : null);
    const id = Number(r.lastInsertRowid);
    if (bowl && format === 'score') {
      db.prepare(`UPDATE cups SET tables = '[]' WHERE id = ?`).run(id);
      if (['half', 'pairs'].includes(body.bowlKeep)) db.prepare('UPDATE cups SET bowl_keep = ?, score_rounds = 1, losers = ? WHERE id = ?').run(body.bowlKeep, body.bowlKeep === 'pairs' && body.losers ? 1 : 0, id);
    }
    const cup = cupRow(id);
    tx(db, () => {
      const ids = addOpenEntries(cup, list, { userIds: family });
      if (cup.seeding === 'manual') ids.forEach((eid, i) => db.prepare('UPDATE cup_entries SET seed = ? WHERE id = ?').run(i + 1, eid));
    });
    changed(id);
    return id;
  }
  const isOpen = (cup) => cup.mode === 'open';
  const atTables = (cup) => cup.mode === 'table' || (isOpen(cup) && cup.win_mode !== 'vote');
  const windowed = (cup) => cup.mode === 'online' || (isOpen(cup) && cup.win_mode === 'vote');
  const sidesOf = (m) => (m.bracket === 'H' ? J(m.heat, []) : [m.a, m.b]);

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
  /**
   * Draw even teams: strongest with weakest, second strongest with second weakest, and so on. Whoever is left
   * over is a team of one and gets a computer partner. Returns the team entries, strongest team first.
   */
  function drawTeams(cup, list) {
    const t = now();
    const left = shuffle(list).map((e) => ({ e, r: ranks.strengthOf(db, e.user_id, cup.game_id) })).sort((x, y) => y.r - x.r);
    const teams = [];
    while (left.length) {
      const team = [left.shift()];
      while (team.length < cup.team_size && left.length) team.push(left.pop());
      teams.push(team);
    }
    const names = (team) => team.map((p) => user(p.e.user_id)?.name || 'Player');
    return teams.map((team) => ({ team, r: team.reduce((a, p) => a + p.r, 0) / team.length })).sort((x, y) => y.r - x.r).map(({ team }) => {
      const ppl = names(team);
      const label = ppl.length > 1 ? `${ppl.slice(0, -1).join(', ')} & ${ppl.at(-1)}` : `${ppl[0]} & computer`;
      const id = Number(db.prepare(`INSERT INTO cup_entries (cup_id, guest_name, members, status, checked_in, joined_at) VALUES (?, ?, ?, 'in', ?, ?)`)
        .run(cup.id, label, ppl.join(', '), t, t).lastInsertRowid);
      db.prepare('UPDATE cup_entries SET team_id = ? WHERE id = ?').run(id, id);
      team.forEach((p, i) => db.prepare(`UPDATE cup_entries SET status = 'team', team_id = ?, seed = ? WHERE id = ?`).run(id, i + 1, p.e.id));
      return entry(id);
    });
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
    if (list.length < fewest(cup)) throw httpError(422, cup.mode === 'table' ? 'At least 2 players have to check in first.' : `At least ${fewest(cup)} players have to sign up first.`);
    if (isOpen(cup)) return startOpen(cup, list);
    if (isTeams(cup)) { /* the draw below also seeds the teams */ }
    else if (cup.seeding === 'random') list = shuffle(list);
    else if (cup.seeding === 'rank') {
      list = shuffle(list).map((e) => ({ e, r: ratingOf(cup.game_id, e.user_id) }))
        .sort((x, y) => (y.r ?? -Infinity) - (x.r ?? -Infinity)).map((x) => x.e);
    } // manual: the order the organizer set (seed, then join order)
    const t = now();
    tx(db, () => {
      if (isTeams(cup)) list = drawTeams(cup, list);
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
  function startOpen(cup, list) {
    if (cup.seeding === 'random') list = shuffle(list);
    else if (cup.seeding === 'average') list = list.slice().sort((x, y) => (y.avg ?? -1) - (x.avg ?? -1));
    const t = now();
    tx(db, () => {
      bulk = true;
      try {
        list.forEach((e, i) => db.prepare('UPDATE cup_entries SET seed = ?, checked_in = COALESCE(checked_in, ?) WHERE id = ?').run(i + 1, t, e.id));
        const bySeed = new Map(list.map((e, i) => [i + 1, e.id]));
        let specs = [];
        if (cup.format === 'groups') specs = B.groupStage(list.length, cup.group_size);
        else if (['single', 'double', 'robin'].includes(cup.format)) specs = B.build(cup.format, list.length);
        insertSpecs(cup, specs, bySeed);
        if (cup.format === 'groups') {
          for (const s of specs) {
            for (const x of [s.a, s.b]) db.prepare('UPDATE cup_entries SET grp = ? WHERE id = ?').run(s.grp, bySeed.get(x.seed));
          }
          // A group of one (a tiny bracket) still needs its player's group set.
          B.groupSplit(list.length, cup.group_size).forEach((seeds, g) => seeds.forEach((sd) => db.prepare('UPDATE cup_entries SET grp = ? WHERE id = ?').run(g + 1, bySeed.get(sd))));
        }
        db.prepare(`UPDATE cups SET status = 'running', started_at = ?, stage = ?, swiss_rounds = ? WHERE id = ?`)
          .run(t, cup.format === 'groups' ? 'groups' : null, cup.format === 'swiss' ? (cup.swiss_rounds || B.swissRounds(list.length)) : cup.swiss_rounds, cup.id);
        const c = cupRow(cup.id);
        if (c.format === 'swiss') pairSwiss(c, 1);
        else if (isPairs(c)) {
          // By average, the best meets the lowest; otherwise neighbours in the list meet.
          const ids = list.map((e) => e.id);
          makePairs(c, c.seeding === 'average' ? ids.map((_, i) => (i % 2 ? ids[ids.length - 1 - (i >> 1)] : ids[i >> 1])) : ids, 1);
        }
        else if (c.format === 'heats') makeHeats(c, list.map((e) => e.id), 1);
        else for (const m of matches(cup.id)) check(cupRow(cup.id), m);
      } finally { bulk = false; }
      advance(cupRow(cup.id));
      maybeDone(cupRow(cup.id));
    });
    assignTables(cupRow(cup.id));
    changed(cup.id);
  }
  function insertSpecs(cup, specs, bySeed) {
    const ins = db.prepare(`INSERT INTO cup_matches (cup_id, key, bracket, round, slot, a, b, best_of, win_key, win_side, lose_key, lose_side, reset, grp)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`);
    const side = (x) => (x == null ? null : x.empty ? -1 : x.id != null ? x.id : bySeed.get(x.seed));
    for (const s of specs) ins.run(cup.id, s.key, s.bracket, s.round, s.slot, side(s.a), side(s.b), s.win?.key ?? null, s.win?.side ?? null, s.lose?.key ?? null, s.lose?.side ?? null, s.reset ? 1 : 0, s.grp ?? null);
  }
  /** Swiss: pair round r from the table so far (a bye counts as a win). */
  function pairSwiss(cup, r) {
    const done = matches(cup.id).filter((m) => m.bracket === 'S' && m.status === 'done');
    const played = new Set(done.filter((m) => m.a > 0 && m.b > 0).map((m) => `${m.a}:${m.b}`));
    const hadBye = new Set(done.filter((m) => m.b === -1).map((m) => m.a));
    const table = standings(cup).map((x) => ({ id: x.entryId }));
    const { pairs, bye } = B.swissPair(table, played, hadBye);
    const ins = db.prepare(`INSERT INTO cup_matches (cup_id, key, bracket, round, slot, a, b, best_of) VALUES (?, ?, 'S', ?, ?, ?, ?, 1)`);
    pairs.forEach(([a, b], i) => ins.run(cup.id, `S${r}-${i}`, r, i, a, b));
    if (bye) ins.run(cup.id, `S${r}-${pairs.length}`, r, pairs.length, bye, -1);
    const was = bulk; bulk = true;
    try { for (const m of matches(cup.id).filter((x) => x.bracket === 'S' && x.round === r)) check(cupRow(cup.id), m); } finally { bulk = was; }
  }
  /** Heats: everyone left races in heats of up to heat_size; one heat left is the final. */
  function makeHeats(cup, ids, r) {
    const heats = B.heatSplit(ids, cup.heat_size);
    const t = now();
    const ins = db.prepare(`INSERT INTO cup_matches (cup_id, key, bracket, round, slot, best_of, heat, status, ready_at, note) VALUES (?, ?, 'H', ?, ?, 1, ?, 'ready', ?, ?)`);
    heats.forEach((h, i) => ins.run(cup.id, `H${r}-${i}`, r, i, JSON.stringify(h), t, heats.length === 1 ? 'Final' : null));
  }
  /** Groups then knockout: when every group match is done, the top `advance` of each group go to a bracket. */
  function buildKnockout(cup) {
    const groups = groupTables(cup);
    const tiers = [];
    for (let k = 0; k < cup.advance; k++) {
      const tier = [...groups.values()].map((rows) => rows[k]).filter(Boolean)
        .sort((x, y) => y.points - x.points || y.wins - x.wins || y.diff - x.diff || (x.seed ?? 1e9) - (y.seed ?? 1e9));
      tiers.push(...tier.map((x) => x.entryId));
    }
    db.prepare(`UPDATE cups SET stage = 'knockout' WHERE id = ?`).run(cup.id);
    if (tiers.length < 2) return finalize(cupRow(cup.id));
    const specs = B.build('single', tiers.length).map((s) => ({ ...s, a: s.a?.seed ? { id: tiers[s.a.seed - 1] } : s.a, b: s.b?.seed ? { id: tiers[s.b.seed - 1] } : s.b }));
    insertSpecs(cup, specs, new Map());
    const was = bulk; bulk = true;
    try { for (const m of matches(cup.id).filter((x) => x.bracket === 'W')) check(cupRow(cup.id), m); } finally { bulk = was; }
  }
  /** After any result in an open bracket: start the next stage when this one is finished. */
  function advance(cup) {
    if (!cup || !isOpen(cup) || cup.status !== 'running') return;
    const ms = matches(cup.id);
    if (cup.format === 'groups' && cup.stage === 'groups') {
      if (ms.some((m) => m.bracket === 'G' && m.status !== 'done')) return;
      buildKnockout(cup);
    } else if (cup.format === 'swiss') {
      const r = Math.max(0, ...ms.filter((m) => m.bracket === 'S').map((m) => m.round));
      if (ms.some((m) => m.bracket === 'S' && m.status !== 'done')) return;
      if (r < cup.swiss_rounds) pairSwiss(cup, r + 1);
      if (!ms.length || r >= cup.swiss_rounds) return finalize(cup);
      advance(cupRow(cup.id)); // a round of only byes is already over
    } else if (cup.format === 'heats') {
      const r = Math.max(0, ...ms.filter((m) => m.bracket === 'H').map((m) => m.round));
      const now_ = ms.filter((m) => m.bracket === 'H' && m.round === r);
      if (!now_.length || now_.some((m) => m.status !== 'done')) return;
      if (now_.length === 1) return finalize(cup);
      const next = [];
      for (let k = 0; k < cup.advance; k++) for (const h of now_) { const id = J(h.result, [])[k]; if (id) next.push(id); }
      if (next.length < 2) return finalize(cup);
      makeHeats(cup, next, r + 1);
    }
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
    const deadline = windowed(cup) ? Math.max(t, m.not_before || 0) + cup.match_hours * 3600e3 : null;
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
    if (bulk) return;
    if (atTables(cup)) assignTables(cupRow(cup.id));
    advance(cupRow(cup.id));
    maybeDone(cupRow(cup.id));
  }
  function maybeDone(cup) {
    if (cup.status !== 'running' || ['score', 'swiss', 'heats'].includes(cup.format)) return;
    if (cup.format === 'groups' && cup.stage !== 'knockout') return;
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
    if (!cup || bulk || !atTables(cup) || cup.status !== 'running') return;
    const tables = J(cup.tables, []);
    if (!tables.length) return;
    const all = matches(cup.id);
    const live = all.filter((m) => (m.status === 'ready' || m.status === 'dispute') && m.table_name);
    const used = new Set(live.map((m) => m.table_name));
    const busy = new Set(live.flatMap(sidesOf));
    const waiting = all.filter((m) => m.status === 'ready' && !m.table_name);
    const taken = new Set();
    for (const t of tables) {
      if (used.has(t)) continue;
      // A match the organizer moved to this court goes first; otherwise the next one in order.
      const fits = (m) => !taken.has(m.id) && !sidesOf(m).some((id) => busy.has(id));
      const m = waiting.find((x) => x.want_court === t && fits(x)) || waiting.find((x) => (!x.want_court || !tables.includes(x.want_court)) && fits(x));
      if (!m) continue;
      taken.add(m.id); used.add(t); sidesOf(m).forEach((id) => busy.add(id));
      const ms = cup.match_minutes * 60e3;
      if (!ms) db.prepare('UPDATE cup_matches SET table_name = ? WHERE id = ?').run(t, m.id);
      else if (cup.paused_at) db.prepare('UPDATE cup_matches SET table_name = ?, timer_left = ? WHERE id = ?').run(t, ms, m.id);
      else db.prepare('UPDATE cup_matches SET table_name = ?, timer_ends = ? WHERE id = ?').run(t, now() + ms, m.id);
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
    if (atTables(cup)) {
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

  // ---- Open brackets: results with scores, sets, places and votes ----
  const drawsOk = (cup, m) => ['robin', 'swiss'].includes(cup.format) || m.bracket === 'G';
  /** Turn what someone entered into a result: { winner, a, b, sets, draw }. */
  function resultFrom(cup, m, { winner, scores, sets } = {}) {
    const mode = cup.win_mode;
    if (mode === 'bowl') {
      const pins = [scores?.a, scores?.b].map((x) => (x == null || x === '' ? NaN : Number(x)));
      if (pins.some((x) => !Number.isInteger(x) || x < 0 || x > MAX_PINS)) throw httpError(422, `Type both games, 0 to ${MAX_PINS} pins, without the handicap.`);
      const a = pins[0] + handicapOf(cup, entry(m.a)); const b = pins[1] + handicapOf(cup, entry(m.b));
      if (a !== b) return { winner: a > b ? m.a : m.b, a, b, pins, sets: null, draw: false };
      if (drawsOk(cup, m)) return { winner: 0, a, b, pins, sets: null, draw: true };
      const w = Number(winner);
      if (w !== m.a && w !== m.b) throw httpError(422, `Tied at ${a} with handicap. Have a roll-off, then pick who won it.`);
      return { winner: w, a, b, pins, sets: null, draw: false, rolloff: true };
    }
    if (mode === 'score' && scores) {
      const a = num(scores.a, 0, 1e6, NaN); const b = num(scores.b, 0, 1e6, NaN);
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw httpError(422, 'Type both scores.');
      if (a === b && !drawsOk(cup, m)) throw httpError(422, 'It’s a tie. Play on until someone wins.');
      return { winner: a > b ? m.a : b > a ? m.b : 0, a, b, sets: null, draw: a === b };
    }
    if (mode === 'sets' && Array.isArray(sets)) {
      const need = Math.ceil(cup.sets_best_of / 2);
      const list = sets.map((x) => [num(x?.[0], 0, 1e4, NaN), num(x?.[1], 0, 1e4, NaN)]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
      if (list.some(([x, y]) => x === y)) throw httpError(422, 'A set can’t end in a tie.');
      const aw = list.filter(([x, y]) => x > y).length; const bw = list.length - aw;
      if (list.length > cup.sets_best_of || (aw < need && bw < need) || (aw >= need && bw >= need)) throw httpError(422, `Someone has to win ${need} sets.`);
      return { winner: aw > bw ? m.a : m.b, a: aw, b: bw, sets: list, draw: false };
    }
    const w = Number(winner) || 0;
    if (w && w !== m.a && w !== m.b) throw httpError(422, 'Pick one of the two sides.');
    if (!w && !drawsOk(cup, m)) throw httpError(422, 'Someone has to win this one.');
    return { winner: w, a: null, b: null, sets: null, draw: !w };
  }
  const sameResult = (x, y) => x.winner === y.winner && (x.a ?? null) === (y.a ?? null) && (x.b ?? null) === (y.b ?? null);
  function closeOpen(cup, m, r, note) {
    db.prepare('UPDATE cup_matches SET a_score = ?, b_score = ?, sets = ?, a_pins = ?, b_pins = ? WHERE id = ?').run(r.a ?? null, r.b ?? null, r.sets ? JSON.stringify(r.sets) : null, r.pins?.[0] ?? null, r.pins?.[1] ?? null, m.id);
    if (r.rolloff) note = 'Won the roll-off';
    if (r.draw) return finish(cup, matchById(m.id), null, null, note || 'Draw', true);
    finish(cup, matchById(m.id), r.winner, r.winner === m.a ? m.b : m.a, note);
  }
  /**
   * A result for an open bracket. by: 'manager' (organizer or co-organizer: always closes it),
   * 'scorer' (a scorekeeper link: closes it unless a player said something else), or an entry id
   * (one of the two sides: both have to agree, like at the table; no answer in 3 minutes and it stands).
   */
  function reportOpen(cup, m, by, input) {
    if (cup.status !== 'running') throw httpError(409, 'The bracket isn’t running.');
    if (m.bracket === 'H') {
      if (by !== 'manager' && by !== 'scorer') throw httpError(403, 'The organizer or a scorekeeper enters heat results.');
      return placeHeat(cup, m, input.places);
    }
    if (m.bracket === 'B') throw httpError(409, 'Type the pins on the score sheet.');
    if (!['ready', 'dispute'].includes(m.status)) throw httpError(409, 'That match isn’t being played.');
    if (cup.win_mode === 'vote' && by !== 'manager') throw httpError(409, 'This one is decided by the family vote.');
    const r = resultFrom(cup, m, input);
    if (by === 'manager') return closeOpen(cup, m, r, 'Settled by the organizer');
    const reports = J(m.reports, {});
    if (by === 'scorer') {
      const theirs = Object.entries(reports).filter(([k]) => k !== 'k').map(([, v]) => v);
      reports.k = { ...r, at: now() };
      if (theirs.some((x) => !sameResult(x, r))) { db.prepare(`UPDATE cup_matches SET reports = ?, status = 'dispute' WHERE id = ?`).run(JSON.stringify(reports), m.id); return; }
      db.prepare('UPDATE cup_matches SET reports = ? WHERE id = ?').run(JSON.stringify(reports), m.id);
      return closeOpen(cup, matchById(m.id), r, 'Scorekeeper');
    }
    if (by !== m.a && by !== m.b) throw httpError(403, 'Only the two sides can report this match.');
    reports[by] = { ...r, at: now() };
    const other = reports[by === m.a ? m.b : m.a] || reports.k;
    if (other && sameResult(other, r)) { db.prepare('UPDATE cup_matches SET reports = ? WHERE id = ?').run(JSON.stringify(reports), m.id); return closeOpen(cup, matchById(m.id), r, 'Both confirmed'); }
    db.prepare(`UPDATE cup_matches SET reports = ?, status = ? WHERE id = ?`).run(JSON.stringify(reports), other ? 'dispute' : m.status, m.id);
  }
  /** Places for a heat, first to last: every runner in the heat, each once. */
  function placeHeat(cup, m, places) {
    if (m.status === 'done') throw httpError(409, 'That heat is already in.');
    const heat = J(m.heat, []);
    const order = (Array.isArray(places) ? places : []).map(Number);
    if (order.length !== heat.length || new Set(order).size !== heat.length || order.some((id) => !heat.includes(id))) throw httpError(422, 'Put every runner in the heat in order, first to last.');
    db.prepare(`UPDATE cup_matches SET result = ?, winner = ?, status = 'done', timer_ends = NULL, timer_left = NULL, done_at = ? WHERE id = ?`).run(JSON.stringify(order), order[0], now(), m.id);
    if (bulk) return;
    assignTables(cupRow(cup.id));
    advance(cupRow(cup.id));
  }
  function vote(u, cup, m, side) {
    if (cup.win_mode !== 'vote' || cup.status !== 'running') throw httpError(409, 'This bracket isn’t a vote.');
    if (!mayJoin(u, cup)) throw httpError(403, 'Only family can vote.');
    if (m.status !== 'ready') throw httpError(409, 'Voting on that one is closed.');
    if (side !== 'a' && side !== 'b') throw httpError(422, 'Pick one.');
    db.prepare('INSERT INTO cup_votes (match_id, user_id, side, at) VALUES (?, ?, ?, ?) ON CONFLICT (match_id, user_id) DO UPDATE SET side = excluded.side, at = excluded.at').run(m.id, u.id, side, now());
    changed(cup.id);
  }
  const votesOf = (mid) => {
    const out = { a: 0, b: 0 };
    for (const r of db.prepare('SELECT side, COUNT(*) AS n FROM cup_votes WHERE match_id = ? GROUP BY side').all(mid)) out[r.side] = r.n;
    return out;
  };
  /** A vote closes at its deadline: most votes wins; a tie goes to the higher seed. */
  function closeVote(cup, m) {
    const v = votesOf(m.id);
    const ea = entry(m.a); const eb = entry(m.b);
    const w = v.a !== v.b ? (v.a > v.b ? m.a : m.b) : ((ea?.seed ?? 1e9) <= (eb?.seed ?? 1e9) ? m.a : m.b);
    db.prepare('UPDATE cup_matches SET a_score = ?, b_score = ? WHERE id = ?').run(v.a, v.b, m.id);
    finish(cup, matchById(m.id), w, w === m.a ? m.b : m.a, v.a === v.b ? `Tied ${v.a}-${v.b}, higher seed goes through` : `Family vote ${Math.max(v.a, v.b)}-${Math.min(v.a, v.b)}`);
  }

  // ---- Helpers: co-organizers and scorekeeper links ----
  function addHelper(cup, body = {}) {
    if (!isOpen(cup)) throw httpError(409, 'Helpers are for open brackets.');
    const t = now();
    if (body.role === 'co') {
      const hu = user(Number(body.userId));
      if (!hu || !mayJoin(hu, cup) || hu.role === 'kid') throw httpError(422, 'Pick a grown-up in the family.');
      if (db.prepare(`SELECT 1 FROM cup_helpers WHERE cup_id = ? AND user_id = ? AND role = 'co'`).get(cup.id, hu.id)) return;
      db.prepare(`INSERT INTO cup_helpers (cup_id, role, user_id, name, created_at) VALUES (?, 'co', ?, ?, ?)`).run(cup.id, hu.id, hu.name, t);
    } else {
      const courts = (Array.isArray(body.courts) ? body.courts : []).map((c) => clean(c, 30)).filter((c) => J(cup.tables, []).includes(c));
      const token = auth.randomToken(12);
      db.prepare(`INSERT INTO cup_helpers (cup_id, role, name, token, courts, created_at) VALUES (?, 'scorer', ?, ?, ?, ?)`).run(cup.id, clean(body.name, 30) || 'Scorekeeper', token, JSON.stringify(courts), t);
    }
    changed(cup.id);
  }
  const helperByToken = (token) => (token ? db.prepare(`SELECT * FROM cup_helpers WHERE token = ? AND role = 'scorer'`).get(String(token)) : null);
  const helpersOf = (cup) => db.prepare('SELECT * FROM cup_helpers WHERE cup_id = ? ORDER BY id').all(cup.id)
    .map((h) => ({ id: h.id, role: h.role, name: h.name, userId: h.user_id, courts: J(h.courts, []), link: h.token ? `/k/${h.token}` : null }));
  const scorerMay = (h, m) => { const courts = J(h.courts, []); return !courts.length || (m.table_name && courts.includes(m.table_name)); };

  /** Swap a player who left for someone else (an alternate or a late arrival), in matches not played yet. */
  function swap(cup, outId, inId) {
    if (isTeams(cup)) throw httpError(409, 'Players can’t be swapped in a team cup. A computer covers for anyone who can’t play.');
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
    const { gameId, ref, players = [], endedAt, cupMatch = null } = match;
    if (match.inPerson) return; // online cups are played online
    const ids = new Set(players.filter((p) => p.userId).map((p) => Number(p.userId)));
    if (ids.size < 1) return;
    const cups = db.prepare(`SELECT * FROM cups WHERE status = 'running' AND mode = 'online' AND game_id = ?`).all(gameId);
    for (const cup of cups) {
      if (db.prepare('SELECT 1 FROM cup_seen WHERE cup_id = ? AND ref = ?').get(cup.id, String(ref))) continue;
      const byUser = new Map(entries(cup.id).filter((e) => e.user_id).map((e) => [e.user_id, e]));
      let used = false;
      tx(db, () => {
        if (isTeams(cup)) { used = teamResult(cup, match, cupMatch); return; }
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
  /**
   * A finished game in a team cup. The game says which cup match it was, and at least one of the people who
   * played has to be on one of its teams. One side may have been computers all through (nobody turned up).
   */
  function teamResult(cup, { ref, players = [], endedAt }, matchId) {
    const m = matchId ? matchById(matchId) : null;
    if (!m || m.cup_id !== cup.id || !['ready', 'dispute'].includes(m.status)) return false;
    if ((Number(endedAt) || now()) < (m.ready_at || 0) - 60e3) return false;
    const placeOf = (id) => {
      const on = usersOf(entry(id));
      const got = players.filter((p) => on.includes(Number(p.userId))).map((p) => Number(p.place) || 1);
      return got.length ? Math.min(...got) : null;
    };
    let a = placeOf(m.a); let b = placeOf(m.b);
    if (a == null && b == null) return false;
    a ??= b === 1 ? 2 : 1; b ??= a === 1 ? 2 : 1;
    const games = J(m.games, []);
    games.push({ ref: String(ref), at: now(), a, b });
    db.prepare('UPDATE cup_matches SET games = ? WHERE id = ?').run(JSON.stringify(games), m.id);
    resolveGame(cup, matchById(m.id), a < b ? m.a : b < a ? m.b : 0, a === b ? 'Draw' : null);
    db.prepare('INSERT OR IGNORE INTO cup_seen (cup_id, ref) VALUES (?, ?)').run(cup.id, String(ref));
    return true;
  }
  /** What a team game needs to run a cup match: who is on each side, and the bracket (sync.js POST /v1/cup-match). */
  function forGame(gameId, matchId) {
    const m = matchById(matchId);
    const cup = m && cupRow(m.cup_id);
    if (!cup || !isTeams(cup) || cup.game_id !== gameId || cup.status === 'cancelled') return null;
    const ms = matches(cup.id);
    const totalW = Math.max(0, ...ms.filter((x) => x.bracket === 'W').map((x) => x.round));
    const nameOf = (x) => B.roundName(cup.format, x.bracket, x.round, totalW);
    const rounds = [...new Set(ms.map(nameOf))];
    const side = (id) => { const e = entry(id); return e ? { name: who(e).name, players: who(e).team.map((p) => ({ id: String(p.userId), name: p.name })) } : null; };
    return {
      cup: { id: String(cup.id), name: cup.name, status: cup.status }, matchId: String(m.id), roundName: nameOf(m), rounds,
      matches: ms.map((x) => ({ id: String(x.id), round: rounds.indexOf(nameOf(x)), pos: x.slot, a: side(x.a), b: side(x.b),
        winner: x.winner > 0 ? (x.winner === x.a ? 'a' : 'b') : null, score: x.best_of > 1 ? `${x.a_wins}-${x.b_wins}` : '', ...(x.a === -1 || x.b === -1 ? { bye: true } : {}) })),
    };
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
    const mine = entryOf(entries(cup.id), u.id);
    if (!mine || (m.a !== mine.id && m.b !== mine.id)) throw httpError(403, 'That isn’t your match.');
    if (m.status !== 'ready') throw httpError(409, 'That match isn’t ready.');
    const showed = J(m.showed, {});
    showed[mine.id] = showed[mine.id] || now();
    db.prepare('UPDATE cup_matches SET showed = ? WHERE id = ?').run(JSON.stringify(showed), m.id);
    const opp = entry(m.a === mine.id ? m.b : m.a);
    const g = gameOf(cup.game_id);
    let url = g?.kind === 'plugin' ? `/game/${cup.game_id}` : `/game/${cup.game_id}/play`;
    const pres = opp?.user_id ? friends()?.rawPresence(opp.user_id) : null;
    // A team game keeps a table for each cup match: whoever comes first opens it, everyone else lands there.
    if (isTeams(cup)) url = `/game/${cup.game_id}/play?cup=${m.id}`;
    if (pres && pres.gameId === cup.game_id) {
      if (pres.roomCode) url = `/room/${pres.roomCode}`;
      else if (pres.tableId) url = `/game/${cup.game_id}/play?join=${encodeURIComponent(pres.tableId)}`;
    }
    if (io) for (const id of [...(isTeam(mine) ? usersOf(mine) : []), ...usersOf(opp)]) if (id !== u.id) io.to(`user:${id}`).emit('cup:nudge', { cupId: cup.id, cup: cup.name, game: cup.game_name, from: u.name, matchId: m.id });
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
            if (n >= fewest(cup)) start(cup); else cancel(cup, 'Not enough players signed up');
          }
          continue;
        }
        let moved = false;
        tx(db, () => {
          for (const m of matches(cup.id)) {
            const c = cupRow(cup.id);
            if (m.status === 'pending' && m.not_before && m.not_before <= t && m.a != null && m.b != null) { check(c, m); moved = true; continue; }
            if (isOpen(cup) && cup.win_mode === 'vote' && m.status === 'ready' && m.deadline && m.deadline <= t) { closeVote(c, m); moved = true; continue; }
            if (isOpen(cup) && m.status === 'ready' && m.bracket !== 'H') {
              const rep = J(m.reports, {});
              const keys = Object.keys(rep).filter((k) => k !== 'k');
              if (keys.length === 1 && rep[keys[0]].at + CONFIRM_MS <= t) { closeOpen(c, m, rep[keys[0]], 'No answer in 3 minutes, so it stands'); moved = true; }
              continue;
            }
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
      const rows = db.prepare('SELECT entry_id, round, score, pins FROM cup_scores WHERE cup_id = ?').all(cup.id);
      if (isBowlAll(cup)) {
        const cut = isCut(cup);
        return es.map((e) => {
          const mine = rows.filter((x) => x.entry_id === e.id);
          const last = e.out_round || cup.bowl_round;
          return { entryId: e.id, seed: e.seed, total: mine.reduce((a, x) => a + x.score, 0), rounds: Object.fromEntries(mine.map((x) => [x.round, x.score])),
            pins: Object.fromEntries(mine.map((x) => [x.round, x.pins])), played: mine.length, high: Math.max(0, ...mine.map((x) => x.score)), out: e.out_round, lost: e.lost_round,
            now: mine.find((x) => x.round === last)?.score ?? -1 };
        }).sort((x, y) => (cut ? (y.out ?? 1e9) - (x.out ?? 1e9) || y.now - x.now : y.total - x.total || y.high - x.high) || (x.seed ?? 1e9) - (y.seed ?? 1e9));
      }
      return es.map((e) => {
        const mine = rows.filter((r) => r.entry_id === e.id);
        return { entryId: e.id, seed: e.seed, total: mine.reduce((a, r) => a + r.score, 0), rounds: Object.fromEntries(mine.map((r) => [r.round, r.score])), played: mine.length };
      }).sort((x, y) => y.total - x.total || y.played - x.played || (x.seed ?? 99) - (y.seed ?? 99));
    }
    const all = matches(cup.id);
    const ms = all.filter((m) => m.status === 'done' && m.a > 0 && (m.b > 0 || (m.bracket === 'S' && m.b === -1)) && (cup.format !== 'groups' || m.bracket === 'G'));
    return tableOf(es, ms);
  }
  function tableOf(es, ms) {
    return es.map((e) => {
      let w = 0; let l = 0; let d = 0; let pf = 0; let pa = 0;
      for (const m of ms) {
        if (m.a !== e.id && m.b !== e.id) continue;
        if (m.draw) d++; else if (m.winner === e.id) w++; else l++;
        if (m.a_score != null && m.b_score != null) { pf += m.a === e.id ? m.a_score : m.b_score; pa += m.a === e.id ? m.b_score : m.a_score; }
      }
      return { entryId: e.id, seed: e.seed, wins: w, losses: l, draws: d, points: w + d / 2, for: pf, against: pa, diff: pf - pa };
    }).sort((x, y) => y.points - x.points || y.wins - x.wins || headToHead(ms, x.entryId, y.entryId) || y.diff - x.diff || (x.seed ?? 1e9) - (y.seed ?? 1e9));
  }
  /** Groups then knockout: each group's table, best first. Map group number -> rows. */
  function groupTables(cup) {
    const es = entries(cup.id).filter((e) => e.status === 'in' && e.grp);
    const ms = matches(cup.id).filter((m) => m.bracket === 'G' && m.status === 'done');
    const out = new Map();
    for (const g of [...new Set(es.map((e) => e.grp))].sort((a, b) => a - b)) {
      out.set(g, tableOf(es.filter((e) => e.grp === g), ms.filter((m) => m.grp === g)));
    }
    return out;
  }
  function headToHead(ms, x, y) {
    const m = ms.find((k) => !k.draw && ((k.a === x && k.b === y) || (k.a === y && k.b === x)));
    if (!m) return 0;
    return m.winner === x ? -1 : 1;
  }
  function placings(cup) {
    const out = new Map(); // entryId -> place
    if (cup.format === 'robin' || cup.format === 'score' || cup.format === 'swiss') {
      standings(cup).slice(0, 3).forEach((s, i) => out.set(s.entryId, i + 1));
      return out;
    }
    const ms = matches(cup.id);
    const real = (x) => x != null && x > 0;
    if (cup.format === 'heats') {
      const r = Math.max(0, ...ms.filter((m) => m.bracket === 'H').map((m) => m.round));
      const last = ms.filter((m) => m.bracket === 'H' && m.round === r);
      if (last.length === 1) J(last[0].result, []).forEach((id, i) => out.set(id, i + 1));
      return out;
    }
    if (cup.format === 'single' || cup.format === 'groups') {
      if (!ms.some((m) => m.bracket === 'W')) { standings(cup).slice(0, 3).forEach((s, i) => out.set(s.entryId, i + 1)); return out; }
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
      if (isOpen(cup)) continue; // open brackets give no trophies or points
      const pts = prizes.everyone + (p === 1 ? prizes.first : p === 2 ? prizes.second : p === 3 ? prizes.third : 0);
      const xp = prizes.xp + (p === 1 ? prizes.championXp : 0);
      if (isTeam(e)) db.prepare('UPDATE cup_entries SET place = ? WHERE team_id = ?').run(p, e.id);
      for (const userId of usersOf(e)) {
        if (p) db.prepare('INSERT OR IGNORE INTO cup_trophies (user_id, cup_id, tier, place, at) VALUES (?, ?, ?, ?, ?)').run(userId, cup.id, TIER[p], p, t);
        paid += pts;
        toPay.push({ userId, pts, xp, place: p });
      }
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
      if (feed && ce && !isOpen(cup)) {
        const ppl = [...places].sort((a, b) => a[1] - b[1]).map(([id, p]) => ({ ...who(entry(id)), place: p }));
        try {
          feed.post({ userId: ce.user_id || null, familyId: cup.family_id, kind: cup.mode === 'table' ? 'table-cup' : 'cup', ref: `cup:${cup.id}:win`,
            data: { cupId: cup.id, name: cup.name, game: cup.game_name, winner: who(ce).name, players: entries(cup.id).filter((e) => e.status === (isTeams(cup) ? 'team' : 'in')).length, place: cup.place_name, podium: ppl.slice(0, 3).map((p) => ({ name: p.name, userId: p.userId, place: p.place })), prize: prizes.first } });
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
    for (const id of sidesOf(m)) {
      const e = entry(id);
      for (const userId of usersOf(e)) io.to(`user:${userId}`).emit('cup:ready', { cupId: cup.id, cup: cup.name, game: cup.game_name, mode: cup.mode, table: m.table_name || null, matchId: m.id });
    }
  }
  function changed(cupId) {
    if (io) io.to(`cup:${cupId}`).emit('cup:changed', { cupId: Number(cupId) });
  }

  // ---- What the pages read ----
  function view(cup, { u = null, guest = null } = {}) {
    const es = entries(cup.id);
    const byId = new Map(es.map((e) => [e.id, e]));
    const me = u ? entryOf(es, u.id) : guest;
    const ms = matches(cup.id);
    const totalW = Math.max(0, ...ms.filter((m) => m.bracket === 'W').map((m) => m.round));
    const uc = new Map();
    const bowl = isBowl(cup);
    const whoC = (e) => (bowl && e ? { ...who(e, uc), avg: e.avg, handicap: handicapOf(cup, e), typedHandicap: e.hcp } : who(e, uc));
    const side = (x) => (x == null ? null : x === -1 ? { bye: true } : whoC(byId.get(x)));
    const t = now();
    const open = isOpen(cup);
    const heatsIn = new Map();
    for (const m of ms) if (m.bracket === 'H') heatsIn.set(m.round, (heatsIn.get(m.round) || 0) + 1);
    const myVotes = open && cup.win_mode === 'vote' && u
      ? new Map(db.prepare('SELECT v.match_id, v.side FROM cup_votes v JOIN cup_matches m ON m.id = v.match_id WHERE m.cup_id = ? AND v.user_id = ?').all(cup.id, u.id).map((r) => [r.match_id, r.side]))
      : null;
    const pinsBy = isPairs(cup) ? new Map(db.prepare('SELECT entry_id, round, score, pins FROM cup_scores WHERE cup_id = ?').all(cup.id).map((x) => [`${x.entry_id}:${x.round}`, x])) : null;
    /** A paired group: its bowlers with their scores, and who is through (or tied) so far. */
    const pairView = (m) => {
      const ids = J(m.heat, []);
      const got = new Map(ids.filter((id) => pinsBy.has(`${id}:${m.round}`)).map((id) => [id, pinsBy.get(`${id}:${m.round}`).score]));
      const res = groupResult(m, got);
      return { rows: ids.map((id) => ({ player: whoC(byId.get(id)), score: got.get(id) ?? null, pins: pinsBy.get(`${id}:${m.round}`)?.pins ?? null })),
        winner: m.status === 'done' ? m.winner : res.full ? res.winner : null, tied: m.status === 'done' ? null : res.tied, rolloff: res.rolloff };
    };
    const nameOf = (m) => (m.bracket === 'H' ? (heatsIn.get(m.round) === 1 ? 'Final' : `Heats round ${m.round}`)
      : B.roundName(cup.format === 'groups' ? 'single' : cup.format, m.bracket, m.round, totalW));
    const mv = (m) => ({
      id: m.id, key: m.key, bracket: m.bracket, round: m.round, slot: m.slot, roundName: nameOf(m),
      ...(open ? {
        aScore: m.a_score, bScore: m.b_score, ...(bowl ? { aPins: m.a_pins, bPins: m.b_pins } : {}), sets: m.sets ? J(m.sets, null) : null, group: m.grp, wantCourt: m.want_court,
        ...(m.bracket === 'B' ? { pair: pairView(m) } : {}),
        heat: m.bracket === 'H' ? J(m.heat, []).map((id) => whoC(byId.get(id))) : null,
        result: m.bracket === 'H' && m.result ? J(m.result, []) : null,
        votes: cup.win_mode === 'vote' ? { ...votesOf(m.id), mine: myVotes?.get(m.id) || null } : null,
      } : {}),
      a: side(m.a), b: side(m.b), aWins: m.a_wins, bWins: m.b_wins, bestOf: m.best_of, winner: m.winner, draw: !!m.draw,
      status: m.status, table: m.table_name, timerEnds: m.timer_ends, timerLeft: m.timer_left, deadline: m.deadline, notBefore: m.not_before,
      reports: Object.fromEntries(Object.entries(J(m.reports, {})).map(([k, v]) => [k, v.winner])), showed: Object.keys(J(m.showed, {})).map(Number),
      note: m.note, readyAt: m.ready_at, doneAt: m.done_at,
      mine: !!me && (m.a === me.id || m.b === me.id || (m.bracket === 'H' && J(m.heat, []).includes(me.id))),
    });
    const mineOpen = me ? ms.filter((m) => (m.a === me.id || m.b === me.id) && ['ready', 'dispute', 'pending'].includes(m.status) && m.a !== -1 && m.b !== -1) : [];
    const next = mineOpen.find((m) => m.status !== 'pending') || mineOpen[0] || null;
    let opponent = null;
    if (next && cup.mode === 'online') {
      const oe = byId.get(next.a === me.id ? next.b : next.a);
      // Against a team, whoever of them is closest to playing speaks for it.
      const on = usersOf(oe).map((id) => ({ id, p: friends()?.rawPresence(id) }))
        .sort((x, y) => (y.p?.gameId === cup.game_id) - (x.p?.gameId === cup.game_id) || (x.p?.status === 'offline' || !x.p) - (y.p?.status === 'offline' || !y.p))[0];
      if (on) {
        const { p } = on;
        opponent = { userId: on.id, status: p?.status || 'offline', here: p?.gameId === cup.game_id, tableId: p?.gameId === cup.game_id ? p.tableId || null : null, roomCode: p?.gameId === cup.game_id ? p.roomCode || null : null };
      }
    }
    const creator = user(cup.created_by);
    const g = cup.game_id ? gameOf(cup.game_id) : null;
    return {
      id: cup.id, name: cup.name, mode: cup.mode, gameId: cup.game_id, gameName: cup.game_name, gameIcon: g?.icon || null, gameColors: g?.cover?.colors || null,
      format: cup.format, size: cup.size, access: cup.access, seeding: cup.seeding, bestOf: cup.best_of, finalBestOf: cup.final_best_of,
      teamSize: cup.team_size,
      matchHours: cup.match_hours, matchMinutes: cup.match_minutes, scoreRounds: cup.score_rounds, tables: J(cup.tables, []), placeName: cup.place_name,
      code: open || canManage(u, cup) || me || (u && u.family_id === cup.family_id) ? showCode(cup.code) : null,
      ...(open ? {
        icon: cup.icon, winMode: cup.win_mode, pointsTo: cup.points_to, setsBestOf: cup.sets_best_of, teamSize: cup.team_size, groupSize: cup.group_size,
        advance: cup.advance, heatSize: cup.heat_size, swissRounds: cup.swiss_rounds, ...(bowl ? { hcpBase: cup.hcp_base, hcpPct: cup.hcp_pct, everyone: isBowlAll(cup), bowlKeep: cup.bowl_keep, bowlRound: cup.bowl_round, losers: !!cup.losers } : {}), stage: cup.stage, signupOpen: !!cup.signup_open,
        announce: cup.announce ? { text: cup.announce, at: cup.announce_at } : null, publicPath: cup.code ? `/b/${cup.code}` : null,
        count: es.filter((e) => e.status === 'in').length,
        groups: cup.format === 'groups' && cup.status !== 'signup' ? [...groupTables(cup)].map(([g, rows]) => ({ group: g, rows: rows.map((r) => ({ ...r, player: whoC(byId.get(r.entryId)) })) })) : null,
        helpers: canManage(u, cup) ? helpersOf(cup) : null,
      } : {}),
      prizes: { ...DEFAULT_PRIZES, ...J(cup.prizes, {}) }, status: cup.status, paused: !!cup.paused_at,
      signupCloses: cup.signup_closes, startsAt: cup.starts_at, startedAt: cup.started_at, finishedAt: cup.finished_at, createdAt: cup.created_at,
      organizer: creator ? { id: creator.id, name: creator.name } : null, familyId: cup.family_id,
      champion: cup.champion ? whoC(byId.get(cup.champion)) : null,
      entries: es.filter((e) => !['out', 'team'].includes(e.status) && (e.status !== 'pending' || canManage(u, cup) || (guest && guest.id === e.id))).map(whoC),
      matches: ms.map(mv),
      standings: ['robin', 'score', 'swiss'].includes(cup.format) ? standings(cup).map((s) => ({ ...s, player: whoC(byId.get(s.entryId)) })) : null,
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
    const ppl = es.filter((e) => e.user_id ? ['in', 'team'].includes(e.status) : e.status === 'in' && !isTeam(e));
    const live = ms.filter((m) => m.status === 'ready' && (cup.mode === 'table' ? m.table_name : J(m.showed, {}) && Object.keys(J(m.showed, {})).length)).length;
    const open = ms.filter((m) => m.status !== 'done');
    const round = open.length ? B.roundName(cup.format, open[0].bracket, open[0].round, Math.max(0, ...ms.filter((m) => m.bracket === 'W').map((m) => m.round))) : null;
    return {
      id: cup.id, name: cup.name, mode: cup.mode, gameId: cup.game_id, gameName: cup.game_name, gameIcon: g?.icon || null, gameColors: g?.cover?.colors || null,
      format: cup.format, size: cup.size, status: cup.status, access: cup.access, seeding: cup.seeding, placeName: cup.place_name,
      players: ppl.slice(0, 12).map((e) => who(e)), count: ppl.length, teamSize: cup.team_size,
      checkedIn: es.filter((e) => e.status === 'in' && e.checked_in).length,
      startsAt: cup.starts_at, signupCloses: cup.signup_closes, startedAt: cup.started_at, finishedAt: cup.finished_at, matchHours: cup.match_hours,
      prizes: { ...DEFAULT_PRIZES, ...J(cup.prizes, {}) }, champion: cup.champion ? who(entry(cup.champion)) : null,
      joined: !!me && me.status !== 'out', round, live, icon: cup.icon || null, winMode: cup.win_mode, bowlRound: isCut(cup) ? cup.bowl_round : null,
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

  // ---- Export: a spreadsheet of entries, standings and every match ----
  function exportCsv(cup) {
    const csv = (v) => { const x = String(v ?? ''); return /[",\n]/.test(x) || /^[=+\-@]/.test(x) ? `"${x.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : x; };
    const line = (a) => a.map(csv).join(',');
    const es = entries(cup.id).filter((e) => e.status === 'in');
    const byId = new Map(es.map((e) => [e.id, e]));
    const nm = (id) => (id === -1 ? 'Bye' : who(byId.get(id) || entry(id))?.name || '');
    const st = new Map(tableOf(es, matches(cup.id).filter((m) => m.status === 'done' && m.a > 0 && m.b > 0)).map((r) => [r.entryId, r]));
    const bowl = isBowl(cup);
    const out = [line(['Place', 'Seed', 'Name', 'Members', 'Group', 'Won', 'Lost', 'Drawn', 'Points for', 'Points against', ...(bowl ? ['Average', 'Handicap'] : [])])];
    for (const e of es.slice().sort((x, y) => (x.place ?? 1e9) - (y.place ?? 1e9) || (x.seed ?? 1e9) - (y.seed ?? 1e9))) {
      const r = st.get(e.id) || {};
      out.push(line([e.place ?? '', e.seed ?? '', who(e).name, e.members || '', e.grp || '', r.wins ?? 0, r.losses ?? 0, r.draws ?? 0, r.for ?? 0, r.against ?? 0, ...(bowl ? [e.avg ?? '', handicapOf(cup, e)] : [])]));
    }
    if (isBowlAll(cup)) {
      const rds = Array.from({ length: cup.score_rounds }, (_, i) => i + 1);
      out.push('', line(['Bowler', 'Handicap', ...rds.flatMap((n) => [`Round ${n} pins`, `Round ${n} total`]), 'Total']));
      for (const x of standings(cup)) out.push(line([nm(x.entryId), handicapOf(cup, byId.get(x.entryId)), ...rds.flatMap((n) => [x.pins[n] ?? '', x.rounds[n] ?? '']), x.total]));
      return out.join('\n') + '\n';
    }
    out.push('', line(['Round', 'Match', 'Court', 'Side A', 'Side B', 'Score A', 'Score B', 'Winner', 'Note', ...(bowl ? ['Pins A', 'Pins B'] : [])]));
    const v = view(cup, {});
    for (const m of v.matches) {
      if (m.bracket === 'H') { out.push(line([m.roundName, m.key, m.table || '', (m.result || m.heat.map((p) => p.entryId)).map(nm).join(' > '), '', '', '', m.result ? nm(m.result[0]) : '', m.note || ''])); continue; }
      out.push(line([m.roundName, m.key, m.table || '', m.a?.bye ? 'Bye' : m.a?.name || '', m.b?.bye ? 'Bye' : m.b?.name || '', m.aScore ?? (m.status === 'done' ? m.aWins : ''), m.bScore ?? (m.status === 'done' ? m.bWins : ''), m.winner > 0 ? nm(m.winner) : m.draw ? 'Draw' : '', m.note || '', ...(bowl ? [m.aPins ?? '', m.bPins ?? ''] : [])]));
    }
    return out.join('\n') + '\n';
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
      .map((g) => ({ id: g.id, name: g.name, icon: g.icon || null, players: g.players, score: !!scoreStat(g) && !g.teams, team: g.teams?.size || 1 })),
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

  // ---- Open brackets: the public page (view only, no account) and scorekeeper links ----
  const openByCode = (code) => {
    const cup = db.prepare(`SELECT * FROM cups WHERE code = ? AND mode = 'open' AND status != 'cancelled'`).get(normCode(code));
    if (!cup) throw httpError(404, 'No bracket with that link.');
    return cup;
  };
  router.get('/cups/public/:code', wrap((req) => {
    const cup = openByCode(req.params.code);
    const v = view(cup, { u: req.user && canSee(req.user, cup) ? req.user : null });
    return { ...v, helpers: null, public: true };
  }));
  router.post('/cups/public/:code/signup', wrap((req) => {
    const cup = openByCode(req.params.code);
    if (cup.status !== 'signup' || !cup.signup_open) throw httpError(409, 'Sign-ups for this bracket are closed.');
    const waiting = db.prepare(`SELECT COUNT(*) AS n FROM cup_entries WHERE cup_id = ? AND status = 'pending'`).get(cup.id).n;
    if (waiting >= 500) throw httpError(429, 'Lots of people are waiting to be let in. Try again soon.');
    const list = isBowl(cup) ? parseBowlers([{ name: req.body?.name, avg: req.body?.avg }]) : parseNames([{ name: req.body?.name, members: req.body?.members }]);
    if (!list.length) throw httpError(422, 'Type a name.');
    if (db.prepare('SELECT 1 FROM cup_entries WHERE cup_id = ? AND lower(guest_name) = lower(?)').get(cup.id, list[0].name)) throw httpError(409, 'That name is already in. Add something to tell you apart.');
    addOpenEntries(cup, list, { status: 'pending' });
    changed(cup.id);
    return { ok: true };
  }));
  router.get('/cups/keeper/:token', wrap((req) => {
    const h = helperByToken(req.params.token);
    const cup = h && cupRow(h.cup_id);
    if (!cup || cup.status === 'cancelled') throw httpError(404, 'This scorekeeper link has been turned off.');
    return { ...view(cup, {}), helpers: null, keeper: { name: h.name, courts: J(h.courts, []) } };
  }));
  router.post('/cups/keeper/:token/matches/:mid/report', wrap((req) => {
    const h = helperByToken(req.params.token);
    const cup = h && cupRow(h.cup_id);
    if (!cup) throw httpError(404, 'This scorekeeper link has been turned off.');
    const m = loadMatch(cup, req.params.mid);
    if (!scorerMay(h, m)) throw httpError(403, 'That match isn’t on your courts.');
    tx(db, () => reportOpen(cup, m, 'scorer', req.body || {}));
    changed(cup.id);
    return { ...view(cupRow(cup.id), {}), helpers: null, keeper: { name: h.name, courts: J(h.courts, []) } };
  }));

  // The QR code on the TV and the event desk: it opens /e/<code> on a phone.
  router.get('/cups/:id/qr.svg', (req, res) => {
    try {
      const { cup } = loadCup(req);
      if (!cup.code) return res.status(404).end();
      const qr = qrcode(0, 'M');
      qr.addData(`${req.protocol}://${req.get('host')}/${cup.mode === 'open' ? 'b' : 'e'}/${cup.code}`);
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
    if (isBowlAll(cup)) finishBowlAll(cup);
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
    const manager = !!req.user && canManage(req.user, cup) && (req.body?.asOrganizer || ![m.a, m.b].some((id) => usersOf(entry(id)).includes(req.user.id)));
    const mine = guest || (req.user ? entries(cup.id).find((e) => e.user_id === req.user.id) : null);
    if (isOpen(cup)) {
      const asManager = !!req.user && canManage(req.user, cup) && (req.body?.asOrganizer || !mine || (mine.id !== m.a && mine.id !== m.b));
      tx(db, () => reportOpen(cup, m, asManager ? 'manager' : mine?.id, req.body || {}));
      changed(cup.id);
    } else tx(db, () => report(cup, m, mine?.id, req.body?.winner, { manager }));
    return view(cupRow(cup.id), { u: req.user, guest });
  }));
  router.post('/cups/:id/matches/:mid/vote', auth.requireUser, wrap((req) => { const { cup } = loadCup(req); vote(req.user, cup, loadMatch(cup, req.params.mid), req.body?.side); return { ok: true }; }));
  router.post('/cups/:id/matches/:mid/close', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    const m = loadMatch(cup, req.params.mid);
    if (cup.win_mode !== 'vote' || m.status !== 'ready') throw httpError(409, 'Only an open vote can be closed.');
    tx(db, () => closeVote(cup, m));
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/matches/:mid/court', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    const m = loadMatch(cup, req.params.mid);
    if (m.status !== 'ready' || m.table_name) throw httpError(409, 'Only a match that is waiting can move.');
    const court = req.body?.court ? clean(req.body.court, 30) : null;
    if (court && !J(cup.tables, []).includes(court)) throw httpError(422, 'No court with that name.');
    db.prepare('UPDATE cup_matches SET want_court = ? WHERE id = ?').run(court, m.id);
    assignTables(cupRow(cup.id));
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/entries', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    // Everyone bowls: late arrivals can still join while round one is open.
    const late = isBowlAll(cup) && cup.status === 'running' && !(isCut(cup) && cup.bowl_round > 1);
    if (!isOpen(cup) || (cup.status !== 'signup' && !late)) throw httpError(409, 'Add names before the bracket starts.');
    const ids = tx(db, () => {
      const added = addOpenEntries(cup, isBowl(cup) ? parseBowlers(req.body?.bowlers || req.body?.names) : parseNames(req.body?.names), { userIds: req.body?.family || [] });
      if (late && isPairs(cup)) lateToPairs(cup, added);
      return added;
    });
    if (cup.seeding === 'manual') {
      const max = db.prepare('SELECT COALESCE(MAX(seed), 0) AS n FROM cup_entries WHERE cup_id = ?').get(cup.id).n;
      ids.forEach((eid, i) => db.prepare('UPDATE cup_entries SET seed = ? WHERE id = ?').run(max + i + 1, eid));
    }
    changed(cup.id);
    return { ok: true, added: ids.length };
  }));
  // Bowling: a bowler's average or handicap (empty handicap = worked out from the average), and the rule.
  router.post('/cups/:id/entries/:entryId/bowler', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    const e = entry(Number(req.params.entryId));
    if (!e || e.cup_id !== cup.id) throw httpError(404, 'No such bowler.');
    tx(db, () => setBowler(cup, e, req.body || {}));
    changed(cup.id);
    return { ok: true, handicap: handicapOf(cup, entry(e.id)) };
  }));
  // Everyone bowls: close the round (top half moves on), go back one, or add a game.
  const roundRoute = (path, fn) => router.post(`/cups/:id/${path}`, auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    tx(db, () => fn(cup, req.body || {}));
    changed(cup.id);
    return { ok: true };
  }));
  roundRoute('close-round', (cup, body) => closeRound(cup, { skipMissing: !!body.skipMissing }));
  roundRoute('reopen-round', reopenRound);
  roundRoute('add-round', addRound);
  roundRoute('rolloff', (cup, body) => rolloff(cup, loadMatch(cup, body.matchId), body.winner));
  router.post('/cups/keeper/:token/rolloff', wrap((req) => {
    const h = helperByToken(req.params.token);
    const cup = h && cupRow(h.cup_id);
    if (!cup) throw httpError(404, 'This scorekeeper link has been turned off.');
    rolloff(cup, loadMatch(cup, req.body?.matchId), req.body?.winner);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/keeper/:token/scores', wrap((req) => {
    const h = helperByToken(req.params.token);
    const cup = h && cupRow(h.cup_id);
    if (!cup) throw httpError(404, 'This scorekeeper link has been turned off.');
    const e = entry(Number(req.body?.entryId));
    if (!isBowlAll(cup) || !e || e.cup_id !== cup.id) throw httpError(404, 'No such bowler.');
    setPins(cup, e, req.body?.round, req.body?.pins);
    return { ok: true };
  }));
  router.post('/cups/:id/handicap', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    if (!isBowl(cup) || cup.status !== 'signup') throw httpError(409, 'The handicap rule is set before the first game.');
    db.prepare('UPDATE cups SET hcp_base = ?, hcp_pct = ? WHERE id = ?').run(optInt(req.body?.base, 100, 300, 'The base average') ?? HCP_BASE, optInt(req.body?.pct, 0, 100, 'The handicap percent') ?? HCP_PCT, cup.id);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/helpers', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); addHelper(cup, req.body || {}); return { ok: true, helpers: helpersOf(cup) }; }));
  router.post('/cups/:id/helpers/:hid/remove', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    db.prepare('DELETE FROM cup_helpers WHERE id = ? AND cup_id = ?').run(Number(req.params.hid), cup.id);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/announce', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    const text = clean(req.body?.text, 200);
    db.prepare('UPDATE cups SET announce = ?, announce_at = ? WHERE id = ?').run(text || null, text ? now() : null, cup.id);
    changed(cup.id);
    return { ok: true };
  }));
  router.post('/cups/:id/signup-open', auth.requireUser, wrap((req) => {
    const { cup } = loadCup(req, { manage: true });
    db.prepare('UPDATE cups SET signup_open = ? WHERE id = ?').run(req.body?.open ? 1 : 0, cup.id);
    changed(cup.id);
    return { ok: true };
  }));
  router.get('/cups/:id/export.csv', (req, res) => {
    try {
      const { cup } = loadCup(req);
      res.type('text/csv').set('Content-Disposition', `attachment; filename="${cup.name.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'bracket'}.csv"`).send(exportCsv(cup));
    } catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong.' }); }
  });
  router.post('/cups/:id/matches/:mid/play', auth.requireUser, wrap((req) => { const { cup } = loadCup(req); return play(req.user, cup, loadMatch(cup, req.params.mid)); }));
  router.post('/cups/:id/matches/:mid/time', auth.requireUser, wrap((req) => { const { cup } = loadCup(req, { manage: true }); addTime(cup, loadMatch(cup, req.params.mid), req.body?.minutes ?? 5); return { ok: true }; }));
  router.post('/cups/:id/scores', wrap((req) => {
    const { cup, guest } = loadCup(req);
    const e = entry(Number(req.body?.entryId));
    if (!e || e.cup_id !== cup.id) throw httpError(404, 'No such player.');
    const self = (guest && guest.id === e.id) || (req.user && e.user_id === req.user.id);
    if (!self && !canManage(req.user, cup)) throw httpError(403, 'You can only enter your own score.');
    if (cup.mode === 'online' && !canManage(req.user, cup)) throw httpError(409, 'Online scores come from the game.');
    if (isBowlAll(cup)) setPins(cup, e, req.body?.round, req.body?.pins);
    else setScore(cup, e, req.body?.round, req.body?.score);
    return { ok: true };
  }));

  const timer = setInterval(tick, 15e3);
  timer.unref?.();

  return {
    router, onMatch, forGame, tick, start, finalize, view, listFor, create, join, report, guestJoin, approveGuest, swap, play, pause, budget, standings, trophiesOf,
    reportOpen: (cupId, matchId, by, input) => { const cup = cupRow(cupId); tx(db, () => reportOpen(cup, matchById(matchId), by, input)); changed(cupId); },
    vote: (u, cupId, matchId, side) => vote(u, cupRow(cupId), matchById(matchId), side), addHelper: (cupId, body) => addHelper(cupRow(cupId), body),
    setPins: (cupId, entryId, round, pins) => setPins(cupRow(cupId), entry(entryId), round, pins), closeRound: (cupId, o) => tx(db, () => closeRound(cupRow(cupId), o)),
    rolloff: (cupId, matchId, winner) => rolloff(cupRow(cupId), matchById(matchId), winner), lateBowlers: (cupId, names) => tx(db, () => lateToPairs(cupRow(cupId), addOpenEntries(cupRow(cupId), parseBowlers(names)))),
    reopenRound: (cupId) => tx(db, () => reopenRound(cupRow(cupId))), addRound: (cupId) => addRound(cupRow(cupId)), finishBowlAll: (cupId) => finishBowlAll(cupRow(cupId)),
    setBowler: (cupId, entryId, body) => { tx(db, () => setBowler(cupRow(cupId), entry(entryId), body)); changed(cupId); },
    exportCsv: (cupId) => exportCsv(cupRow(cupId)), groupTables: (cupId) => groupTables(cupRow(cupId)),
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

const NAME_COLORS = ['#1D4ED8', '#BE185D', '#047857', '#7C3AED', '#B45309', '#0E7490', '#B91C1C', '#4D7C0F', '#6D28D9', '#0369A1'];
function nameColor(n) {
  let h = 0;
  for (const ch of String(n || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return NAME_COLORS[h % NAME_COLORS.length];
}
function cookie(req, name) {
  const all = auth.parseCookies(req.headers.cookie || '');
  return all[name] || null;
}
function httpError(status, message) { return Object.assign(new Error(message), { status }); }

module.exports = { createTournaments, DEFAULT_PRIZES, DEFAULT_BUDGET };

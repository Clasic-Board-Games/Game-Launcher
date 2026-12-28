'use strict';
// The rank ladder every ranked game shares (docs/RANKS.md): Iron 4 up to Diamond 1, then Master,
// Grandmaster and Challenger. Each game has its own ladder (key = game id) and there is one
// `overall` ladder across all of them. A ladder position is one number of points: 100 per level,
// 400 per tier, so Iron 4 starts at 0, Gold 4 at 1200 and Master at 2800.
//
// OpenSkill (server/skill.js) keeps running underneath. It places new players and it still rates each
// mode of a game (Classic, Quick...) on the game's own ladder pages.
const skill = require('./skill');
const { tx } = require('./db');

const TIERS = [
  { id: 'iron', name: 'Iron', color: '#6B7079', textColor: '#FFFFFF' },
  { id: 'bronze', name: 'Bronze', color: '#A9531D', textColor: '#FFFFFF' },
  { id: 'silver', name: 'Silver', color: '#C6D0DE', textColor: '#1F2340' },
  { id: 'gold', name: 'Gold', color: '#F5B83D', textColor: '#1F2340' },
  { id: 'platinum', name: 'Platinum', color: '#7FD6DB', textColor: '#1F2340' },
  { id: 'emerald', name: 'Emerald', color: '#13824A', textColor: '#FFFFFF' },
  { id: 'diamond', name: 'Diamond', color: '#4460D8', textColor: '#FFFFFF' },
];
const TOP = {
  master: { id: 'master', name: 'Master', color: '#7A2FD0', textColor: '#FFFFFF' },
  grandmaster: { id: 'grandmaster', name: 'Grandmaster', color: '#B81025', textColor: '#FFFFFF' },
  challenger: { id: 'challenger', name: 'Challenger', color: '#07285F', textColor: '#FFD35C' },
};
const PER_LEVEL = 100;
const PER_TIER = 400;
const MASTER = TIERS.length * PER_TIER; // 2800
const PLACEMENT_GAMES = 3;
const PLACEMENT_CAP = 1200; // placement games can't put a new player above Gold 4
const CHALLENGER_SEATS = 3;
const GRANDMASTER_SEATS = 5;

/** Does this game use the ladder? Games ranked by a stat, and co-op games (ranking.badges: false), don't. */
const usesRanks = (manifest) => manifest.ranking?.type === 'openskill' && manifest.ranking.badges !== false;

/** The badge for a number of points. `seat` is the position among the Masters (1 = best), if any. */
function badgeFor(points, seat = null) {
  const total = Math.max(0, Math.round(points));
  let tier; let level = null; let within; let label;
  if (total >= MASTER) {
    tier = seat && seat <= CHALLENGER_SEATS ? TOP.challenger : seat && seat <= CHALLENGER_SEATS + GRANDMASTER_SEATS ? TOP.grandmaster : TOP.master;
    within = total - MASTER;
    label = tier.name;
  } else {
    tier = TIERS[Math.floor(total / PER_TIER)];
    level = 4 - Math.floor((total % PER_TIER) / PER_LEVEL);
    within = total % PER_LEVEL;
    label = `${tier.name} ${level}`;
  }
  const file = level ? `${tier.id}-${level}` : tier.id;
  return {
    placed: true, tier: tier.id, level, label, points: within, total, color: tier.color, textColor: tier.textColor,
    icon: `/ranks/m-${file}.webp`, badge: `/ranks/b-${file}.webp`, still: `/ranks/s-${file}.webp`,
  };
}
const unranked = (games = 0) => ({
  placed: false, tier: null, level: null, label: 'Unranked', points: 0, total: null, color: '#E5E7EB', textColor: '#1F2340',
  icon: null, badge: null, still: null, placement: { played: Math.min(games, PLACEMENT_GAMES), of: PLACEMENT_GAMES },
});

/** Points for finishing `place` (1 = first) of `n`, when everyone has the same rank. Only last place loses. */
function basePoints(n, place) {
  if (place === n) return -15;
  if (n === 2) return 22;
  return Math.max(2, Math.round(25 - 30 * ((place - 1) / (n - 1)) ** 0.8));
}

/** Where an OpenSkill rating (1200 = brand new) lands on the ladder. */
const pointsFromRating = (r) => Math.max(0, Math.min(MASTER - 1, Math.round((r - 1000) * 1.6)));

const row = (db, userId, key) => db.prepare('SELECT * FROM rank_points WHERE user_id = ? AND key = ?').get(userId, key) || null;

/** The OpenSkill rating that places a player: on a game's ladder, the mode they have played most. */
function seedRating(db, userId, key) {
  const r = key === skill.OVERALL ? skill.summary(db, userId, key)
    : db.prepare('SELECT * FROM skill_ratings WHERE user_id = ? AND key LIKE ? ORDER BY games DESC, updated_at DESC LIMIT 1').get(userId, `${key}:%`);
  return r ? (r.rating ?? skill.display(r)) : skill.START;
}

/** Where a player stands on a ladder in points, whether or not they are placed yet. For drawing even teams. */
const strengthOf = (db, userId, key) => row(db, userId, key)?.points ?? pointsFromRating(seedRating(db, userId, key));

/** People who are Master or better on a ladder, best first: { userId: seat }. */
function masterSeats(db, key) {
  const rows = db.prepare(`SELECT r.user_id FROM rank_points r JOIN users u ON u.id = r.user_id
    WHERE r.key = ? AND r.points >= ? AND u.status = 'active' AND u.disabled = 0 ORDER BY r.points DESC, r.updated_at, r.user_id`).all(key, MASTER);
  return new Map(rows.map((r, i) => [r.user_id, i + 1]));
}
const view = (r, seats) => (!r ? unranked(0) : r.points == null ? unranked(r.games) : badgeFor(r.points, seats.get(r.user_id)));

/** One player's badge on a ladder (a game id, or 'overall'). */
const rankOf = (db, userId, key) => view(row(db, userId, key), masterSeats(db, key));

/** Everyone's badge on a ladder: Map of user id to badge. Players who never played it are left out. */
function ranksOn(db, key) {
  const seats = masterSeats(db, key);
  return new Map(db.prepare('SELECT * FROM rank_points WHERE key = ?').all(key).map((r) => [r.user_id, view(r, seats)]));
}

/**
 * Move one ladder after a ranked match. `entries` is [{ userId, place }], people only (ties share a place).
 * In a team game every entry also has a `team`: partners get the same points for the same result, and the
 * comparison is between the teams' average ranks. Call it after
 * skill.rateMatch, inside the same transaction. Needs at least two people, or two teams with people in them.
 * Returns [{ userId, before, after, delta, change }]: before/after are badges, delta is null while
 * placing, and change is 'placed', 'tier-up', 'level-up', 'level-down' or null.
 */
function applyMatch(db, key, entries) {
  if (entries.length < 2) return [];
  const teams = skill.teamsOf(entries);
  if (teams && teams.length < 2) return [];
  const now = Date.now();
  // In a team game a side is a team; otherwise everyone is their own side.
  const sides = teams || entries.map((_, i) => [i]);
  const sideOf = entries.map((_, i) => sides.findIndex((side) => side.includes(i)));
  const n = sides.length;
  const seatsBefore = masterSeats(db, key);
  const rows = entries.map((e) => row(db, e.userId, key));
  const strength = entries.map((e) => strengthOf(db, e.userId, key));
  const power = sides.map((side) => side.reduce((a, i) => a + strength[i], 0) / side.length);
  const places = sides.map((side) => Math.min(...side.map((i) => entries[i].place)));
  const save = db.prepare(`INSERT INTO rank_points (user_id, key, points, peak, games, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, key) DO UPDATE SET points = excluded.points, peak = excluded.peak, games = excluded.games, updated_at = excluded.updated_at`);
  const deltas = entries.map((e, i) => {
    const games = (rows[i]?.games || 0) + 1;
    if (rows[i]?.points == null) {
      const points = games >= PLACEMENT_GAMES ? Math.min(PLACEMENT_CAP, strength[i]) : null;
      save.run(e.userId, key, points, points, games, now);
      return null;
    }
    // People who tie share the average of the places they cover.
    const me = sideOf[i];
    const ahead = places.filter((p) => p < places[me]).length;
    const tied = places.filter((p) => p === places[me]).length;
    let base = 0;
    for (let k = 1; k <= tied; k++) base += basePoints(n, ahead + k) / tied;
    if (teams && e.leftEarly) base = basePoints(n, n); // leaving is a loss, even when the team went on to win
    // Up to 10 more or fewer points for how strong the others are: one point per level of difference.
    const others = power.reduce((a, s, j) => (j === me ? a : a + s), 0) / (n - 1);
    let delta = Math.round(base + Math.max(-10, Math.min(10, (others - power[me]) / PER_LEVEL)));
    if (tied < n) delta = base > 0 ? Math.max(1, delta) : Math.min(-1, delta);
    // A tier you reached is yours to keep: levels can drop, tiers can't.
    const { points, peak } = rows[i];
    const floor = Math.min(MASTER, Math.floor(peak / PER_TIER) * PER_TIER);
    const next = Math.max(floor, points + delta);
    save.run(e.userId, key, next, Math.max(peak, next), games, now);
    return next - points;
  });
  const seats = masterSeats(db, key);
  return entries.map((e, i) => {
    const before = view(rows[i], seatsBefore);
    const after = rankOf(db, e.userId, key);
    return { userId: e.userId, before, after, delta: deltas[i], change: changeOf(before, after), seat: seats.get(e.userId) || null };
  });
}
/** A player's stored place on a ladder (null when they have none), to give back later with undoMatch. */
function snapshot(db, userId, key) {
  const r = row(db, userId, key);
  return r && { points: r.points, peak: r.peak, games: r.games };
}
/**
 * Take one match back out of a ladder. `before` and `after` are snapshots around it. With nothing played since,
 * the badge goes back exactly (a tier won in that match included); otherwise only that match's points come off.
 */
function undoMatch(db, userId, key, before, after) {
  const now = snapshot(db, userId, key);
  if (!now || !after) return;
  let next;
  if (now.points === after.points && now.peak === after.peak && now.games === after.games) next = before || { points: null, peak: null, games: 0 };
  else {
    const games = now.games - 1;
    next = { points: now.points, peak: now.peak, games };
    if (games < PLACEMENT_GAMES) next.points = next.peak = null;
    else if (before?.points != null && after.points != null) {
      const delta = after.points - before.points;
      next.points = Math.max(0, now.points - delta);
      next.peak = Math.max(next.points, now.peak > after.peak ? now.peak - Math.max(0, delta) : Math.min(now.peak, before.peak));
    }
  }
  if (next.games <= 0) db.prepare('DELETE FROM rank_points WHERE user_id = ? AND key = ?').run(userId, key);
  else db.prepare('UPDATE rank_points SET points = ?, peak = ?, games = ? WHERE user_id = ? AND key = ?').run(next.points, next.peak, next.games, userId, key);
}
const ORDER = [...TIERS.map((t) => t.id), 'master', 'grandmaster', 'challenger'];
function changeOf(before, after) {
  if (!after.placed) return null;
  if (!before.placed) return 'placed';
  const t = ORDER.indexOf(after.tier) - ORDER.indexOf(before.tier);
  if (t) return t > 0 ? 'tier-up' : 'level-down';
  if (after.level === before.level) return null;
  return after.level < before.level ? 'level-up' : 'level-down';
}

// ---- Seasons: every 3 months, on the site's calendar (January, April, July, October) ----
// Season 1 is everything up to the end of March 2027, so the ladder's first season isn't cut short.
const timeZone = process.env.CASINO_TIME_ZONE || process.env.TZ || 'America/Denver';
let fmt;
try { fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: 'numeric' }); }
catch { fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: 'numeric' }); }
/** The season number at a time. */
function seasonAt(ms = Date.now()) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Math.max(1, (p.year - 2027) * 4 + Math.floor((p.month - 1) / 3) + 1);
}
/** The last day of a season, 'YYYY-MM-DD'. */
const seasonEnds = (n) => new Date(Date.UTC(2027, n * 3, 0)).toISOString().slice(0, 10);
const currentSeason = (db) => db.prepare('SELECT season FROM rank_season_now').get()?.season ?? null;

/** Where a new season starts you: one tier down at the same level. Master and better start at Diamond 1. */
const softReset = (points) => (points >= MASTER ? MASTER - PER_LEVEL : Math.max(0, points - PER_TIER));

/**
 * Start the new season if the calendar says so: keep everyone's best badge from the one that ended, then
 * move every ladder position down a tier. Safe to call any time. Returns the season that just started, or null.
 */
function rollSeason(db, now = Date.now()) {
  const target = seasonAt(now);
  if ((currentSeason(db) ?? 0) >= target) return null;
  return tx(db, () => {
    const from = currentSeason(db);
    db.prepare('INSERT INTO rank_season_now (id, season) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET season = excluded.season').run(target);
    if (from == null) return null; // the first start with seasons: nothing has ended yet
    const keep = db.prepare('INSERT OR IGNORE INTO rank_seasons (user_id, key, season, points, seat) VALUES (?, ?, ?, ?, ?)');
    const move = db.prepare('UPDATE rank_points SET points = ?, peak = ? WHERE user_id = ? AND key = ?');
    const rows = db.prepare('SELECT * FROM rank_points WHERE points IS NOT NULL').all();
    const seats = new Map([...new Set(rows.map((r) => r.key))].map((key) => [key, masterSeats(db, key)]));
    for (const r of rows) {
      if (seasonAt(r.updated_at) >= from) keep.run(r.user_id, r.key, from, Math.max(r.points, r.peak ?? 0), seats.get(r.key).get(r.user_id) || null);
      let points = r.points;
      for (let s = from; s < target; s++) points = softReset(points); // more than one if the server was off
      move.run(points, points, r.user_id, r.key);
    }
    return target;
  });
}

/** A player's best badges from finished seasons, newest first: [{ season, overall, games: [{ gameId, rank }] }]. */
function pastSeasons(db, userId) {
  const out = new Map();
  for (const r of db.prepare('SELECT * FROM rank_seasons WHERE user_id = ? ORDER BY season DESC, points DESC').all(userId)) {
    if (!out.has(r.season)) out.set(r.season, { season: r.season, overall: null, games: [] });
    const rank = badgeFor(r.points, r.seat);
    if (r.key === skill.OVERALL) out.get(r.season).overall = rank;
    else out.get(r.season).games.push({ gameId: r.key, rank });
  }
  return [...out.values()];
}

/** Every tier up to and including this badge's, lowest first (what the tier rewards are paid on). */
const tiersUpTo = (badge) => (badge?.placed ? ORDER.slice(0, ORDER.indexOf(badge.tier) + 1) : []);

/** The overall ladder's board rows get each player's badge; best first. */
function overallBoard(db, familyId = null, limit = 100) {
  const ranks = ranksOn(db, skill.OVERALL);
  return skill.board(db, skill.OVERALL, familyId, Infinity)
    .map((r) => ({ ...r, rank: ranks.get(Number(r.playerId)) || unranked(r.games) }))
    .sort((a, b) => (b.rank.total ?? -1) - (a.rank.total ?? -1) || b.wins - a.wins)
    .slice(0, limit).map((r, i) => ({ ...r, position: i + 1 }));
}

/**
 * Put players from before the ladder on it, from the ratings they already earned. Runs at every start
 * and only adds people who have no row yet, so it never moves anyone.
 */
function seed(db, games) {
  const add = db.prepare('INSERT OR IGNORE INTO rank_points (user_id, key, points, peak, games, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  const keys = [[skill.OVERALL, 'key = ?', skill.OVERALL], ...[...games.values()].filter((g) => usesRanks(g.manifest)).map((g) => [g.manifest.id, 'key LIKE ?', `${g.manifest.id}:%`])];
  for (const [key, where, arg] of keys) {
    for (const r of db.prepare(`SELECT user_id, SUM(games) AS games, MAX(updated_at) AS at FROM skill_ratings WHERE ${where} GROUP BY user_id`).all(arg)) {
      const points = r.games >= PLACEMENT_GAMES ? pointsFromRating(seedRating(db, r.user_id, key)) : null;
      add.run(r.user_id, key, points, points, r.games, r.at);
    }
  }
}

module.exports = { TIERS, TOP, MASTER, PLACEMENT_GAMES, usesRanks, badgeFor, unranked, basePoints, pointsFromRating, rankOf, ranksOn, strengthOf, applyMatch, snapshot, undoMatch, overallBoard, seed,
  seasonAt, seasonEnds, currentSeason, rollSeason, pastSeasons, tiersUpTo };

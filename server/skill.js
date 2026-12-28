'use strict';
// OpenSkill (Plackett-Luce) ratings, shared by every game that uses them and by
// the family-wide "overall" rank. Shown to players as 1200 + 40 × (mu − 3σ), so
// a new player starts at 1200.
const { rate, rating, ordinal } = require('openskill');

const OVERALL = 'overall';
const display = (r) => Math.round(1200 + 40 * ordinal(r));

/** The entries grouped by team, as lists of indexes, or null when this isn't a team game. */
function teamsOf(entries) {
  if (!entries.every((e) => Number.isInteger(e.team))) return null;
  const map = new Map();
  entries.forEach((e, i) => { if (!map.has(e.team)) map.set(e.team, []); map.get(e.team).push(i); });
  return [...map.values()];
}

function get(db, userId, key) {
  return db.prepare('SELECT * FROM skill_ratings WHERE user_id = ? AND key = ?').get(userId, key) || null;
}

/**
 * Rate one finished match on one key. `entries` is [{ userId, place }] for the
 * humans only (place 1 = winner, ties share a place). In a team game every entry also
 * has a `team` and partners are rated together. Needs at least two people (or teams with
 * people in them); returns [] otherwise. Call inside a transaction. Returns [{ userId, before, after }].
 */
function rateMatch(db, key, entries) {
  if (entries.length < 2) return [];
  const teams = teamsOf(entries);
  if (teams && teams.length < 2) return [];
  const now = Date.now();
  const rows = entries.map((e) => get(db, e.userId, key));
  const before = rows.map((r) => (r ? { mu: r.mu, sigma: r.sigma } : rating()));
  const sides = teams || entries.map((_, i) => [i]);
  const rated = rate(sides.map((side) => side.map((i) => before[i])), { rank: sides.map((side) => Math.min(...side.map((i) => entries[i].place))) });
  const after = [];
  sides.forEach((side, s) => side.forEach((i, k) => { after[i] = rated[s][k]; }));
  // Someone who left early gains nothing from the partner (or computer) who finished the win.
  if (teams) for (const side of teams) for (const i of side) if (entries[i].leftEarly && display(after[i]) > display(before[i])) after[i] = before[i];
  const best = Math.min(...entries.map((e) => e.place));
  const upsert = db.prepare(`INSERT INTO skill_ratings (user_id, key, mu, sigma, games, wins, losses, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT (user_id, key) DO UPDATE SET mu = excluded.mu, sigma = excluded.sigma, games = games + 1,
      wins = wins + excluded.wins, losses = losses + excluded.losses, updated_at = excluded.updated_at`);
  return entries.map((e, i) => {
    const win = e.place === best ? 1 : 0;
    upsert.run(e.userId, key, after[i].mu, after[i].sigma, win, 1 - win, now);
    return { userId: e.userId, before: display(before[i]), after: display(after[i]) };
  });
}

/** A player's stored rating on one key (null when never rated), to give back later with undoMatch. */
function snapshot(db, userId, key) {
  const r = get(db, userId, key);
  return r && { mu: r.mu, sigma: r.sigma, games: r.games, wins: r.wins, losses: r.losses };
}
/**
 * Take one match back out of a rating. `before` and `after` are snapshots around it. With nothing played since,
 * the rating goes back exactly; otherwise only what that match changed comes off.
 */
function undoMatch(db, userId, key, before, after) {
  const now = snapshot(db, userId, key);
  if (!now || !after) return;
  const same = Object.keys(after).every((k) => now[k] === after[k]);
  const was = before || { ...rating(), games: 0, wins: 0, losses: 0 };
  const next = same ? was : { mu: now.mu - (after.mu - was.mu), sigma: Math.min(rating().sigma, now.sigma * (was.sigma / after.sigma)),
    games: now.games - 1, wins: now.wins - (after.wins - was.wins), losses: now.losses - (after.losses - was.losses) };
  if (next.games <= 0) db.prepare('DELETE FROM skill_ratings WHERE user_id = ? AND key = ?').run(userId, key);
  else db.prepare('UPDATE skill_ratings SET mu = ?, sigma = ?, games = ?, wins = ?, losses = ? WHERE user_id = ? AND key = ?')
    .run(next.mu, next.sigma, next.games, Math.max(0, next.wins), Math.max(0, next.losses), userId, key);
}

/** { rating, games, wins, losses } for one player on one key, or null if never rated. */
function summary(db, userId, key) {
  const r = get(db, userId, key);
  return r ? { rating: display(r), games: r.games, wins: r.wins, losses: r.losses } : null;
}

/** Leaderboard rows for one key, best first: everyone on the site, or one family when familyId is given. */
function board(db, key, familyId = null, limit = 100) {
  return db.prepare(`SELECT s.*, u.name, u.color, u.family_id, f.name AS family_name FROM skill_ratings s
    JOIN users u ON u.id = s.user_id JOIN families f ON f.id = u.family_id
    WHERE s.key = ? AND (? IS NULL OR u.family_id = ?) AND u.status = 'active' AND u.disabled = 0`).all(key, familyId, familyId)
    .map((r) => ({ playerId: String(r.user_id), displayName: r.name, color: r.color, rating: display(r), games: r.games, wins: r.wins, losses: r.losses,
      familyId: r.family_id, familyName: r.family_name }))
    .sort((a, b) => b.rating - a.rating || b.wins - a.wins)
    .slice(0, limit)
    .map((r, i) => ({ position: i + 1, ...r }));
}

/** A family's score on any board is the average of its best TOP_N players, so big families don't win on headcount. */
const TOP_N = 3;

module.exports = { OVERALL, TOP_N, display, teamsOf, rateMatch, snapshot, undoMatch, summary, board, START: display(rating()) };

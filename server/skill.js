'use strict';
// OpenSkill (Plackett-Luce) ratings, shared by every game that uses them and by
// the family-wide "overall" rank. Shown to players as 1200 + 40 × (mu − 3σ), so
// a new player starts at 1200.
const { rate, rating, ordinal } = require('openskill');

const OVERALL = 'overall';
const display = (r) => Math.round(1200 + 40 * ordinal(r));

function get(db, userId, key) {
  return db.prepare('SELECT * FROM skill_ratings WHERE user_id = ? AND key = ?').get(userId, key) || null;
}

/**
 * Rate one finished match on one key. `entries` is [{ userId, place }] for the
 * humans only (place 1 = winner, ties share a place). Needs at least two people;
 * returns [] otherwise. Call inside a transaction. Returns [{ userId, before, after }].
 */
function rateMatch(db, key, entries) {
  if (entries.length < 2) return [];
  const now = Date.now();
  const rows = entries.map((e) => get(db, e.userId, key));
  const before = rows.map((r) => (r ? { mu: r.mu, sigma: r.sigma } : rating()));
  const after = rate(before.map((r) => [r]), { rank: entries.map((e) => e.place) }).map((t) => t[0]);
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

/**
 * Families ranked on one key: the average rating of each family's best TOP_N players
 * (fewer if the family has fewer rated players), so big families don't win on headcount.
 */
const TOP_N = 3;
function familyBoard(db, key) {
  const byFamily = new Map();
  for (const r of board(db, key, null, 100000)) {
    if (!byFamily.has(r.familyId)) byFamily.set(r.familyId, { family: { id: r.familyId, name: r.familyName }, players: [] });
    byFamily.get(r.familyId).players.push(r);
  }
  return [...byFamily.values()].map((f) => {
    const top = f.players.slice(0, TOP_N);
    return {
      family: f.family,
      score: Math.round(top.reduce((a, p) => a + p.rating, 0) / top.length),
      top: top.map((p) => ({ id: Number(p.playerId), name: p.displayName, color: p.color, score: p.rating })),
      players: f.players.length,
      wins: f.players.reduce((a, p) => a + p.wins, 0),
    };
  }).sort((a, b) => b.score - a.score || b.wins - a.wins).map((r, i) => ({ position: i + 1, ...r }));
}

module.exports = { OVERALL, TOP_N, display, rateMatch, summary, board, familyBoard, START: display(rating()) };

'use strict';
// The library page's own data (public/library.js): each player's starred games, the games they
// played last, how often the family played each game this month, and the family pick of the week.
// Which games exist and their shelf and tags come from the manifests (server/games.js).

const DAY = 864e5;
const PICK_DAYS = 7; // a pinned pick stays up for a week, then the automatic pick takes over

function favorites(db, userId) {
  return db.prepare('SELECT game_id FROM favorites WHERE user_id = ? ORDER BY created_at').all(userId).map((r) => r.game_id);
}

function setFavorite(db, userId, gameId, on) {
  if (on) db.prepare('INSERT OR IGNORE INTO favorites (user_id, game_id, created_at) VALUES (?, ?, ?)').run(userId, gameId, Date.now());
  else db.prepare('DELETE FROM favorites WHERE user_id = ? AND game_id = ?').run(userId, gameId);
}

/** The games this player opened or finished most recently, newest first. */
function recent(db, userId, limit = 8) {
  const rows = db.prepare(`SELECT game_id, MAX(at) AS at FROM (
      SELECT game_id, at FROM game_launches WHERE user_id = ?
      UNION ALL
      SELECT m.game_id AS game_id, m.ended_at AS at FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ?
    ) GROUP BY game_id ORDER BY at DESC LIMIT ?`).all(userId, userId, limit);
  return rows.map((r) => ({ gameId: r.game_id, at: r.at }));
}

/**
 * How many times the family played each game in the last `days` days. Games the launcher hosts
 * record finished matches; games on their own servers record each launch (and usually results too),
 * so a game counts whichever of the two is higher rather than both.
 */
function familyPlays(db, familyId, days = 30) {
  const since = Date.now() - days * DAY;
  const out = {};
  for (const r of db.prepare('SELECT game_id, COUNT(*) AS n FROM matches WHERE family_id = ? AND ended_at >= ? GROUP BY game_id').all(familyId, since)) out[r.game_id] = r.n;
  for (const r of db.prepare(`SELECT l.game_id, COUNT(*) AS n FROM game_launches l JOIN users u ON u.id = l.user_id
      WHERE u.family_id = ? AND l.at >= ? GROUP BY l.game_id`).all(familyId, since)) out[r.game_id] = Math.max(out[r.game_id] || 0, r.n);
  return out;
}

/**
 * The family pick of the week. A parent's pin lasts PICK_DAYS; without one (or once it runs out,
 * or the game is gone) the launcher picks: the family's most played new game, else their most
 * played game this month, else the first playable game.
 * `list` is the games this player can see, as GET /games returns them.
 */
function familyPick(db, familyId, list, plays = familyPlays(db, familyId)) {
  const playable = list.filter((g) => g.playable);
  const row = db.prepare(`SELECT p.game_id, p.set_at, u.name AS by_name FROM family_picks p LEFT JOIN users u ON u.id = p.set_by WHERE p.family_id = ?`).get(familyId);
  if (row && row.set_at > Date.now() - PICK_DAYS * DAY && playable.some((g) => g.id === row.game_id)) {
    return { gameId: row.game_id, auto: false, by: row.by_name || null, at: row.set_at, until: row.set_at + PICK_DAYS * DAY };
  }
  const most = (gs) => gs.slice().sort((a, b) => (plays[b.id] || 0) - (plays[a.id] || 0))[0];
  const fresh = playable.filter((g) => g.recentUpdate?.kind === 'new');
  const g = (fresh.length && most(fresh)) || (Object.keys(plays).length && most(playable)) || playable[0] || list[0];
  if (!g) return null;
  return { gameId: g.id, auto: true, reason: fresh.some((x) => x.id === g.id) ? 'new' : plays[g.id] ? 'played' : 'first' };
}

function setFamilyPick(db, familyId, userId, gameId) {
  if (!gameId) return db.prepare('DELETE FROM family_picks WHERE family_id = ?').run(familyId);
  db.prepare(`INSERT INTO family_picks (family_id, game_id, set_by, set_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(family_id) DO UPDATE SET game_id = excluded.game_id, set_by = excluded.set_by, set_at = excluded.set_at`).run(familyId, gameId, userId, Date.now());
}

module.exports = { favorites, setFavorite, recent, familyPlays, familyPick, setFamilyPick, PICK_DAYS };

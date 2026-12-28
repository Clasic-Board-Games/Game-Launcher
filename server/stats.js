'use strict';
// Stores match results and turns them into per-game stats, ranks and
// leaderboards, driven entirely by each game's manifest. There is no shared
// rating across games: every game has its own score pool and display.
const { tx } = require('./db');
const skill = require('./skill');
const ranks = require('./ranks');

const DEFAULT_TIER_COLOR = '#E5E7EB';

/** Multiplayer Elo from finishing places. Returns { userId: delta }. */
function eloDeltas(entries, k) {
  const n = entries.length;
  const out = {};
  if (n < 2) {
    for (const e of entries) out[e.userId] = 0;
    return out;
  }
  for (const a of entries) {
    let sum = 0;
    for (const b of entries) {
      if (a === b) continue;
      const expected = 1 / (1 + 10 ** ((b.before - a.before) / 400));
      const actual = a.place < b.place ? 1 : a.place === b.place ? 0.5 : 0;
      sum += actual - expected;
    }
    out[a.userId] = Math.round((k / (n - 1)) * sum);
  }
  return out;
}

function aggregate(values, how) {
  const nums = values.filter((v) => v !== undefined && v !== null);
  if (how === 'count') return nums.filter(Boolean).length;
  if (!nums.length) return null;
  switch (how) {
    case 'sum': return nums.reduce((a, b) => a + Number(b), 0);
    case 'max': return Math.max(...nums.map(Number));
    case 'min': return Math.min(...nums.map(Number));
    case 'avg': return Math.round((nums.reduce((a, b) => a + Number(b), 0) / nums.length) * 10) / 10;
    case 'last': return nums[nums.length - 1];
    default: return null;
  }
}

/**
 * How a score looks for a game. Games on the shared ladder (server/ranks.js) get its badge, where the
 * score is ladder points and null means not placed yet; others use their own tier title and/or level.
 */
function rankFor(manifest, score) {
  if (ranks.usesRanks(manifest)) return ladderRank(score == null ? ranks.unranked() : ranks.badgeFor(score));
  const r = manifest.ranking;
  const s = score == null ? r.start : score;
  let tier = null;
  for (const t of r.tiers) if (s >= t.min) tier = t;
  const level = r.levelEvery ? Math.floor(s / r.levelEvery) + 1 : null;
  const parts = [];
  if (tier) parts.push(tier.name);
  if (level != null) parts.push(`Level ${level}`);
  return {
    score: Math.round(s),
    label: parts.join(' · ') || String(Math.round(s)),
    color: tier?.color || DEFAULT_TIER_COLOR,
    textColor: tier?.textColor || '#1F2340',
    tier: tier?.name || null,
    level,
    scoreLabel: r.label,
  };
}

const ladderRank = (r) => ({ ...r, score: r.points, scoreLabel: 'Points' });

function getScore(db, gameId, userId, manifest) {
  const row = db.prepare('SELECT score FROM ratings WHERE game_id = ? AND user_id = ?').get(gameId, userId);
  return row ? row.score : manifest.ranking.start;
}

/**
 * Store a finished match. `result` is what the game's server module reported:
 * { players: [{ id, place, stats, rankDelta? }], summary? }
 * Returns the stored per-player rows with score changes.
 */
function recordMatch(db, { manifest, familyId, roomCode, ranked, options, startedAt, result }) {
  const now = Date.now();
  const r = manifest.ranking;
  const entries = result.players.map((p) => ({
    userId: p.id,
    place: Number(p.place) || 1,
    stats: p.stats || {},
    rankDelta: p.rankDelta,
    before: getScore(db, manifest.id, p.id, manifest),
  }));
  const bestPlace = Math.min(...entries.map((e) => e.place));

  let deltas = {};
  if (ranked) {
    if (r.type === 'elo') deltas = eloDeltas(entries, r.k);
    if (r.type === 'reported') for (const e of entries) deltas[e.userId] = Number(e.rankDelta) || 0;
    if (r.type === 'stat') {
      // Score is the aggregate of one stat; recomputed after insert below.
      for (const e of entries) deltas[e.userId] = null;
    }
  }

  return tx(db, () => {
    const m = db.prepare(`INSERT INTO matches (family_id, game_id, room_code, ranked, options, summary, started_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(familyId, manifest.id, roomCode || null, ranked ? 1 : 0,
      JSON.stringify(options || {}), JSON.stringify(result.summary || {}), startedAt || now, now);
    const matchId = Number(m.lastInsertRowid);
    const insert = db.prepare(`INSERT INTO match_players (match_id, user_id, place, is_winner, stats, score_before, score_after)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const upsert = db.prepare(`INSERT INTO ratings (game_id, user_id, score, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (game_id, user_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at`);
    // Every ranked match with two or more people also moves the family-wide overall rank.
    if (ranked) {
      const people = entries.map((e) => ({ userId: e.userId, place: e.place }));
      skill.rateMatch(db, skill.OVERALL, people);
      ranks.applyMatch(db, skill.OVERALL, people);
    }
    const rows = [];
    for (const e of entries) {
      let after = e.before;
      if (ranked && r.type !== 'stat') after = e.before + (deltas[e.userId] || 0);
      insert.run(matchId, e.userId, e.place, e.place === bestPlace ? 1 : 0, JSON.stringify(e.stats), e.before, after);
      if (ranked && r.type === 'stat') {
        after = statScore(db, manifest, e.userId);
        db.prepare('UPDATE match_players SET score_after = ? WHERE match_id = ? AND user_id = ?').run(after, matchId, e.userId);
      }
      if (ranked) upsert.run(manifest.id, e.userId, after, now);
      rows.push({ userId: e.userId, place: e.place, winner: e.place === bestPlace, stats: e.stats,
        before: e.before, after, delta: Math.round(after - e.before), rank: rankFor(manifest, after) });
    }
    return { matchId, players: rows.sort((a, b) => a.place - b.place) };
  });
}

function statScore(db, manifest, userId) {
  const key = manifest.ranking.stat;
  const def = manifest.stats.find((s) => s.key === key);
  const rows = db.prepare(`SELECT mp.stats FROM match_players mp JOIN matches m ON m.id = mp.match_id
    WHERE m.game_id = ? AND mp.user_id = ? AND m.ranked = 1 ORDER BY m.ended_at`).all(manifest.id, userId);
  return aggregate(rows.map((r) => JSON.parse(r.stats)[key]), def.aggregate) || 0;
}

/**
 * Per-player aggregates for one game. familyId limits it to one family's players; null means
 * everyone on the site. A player's stats count every game they played, whoever they played with.
 */
function playerSummaries(db, manifest, familyId = null, { userId = null } = {}) {
  const users = db.prepare(`SELECT u.id, u.name, u.color, u.role, u.family_id, f.name AS family_name FROM users u
    JOIN families f ON f.id = u.family_id
    WHERE u.status = 'active' AND (? IS NULL OR u.family_id = ?) AND (? IS NULL OR u.id = ?)`).all(familyId, familyId, userId, userId);
  const rows = db.prepare(`SELECT mp.user_id, mp.place, mp.is_winner, mp.stats, m.ended_at FROM match_players mp
    JOIN matches m ON m.id = mp.match_id JOIN users u ON u.id = mp.user_id
    WHERE m.game_id = ? AND (? IS NULL OR u.family_id = ?) AND (? IS NULL OR u.id = ?) ORDER BY m.ended_at`)
    .all(manifest.id, familyId, familyId, userId, userId);
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id).push(r);
  }
  const onLadder = ranks.usesRanks(manifest);
  const badges = onLadder ? ranks.ranksOn(db, manifest.id) : null;
  const scores = onLadder ? new Map([...badges].map(([id, r]) => [id, r.total]))
    : new Map(db.prepare('SELECT user_id, score FROM ratings WHERE game_id = ?').all(manifest.id).map((r) => [r.user_id, r.score]));
  return users.map((row) => {
    const u = { id: row.id, name: row.name, color: row.color, role: row.role, familyId: row.family_id, familyName: row.family_name };
    const mine = byUser.get(u.id) || [];
    const statsList = mine.map((r) => JSON.parse(r.stats));
    const stats = {};
    for (const s of manifest.stats) stats[s.key] = aggregate(statsList.map((x) => x[s.key]), s.aggregate);
    const played = mine.length;
    const wins = mine.filter((r) => r.is_winner).length;
    const score = scores.has(u.id) ? scores.get(u.id) : onLadder ? null : manifest.ranking.start;
    return {
      user: u, played, wins,
      winRate: played ? Math.round((wins / played) * 100) : null,
      lastPlayed: played ? mine[mine.length - 1].ended_at : null,
      score, rank: onLadder ? ladderRank(badges.get(u.id) || ranks.unranked()) : rankFor(manifest, score), stats,
    };
  });
}

function columnLabel(manifest, col) {
  const builtin = { rank: 'Rank', score: ranks.usesRanks(manifest) ? 'Points' : manifest.ranking.label, played: 'Played', wins: 'Wins', winRate: 'Win rate', lastPlayed: 'Last played' };
  if (builtin[col]) return builtin[col];
  const s = manifest.stats.find((x) => x.key === col.slice(5));
  return s ? s.label : col;
}

function cellFor(manifest, summary, col) {
  switch (col) {
    case 'rank': return { kind: 'rank', rank: summary.rank };
    case 'score': return { kind: 'number', value: ranks.usesRanks(manifest) ? (summary.rank.placed ? summary.rank.points : null) : Math.round(summary.score) };
    case 'played': return { kind: 'number', value: summary.played };
    case 'wins': return { kind: 'number', value: summary.wins };
    case 'winRate': return { kind: 'percent', value: summary.winRate };
    case 'lastPlayed': return { kind: 'date', value: summary.lastPlayed };
    default: {
      const key = col.slice(5);
      const def = manifest.stats.find((x) => x.key === key);
      return { kind: def?.format || 'number', value: summary.stats[key] };
    }
  }
}

/** The leaderboard exactly as the game's manifest asks for it (everyone, or one family). */
function leaderboard(db, manifest, familyId = null) {
  const sortBy = manifest.leaderboard.sortBy || 'score';
  const val = (s) => (sortBy === 'score' ? s.score ?? -1 : sortBy === 'wins' ? s.wins
    : sortBy.startsWith('stat:') ? (s.stats[sortBy.slice(5)] ?? -Infinity) : s.score ?? -1);
  const summaries = playerSummaries(db, manifest, familyId)
    .filter((s) => s.played > 0)
    .sort((a, b) => val(b) - val(a) || b.wins - a.wins);
  const cols = manifest.leaderboard.columns;
  return {
    columns: cols.map((c) => ({ key: c, label: columnLabel(manifest, c) })),
    rows: summaries.map((s, i) => ({ position: i + 1, user: s.user, cells: cols.map((c) => cellFor(manifest, s, c)) })),
  };
}

// Matches at least one member of the family played (tables can mix families).
const FAMILY_MATCHES = `SELECT DISTINCT m.id FROM matches m JOIN match_players mp ON mp.match_id = m.id
  JOIN users u ON u.id = mp.user_id WHERE u.family_id = ?`;

function familyTotals(db, manifest, familyId) {
  const rows = db.prepare(`SELECT mp.stats FROM match_players mp JOIN matches m ON m.id = mp.match_id JOIN users u ON u.id = mp.user_id
    WHERE m.game_id = ? AND u.family_id = ?`).all(manifest.id, familyId).map((r) => JSON.parse(r.stats));
  const matches = db.prepare(`SELECT COUNT(*) AS n FROM matches WHERE game_id = ? AND id IN (${FAMILY_MATCHES})`).get(manifest.id, familyId).n;
  const out = [{ label: 'Games played', kind: 'number', value: matches }];
  for (const t of manifest.familyTotals) {
    const def = manifest.stats.find((s) => s.key === t.stat);
    out.push({ label: t.label || def.label, kind: def.format, value: aggregate(rows.map((r) => r[t.stat]), t.aggregate) });
  }
  return out;
}

/**
 * Families ranked in one game: the average score of each family's best skill.TOP_N players who
 * have played it (fewer if the family has fewer), plus wins and games played.
 */
function familyBoard(db, manifest) {
  const byFamily = new Map();
  for (const s of playerSummaries(db, manifest, null)) {
    if (!s.played) continue;
    const key = s.user.familyId;
    if (!byFamily.has(key)) byFamily.set(key, { family: { id: key, name: s.user.familyName }, players: [] });
    byFamily.get(key).players.push(s);
  }
  const games = db.prepare(`SELECT u.family_id AS fid, COUNT(DISTINCT m.id) AS n FROM matches m JOIN match_players mp ON mp.match_id = m.id
    JOIN users u ON u.id = mp.user_id WHERE m.game_id = ? GROUP BY u.family_id`).all(manifest.id);
  const played = new Map(games.map((g) => [g.fid, g.n]));
  return [...byFamily.values()].map((f) => {
    const sorted = f.players.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.wins - a.wins);
    // On the shared ladder only players with a rank count toward the family's average.
    const placed = sorted.filter((p) => p.score != null);
    const top = (placed.length ? placed : sorted).slice(0, skill.TOP_N);
    const score = placed.length ? top.reduce((a, p) => a + Number(p.score || 0), 0) / top.length : null;
    return {
      family: f.family,
      score: score == null ? null : Math.round(score),
      rank: rankFor(manifest, score),
      top: top.map((p) => ({ id: p.user.id, name: p.user.name, color: p.user.color, score: p.score == null ? null : Math.round(p.score), rank: p.rank })),
      players: f.players.length,
      wins: f.players.reduce((a, p) => a + p.wins, 0),
      played: played.get(f.family.id) || 0,
    };
  }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.wins - a.wins).map((r, i) => ({ position: i + 1, ...r }));
}

/** One player's card for a game: rank plus the stats the game picked for profiles. */
function profileCard(manifest, summary) {
  return {
    gameId: manifest.id, game: manifest.name, status: manifest.status,
    system: ranks.usesRanks(manifest) ? 'Iron 4 to Challenger. Ranked games with two or more people count.' : manifest.ranking.description || manifest.ranking.label,
    rank: summary.rank, played: summary.played, wins: summary.wins,
    stats: manifest.profileStats.map((c) => ({ label: columnLabel(manifest, c), ...cellFor(manifest, summary, c) })),
  };
}

// Games logged by hand (server/in-person.js) carry inPerson in their summary.
const IN_PERSON = `COALESCE(json_extract(summary, '$.inPerson'), 0)`;
/** How many of a player's games in one game were online, and how many in person. */
function whereCounts(db, gameId, userId) {
  const r = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${IN_PERSON}), 0) AS p FROM matches m JOIN match_players mp ON mp.match_id = m.id
    WHERE m.game_id = ? AND mp.user_id = ?`).get(gameId, userId);
  return { online: r.n - r.p, inPerson: r.p };
}

/** Latest matches: ones a family played in (familyId), or everyone's (null). inPerson: true or false for just those. */
function recentMatches(db, familyId, games, limit = 10, { gameId = null, userId = null, inPerson = null } = {}) {
  const matches = userId != null
    ? db.prepare(`SELECT m.* FROM matches m JOIN match_players mp ON mp.match_id = m.id WHERE mp.user_id = ? ORDER BY m.ended_at DESC LIMIT ?`).all(userId, limit)
    : familyId == null
    ? db.prepare(`SELECT * FROM matches WHERE (? IS NULL OR game_id = ?) AND (? OR ${IN_PERSON} = ?) ORDER BY ended_at DESC LIMIT ?`).all(gameId, gameId, inPerson == null ? 1 : 0, inPerson ? 1 : 0, limit)
    : db.prepare(`SELECT * FROM matches WHERE id IN (${FAMILY_MATCHES}) AND (? IS NULL OR game_id = ?) ORDER BY ended_at DESC LIMIT ?`).all(familyId, gameId, gameId, limit);
  const players = db.prepare(`SELECT mp.*, u.name, u.color, u.role, u.family_id, f.name AS family_name FROM match_players mp
    JOIN users u ON u.id = mp.user_id JOIN families f ON f.id = u.family_id WHERE mp.match_id = ? ORDER BY mp.place`);
  return matches.map((m) => ({ m, summary: JSON.parse(m.summary) })).map(({ m, summary }) => ({
    id: m.id, gameId: m.game_id, game: games.get(m.game_id)?.manifest.name || summary.title || m.game_id,
    ranked: !!m.ranked, inPerson: !!summary.inPerson, startedAt: m.started_at, endedAt: m.ended_at, summary,
    players: players.all(m.id).map((p) => ({ id: p.user_id, name: p.name, color: p.color, place: p.place, winner: !!p.is_winner,
      familyId: p.family_id, familyName: p.family_name, role: p.role,
      stats: JSON.parse(p.stats), delta: p.score_after != null && p.score_before != null ? Math.round(p.score_after - p.score_before) : null })),
  }));
}

module.exports = { eloDeltas, aggregate, rankFor, recordMatch, playerSummaries, leaderboard, familyTotals, familyBoard, profileCard, recentMatches, whereCounts };

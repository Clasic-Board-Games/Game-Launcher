'use strict';
// Stores match results and turns them into per-game stats, ranks and
// leaderboards, driven entirely by each game's manifest. There is no shared
// rating across games: every game has its own score pool and display.
const { tx } = require('./db');
const skill = require('./skill');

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

/** How a score looks for a game: its tier title and/or level. */
function rankFor(manifest, score) {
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
    if (ranked) skill.rateMatch(db, skill.OVERALL, entries.map((e) => ({ userId: e.userId, place: e.place })));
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

/** Per-player aggregates for one game in one family. */
function playerSummaries(db, manifest, familyId) {
  const users = db.prepare(`SELECT id, name, color, role FROM users WHERE family_id = ? AND status = 'active'`).all(familyId);
  const rows = db.prepare(`SELECT mp.user_id, mp.place, mp.is_winner, mp.stats, m.ended_at FROM match_players mp
    JOIN matches m ON m.id = mp.match_id WHERE m.game_id = ? AND m.family_id = ? ORDER BY m.ended_at`).all(manifest.id, familyId);
  const scores = new Map(db.prepare('SELECT user_id, score FROM ratings WHERE game_id = ?').all(manifest.id).map((r) => [r.user_id, r.score]));
  return users.map((u) => {
    const mine = rows.filter((r) => r.user_id === u.id);
    const statsList = mine.map((r) => JSON.parse(r.stats));
    const stats = {};
    for (const s of manifest.stats) stats[s.key] = aggregate(statsList.map((x) => x[s.key]), s.aggregate);
    const played = mine.length;
    const wins = mine.filter((r) => r.is_winner).length;
    const score = scores.has(u.id) ? scores.get(u.id) : manifest.ranking.start;
    return {
      user: u, played, wins,
      winRate: played ? Math.round((wins / played) * 100) : null,
      lastPlayed: played ? mine[mine.length - 1].ended_at : null,
      score, rank: rankFor(manifest, score), stats,
    };
  });
}

function columnLabel(manifest, col) {
  const builtin = { rank: 'Rank', score: manifest.ranking.label, played: 'Played', wins: 'Wins', winRate: 'Win rate', lastPlayed: 'Last played' };
  if (builtin[col]) return builtin[col];
  const s = manifest.stats.find((x) => x.key === col.slice(5));
  return s ? s.label : col;
}

function cellFor(manifest, summary, col) {
  switch (col) {
    case 'rank': return { kind: 'rank', rank: summary.rank };
    case 'score': return { kind: 'number', value: Math.round(summary.score) };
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

/** The leaderboard exactly as the game's manifest asks for it. */
function leaderboard(db, manifest, familyId) {
  const sortBy = manifest.leaderboard.sortBy || 'score';
  const val = (s) => (sortBy === 'score' ? s.score : sortBy === 'wins' ? s.wins
    : sortBy.startsWith('stat:') ? (s.stats[sortBy.slice(5)] ?? -Infinity) : s.score);
  const summaries = playerSummaries(db, manifest, familyId)
    .filter((s) => s.played > 0)
    .sort((a, b) => val(b) - val(a) || b.wins - a.wins);
  const cols = manifest.leaderboard.columns;
  return {
    columns: cols.map((c) => ({ key: c, label: columnLabel(manifest, c) })),
    rows: summaries.map((s, i) => ({ position: i + 1, user: s.user, cells: cols.map((c) => cellFor(manifest, s, c)) })),
  };
}

function familyTotals(db, manifest, familyId) {
  const rows = db.prepare(`SELECT mp.stats FROM match_players mp JOIN matches m ON m.id = mp.match_id
    WHERE m.game_id = ? AND m.family_id = ?`).all(manifest.id, familyId).map((r) => JSON.parse(r.stats));
  const matches = db.prepare('SELECT COUNT(*) AS n FROM matches WHERE game_id = ? AND family_id = ?').get(manifest.id, familyId).n;
  const out = [{ label: 'Games played', kind: 'number', value: matches }];
  for (const t of manifest.familyTotals) {
    const def = manifest.stats.find((s) => s.key === t.stat);
    out.push({ label: t.label || def.label, kind: def.format, value: aggregate(rows.map((r) => r[t.stat]), t.aggregate) });
  }
  return out;
}

/** One player's card for a game: rank plus the stats the game picked for profiles. */
function profileCard(manifest, summary) {
  return {
    gameId: manifest.id, game: manifest.name, status: manifest.status,
    system: manifest.ranking.description || manifest.ranking.label,
    rank: summary.rank, played: summary.played, wins: summary.wins,
    stats: manifest.profileStats.map((c) => ({ label: columnLabel(manifest, c), ...cellFor(manifest, summary, c) })),
  };
}

function recentMatches(db, familyId, games, limit = 10) {
  const matches = db.prepare('SELECT * FROM matches WHERE family_id = ? ORDER BY ended_at DESC LIMIT ?').all(familyId, limit);
  const players = db.prepare(`SELECT mp.*, u.name, u.color FROM match_players mp JOIN users u ON u.id = mp.user_id
    WHERE mp.match_id = ? ORDER BY mp.place`);
  return matches.map((m) => ({
    id: m.id, gameId: m.game_id, game: games.get(m.game_id)?.manifest.name || m.game_id,
    ranked: !!m.ranked, startedAt: m.started_at, endedAt: m.ended_at, summary: JSON.parse(m.summary),
    players: players.all(m.id).map((p) => ({ id: p.user_id, name: p.name, color: p.color, place: p.place, winner: !!p.is_winner,
      stats: JSON.parse(p.stats), delta: p.score_after != null && p.score_before != null ? Math.round(p.score_after - p.score_before) : null })),
  }));
}

module.exports = { eloDeltas, aggregate, rankFor, recordMatch, playerSummaries, leaderboard, familyTotals, profileCard, recentMatches };

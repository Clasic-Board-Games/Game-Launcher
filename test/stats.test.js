'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../server/db');
const { normalizeManifest } = require('../server/games');
const stats = require('../server/stats');

function setupDb() {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'Test', 'TEST-AAAA', 0)`).run();
  for (const [id, name] of [[1, 'A'], [2, 'B'], [3, 'C']]) {
    db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (?, 1, ?, '#000', 'player', 0)`).run(id, name);
  }
  return db;
}

const eloGame = normalizeManifest({
  id: 'elo-game', name: 'Elo', status: 'coming-soon',
  stats: [{ key: 'pts', label: 'Points', aggregate: 'sum' }, { key: 'best', label: 'Best', aggregate: 'max' }],
  ranking: { type: 'elo', label: 'Rating', start: 1000, k: 32, tiers: [{ min: 0, name: 'Low' }, { min: 1010, name: 'High' }] },
  leaderboard: { columns: ['rank', 'score', 'played', 'wins', 'stat:pts', 'stat:best'] },
}, 'elo-game');

const levelGame = normalizeManifest({
  id: 'level-game', name: 'Levels', status: 'coming-soon',
  stats: [{ key: 'xp', label: 'XP', aggregate: 'sum' }],
  ranking: { type: 'stat', stat: 'xp', label: 'XP', levelEvery: 100 },
  leaderboard: { columns: ['rank', 'score'] },
}, 'level-game');

test('elo deltas are zero-sum and reward the winner', () => {
  const d = stats.eloDeltas([{ userId: 1, place: 1, before: 1000 }, { userId: 2, place: 2, before: 1000 }, { userId: 3, place: 3, before: 1000 }], 32);
  assert.equal(d[1], 16); assert.equal(d[2], 0); assert.equal(d[3], -16);
});

test('recording an elo match updates scores, stats and leaderboard', () => {
  const db = setupDb();
  const out = stats.recordMatch(db, { manifest: eloGame, familyId: 1, ranked: true, result: { players: [
    { id: 1, place: 1, stats: { pts: 10, best: 7 } }, { id: 2, place: 2, stats: { pts: 4, best: 4 } },
  ] } });
  assert.equal(out.players[0].delta, 16);
  assert.equal(out.players[0].rank.tier, 'High');
  stats.recordMatch(db, { manifest: eloGame, familyId: 1, ranked: true, result: { players: [
    { id: 1, place: 2, stats: { pts: 3, best: 3 } }, { id: 2, place: 1, stats: { pts: 12, best: 9 } },
  ] } });
  const lb = stats.leaderboard(db, eloGame, 1);
  assert.deepEqual(lb.columns.map((c) => c.key), ['rank', 'score', 'played', 'wins', 'stat:pts', 'stat:best']);
  assert.equal(lb.rows.length, 2, 'players with no games are left off');
  const a = lb.rows.find((r) => r.user.id === 1);
  assert.equal(a.cells[2].value, 2);
  assert.equal(a.cells[3].value, 1);
  assert.equal(a.cells[4].value, 13);
  assert.equal(a.cells[5].value, 7);
});

test('unranked matches keep stats but leave scores alone', () => {
  const db = setupDb();
  stats.recordMatch(db, { manifest: eloGame, familyId: 1, ranked: false, result: { players: [{ id: 1, place: 1, stats: { pts: 5 } }, { id: 2, place: 2, stats: {} }] } });
  const s = stats.playerSummaries(db, eloGame, 1).find((x) => x.user.id === 1);
  assert.equal(s.score, 1000);
  assert.equal(s.played, 1);
  assert.equal(s.stats.pts, 5);
});

test('stat-based ranking turns xp into levels', () => {
  const db = setupDb();
  stats.recordMatch(db, { manifest: levelGame, familyId: 1, ranked: true, result: { players: [{ id: 1, place: 1, stats: { xp: 70 } }, { id: 2, place: 2, stats: { xp: 10 } }] } });
  const out = stats.recordMatch(db, { manifest: levelGame, familyId: 1, ranked: true, result: { players: [{ id: 1, place: 1, stats: { xp: 60 } }, { id: 2, place: 2, stats: { xp: 10 } }] } });
  const a = out.players.find((p) => p.userId === 1);
  assert.equal(a.after, 130);
  assert.equal(a.rank.level, 2);
  assert.equal(a.rank.label, 'Level 2');
});

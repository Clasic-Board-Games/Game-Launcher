'use strict';
// The rank ladder (docs/RANKS.md): badges, points, placement games, floors and Challenger seats.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../server/db');
const ranks = require('../server/ranks');
const skill = require('../server/skill');

const manifest = (id, extra = {}) => ({ manifest: { id, ranking: { type: 'openskill', ...extra } } });

function setup(n = 4) {
  const db = openDb(':memory:');
  const fam = Number(db.prepare(`INSERT INTO families (name, code, created_at) VALUES ('Test', 'T-1', 1)`).run().lastInsertRowid);
  const add = db.prepare(`INSERT INTO users (family_id, name, color, role, status, created_at) VALUES (?, ?, '#000000', 'player', 'active', 1)`);
  const ids = Array.from({ length: n }, (_, i) => Number(add.run(fam, `P${i}`).lastInsertRowid));
  const put = (id, points, peak = points, key = 'g') => db.prepare(`INSERT INTO rank_points (user_id, key, points, peak, games, updated_at) VALUES (?, ?, ?, ?, 9, 1)
    ON CONFLICT (user_id, key) DO UPDATE SET points = excluded.points, peak = excluded.peak`).run(id, key, points, peak);
  const play = (...places) => ranks.applyMatch(db, 'g', places.map((place, i) => ({ userId: ids[i], place })));
  return { db, ids, put, play };
}

test('points turn into 31 badges, and every badge has its pictures', () => {
  const names = new Set();
  for (let p = 0; p < ranks.MASTER; p += 100) names.add(ranks.badgeFor(p));
  for (const seat of [1, 4, 9]) names.add(ranks.badgeFor(ranks.MASTER, seat));
  const all = [...names];
  assert.equal(all.length, 31);
  assert.deepEqual([all[0].label, all[3].label, all[4].label, all[27].label], ['Iron 4', 'Iron 1', 'Bronze 4', 'Diamond 1']);
  assert.deepEqual(all.slice(28).map((b) => b.label), ['Challenger', 'Grandmaster', 'Master']);
  for (const b of all) for (const f of [b.icon, b.badge, b.still]) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', f)), f);
  assert.deepEqual([ranks.badgeFor(1264).label, ranks.badgeFor(1264).points], ['Gold 4', 64]);
});

test('even players gain and lose by place, and ties share', () => {
  const { ids, put, play } = setup();
  ids.forEach((id) => put(id, 650));
  assert.deepEqual(play(1, 2, 3, 4).map((x) => x.delta), [25, 8, -6, -15]);
  ids.forEach((id) => put(id, 650));
  assert.deepEqual(play(1, 2).map((x) => x.delta), [22, -15]);
  ids.forEach((id) => put(id, 650));
  assert.deepEqual(play(1, 2, 3).map((x) => x.delta), [25, 2, -15]);
  ids.forEach((id) => put(id, 650));
  const tie = play(1, 1);
  assert.equal(tie[0].delta, tie[1].delta);
  assert.deepEqual(ranks.applyMatch(setup().db, 'g', [{ userId: 1, place: 1 }]), [], 'one person alone moves nothing');
});

test('beating stronger players pays more', () => {
  const { ids, put, play } = setup();
  put(ids[0], 500); put(ids[1], 1100);
  const [weak, strong] = play(1, 2);
  assert.equal(weak.delta, 28);
  assert.equal(strong.delta, -21);
  put(ids[0], 1100); put(ids[1], 500);
  assert.equal(play(1, 2)[0].delta, 16);
});

test('levels go up and down, tiers are kept', () => {
  const { ids, put, play } = setup();
  put(ids[0], 1190); put(ids[1], 1200);
  let [a, b] = play(1, 2);
  assert.deepEqual([a.before.label, a.after.label, a.after.points, a.change], ['Silver 1', 'Gold 4', 12, 'tier-up']);
  assert.deepEqual([b.after.label, b.delta, b.change], ['Gold 4', 0, null], 'Gold 4 with no points stays Gold 4');
  put(ids[0], 1290, 1390); put(ids[1], 1305, 1390);
  [a, b] = play(1, 2);
  assert.equal(a.change, 'level-up');
  assert.deepEqual([b.after.label, b.change], ['Gold 4', 'level-down']);
});

test('three placement games, Gold 4 at most', () => {
  const { db, ids } = setup(2);
  const game = (key) => {
    const e = [{ userId: ids[0], place: 1 }, { userId: ids[1], place: 2 }];
    skill.rateMatch(db, `${key}:classic`, e);
    return ranks.applyMatch(db, key, e);
  };
  assert.deepEqual([game('g')[0].after.placement, game('g')[0].after.placement], [{ played: 1, of: 3 }, { played: 2, of: 3 }]);
  const [winner, loser] = game('g');
  assert.equal(winner.change, 'placed');
  assert.ok(winner.after.total > loser.after.total && winner.after.total <= 1200, `${winner.after.label} over ${loser.after.label}`);
  assert.equal(typeof game('g')[0].delta, 'number');
});

test('the best Masters hold the Challenger and Grandmaster seats', () => {
  const { db, ids, put } = setup(10);
  ids.forEach((id, i) => put(id, 2900 - i * 10));
  const labels = ids.map((id) => ranks.rankOf(db, id, 'g').label);
  assert.deepEqual(labels, [...Array(3).fill('Challenger'), ...Array(5).fill('Grandmaster'), 'Master', 'Master']);
  put(ids[9], 3000);
  assert.equal(ranks.rankOf(db, ids[9], 'g').label, 'Challenger');
  assert.equal(ranks.rankOf(db, ids[2], 'g').label, 'Grandmaster', 'someone lost the seat');
});

test('players from before the ladder start where their rating puts them, once', () => {
  const { db, ids } = setup(2);
  const e = [{ userId: ids[0], place: 1 }, { userId: ids[1], place: 2 }];
  for (let i = 0; i < 6; i++) { skill.rateMatch(db, 'g:classic', e); skill.rateMatch(db, 'crew:crew', e); }
  skill.rateMatch(db, 'h:classic', e);
  const games = new Map([['g', manifest('g')], ['h', manifest('h')], ['crew', manifest('crew', { badges: false })]]);
  ranks.seed(db, games);
  const first = ranks.rankOf(db, ids[0], 'g');
  assert.ok(first.placed && first.total > ranks.rankOf(db, ids[1], 'g').total);
  assert.deepEqual(ranks.rankOf(db, ids[0], 'h').placement, { played: 1, of: 3 });
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM rank_points WHERE key = 'crew'`).get().n, 0);
  ranks.applyMatch(db, 'g', e);
  const moved = ranks.rankOf(db, ids[0], 'g').total;
  ranks.seed(db, games);
  assert.equal(ranks.rankOf(db, ids[0], 'g').total, moved, 'a restart never moves anyone');
});

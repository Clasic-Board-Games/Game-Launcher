'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadGames, normalizeManifest } = require('../server/games');

const silent = { warn: () => {} };

test('every bundled game plug-in loads', () => {
  const games = loadGames(path.join(__dirname, '..', 'games'), { log: { warn: (m) => assert.fail(m) } });
  assert.deepEqual([...games.keys()].sort(), ['dice-dash', 'skyline-syndicate', 'tic-tac-toe']);
  // External game with no GAME_URL_SKYLINE_SYNDICATE set: listed, not playable yet.
  assert.equal(games.get('skyline-syndicate').manifest.kind, 'external');
  assert.equal(games.get('skyline-syndicate').manifest.playable, !!process.env.GAME_URL_SKYLINE_SYNDICATE);
  assert.equal(games.get('dice-dash').manifest.playable, true);
});

test('manifest validation rejects unknown leaderboard columns', () => {
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', stats: [], leaderboard: { columns: ['stat:nope'] } }, 'x-game'), /leaderboard column/);
});

test('manifest validation requires ranking.stat to be a declared stat', () => {
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', ranking: { type: 'stat', stat: 'xp' } }, 'x-game'), /ranking.stat/);
});

test('broken plug-ins are skipped, not fatal', () => {
  const warnings = [];
  const games = loadGames(path.join(__dirname, 'fixtures', 'games'), { log: { warn: (m) => warnings.push(m) } });
  assert.equal(games.size, 0);
  assert.equal(warnings.length, 1);
  void silent;
});

function seqRandom(values) {
  let i = 0;
  // value v on a die maps to (v - 1) / 6 + tiny
  return () => (values[i++ % values.length] - 1) / 6 + 0.01;
}

test('dice dash: roll, bust, bank and win', () => {
  const dd = require('../games/dice-dash/server');
  const players = [{ id: 1, name: 'A', seat: 0 }, { id: 2, name: 'B', seat: 1 }];
  let s = dd.setup({ players, options: { target: 10 } });
  assert.equal(dd.turn(s), 1);
  assert.throws(() => dd.move(s, 2, { type: 'roll' }, { random: Math.random }), /not your turn/);
  assert.throws(() => dd.move(s, 1, { type: 'bank' }, { random: Math.random }), /Roll at least once/);
  s = dd.move(s, 1, { type: 'roll' }, { random: seqRandom([1]) });
  assert.equal(dd.turn(s), 2, 'a 1 passes the turn');
  s = dd.move(s, 2, { type: 'roll' }, { random: seqRandom([6]) });
  s = dd.move(s, 2, { type: 'roll' }, { random: seqRandom([5]) });
  assert.equal(dd.result(s), null);
  s = dd.move(s, 2, { type: 'bank' }, { random: Math.random });
  const r = dd.result(s);
  assert.equal(r.players[0].id, 2);
  assert.equal(r.players[0].place, 1);
  assert.deepEqual(r.players[0].stats, { points: 11, bestTurn: 11, busts: 0, rolls: 2 });
  assert.equal(r.players[1].stats.busts, 1);
});

test('tic-tac-toe: win a round and report xp', () => {
  const t = require('../games/tic-tac-toe/server');
  let s = t.setup({ players: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], options: { bestOf: 1 } });
  for (const [p, c] of [[1, 0], [2, 3], [1, 1], [2, 4]]) s = t.move(s, p, { cell: c });
  assert.throws(() => t.move(s, 1, { cell: 0 }), /empty square/);
  s = t.move(s, 1, { cell: 2 });
  const r = t.result(s);
  assert.equal(r.players.find((p) => p.id === 1).place, 1);
  assert.equal(r.players.find((p) => p.id === 1).stats.xp, 35);
  assert.equal(r.players.find((p) => p.id === 1).stats.fastestWin, 3);
  assert.equal(r.players.find((p) => p.id === 2).place, 2);
});

test('a game synced from its own repo replaces a bundled placeholder with the same id', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-games-'));
  fs.cpSync(path.join(__dirname, '..', 'games', 'dice-dash'), path.join(ext, 'skyline-syndicate'), { recursive: true });
  const mf = path.join(ext, 'skyline-syndicate', 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  fs.writeFileSync(mf, JSON.stringify({ ...m, id: 'skyline-syndicate', name: 'Skyline Syndicate', status: 'beta' }));
  const games = loadGames([path.join(__dirname, '..', 'games'), ext], { log: { warn: (msg) => assert.fail(msg) } });
  assert.equal(games.get('skyline-syndicate').manifest.playable, true);
  assert.equal(games.get('skyline-syndicate').folder, path.join(ext, 'skyline-syndicate'));
  fs.rmSync(ext, { recursive: true, force: true });
});

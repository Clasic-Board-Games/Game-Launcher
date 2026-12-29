'use strict';
// Library: shelf and tags in manifests, favorites, recently played, family plays and the
// family pick of the week (server/library.js, public/library.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createApp } = require('../server/index');
const { loadGames, normalizeManifest, SHELVES } = require('../server/games');

const quiet = { warn() {}, error() {}, log() {} };

function client(base) {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie: cookie() }, body: body && JSON.stringify(body) });
    for (const set of res.headers.getSetCookie()) {
      const [kv] = set.split(';');
      const i = kv.indexOf('=');
      if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1)); else jar.delete(kv.slice(0, i));
    }
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  return { call };
}

test('every bundled game names its library shelf', () => {
  const fs = require('node:fs');
  const dir = path.join(__dirname, '..', 'games');
  const games = loadGames(dir, { log: { warn: (msg) => assert.fail(msg) } });
  assert.ok(games.size > 0);
  for (const g of games.values()) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, g.manifest.id, 'manifest.json'), 'utf8'));
    assert.ok(SHELVES.includes(raw.shelf), `${g.manifest.id} needs "shelf" (one of ${SHELVES.join(', ')})`);
    assert.ok(Array.isArray(raw.tags), `${g.manifest.id} needs "tags" (an empty list is fine)`);
  }
});

test('shelf and tags are checked, and a missing shelf is guessed', () => {
  const norm = (extra) => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', ...extra }, 'x-game');
  assert.equal(norm({ shelf: 'card' }).shelf, 'card');
  assert.throws(() => norm({ shelf: 'cards' }), /shelf must be one of/);
  assert.deepEqual(norm({ tags: ['co-op', 'co-op', 'kid-friendly'] }).tags, ['co-op', 'kid-friendly']);
  assert.throws(() => norm({ tags: ['spooky'] }), /tags can only hold/);
  assert.throws(() => norm({ tags: 'co-op' }), /tags can only hold/);
  assert.deepEqual(norm({}).tags, []);
  assert.equal(norm({ category: 'Card game' }).shelf, 'card');
  assert.equal(norm({ category: 'Dice game' }).shelf, 'dice-tile');
  assert.equal(norm({ category: 'Mystery game' }).shelf, 'party');
  assert.equal(norm({ category: 'Kids game' }).shelf, 'kids');
  assert.equal(norm({ category: 'Strategy game', players: { min: 2, max: 2 } }).shelf, 'two-player');
  assert.equal(norm({ category: 'Board game', players: { min: 2, max: 4 } }).shelf, 'board');
});

test('favorites, recent games, family plays and the family pick', async (t) => {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => { app.io.close(); app.server.close(); });

  const mom = client(base);
  const { user: me } = await mom.call('POST', '/families', { familyName: 'Hardy', name: 'Mom', email: 'm@x.com', password: 'password123' });
  const { member: kid } = await mom.call('POST', '/members', { name: 'Kiddo', pin: '1234' });
  const { games } = await mom.call('GET', '/games');
  assert.deepEqual(games.map((g) => [g.id, g.shelf]).sort(), [['dice-dash', 'dice-tile'], ['tic-tac-toe', 'two-player']]);

  // Nothing played yet: no favorites, no recent games, an automatic pick.
  let lib = await mom.call('GET', '/library');
  assert.deepEqual(lib.favorites, []);
  assert.deepEqual(lib.recent, []);
  assert.equal(lib.pick.auto, true);
  assert.equal(lib.canPick, true);

  // Stars are per player and can be taken off again.
  assert.deepEqual((await mom.call('PUT', '/library/favorites/tic-tac-toe', { on: true })).favorites, ['tic-tac-toe']);
  await mom.call('PUT', '/library/favorites/dice-dash', {});
  await mom.call('PUT', '/library/favorites/tic-tac-toe', { on: false });
  assert.deepEqual((await mom.call('GET', '/library')).favorites, ['dice-dash']);
  await assert.rejects(mom.call('PUT', '/library/favorites/nope', { on: true }), /No such game/);

  // Finished games show up as recent for the player and count toward the family's month.
  const now = Date.now();
  const addMatch = (gameId, at, userIds) => {
    const { lastInsertRowid: id } = app.db.prepare('INSERT INTO matches (family_id, game_id, started_at, ended_at) VALUES (?, ?, ?, ?)').run(me.familyId, gameId, at - 1000, at);
    userIds.forEach((u, i) => app.db.prepare('INSERT INTO match_players (match_id, user_id, place, is_winner) VALUES (?, ?, ?, ?)').run(id, u, i + 1, i === 0 ? 1 : 0));
  };
  addMatch('tic-tac-toe', now - 3 * 864e5, [me.id, kid.id]);
  addMatch('dice-dash', now - 864e5, [me.id]);
  addMatch('dice-dash', now - 2 * 864e5, [kid.id]);
  addMatch('dice-dash', now - 40 * 864e5, [kid.id]); // too old for "this month"
  lib = await mom.call('GET', '/library');
  assert.deepEqual(lib.recent.map((r) => r.gameId), ['dice-dash', 'tic-tac-toe']);
  assert.deepEqual(lib.plays, { 'tic-tac-toe': 1, 'dice-dash': 2 });
  assert.equal(lib.pick.gameId, 'dice-dash');
  assert.equal(lib.pick.reason, 'played');

  // A parent pins the pick; kids see it but can't change it.
  const pinned = (await mom.call('PUT', '/library/pick', { gameId: 'tic-tac-toe' })).pick;
  assert.equal(pinned.gameId, 'tic-tac-toe');
  assert.equal(pinned.auto, false);
  assert.equal(pinned.by, 'Mom');
  const kidC = client(base);
  await kidC.call('POST', '/login/pin', { familyCode: (await mom.call('GET', '/family')).family.code, userId: kid.id, pin: '1234' });
  const kidLib = await kidC.call('GET', '/library');
  assert.equal(kidLib.pick.gameId, 'tic-tac-toe');
  assert.equal(kidLib.canPick, false);
  assert.deepEqual(kidLib.favorites, []);
  await assert.rejects(kidC.call('PUT', '/library/pick', { gameId: 'dice-dash' }), /Only a parent/);
  await assert.rejects(mom.call('PUT', '/library/pick', { gameId: 'nope' }), /Pick a game/);

  // A week later the pin runs out and the automatic pick comes back; a parent can also clear it.
  app.db.prepare('UPDATE family_picks SET set_at = ?').run(now - 8 * 864e5);
  assert.equal((await mom.call('GET', '/library')).pick.auto, true);
  await mom.call('PUT', '/library/pick', { gameId: 'tic-tac-toe' });
  assert.equal((await mom.call('PUT', '/library/pick', { gameId: null })).pick.auto, true);
});

test('library search finds games by their own name, the game they play like, or another name for it', async () => {
  // public/ is browser ES modules in a CommonJS package: load a .mjs copy.
  const fs = require('node:fs');
  const os = require('node:os');
  const { pathToFileURL } = require('node:url');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'search-'));
  fs.copyFileSync(path.join(__dirname, '..', 'public', 'game-search.js'), path.join(tmp, 'game-search.mjs'));
  const { gameMatches, normalize } = await import(pathToFileURL(path.join(tmp, 'game-search.mjs')).href);
  fs.rmSync(tmp, { recursive: true, force: true });
  const games = [...loadGames(path.join(__dirname, '..', 'games'), { log: quiet }).values()].map((g) => g.manifest);
  const find = (q) => games.filter((g) => gameMatches(g, q)).map((g) => g.id);
  const expect = {
    uno: 'last-card', 'ticket to ride': 'iron-horizon', acquire: 'skyline-syndicate', catan: 'new-frontier', 'settlers of catan': 'new-frontier',
    'connect four': 'fourfall', 'connect 4': 'fourfall', connect4: 'fourfall', 'guess who': 'face-finder', risk: 'orbitfall', sorry: 'rebound-rush',
    jackbox: 'living-room-live', rummikub: 'tile-runs', yahtzee: 'pipstorm', mtg: 'spellwake', 'magic the gathering': 'spellwake',
    'texas holdem': 'paper-moon', "Hold'em": 'paper-moon', roulette: 'paper-moon', cluedo: 'who-took-the-pie', '8 ball': 'chalkline', 'mini golf': 'thunderputt',
    candyland: 'sugar-trail', 'Candy Land': 'sugar-trail', 'data center': 'hyperscale', 'farm together': 'volt-acres', 'LOW TIDE': 'low-tide', skyjo: 'low-tide', 'go fish': 'rainbow-rippers', 'farting unicorns': 'rainbow-rippers', azul: 'tessera',
    bingo: 'daub-club',
  };
  for (const [q, id] of Object.entries(expect)) assert.ok(find(q).includes(id), `"${q}" should find ${id}, found ${find(q).join(', ') || 'nothing'}`);
  assert.deepEqual(find('monopoly'), []);
  assert.equal(find('').length, games.length);
  assert.equal(normalize("  Magic: The  Gathering's 4 "), 'magic the gatherings four');
  for (const g of games) assert.ok(g.searchNames.length, `${g.id} needs searchNames`);
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', searchNames: 'Uno' }, 'x-game'), /searchNames/);
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', searchNames: ['x'.repeat(41)] }, 'x-game'), /searchNames/);
});

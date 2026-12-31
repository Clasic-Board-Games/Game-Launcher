'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadGames, normalizeManifest } = require('../server/games');

const silent = { warn: () => {} };

test('the library ships with Low Tide, Skyline Syndicate and Tantrum', () => {
  const games = loadGames(path.join(__dirname, '..', 'games'), { log: { warn: (m) => assert.fail(m) } });
  // The real family games, each in its own container on the same server, under /play/<id>.
  assert.deepEqual([...games.keys()].sort(), ['apex-riot', 'broadside', 'bushel-bell', 'chalkline', 'clatterstorm', 'daub-club', 'face-finder', 'fourfall', 'gem-guild', 'homestead-harvest', 'hyperscale', 'iron-horizon', 'kingfall', 'last-card', 'living-room-live', 'low-tide', 'new-frontier', 'orbitfall', 'paper-moon', 'pipstorm', 'rainbow-rippers', 'rebound-rush', 'skyline-syndicate', 'spellwake', 'storm-harbor', 'sugar-trail', 'tantrum', 'tessera', 'thunderputt', 'tile-runs', 'volt-acres', 'warcrown', 'who-took-the-pie']);
  const lt = games.get('low-tide').manifest;
  assert.equal(lt.kind, 'external');
  assert.equal(lt.playable, true);
  assert.equal(lt.external.url, process.env.GAME_URL_LOW_TIDE || '/play/low-tide');
  assert.equal(lt.external.origin, null);
  assert.deepEqual(lt.ranking.ladders.map((l) => l.key), ['classic', 'quick', 'marathon']);
  const m = games.get('skyline-syndicate').manifest;
  assert.equal(m.kind, 'external');
  assert.equal(m.playable, true);
  assert.equal(m.external.url, process.env.GAME_URL_SKYLINE_SYNDICATE || '/play/skyline-syndicate');
  assert.equal(m.external.origin, null, 'same site, so no cross-site access is opened');
  const t = games.get('tantrum').manifest;
  assert.equal(t.kind, 'external');
  assert.equal(t.playable, true);
  assert.equal(t.external.url, process.env.GAME_URL_TANTRUM || '/play/tantrum');
  assert.equal(t.external.origin, null);
  assert.deepEqual(t.ranking.ladders.map((l) => l.key), ['classic', 'quick', 'cutthroat']);
});

test('every example game plug-in loads', () => {
  const games = loadGames(path.join(__dirname, '..', 'examples'), { log: { warn: (m) => assert.fail(m) } });
  assert.deepEqual([...games.keys()].sort(), ['dice-dash', 'tic-tac-toe']);
  assert.equal(games.get('dice-dash').manifest.playable, true);
});

test('manifest validation rejects unknown leaderboard columns', () => {
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', stats: [], leaderboard: { columns: ['stat:nope'] } }, 'x-game'), /leaderboard column/);
});

test('manifest leaderboard.boards adds extra boards, each checked against the declared stats', () => {
  const base = { id: 'x-game', name: 'X', status: 'coming-soon', stats: [{ key: 'value', label: 'Value', aggregate: 'max' }, { key: 'ops', label: 'Ops', aggregate: 'max' }] };
  const m = normalizeManifest({ ...base, leaderboard: { sortBy: 'stat:value', boards: [{ key: 'ops', label: 'Best run', sortBy: 'stat:ops', columns: ['rank', 'stat:ops'] }] } }, 'x-game');
  assert.equal(m.leaderboard.boards[0].label, 'Best run');
  assert.throws(() => normalizeManifest({ ...base, leaderboard: { boards: [{ key: 'ops', label: 'X', sortBy: 'stat:nope' }] } }, 'x-game'), /undeclared stat/);
  assert.throws(() => normalizeManifest({ ...base, leaderboard: { boards: [{ key: 'ops', label: 'X', columns: ['stat:nope'] }] } }, 'x-game'), /column/);
  assert.throws(() => normalizeManifest({ ...base, leaderboard: { boards: [{ label: 'X' }] } }, 'x-game'), /key and a label/);
  assert.throws(() => normalizeManifest({ ...base, leaderboard: { boards: {} } }, 'x-game'), /must be an array/);
});

test('manifest validation requires ranking.stat to be a declared stat', () => {
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', ranking: { type: 'stat', stat: 'xp' } }, 'x-game'), /ranking.stat/);
});

test('manifest icon and cover art resolve to the game assets URL', () => {
  const m = normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', icon: 'assets/icon.svg',
    cover: { image: 'assets/art/cover.jpg', position: 'center 30%' } }, 'x-game');
  assert.equal(m.icon, '/game-assets/x-game/icon.svg');
  assert.equal(m.cover.image, '/game-assets/x-game/art/cover.jpg');
  assert.ok(Array.isArray(m.cover.colors), 'stripe colours default in');
  assert.equal(normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', icon: 'https://cdn.example.com/i.png' }, 'x-game').icon, 'https://cdn.example.com/i.png');
  for (const bad of ['../secret.png', 'assets/../server.js', 'server.js', 'assets/x.js', "assets/a'b.png", 'http://x.example/i.png']) {
    assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', icon: bad }, 'x-game'), /icon must be/, bad);
  }
  assert.throws(() => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', cover: { position: 'x;}' } }, 'x-game'), /cover.position/);
});

test('the bundled game manifests have their art files', () => {
  const games = loadGames(path.join(__dirname, '..', 'games'), { log: { warn: (m) => assert.fail(m) } });
  for (const id of ['skyline-syndicate', 'low-tide']) {
    const g = games.get(id);
    for (const url of [g.manifest.icon, g.manifest.banner, g.manifest.cover.image]) {
      // Each URL carries a hash of the file, so new art beats the browser cache.
      assert.match(url, /\?v=[0-9a-f]{10}$/, url);
      assert.ok(fs.existsSync(path.join(g.folder, 'assets', url.replace(`/game-assets/${id}/`, '').replace(/\?.*$/, ''))), url);
    }
  }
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
  const dd = require('../examples/dice-dash/server');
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
  const t = require('../examples/tic-tac-toe/server');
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
  fs.cpSync(path.join(__dirname, '..', 'examples', 'dice-dash'), path.join(ext, 'skyline-syndicate'), { recursive: true });
  const mf = path.join(ext, 'skyline-syndicate', 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  fs.writeFileSync(mf, JSON.stringify({ ...m, id: 'skyline-syndicate', name: 'Skyline Syndicate', status: 'beta' }));
  const games = loadGames([path.join(__dirname, '..', 'games'), ext], { log: { warn: (msg) => assert.fail(msg) } });
  assert.equal(games.get('skyline-syndicate').manifest.playable, true);
  assert.equal(games.get('skyline-syndicate').folder, path.join(ext, 'skyline-syndicate'));
  fs.rmSync(ext, { recursive: true, force: true });
});

test('every bundled game says what classic it plays like', () => {
  const games = loadGames(path.join(__dirname, '..', 'games'), { log: silent });
  for (const g of games.values()) assert.ok(g.manifest.playsLike, `${g.manifest.id} needs playsLike`);
  const norm = (v) => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', playsLike: v }, 'x-game').playsLike;
  assert.equal(norm('  Plays like  the classic   Uno '), 'the classic Uno');
  assert.equal(norm('   '), undefined);
  assert.throws(() => norm('x'.repeat(91)), /playsLike/);
});

test('showcase defaults to true and only takes true or false', () => {
  const norm = (v) => normalizeManifest({ id: 'x-game', name: 'X', status: 'coming-soon', showcase: v }, 'x-game').showcase;
  assert.equal(norm(undefined), true);
  assert.equal(norm(false), false);
  assert.throws(() => norm('no'), /showcase/);
});

test('the sign-in showcase lists every loaded game without signing in', async () => {
  const { createApp } = require('../server/index');
  const app = createApp({ dbFile: ':memory:', log: { warn() {}, error() {}, log() {} } });
  await new Promise((r) => app.server.listen(0, r));
  try {
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/api/showcase`);
    assert.equal(res.status, 200);
    const { games } = await res.json();
    const hidden = [...app.games.values()].filter((g) => g.manifest.showcase === false).map((g) => g.manifest.id);
    assert.deepEqual(hidden, ['hyperscale', 'spellwake'], 'family-only games set showcase false');
    assert.equal(games.length, app.games.size - hidden.length, 'a new game folder shows up with no list to edit');
    assert.equal(games.find((g) => g.id === 'spellwake'), undefined, 'a family-only game never shows to visitors');
    const lc = games.find((g) => g.id === 'last-card');
    assert.equal(lc.playsLike, 'the classic Uno');
    assert.match(lc.banner, /^\/game-assets\/last-card\/banner-wide\.jpg/);
    assert.equal(lc.external, undefined, 'no game addresses for visitors');
  } finally {
    await new Promise((r) => app.server.close(r));
    app.db.close?.();
  }
});

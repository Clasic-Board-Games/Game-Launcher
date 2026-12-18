'use strict';
// Car screens: pairing a car with a code, the car's game list and files, and results sent from the car.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };

function carBuild() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'car-builds-'));
  const dir = path.join(root, 'sugar-trail');
  fs.mkdirSync(path.join(dir, 'art'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'car.json'), JSON.stringify({ id: 'sugar-trail', name: 'Sugar Trail', color: '#ff8fc7', icon: 'art/icon.svg', minPlayers: 2, maxPlayers: 4 }));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>Sugar Trail</title>');
  fs.writeFileSync(path.join(dir, 'art', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(dir, '.secret'), 'not served');
  // A build for a game this launcher doesn't have is not offered.
  fs.mkdirSync(path.join(root, 'nope-game'));
  fs.writeFileSync(path.join(root, 'nope-game', 'car.json'), JSON.stringify({ id: 'nope-game' }));
  fs.writeFileSync(path.join(root, 'nope-game', 'index.html'), 'x');
  return root;
}

async function start() {
  const app = createApp({ dbFile: ':memory:', log: quiet, gamesDir: [path.join(__dirname, '..', 'games')], carBuildDirs: [carBuild()], carRefresh: false });
  await new Promise((r) => app.server.listen(0, r));
  return { ...app, base: `http://127.0.0.1:${app.server.address().port}` };
}

function client(base) {
  let cookie = '';
  return async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body: json, text };
  };
}

test('a car pairs with a code, gets the games, and its results count without ranks', async () => {
  const app = await start();
  try {
    const mom = client(app.base);
    let r = await mom('POST', '/api/families', { familyName: 'Hardy', name: 'Mom', email: 'mom@example.com', password: 'password123' });
    assert.equal(r.status, 200);
    r = await mom('POST', '/api/members', { name: 'Milo', pin: '1234', color: '#1D4ED8' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const milo = app.db.prepare("SELECT id FROM users WHERE name = 'Milo'").get().id;
    const momId = app.db.prepare("SELECT id FROM users WHERE name = 'Mom'").get().id;
    app.db.prepare('INSERT INTO hub_players (family_id, hub_user_id, user_id, made_by_hub, created_at) SELECT family_id, ?, id, 0, 0 FROM users WHERE id = ?').run('Hub-Milo', milo);

    r = await mom('GET', '/api/cars');
    assert.deepEqual(r.body.games, [{ id: 'sugar-trail', name: 'Sugar Trail' }]);
    r = await mom('POST', '/api/cars/code');
    assert.match(r.body.code, /^[A-Z2-9]{6}$/);
    const code = r.body.code;

    const car = client(app.base);
    r = await car('POST', '/api/car/pair', { code: 'WRONG1', name: 'Minivan' });
    assert.equal(r.status, 400);
    r = await car('POST', '/api/car/pair', { code: code.toLowerCase(), name: 'Minivan' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.family.name, 'Hardy');
    const auth = { authorization: `Bearer ${r.body.token}` };
    r = await car('POST', '/api/car/pair', { code, name: 'Again' });
    assert.equal(r.status, 400, 'a code works once');

    r = await car('GET', '/api/car/catalog');
    assert.equal(r.status, 401);
    r = await car('GET', '/api/car/catalog', null, auth);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.players.map((p) => [p.name, p.hubUserId]), [['Milo', 'Hub-Milo'], ['Mom', null]]);
    const [g] = r.body.games;
    assert.equal(r.body.games.length, 1);
    assert.equal(g.id, 'sugar-trail');
    assert.match(g.version, /^[0-9a-f]{16}$/);
    assert.deepEqual(g.files.map((f) => f.path), ['art/icon.svg', 'car.json', 'index.html']);
    const idx = g.files.find((f) => f.path === 'index.html');
    r = await car('GET', `/api/car/files/sugar-trail/${g.version}/index.html`, null, auth);
    assert.equal(crypto.createHash('sha256').update(r.text).digest('hex'), idx.sha256);
    r = await car('GET', `/api/car/files/sugar-trail/${g.version}/.secret`, null, auth);
    assert.equal(r.status, 404);
    r = await car('GET', `/api/car/files/sugar-trail/${g.version}/..%2Fsugar-trail%2Fcar.json`, null, auth);
    assert.equal(r.status, 404);

    const result = {
      schema: 1, matchId: 'abcdef0123456789abcdef01', game: 'sugar-trail', startedAt: new Date(Date.now() - 20 * 60000).toISOString(), endedAt: new Date().toISOString(),
      endReason: 'Milo got to the Candy Castle', seats: [
        { seat: 0, kid: 'hub-milo', name: 'Milo', place: 1, stats: { cards: 14 } },
        { seat: 1, kid: 'p9', playerId: momId, name: 'Mom', place: 2 },
        { seat: 2, bot: true, botLevel: 'easy', name: 'Robo', place: 3 },
      ],
    };
    r = await car('POST', '/api/car/results', result, auth);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.recorded.map((x) => [x.name, x.place]), [['Milo', 1], ['Mom', 2]]);
    assert.ok(r.body.xp.length >= 1);
    r = await car('POST', '/api/car/results', result, auth);
    assert.equal(r.status, 200, 'sending it again counts once');

    const m = app.db.prepare("SELECT * FROM matches WHERE game_id = 'sugar-trail'").all();
    assert.equal(m.length, 1);
    assert.equal(m[0].ranked, 0);
    assert.match(JSON.parse(m[0].summary).text, /^In the car · Milo got/);
    assert.deepEqual({ ...app.db.prepare("SELECT wins, losses FROM casual_records WHERE user_id = ? AND game_id = 'sugar-trail'").get(milo) }, { wins: 1, losses: 0 });
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM ratings').get().n, 0, 'no ranks');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM skill_ratings').get().n, 0, 'no ranks');

    r = await car('POST', '/api/car/results', { ...result, matchId: 'ffffff0123456789abcdef01', game: 'chess-9000' }, auth);
    assert.equal(r.status, 422);

    r = await mom('GET', '/api/cars');
    assert.equal(r.body.cars[0].name, 'Minivan');
    assert.equal(r.body.cars[0].games, 1);
    r = await mom('DELETE', `/api/cars/${r.body.cars[0].id}`);
    assert.equal(r.status, 200);
    r = await car('GET', '/api/car/catalog', null, auth);
    assert.equal(r.status, 401, 'a disconnected car is out');

    const kid = client(app.base);
    r = await kid('POST', '/api/cars/code');
    assert.equal(r.status, 401);
  } finally {
    app.server.close();
  }
});

test('car builds are fetched from car-games.json entries (a local folder here)', async () => {
  const { refreshAll, loadBuilds } = require('../server/car-builds');
  const src = carBuild();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'car-out-'));
  const done = await refreshAll(out, { log: quiet, entries: [{ id: 'sugar-trail', repo: src, path: 'sugar-trail' }, { id: 'tessera', repo: src, path: 'missing' }] });
  assert.deepEqual(done, ['sugar-trail@local']);
  const b = loadBuilds([out], { log: quiet }).get('sugar-trail');
  assert.equal(b.name, 'Sugar Trail');
  assert.equal(b.icon, 'art/icon.svg');
  assert.ok(!b.files.some((f) => f.path.startsWith('.')), 'dot files are never offered');
});

'use strict';
// Family Hub sign-in: connecting a hub, kids signed in by a hub pass, the hub's manage calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };

/** A pretend Family Hub: serves its public key and signs passes. */
async function fakeHub() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const kid = 'hubkey1';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
  const server = http.createServer((req, res) => {
    if (req.url === '/api/windows/games/jwks.json') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ keys: [jwk] })); }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const sign = (claims, { key = privateKey, keyId = kid } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const input = `${b({ alg: 'ES256', typ: 'JWT', kid: keyId })}.${b({ iss: origin, aud: 'family-game-launcher', iat: now, exp: now + 60, jti: crypto.randomUUID(), ...claims })}`;
    return `${input}.${crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
  };
  return { server, origin, sign };
}

async function start() {
  const app = createApp({ dbFile: ':memory:', log: quiet, gamesDir: [require('node:path').join(__dirname, '..', 'games')] });
  await new Promise((r) => app.server.listen(0, r));
  return { ...app, base: `http://127.0.0.1:${app.server.address().port}` };
}

function client(base) {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  call.cookie = () => cookie;
  return call;
}

test('a kid is signed in by their Family Hub, and the hub manages links', async () => {
  const app = await start();
  const hub = await fakeHub();
  try {
    const mom = client(app.base);
    let r = await mom('POST', '/api/families', { familyName: 'Hardy', name: 'Mom', email: 'mom@example.com', password: 'password123' });
    assert.equal(r.status, 200);

    // Not connected yet: a pass is refused.
    const kidA = client(app.base);
    r = await kidA('POST', '/api/hub/login', { token: hub.sign({ scope: 'login', sub: 'u-brigham', name: 'Brigham', color: '#3b82f6', role: 'kid' }) });
    assert.equal(r.status, 401);

    // A parent connects the hub.
    r = await mom('POST', '/api/hub/link', { hubUrl: hub.origin });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.fingerprint, /^([0-9A-F]{2}:){7}[0-9A-F]{2}$/);
    r = await mom('GET', '/api/hub/link');
    assert.equal(r.body.connected, true);

    // A player can't connect a hub.
    // First sign-in makes a new kid player (option A), with the hub's name.
    const pass = hub.sign({ scope: 'login', sub: 'u-brigham', name: 'Brigham', color: '#3b82f6', role: 'kid' });
    r = await kidA('POST', '/api/hub/login', { token: pass });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.name, 'Brigham');
    assert.equal(r.body.user.role, 'kid');
    const brighamId = r.body.user.id;
    r = await kidA('GET', '/api/me');
    assert.equal(r.body.user.id, brighamId);

    // The same pass can't be used twice.
    r = await client(app.base)('POST', '/api/hub/login', { token: pass });
    assert.equal(r.status, 401);
    assert.match(r.body.error, /already used/);

    // Next time: same player; the hub's new name follows (it made this player).
    r = await client(app.base)('POST', '/api/hub/login', { token: hub.sign({ scope: 'login', sub: 'u-brigham', name: 'Brig', color: '#3b82f6', role: 'kid' }) });
    assert.equal(r.body.user.id, brighamId);
    assert.equal(r.body.user.name, 'Brig');

    // Never a parent.
    r = await client(app.base)('POST', '/api/hub/login', { token: hub.sign({ scope: 'login', sub: 'u-dad', name: 'Dad', role: 'parent' }) });
    assert.equal(r.status, 403);

    // Bad passes: wrong key, wrong scope, too long a lifetime, expired.
    const { privateKey: other } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    for (const [claims, opts] of [
      [{ scope: 'login', sub: 'x' }, { key: other }],
      [{ scope: 'manage', sub: 'x' }, {}],
      [{ scope: 'login', sub: 'x', exp: Math.floor(Date.now() / 1000) + 3600 }, {}],
      [{ scope: 'login', sub: 'x', iat: Math.floor(Date.now() / 1000) - 400, exp: Math.floor(Date.now() / 1000) - 300 }, {}],
    ]) {
      r = await client(app.base)('POST', '/api/hub/login', { token: hub.sign(claims, opts) });
      assert.equal(r.status, 401, JSON.stringify(claims));
    }

    // The hub's side.
    const manage = (method, url, body) => client(app.base)(method, `/api/hub/manage${url}`, body, { authorization: `Bearer ${hub.sign({ scope: 'manage', sub: 'hub' })}` });
    r = await manage('GET', '/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.family, 'Hardy');
    r = await manage('GET', '/players');
    const brig = r.body.players.find((p) => p.id === brighamId);
    assert.equal(brig.hubUserId, 'u-brigham');
    assert.equal(r.body.players.find((p) => p.role === 'parent').linkable, false);

    // Link a hub kid to an existing player (made in the launcher with a PIN).
    r = await mom('POST', '/api/members', { name: 'Brielle', pin: '1234', color: '#B4235A' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const brielleId = (await manage('GET', '/players')).body.players.find((p) => p.name === 'Brielle').id;
    r = await manage('PUT', '/links/u-brielle', { userId: brielleId });
    assert.equal(r.body.userId, brielleId);
    r = await client(app.base)('POST', '/api/hub/login', { token: hub.sign({ scope: 'login', sub: 'u-brielle', name: 'Brielle H', role: 'kid' }) });
    assert.equal(r.body.user.id, brielleId);
    assert.equal(r.body.user.name, 'Brielle', 'a player made in the launcher keeps its own name');
    // A parent can't be linked.
    const momId = (await manage('GET', '/players')).body.players.find((p) => p.role === 'parent').id;
    r = await manage('PUT', '/links/u-x', { userId: momId });
    assert.equal(r.status, 403);
    // "Make a new player" and unlink.
    r = await manage('PUT', '/links/u-ashton', { userId: 'new', name: 'Ashton', color: '#22c55e' });
    assert.equal(r.body.player.name, 'Ashton');
    r = await manage('PUT', '/links/u-ashton', { userId: null });
    assert.equal(r.body.userId, null);

    // The library for the Games tile, with each game's own art.
    r = await manage('GET', '/catalog');
    assert.equal(r.status, 200);
    const lowTide = r.body.games.find((g) => g.id === 'low-tide');
    assert.ok(lowTide, 'Low Tide is in the library');
    assert.match(lowTide.icon, /^\/game-assets\/low-tide\/icon\.svg(\?v=\w+)?$/);
    assert.match(lowTide.cover.image, /^\/game-assets\/low-tide\/cover\.jpg(\?v=\w+)?$/);
    assert.equal(lowTide.play, '/game/low-tide/play');
    assert.ok(Array.isArray(r.body.rooms));
    const art = await fetch(app.base + lowTide.cover.image);
    assert.equal(art.status, 200, 'art needs no sign-in');

    // A manage pass from another key is refused.
    r = await client(app.base)('GET', '/api/hub/manage/status', null, { authorization: `Bearer ${hub.sign({ scope: 'manage', sub: 'hub' }, { key: other })}` });
    assert.equal(r.status, 401);

    // The sign-in page.
    const page = await fetch(app.base + '/hub-login');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /\/api\/hub\/login/);

    // Disconnecting stops new sign-ins.
    r = await mom('DELETE', '/api/hub/link');
    r = await client(app.base)('POST', '/api/hub/login', { token: hub.sign({ scope: 'login', sub: 'u-brigham', name: 'Brig', role: 'kid' }) });
    assert.equal(r.status, 401);
  } finally {
    hub.server.close();
    app.server.close();
    app.io.close();
    app.load?.stop?.();
  }
});

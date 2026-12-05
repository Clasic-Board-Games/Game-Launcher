'use strict';
// Low Tide plugs in like Skyline Syndicate: its own container, player tokens, signed results
// with x-game-id / x-game-signature headers and its own numeric stats (lowest score wins).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.GAME_RESULT_SECRET_LOW_TIDE = 'low-tide-secret';
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };
const GAME = 'low-tide';

function client(base) {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
}

function signedPost(base, payload) {
  const body = JSON.stringify(payload);
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', 'low-tide-secret').update(`${t}.${body}`).digest('hex');
  return fetch(base + '/api/v1/matches', {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-game-id': GAME, 'x-game-signature': `t=${t},v1=${v1}`, 'idempotency-key': payload.matchId },
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

test('Low Tide: launch token, ranked result with its own stats', async (t) => {
  const app = createApp({ dbFile: ':memory:', log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  t.after(() => { app.io.close(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;

  const dad = client(base);
  const { user: dadUser } = await dad('POST', '/families', { familyName: 'The Tide family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const inv = await dad('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(base);
  const { user: momUser } = await mom('POST', '/signup', { inviteToken: inv.token, name: 'Mom', email: 'm@x.com', password: 'password123' });

  const { games } = await dad('GET', '/games');
  const lt = games.find((g) => g.id === GAME);
  assert.equal(lt.kind, 'external');
  assert.equal(lt.playable, true);

  const { url } = await dad('POST', `/games/${GAME}/launch`);
  assert.ok(url.startsWith('/play/low-tide/#lt=') || url.includes('/play/low-tide'), url);
  const claims = JSON.parse(Buffer.from(decodeURIComponent(/#lt=([^&]+)/.exec(url)[1]).split('.')[1], 'base64url'));
  assert.equal(claims.aud, GAME);

  // What the Low Tide server sends (packages/server/src/results.ts): Mom left early, so she is rated last.
  const result = {
    schema: 1, matchId: 'lt-1', game: GAME, ranked: true, ladder: 'quick', tableName: 'Beach night', lowWins: true,
    startedAt: new Date(Date.now() - 1200e3).toISOString(), endedAt: new Date().toISOString(), endReason: 'Dad reached 50 points', rounds: 4, seed: 7,
    seats: [
      { seat: 0, playerId: String(momUser.id), displayName: 'Mom', bot: false, botLevel: null, place: 1, leftEarly: true,
        stats: { finalScore: 31, waves: 1, undertows: 0, roundsWon: 2 } },
      { seat: 1, playerId: String(dadUser.id), displayName: 'Dad', bot: false, botLevel: null, place: 2, leftEarly: false,
        stats: { finalScore: 52, waves: 2, undertows: 1, roundsWon: 2 } },
    ],
  };
  const res = await signedPost(base, result);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const dadR = res.body.ratings.find((r) => r.playerId === String(dadUser.id));
  const momR = res.body.ratings.find((r) => r.playerId === String(momUser.id));
  assert.equal(dadR.ladder, 'quick');
  assert.ok(dadR.after > dadR.before && momR.after < momR.before, 'leaving early rates you last');

  const page = await dad('GET', `/games/${GAME}`);
  const totals = Object.fromEntries(page.familyTotals.map((x) => [x.label, x.value]));
  assert.equal(totals['Waves cleared'], 3);
  assert.equal(totals['Lowest finish'], 31);
  assert.equal(totals['Undertows'], 1);
});

test('a /play/<id>/ address that reaches the launcher gets a plain page, not the launcher shell', async (t) => {
  const app = createApp({ dbFile: ':memory:', log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  t.after(() => { app.io.close(); app.server.close(); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  for (const p of ['/play/low-tide/', '/play/low-tide', '/play/nope/x?y=1']) {
    const res = await fetch(base + p, { redirect: 'manual' });
    const html = await res.text();
    assert.equal(res.status, 503, p);
    assert.ok(!html.includes('/app.js') && !html.includes('topbar'), `${p} must not load the launcher`);
  }
  assert.match(await (await fetch(base + '/play/low-tide/')).text(), /Low Tide isn&#39;t running|Low Tide isn't running/);
  // Launcher pages still get the shell.
  assert.match(await (await fetch(base + '/game/low-tide/play')).text(), /app\.js/);
  assert.match(await (await fetch(base + '/players')).text(), /app\.js/);
});

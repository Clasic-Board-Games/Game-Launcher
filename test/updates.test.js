'use strict';
// The launcher's side of auto-update: the updater's internal API, the admin Updates
// page's pass-through, and "New" / "Updated" in the library.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../server/index');
const { cleanSubjects } = require('../server/updates');

const quiet = { warn() {}, error() {}, log() {} };

test('auto-update: internal API, admin pass-through, library badges', async (t) => {
  // A stand-in updater.
  const seen = [];
  const fake = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    seen.push({ method: req.method, url: req.url, secret: req.headers['x-updater-secret'], body: body && JSON.parse(body) });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/status') return res.end(JSON.stringify({ paused: false, targets: [{ id: 'launcher', status: 'ok' }] }));
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => fake.listen(0, r));
  process.env.UPDATER_URL = `http://127.0.0.1:${fake.address().port}`;
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet, updaterSecret: 'sekret' });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => { app.io.close(); app.server.close(); fake.close(); delete process.env.UPDATER_URL; });

  // Internal API: only with the secret (and it looks like nothing is there without it).
  assert.equal((await fetch(base + '/api/internal/activity')).status, 404);
  assert.equal((await fetch(base + '/api/internal/activity', { headers: { 'x-updater-secret': 'nope' } })).status, 404);
  const act = await (await fetch(base + '/api/internal/activity', { headers: { 'x-updater-secret': 'sekret' } })).json();
  assert.equal(act.pluginPlaying, 0);
  assert.deepEqual(act.games, {});

  // A parent account (the site's first one is admin) to see the library and the panel.
  const jar = new Map();
  const call = async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'content-type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body && JSON.stringify(body) });
    for (const set of res.headers.getSetCookie()) { const [kv] = set.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  await call('POST', '/families', { familyName: 'Hardy', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const gameId = (await call('GET', '/games')).games[0].id;
  assert.equal((await call('GET', '/games')).games[0].recentUpdate, null);

  // The updater reports updates: the library shows them.
  const post = (body) => fetch(base + '/api/internal/updates', { method: 'POST', headers: { 'content-type': 'application/json', 'x-updater-secret': 'sekret' }, body: JSON.stringify(body) });
  assert.equal((await post({ updated: { gameId, from: 'a', to: 'b', subjects: ['Faster trading (#4)', 'Merge pull request #3 from x/y'], first: false } })).status, 200);
  let g = (await call('GET', '/games')).games.find((x) => x.id === gameId);
  assert.equal(g.recentUpdate.kind, 'updated');
  assert.deepEqual(g.recentUpdate.whatsNew, ['Faster trading']);
  await post({ updated: { gameId, from: null, to: 'c', subjects: [], first: true } });
  g = (await call('GET', `/games/${gameId}`)).game;
  assert.equal(g.recentUpdate.kind, 'new');
  assert.equal((await post({ waiting: { gameId, name: 'x' } })).status, 200);

  // Admin Updates page: passes status and buttons through to the updater, with the secret.
  await call('POST', '/admin/unlock', { password: 'password123' });
  const st = await call('GET', '/admin/updates');
  assert.equal(st.available, true);
  assert.equal(st.targets[0].id, 'launcher');
  await call('POST', '/admin/updates/action', { action: 'update', target: 'launcher' });
  assert.deepEqual(seen.at(-1), { method: 'POST', url: '/action', secret: 'sekret', body: { action: 'update', target: 'launcher' } });
  await assert.rejects(call('POST', '/admin/updates/action', { action: 'rm -rf' }), (e) => e.status === 400);

  // Updater not running: the page says how to start it.
  fake.close();
  process.env.UPDATER_URL = 'http://127.0.0.1:9';
  const app2 = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet, updaterSecret: '' });
  t.after(() => { app2.io.close(); app2.server.close(); });
  assert.equal(app2.updates.activity().pluginPlaying, 0);
});

test('auto-update: what players see as "What\'s new"', () => {
  assert.deepEqual(cleanSubjects(['Merge pull request #9 from a/b', 'Bigger cards on phones (#12)', 'chore: deps', 'Fix dice']), ['Bigger cards on phones', 'Fix dice']);
});

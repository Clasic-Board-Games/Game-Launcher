'use strict';
// Admin panel API: who gets in, families, accounts, usage and live load.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };

async function startServer() {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  return { ...app, base: `http://127.0.0.1:${app.server.address().port}` };
}

function client(base) {
  const jar = new Map();
  const cookieFor = (url) => [...jar].filter(([k]) => k !== 'fgl_admin' || url.startsWith('/admin')).map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie: cookieFor(url) }, body: body && JSON.stringify(body) });
    for (const set of res.headers.getSetCookie()) {
      const [kv] = set.split(';');
      const i = kv.indexOf('=');
      if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1)); else jar.delete(kv.slice(0, i));
    }
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  const socket = () => ioc(base, { extraHeaders: { cookie: cookieFor('/') }, transports: ['websocket'], forceNew: true });
  return { call, socket, jar };
}

test('admin panel: access, families, players, usage and load', async (t) => {
  const srv = await startServer();
  t.after(() => { srv.io.close(); srv.server.close(); });

  // Signed out: no admin API. The page itself is served (it shows "sign in first").
  await assert.rejects(client(srv.base).call('GET', '/admin/overview'), (e) => e.status === 401);
  const page = await fetch(srv.base + '/admin/users');
  assert.match(await page.text(), /admin\.js/);

  // Whoever sets the site up is the admin.
  const dad = client(srv.base);
  const made = await dad.call('POST', '/families', { familyName: 'The Hardy family', name: 'Dad', email: 'dad@x.com', password: 'password123' });
  assert.equal(made.user.admin, true);
  const me = await dad.call('GET', '/me');
  assert.equal(me.user.admin, true);

  // The panel starts locked; Dad unlocks it with his own password.
  await assert.rejects(dad.call('GET', '/admin/overview'), (e) => e.status === 423);
  assert.equal((await dad.call('GET', '/admin/status')).unlocked, false);
  await assert.rejects(dad.call('POST', '/admin/unlock', { password: 'wrong-one' }), (e) => e.status === 401);
  await dad.call('POST', '/admin/unlock', { password: 'password123' });
  assert.equal((await dad.call('GET', '/admin/status')).unlocked, true);

  // A second family can't be made from the sign-in page, but the admin can make one.
  await assert.rejects(client(srv.base).call('POST', '/families', { familyName: 'Smith', name: 'Sam', email: 's@x.com', password: 'password123' }), (e) => e.status === 403);
  const { family: smith } = await dad.call('POST', '/admin/families', { name: 'The Smith family' });
  assert.match(smith.code, /^SMITH-/);

  // Add a grown-up and a kid straight into it.
  const { user: sam } = await dad.call('POST', '/admin/users', { familyId: smith.id, name: 'Sam', role: 'parent', email: 'sam@x.com', password: 'password123' });
  assert.equal(sam.family.name, 'The Smith family');
  assert.equal(sam.admin, false);
  const { user: kid } = await dad.call('POST', '/admin/users', { familyId: smith.id, name: 'Kit', role: 'kid', pin: '1234' });
  await assert.rejects(dad.call('POST', '/admin/users', { familyId: smith.id, name: 'X', role: 'kid' }), /PIN/);
  await assert.rejects(dad.call('POST', '/admin/users', { familyId: smith.id, name: 'Y', role: 'player', email: 'sam@x.com', password: 'password123' }), /already/);

  // Sam signs in, sees only their own family, and can't open the admin API.
  const samC = client(srv.base);
  const samMe = await samC.call('POST', '/login', { email: 'sam@x.com', password: 'password123' });
  assert.equal(samMe.family.name, 'The Smith family');
  assert.equal(samMe.user.admin, false);
  await assert.rejects(samC.call('GET', '/admin/users'), (e) => e.status === 403);
  const samFamily = await samC.call('GET', '/family');
  assert.deepEqual(samFamily.members.map((m) => m.name).sort(), ['Kit', 'Sam']);

  // The kid signs in with the Smith family code.
  const kidC = client(srv.base);
  await kidC.call('POST', '/login/pin', { familyCode: smith.code, userId: kid.id, pin: '1234' });

  // Live: Sam online over a socket shows up, with today's activity counted.
  const s = samC.socket();
  await new Promise((r) => s.on('connect', r));
  t.after(() => s.close());
  await new Promise((r) => setTimeout(r, 50));
  const live = await dad.call('GET', '/admin/live');
  assert.ok(live.people.some((p) => p.name === 'Sam' && p.family === 'The Smith family'));
  const ov = await dad.call('GET', '/admin/overview');
  assert.equal(ov.totals.families, 2);
  assert.equal(ov.totals.users, 3);
  assert.equal(ov.totals.online, 1);
  assert.equal(ov.days.length, 14);
  assert.equal(ov.days.at(-1).active, 1);
  assert.ok(ov.load.memTotal > 0);

  // Users list covers every family.
  const { users } = await dad.call('GET', '/admin/users');
  assert.equal(users.length, 3);
  assert.equal(users.find((u) => u.name === 'Sam').presence.status, 'online');

  // Make Sam an admin, then take it back.
  await dad.call('PATCH', `/admin/users/${sam.id}`, { admin: true });
  await assert.rejects(samC.call('GET', '/admin/overview'), (e) => e.status === 423);
  await samC.call('POST', '/admin/unlock', { password: 'password123' });
  assert.ok((await samC.call('GET', '/admin/overview')).totals);
  await dad.call('PATCH', `/admin/users/${sam.id}`, { admin: false });
  await assert.rejects(dad.call('PATCH', `/admin/users/${made.user.id}`, { admin: false }), /own admin/);

  // Switch Sam off: signed out and can't sign back in. Then back on.
  const gone = new Promise((r) => s.on('disconnect', r));
  await dad.call('PATCH', `/admin/users/${sam.id}`, { disabled: true });
  await gone;
  await assert.rejects(samC.call('GET', '/family'), (e) => e.status === 401);
  await assert.rejects(samC.call('POST', '/login', { email: 'sam@x.com', password: 'password123' }), /switched off/);
  await dad.call('PATCH', `/admin/users/${sam.id}`, { disabled: false, password: 'newpassword1' });
  await samC.call('POST', '/login', { email: 'sam@x.com', password: 'newpassword1' });

  // Move the kid to the Hardy family; the kid gets signed out.
  await dad.call('PATCH', `/admin/users/${kid.id}`, { familyId: made.family.id });
  await assert.rejects(kidC.call('GET', '/family'), (e) => e.status === 401);
  const hardy = await dad.call('GET', '/family');
  assert.ok(hardy.members.some((m) => m.name === 'Kit'));

  // Invite link into another family.
  const inv = await dad.call('POST', `/admin/families/${smith.id}/invites`, { name: 'Ana', role: 'player' });
  assert.equal((await client(srv.base).call('GET', `/invites/${inv.token}`)).familyName, 'The Smith family');

  // Rename + new code; deleting a family with people in it is refused.
  const before = smith.code;
  const { family: renamed } = await dad.call('PATCH', `/admin/families/${smith.id}`, { name: 'The Smiths', newCode: true });
  assert.equal(renamed.name, 'The Smiths');
  assert.notEqual(renamed.code, before);
  await assert.rejects(dad.call('DELETE', `/admin/families/${smith.id}`), /Move or remove/);
  await dad.call('DELETE', `/admin/users/${sam.id}`);
  await dad.call('DELETE', `/admin/families/${smith.id}`);
  assert.equal((await dad.call('GET', '/admin/families')).families.length, 1);

  // Games and load.
  const g = await dad.call('GET', '/admin/games');
  assert.ok(Array.isArray(g.games));
  const load = await dad.call('GET', '/admin/load');
  assert.ok(load.host.cpus >= 1);
  assert.ok(load.host.memory.total > 0);
  assert.ok(load.launcher.rss > 0);
  assert.ok(load.history.length >= 1);
});

test('admin panel lock: shared ADMIN_PASSWORD, lock, sign-out, other admins and rate limit', async (t) => {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet, adminPassword: 'family-admin-pw' });
  await new Promise((r) => app.server.listen(0, r));
  const srv = { ...app, base: `http://127.0.0.1:${app.server.address().port}` };
  t.after(() => { srv.io.close(); srv.server.close(); });

  const dad = client(srv.base);
  await dad.call('POST', '/families', { familyName: 'Lock', name: 'Dad', email: 'dad@x.com', password: 'password123' });
  assert.equal((await dad.call('GET', '/admin/status')).mode, 'shared');
  // With ADMIN_PASSWORD set, the account password doesn't unlock it.
  await assert.rejects(dad.call('POST', '/admin/unlock', { password: 'password123' }), (e) => e.status === 401);
  await dad.call('POST', '/admin/unlock', { password: 'family-admin-pw' });
  await dad.call('GET', '/admin/overview');

  // The unlock belongs to this sign-in: stealing only the admin cookie doesn't help.
  const other = client(srv.base);
  await other.call('POST', '/login', { email: 'dad@x.com', password: 'password123' });
  other.jar.set('fgl_admin', dad.jar.get('fgl_admin'));
  await assert.rejects(other.call('GET', '/admin/overview'), (e) => e.status === 423);

  // Lock it again.
  await dad.call('POST', '/admin/lock');
  await assert.rejects(dad.call('GET', '/admin/overview'), (e) => e.status === 423);

  // Signing out ends the unlock too.
  await dad.call('POST', '/admin/unlock', { password: 'family-admin-pw' });
  const saved = dad.jar.get('fgl_admin');
  await dad.call('POST', '/logout');
  await dad.call('POST', '/login', { email: 'dad@x.com', password: 'password123' });
  dad.jar.set('fgl_admin', saved);
  await assert.rejects(dad.call('GET', '/admin/overview'), (e) => e.status === 423);

  // Non-admins can't even try the password.
  const { user: kid } = await (async () => { await dad.call('POST', '/admin/unlock', { password: 'family-admin-pw' }); return dad.call('POST', '/admin/users', { familyId: 1, name: 'Pat', role: 'player', email: 'pat@x.com', password: 'password123' }); })();
  assert.ok(kid.id);
  const pat = client(srv.base);
  await pat.call('POST', '/login', { email: 'pat@x.com', password: 'password123' });
  await assert.rejects(pat.call('POST', '/admin/unlock', { password: 'family-admin-pw' }), (e) => e.status === 403);

  // Five wrong tries lock out further tries for a while.
  const d2 = client(srv.base);
  await d2.call('POST', '/login', { email: 'dad@x.com', password: 'password123' });
  for (let i = 0; i < 5; i++) await assert.rejects(d2.call('POST', '/admin/unlock', { password: 'nope' }), (e) => e.status === 401);
  await assert.rejects(d2.call('POST', '/admin/unlock', { password: 'family-admin-pw' }), (e) => e.status === 429);
});

test('ADMIN_EMAILS makes those accounts admins', async () => {
  const { openDb, ensureAdmin } = require('../server/db');
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'F', 'F-1', 1)`).run();
  db.prepare(`INSERT INTO users (family_id, name, color, role, email, created_at) VALUES (1, 'A', '#000', 'parent', 'a@x.com', 1)`).run();
  db.prepare(`INSERT INTO users (family_id, name, color, role, email, created_at) VALUES (1, 'B', '#000', 'player', 'b@x.com', 2)`).run();
  ensureAdmin(db, 'B@x.com');
  const admins = db.prepare('SELECT name FROM users WHERE site_admin = 1').all().map((r) => r.name);
  assert.deepEqual(admins, ['B']);
});

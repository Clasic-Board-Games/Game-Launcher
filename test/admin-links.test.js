'use strict';
// Site admins link families and make players friends with nobody approving it (server/admin-links.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };
const PW = 'password123';

function client(base) {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie: cookie() }, body: body && JSON.stringify(body) });
    for (const set of res.headers.getSetCookie()) {
      const [kv] = set.split(';'); const i = kv.indexOf('=');
      if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1)); else jar.delete(kv.slice(0, i));
    }
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  return { call, socket: () => ioc(base, { extraHeaders: { cookie: cookie() }, transports: ['websocket'], forceNew: true }) };
}
const emit = (s, ev, data = {}) => new Promise((resolve, reject) => s.emit(ev, data, (r) => (r.ok ? resolve(r) : reject(new Error(r.error)))));
const get = (s) => emit(s, 'friends:get');
const names = (r) => r.friends.map((f) => f.name).sort();

/** Three families: Hardy (Dad the admin, Mason kid), Rivera (Ana, Sofia kid, Gus guest), Parker (Tom). */
async function setup(t) {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });
  const dad = client(base);
  const { user, family } = await dad.call('POST', '/families', { familyName: 'Hardy', name: 'Dad', email: 'dad@x.com', password: PW });
  await dad.call('POST', '/admin/unlock', { password: PW });
  const id = { Dad: user.id, Hardy: family.id };
  for (const n of ['Rivera', 'Parker']) id[n] = (await dad.call('POST', '/admin/families', { name: n })).family.id;
  for (const [name, fam, role] of [['Mason', 'Hardy', 'kid'], ['Ana', 'Rivera', 'parent'], ['Sofia', 'Rivera', 'kid'], ['Gus', 'Rivera', 'guest'], ['Tom', 'Parker', 'parent']]) {
    id[name] = (await dad.call('POST', '/admin/users', { familyId: id[fam], name, role, ...(role === 'kid' ? { pin: '1234' } : { email: `${name.toLowerCase()}@x.com`, password: PW }) })).user.id;
  }
  const signIn = async (name) => {
    const c = client(base);
    await c.call('POST', '/login', { email: `${name.toLowerCase()}@x.com`, password: PW });
    const s = c.socket(); sockets.push(s);
    await new Promise((r) => s.once('connect', r));
    return { ...c, s };
  };
  const connect = () => { const s = dad.socket(); sockets.push(s); return new Promise((r) => s.once('connect', () => r(s))); };
  return { app, base, dad, id, signIn, connect };
}

test('only an unlocked admin can link families or make friends', async (t) => {
  const { dad, id, signIn } = await setup(t);
  const ana = await signIn('Ana');
  await assert.rejects(ana.call('POST', '/admin/links', { familyId: id.Rivera, links: [{ familyId: id.Hardy, tag: 'Cousins' }] }), (e) => e.status === 403);
  await assert.rejects(ana.call('POST', '/admin/friends', { userIds: [id.Ana, id.Tom] }), (e) => e.status === 403);
  await dad.call('POST', '/admin/lock');
  await assert.rejects(dad.call('POST', '/admin/friends', { userIds: [id.Ana, id.Tom] }), (e) => e.status === 423);
});

test('an admin links families at once: friends, notices, waiting request, undo', async (t) => {
  const { dad, id, signIn, connect } = await setup(t);
  const ana = await signIn('Ana');
  const mine = await connect();
  // Ana asked Dad's family and nobody has answered.
  await ana.call('POST', '/family/relatives/invites', { name: 'Dad', tag: 'Grandparents', targetFamilyId: id.Hardy });
  let c = await dad.call('GET', '/admin/connections');
  assert.deepEqual(c.asks, [{ from: id.Rivera, to: id.Hardy, tag: 'Grandparents', tagBack: 'Grandkids', kids: true }]);
  assert.deepEqual(names(await get(ana.s)), ['Gus', 'Sofia']);

  const pushed = new Promise((r) => ana.s.once('friends:changed', r));
  await dad.call('POST', '/admin/links', { familyId: id.Hardy, links: [{ familyId: id.Rivera, tag: 'Grandkids' }, { familyId: id.Parker, tag: 'Cousins' }] });
  await pushed;
  const a = await get(ana.s);
  assert.deepEqual(names(a), ['Dad', 'Gus', 'Mason', 'Sofia']);
  assert.deepEqual(a.notices.map((x) => x.text), ["An admin linked your family with Hardy (Grandparents). You're all friends now."]);
  assert.deepEqual(names(await get(mine)), ['Ana', 'Mason', 'Sofia', 'Tom']);
  assert.equal((await get(mine)).notices.length, 2);

  // Someone else can't clear Ana's notice; Ana sees it once.
  await emit(mine, 'friends:notices-seen', { ids: a.notices.map((x) => x.id) });
  assert.equal((await get(ana.s)).notices.length, 1);
  await emit(ana.s, 'friends:notices-seen', { ids: a.notices.map((x) => x.id) });
  assert.equal((await get(ana.s)).notices.length, 0);

  c = await dad.call('GET', '/admin/connections');
  assert.equal(c.asks.length, 0);
  assert.equal(c.links.length, 2);
  assert.equal(c.log[0].text, 'Linked Hardy with Rivera and Parker');
  await assert.rejects(dad.call('POST', '/admin/links', { familyId: id.Rivera, links: [{ familyId: id.Hardy, tag: 'Cousins' }] }), /already linked/);

  await dad.call('POST', `/admin/connections/${c.log[0].id}/undo`);
  c = await dad.call('GET', '/admin/connections');
  assert.equal(c.links.length, 0);
  assert.equal(c.asks.length, 1, 'the waiting request is back');
  assert.equal(c.log[0].undone, true);
  const tom = await signIn('Tom');
  assert.equal((await get(tom.s)).notices.length, 0, 'an undone change is never announced');
  assert.deepEqual(names(await get(mine)), ['Mason']);
});

test('links: change words and kids, unlink, silent, bad input', async (t) => {
  const { dad, id, signIn } = await setup(t);
  const L = `/admin/links/${id.Rivera}/${id.Hardy}`;
  await assert.rejects(dad.call('POST', '/admin/links', { familyId: id.Hardy, links: [] }), /at least one/);
  await assert.rejects(dad.call('POST', '/admin/links', { familyId: id.Hardy, links: [{ familyId: id.Hardy, tag: 'Cousins' }] }), /another family/);
  await assert.rejects(dad.call('POST', '/admin/links', { familyId: id.Hardy, links: [{ familyId: id.Rivera }] }), /related/);
  await assert.rejects(dad.call('DELETE', L), (e) => e.status === 404);
  await dad.call('POST', '/admin/links', { familyId: id.Hardy, links: [{ familyId: id.Rivera, tag: 'Cousins' }], tell: false });
  const ana = await signIn('Ana');
  let r = await get(ana.s);
  assert.equal(r.notices.length, 0);
  assert.deepEqual(names(r), ['Dad', 'Gus', 'Mason', 'Sofia']);

  await dad.call('PATCH', L, { tag: 'In-laws', tagBack: 'Family friends', kids: false });
  r = await get(ana.s);
  assert.deepEqual(names(r), ['Dad', 'Gus', 'Sofia']);
  assert.equal(r.friends.find((f) => f.name === 'Dad').relationTag, 'In-laws');
  assert.equal((await dad.call('PATCH', L, {})).changed, false);

  await dad.call('DELETE', L);
  assert.deepEqual(names(await get(ana.s)), ['Gus', 'Sofia']);
  // Undo walks back one change at a time, newest first.
  let { log } = await dad.call('GET', '/admin/connections');
  await assert.rejects(dad.call('POST', `/admin/connections/${log[1].id}/undo`), /latest/);
  await dad.call('POST', `/admin/connections/${log[0].id}/undo`);
  assert.deepEqual(names(await get(ana.s)), ['Dad', 'Gus', 'Sofia']);
  await dad.call('POST', `/admin/connections/${log[1].id}/undo`);
  r = await get(ana.s);
  assert.deepEqual(names(r), ['Dad', 'Gus', 'Mason', 'Sofia']);
  assert.equal(r.friends.find((f) => f.name === 'Dad').relationTag, 'Cousins');
});

test('make friends: everyone with everyone, waiting requests, guests, undo', async (t) => {
  const { dad, id, signIn, connect } = await setup(t);
  const tom = await signIn('Tom'); const ana = await signIn('Ana'); const mine = await connect();
  await emit(tom.s, 'friends:request', { userId: id.Ana });
  await assert.rejects(dad.call('POST', '/admin/friends', { userIds: [id.Tom, id.Tom] }), /two people/);
  await assert.rejects(dad.call('POST', '/admin/friends', { userIds: [id.Tom, id.Gus] }), /guest/);
  await assert.rejects(dad.call('POST', '/admin/friends', { userIds: [id.Tom, 9999] }), (e) => e.status === 404);
  await assert.rejects(dad.call('POST', '/admin/friends', { userIds: [id.Dad, id.Mason] }), /already/);

  // Dad and Mason are family: 5 pairs are new (Tom-Ana was only a request).
  const r = await dad.call('POST', '/admin/friends', { userIds: [id.Dad, id.Mason, id.Ana, id.Tom] });
  assert.equal(r.added, 5);
  assert.deepEqual(names(await get(tom.s)), ['Ana', 'Dad', 'Mason']);
  assert.equal((await get(ana.s)).requests.incoming.length, 0);
  assert.deepEqual((await get(mine)).notices.map((x) => x.text), ['An admin made you friends with Ana and Tom.']);

  // Undo puts the request back as it was, and removes the rest.
  const { log } = await dad.call('GET', '/admin/connections');
  await dad.call('POST', `/admin/connections/${log[0].id}/undo`);
  assert.deepEqual(names(await get(tom.s)), []);
  assert.equal((await get(ana.s)).requests.incoming[0].user.name, 'Tom');

  await dad.call('POST', '/admin/friends', { userIds: [id.Ana, id.Tom], tell: false });
  await dad.call('DELETE', `/admin/friends/${id.Tom}/${id.Ana}`);
  assert.deepEqual(names(await get(tom.s)), []);
  await assert.rejects(dad.call('DELETE', `/admin/friends/${id.Dad}/${id.Mason}`), (e) => e.status === 404);
});

test('friends made by hand outlive a link, and a link answers waiting friend requests', async (t) => {
  const { dad, id, signIn, connect } = await setup(t);
  const ana = await signIn('Ana'); const mine = await connect();
  await emit(ana.s, 'friends:request', { userId: id.Mason });
  await emit(ana.s, 'friends:request', { userId: id.Dad });
  await emit(mine, 'friends:accept', { userId: id.Ana });
  await dad.call('POST', '/admin/links', { familyId: id.Hardy, links: [{ familyId: id.Rivera, tag: 'Cousins' }] });
  assert.equal((await get(ana.s)).requests.outgoing.length, 0);
  await dad.call('DELETE', `/admin/links/${id.Hardy}/${id.Rivera}`);
  assert.deepEqual(names(await get(ana.s)), ['Dad', 'Gus', 'Sofia']);
});

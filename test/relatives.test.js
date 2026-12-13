'use strict';
// Relatives: a parent invites cousins, who start their own family (or link one they have);
// everyone in both families is friends, members added later too. Tables can be friends only.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');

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
  const socket = () => ioc(base, { extraHeaders: { cookie: cookie() }, transports: ['websocket'], forceNew: true });
  return { call, socket };
}
const emit = (s, ev, data = {}) => new Promise((resolve, reject) => s.emit(ev, data, (r) => (r.ok ? resolve(r) : reject(new Error(r.error)))));
const connected = (s) => new Promise((r) => (s.connected ? r() : s.once('connect', r)));
const friendNames = async (s) => (await emit(s, 'friends:get')).friends.map((f) => f.name).sort();

test('a cousin invite starts a new family, links both and friends everyone', async (t) => {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });

  const cade = client(base);
  await cade.call('POST', '/families', { familyName: 'Caldwell', name: 'Cade', email: 'c@x.com', password: 'password123' });
  const { member: bella } = await cade.call('POST', '/members', { name: 'Bella', pin: '1111' });

  // Only parents can invite relatives; the tag is required.
  await assert.rejects(cade.call('POST', '/family/relatives/invites', { name: 'Jenna' }), /related/);
  const inv = await cade.call('POST', '/family/relatives/invites', { name: 'Jenna', contact: 'j@x.com', tag: 'Cousins' });
  assert.match(inv.path, /^\/relatives\//);

  // Jenna opens the link: sees who invited her, then starts her own family (no admin needed).
  const jenna = client(base);
  const info = await jenna.call('GET', `/relatives/${inv.token}`);
  assert.equal(info.tag, 'Cousins');
  assert.equal(info.fromFamily.name, 'Caldwell');
  assert.deepEqual(info.fromFamily.members.map((m) => m.name).sort(), ['Bella', 'Cade']);
  const made = await jenna.call('POST', `/relatives/${inv.token}/new-family`, { familyName: 'Bennett', name: 'Jenna', email: 'j@x.com', password: 'password123' });
  assert.equal(made.family.name, 'Bennett');
  assert.equal(made.user.role, 'parent');
  assert.equal(made.user.admin, false);
  // The link works once.
  await assert.rejects(client(base).call('GET', `/relatives/${inv.token}`), /expired/);

  // Both families see the link, each with its own word for the other.
  const mine = await cade.call('GET', '/family/relatives');
  assert.equal(mine.links.length, 1);
  assert.equal(mine.links[0].name, 'Bennett');
  assert.equal(mine.links[0].tag, 'Cousins');
  const theirs = await jenna.call('GET', '/family/relatives');
  assert.equal(theirs.links[0].tag, 'Cousins');

  // Everyone is friends at once, kids too, and someone added later joins in.
  const { member: tyler } = await jenna.call('POST', '/members', { name: 'Tyler', pin: '2222' });
  const cs = cade.socket(); const js = jenna.socket(); sockets.push(cs, js);
  await Promise.all([connected(cs), connected(js)]);
  assert.deepEqual(await friendNames(cs), ['Bella', 'Jenna', 'Tyler']);
  assert.deepEqual(await friendNames(js), ['Bella', 'Cade', 'Tyler']);
  const list = (await emit(cs, 'friends:get')).friends;
  assert.equal(list.find((f) => f.name === 'Tyler').relationTag, 'Cousins');
  assert.equal(list.find((f) => f.name === 'Bella').relation, 'family');

  // The Players page knows the relation too.
  const players = (await cade.call('GET', '/players')).players;
  const pj = players.find((p) => p.name === 'Jenna');
  assert.equal(pj.relation, 'relative');
  assert.equal(pj.tag, 'Cousins');
  assert.equal(pj.state, 'friends');
  assert.ok(pj.presence);

  // A parent can rename the tag for their side.
  await cade.call('PATCH', `/family/relatives/${made.family.id}`, { tag: 'Bennett cousins' });
  assert.equal((await cade.call('GET', '/family/relatives')).links[0].tag, 'Bennett cousins');

  // A hand-made friendship survives unlinking; the automatic ones go.
  const cadeId = (await cade.call('GET', '/me')).user.id;
  await emit(js, 'friends:request', { userId: cadeId });
  const caldwellId = (await cade.call('GET', '/me')).family.id;
  await jenna.call('DELETE', `/family/relatives/${caldwellId}`);
  assert.deepEqual(await friendNames(cs), ['Bella']);
  // Jenna's request is a real request now that the link is gone.
  assert.equal((await emit(cs, 'friends:get')).requests.incoming.length, 0, 'requests sent while linked count as already friends');
  await emit(js, 'friends:request', { userId: cadeId });
  await emit(cs, 'friends:accept', { userId: (await jenna.call('GET', '/me')).user.id });
  assert.deepEqual(await friendNames(cs), ['Bella', 'Jenna']);
  assert.ok(bella.id && tyler.id);
});

test('linking a family that already plays here, kids left out, and friends-only tables', async (t) => {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });

  const cade = client(base);
  await cade.call('POST', '/families', { familyName: 'Caldwell', name: 'Cade', email: 'c@x.com', password: 'password123' });
  await cade.call('POST', '/members', { name: 'Bella', pin: '1111' });
  // The admin makes the Parker family (grandparents) the old way.
  await cade.call('POST', '/admin/unlock', { password: 'password123' });
  const { family: parker } = await cade.call('POST', '/admin/families', { name: 'Parker' });
  const roseInv = await cade.call('POST', `/admin/families/${parker.id}/invites`, { name: 'Rose', role: 'parent' });
  const rose = client(base);
  await rose.call('POST', '/signup', { inviteToken: roseInv.token, name: 'Rose', email: 'r@x.com', password: 'password123' });
  const stanInv = await rose.call('POST', '/invites', { name: 'Stan', role: 'player' });
  const stan = client(base);
  await stan.call('POST', '/signup', { inviteToken: stanInv.token, name: 'Stan', email: 's@x.com', password: 'password123' });

  // A link request to an existing family, kids left out. Not a new-family link.
  const req = await cade.call('POST', '/family/relatives/invites', { name: 'Grandma Rose', tag: 'Grandparents', targetFamilyId: parker.id, kids: false });
  await assert.rejects(client(base).call('POST', `/relatives/${req.token}/new-family`, { familyName: 'X', name: 'X', email: 'x@x.com', password: 'password123' }), /already plays here/);
  const asked = await rose.call('GET', '/family/relatives');
  assert.equal(asked.requests.length, 1);
  assert.equal(asked.requests[0].tag, 'Grandkids');
  // Stan isn't a parent, so he can't accept.
  await assert.rejects(stan.call('POST', `/relatives/${req.token}/link`), /parent/);
  await rose.call('POST', `/relatives/${req.token}/link`);
  assert.equal((await rose.call('GET', '/family/relatives')).links[0].tag, 'Grandkids');
  assert.equal((await cade.call('GET', '/family/relatives')).links[0].tag, 'Grandparents');

  const cs = cade.socket(); const ss = stan.socket(); sockets.push(cs, ss);
  await Promise.all([connected(cs), connected(ss)]);
  // Kids were left out: Bella isn't Stan's friend, the grown-ups are.
  assert.deepEqual(await friendNames(ss), ['Cade', 'Rose']);
  assert.deepEqual(await friendNames(cs), ['Bella', 'Rose', 'Stan']);

  // Friends-only tables: Stan (relative) can join, a stranger can't, and the lobby list hides it from them.
  const okan = client(base);
  const { family: okafor } = await cade.call('POST', '/admin/families', { name: 'Okafor' });
  const okInv = await cade.call('POST', `/admin/families/${okafor.id}/invites`, { name: 'Priya', role: 'parent' });
  await okan.call('POST', '/signup', { inviteToken: okInv.token, name: 'Priya', email: 'p@x.com', password: 'password123' });
  const os = okan.socket(); sockets.push(os);
  await connected(os);
  const { room } = await emit(cs, 'room:create', { gameId: 'dice-dash' });
  assert.equal(room.access, 'open');
  assert.equal((await okan.call('GET', '/lobbies')).tables.length, 1);
  await emit(cs, 'room:settings', { access: 'friends' });
  assert.equal((await okan.call('GET', '/lobbies')).tables.length, 0);
  await assert.rejects(emit(os, 'room:join', { code: room.code }), /friends only/);
  const lob = (await stan.call('GET', '/lobbies?game=dice-dash')).tables;
  assert.equal(lob.length, 1);
  assert.equal(lob[0].access, 'friends');
  assert.equal(lob[0].host.tag, 'Grandkids');
  await emit(ss, 'room:join', { code: room.code });
  // An invite lets a non-friend in... but only friends can be invited, so open the table again instead.
  await emit(cs, 'room:settings', { access: 'open' });
  await emit(os, 'room:join', { code: room.code });
  const seats = (await cade.call('GET', '/lobbies')).tables[0].seats.map((x) => x.name).sort();
  assert.deepEqual(seats, ['Cade', 'Priya', 'Stan']);
});

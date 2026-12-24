'use strict';
// Couch play: TV pairing, TV state, scan-to-join guest passes, "What's next?" vote and watching.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');
const { guestPassEnd } = require('../server/couch');

const quiet = { warn() {}, error() {}, log() {} };

function client(base) {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie: cookie() }, body: body && JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const text = await res.text();
    const data = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
    if (!res.ok) throw Object.assign(new Error(data.error || text), { status: res.status });
    return data;
  };
  const socket = () => ioc(base, { extraHeaders: { cookie: cookie() }, transports: ['websocket'], forceNew: true });
  return { call, socket, jar };
}
const emit = (s, ev, data = {}) => new Promise((resolve, reject) => s.emit(ev, data, (r) => (r.ok ? resolve(r) : reject(new Error(r.error)))));
const next = (s, ev, pred = () => true) => new Promise((resolve) => { const h = (d) => { if (pred(d)) { s.off(ev, h); resolve(d); } }; s.on(ev, h); });
const connected = (s) => new Promise((r) => (s.connected ? r() : s.once('connect', r)));
const rejects = async (p, status) => { await assert.rejects(p, (e) => e.status === status); };

async function setup(t) {
  const app = createApp({ dbFile: ':memory:', log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });
  for (const id of ['warcrown', 'last-card']) app.games.get(id).manifest.playable = true;
  const dad = client(base);
  const { user: dadUser } = await dad.call('POST', '/families', { familyName: 'The Couch family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const inv = await dad.call('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(base);
  const { user: momUser } = await mom.call('POST', '/signup', { inviteToken: inv.token, name: 'Mom', email: 'm@x.com', password: 'password123' });
  const ds = dad.socket(); const ms = mom.socket(); sockets.push(ds, ms);
  await Promise.all([connected(ds), connected(ms)]);
  return { app, base, sockets, dad, mom, dadUser, momUser, ds, ms };
}

test('a TV pairs once, then shows the table a family member puts on it', async (t) => {
  const { app, base, dad, mom, ds } = await setup(t);
  const tv = client(base);
  await rejects(tv.call('GET', '/tv/state'), 401);
  const start = await tv.call('POST', '/tv/start');
  assert.match(start.code, /^[A-Z0-9]{4}$/);
  assert.equal((await tv.call('GET', `/tv/poll?p=${start.poll}`)).status, 'waiting');

  // Only parents pair TVs, and only with a live code.
  await rejects(mom.call('POST', '/tv/pair', { code: start.code }), 403);
  await rejects(dad.call('POST', '/tv/pair', { code: 'ZZZZ' }), 404);
  const { tv: paired } = await dad.call('POST', '/tv/pair', { code: start.code.toLowerCase(), name: 'Den', kidsCanHost: false });
  assert.equal(paired.name, 'Den');
  assert.equal(paired.kidsCanHost, false);
  assert.equal((await tv.call('GET', `/tv/poll?p=${start.poll}`)).status, 'paired');
  assert.ok(tv.jar.get('fgl_tv'));

  let st = await tv.call('GET', '/tv/state');
  assert.equal(st.tv.name, 'Den');
  assert.equal(st.show, null);
  assert.equal((await mom.call('GET', '/tv/devices')).tvs.length, 1);

  // Showing needs a seat at a table in a game with a TV view.
  await rejects(dad.call('POST', `/tv/devices/${paired.id}/show`, { gameId: 'warcrown' }), 409);
  await emit(ds, 'presence:update', { where: 'game', gameId: 'warcrown', table: { id: 'tbl-1', name: "Dad's table", status: 'waiting', openSeats: 3, host: true } });
  const shown = await dad.call('POST', `/tv/devices/${paired.id}/show`, { gameId: 'warcrown' });
  assert.match(shown.joinCode, /^[A-Z0-9]{5}$/);
  st = await tv.call('GET', '/tv/state');
  assert.equal(st.show.gameId, 'warcrown');
  assert.equal(st.show.status, 'waiting');
  assert.equal(st.show.people.length, 1);
  assert.equal(st.show.people[0].host, true);
  assert.equal(st.show.joinCode, shown.joinCode);
  assert.equal(st.show.rules.length, 3);
  assert.match(st.show.url, /#lt=.+&watch=tbl-1&tv=1$/);

  // The TV's game token is a spectator with no account: the sync API knows it as the TV.
  const tvToken = decodeURIComponent(st.show.url.match(/#lt=([^&]+)/)[1]);
  const claims = JSON.parse(Buffer.from(tvToken.split('.')[1], 'base64url').toString());
  assert.equal(claims.sub, `tv-${paired.id}`);
  assert.equal(app.couch.tvPlayer(claims.sub).isTv, true);
  const meRes = await fetch(`${base}/api/v1/me`, { headers: { authorization: `Bearer ${tvToken}` } });
  assert.equal(meRes.status, 200);
  assert.equal((await meRes.json()).role, 'tv');

  // QR codes only for this site's own links.
  const svg = await tv.call('GET', `/qr.svg?d=${encodeURIComponent('/j/' + shown.joinCode)}`);
  assert.match(svg, /<svg/);
  await rejects(tv.call('GET', `/qr.svg?d=${encodeURIComponent('https://example.com')}`), 400);

  // Removing the TV signs it out.
  await dad.call('DELETE', `/tv/devices/${paired.id}`);
  await rejects(tv.call('GET', '/tv/state'), 401);
});

test('a guest scans the table code, the host lets them in, and the pass ends at 3 AM', async (t) => {
  const { app, base, dad, ds } = await setup(t);
  await emit(ds, 'presence:update', { where: 'game', gameId: 'last-card', table: { id: 'tbl-9', status: 'waiting', openSeats: 3, host: true } });
  const { code } = await dad.call('POST', '/tables/code', { gameId: 'last-card' });

  const guest = client(base);
  const info = await guest.call('GET', `/j/${code}`);
  assert.equal(info.gameName, app.games.get('last-card').manifest.name);
  assert.equal(info.hostName, 'Dad');
  assert.equal(info.tableId, 'tbl-9');
  await rejects(guest.call('GET', '/j/AAAAA'), 404);
  await rejects(guest.call('POST', '/guest/ask', { code, name: '  ' }), 400);

  const asked = next(ds, 'guest:ask');
  const ask = await guest.call('POST', '/guest/ask', { code, name: 'Ava', color: '#0F766E' });
  const a = await asked;
  assert.equal(a.name, 'Ava');
  assert.equal((await guest.call('GET', `/guest/ask/${ask.id}?s=${ask.secret}`)).status, 'waiting');
  assert.equal((await guest.call('GET', `/guest/ask/${ask.id}?s=wrong`)).status, 'expired');

  await dad.call('POST', '/guest/answer', { id: ask.id, answer: 'in' });
  const done = await guest.call('GET', `/guest/ask/${ask.id}?s=${ask.secret}`);
  assert.equal(done.status, 'approved');
  assert.equal(done.next, '/game/last-card/play?join=tbl-9');
  const me = await guest.call('GET', '/me');
  assert.equal(me.user.role, 'guest');
  assert.equal(me.user.name, 'Ava');
  await rejects(guest.call('POST', '/tables/code', { gameId: 'last-card' }), 403);
  // The approval link works once.
  assert.equal((await client(base).call('GET', `/guest/ask/${ask.id}?s=${ask.secret}`)).status, 'used');

  // 3 AM: the pass ends.
  assert.equal(app.couch.expireGuests(guestPassEnd() + 1), 1);
  await rejects(guest.call('GET', '/me').then((r) => { if (!r.user) throw Object.assign(new Error('signed out'), { status: 401 }); return r; }), 401);
});

test('guestPassEnd is the next 3 AM at least an hour away', () => {
  const at = (h, m = 0) => new Date(2026, 11, 17, h, m).getTime();
  assert.equal(guestPassEnd(at(20)), new Date(2026, 11, 18, 3).getTime());
  assert.equal(guestPassEnd(at(1)), new Date(2026, 11, 17, 3).getTime());
  assert.equal(guestPassEnd(at(2, 30)), new Date(2026, 11, 18, 3).getTime());
});

test("a game ending starts the What's next? vote; the host has the final say", async (t) => {
  const { ds, ms, dadUser } = await setup(t);
  const table = (status, host) => ({ id: 'tbl-v', status, openSeats: 0, ...(host ? { host: true } : {}) });
  await emit(ds, 'presence:update', { where: 'game', gameId: 'warcrown', table: table('playing', true) });
  await emit(ms, 'presence:update', { where: 'game', gameId: 'warcrown', table: table('playing') });
  const opened = Promise.all([next(ds, 'vote:open'), next(ms, 'vote:open')]);
  await emit(ds, 'presence:update', { where: 'game', gameId: 'warcrown', table: table('over', true) });
  const [v] = await opened;
  assert.equal(v.hostId, dadUser.id);
  assert.equal(v.voters, 2);
  assert.ok(v.options.some((o) => o.id === 'again'));
  assert.ok(v.options.length >= 2 && v.options.length <= 3);
  assert.ok(!v.options.some((o) => o.gameId === 'paper-moon'));

  const pick = v.options.find((o) => o.id !== 'again');
  const upd = next(ds, 'vote:update');
  await emit(ms, 'vote:cast', { voteId: v.id, option: pick.id });
  assert.equal((await upd).voted, 1);
  await assert.rejects(emit(ms, 'vote:go', { voteId: v.id }), /host picks/);
  await assert.rejects(emit(ms, 'vote:cast', { voteId: v.id, option: 'nope' }), /Not one/);
  const done = next(ms, 'vote:done');
  await emit(ds, 'vote:go', { voteId: v.id });
  const d = await done;
  assert.equal(d.done.option, pick.id);
  assert.equal(d.done.again, false);
});

test('watching a table: family may watch by default, nobody when the players say so', async (t) => {
  const { app, dad, mom, ds, ms, dadUser } = await setup(t);
  await emit(ds, 'presence:update', { where: 'game', gameId: 'warcrown', table: { id: 'tbl-w', status: 'playing', host: true } });
  const r = await mom.call('POST', '/games/warcrown/launch', { watch: 'tbl-w' });
  assert.match(r.url, /&watch=tbl-w$/);
  // Mom's list shows Dad's game as one she can watch.
  const got = await emit(ms, 'friends:get');
  assert.equal(got.friends.find((f) => f.id === dadUser.id).presence.canWatch, true);
  assert.equal(got.privacy.watch, 'friends');

  // Reactions reach the people at the table.
  const reacted = next(ds, 'watch:reaction');
  await emit(ms, 'watch:react', { gameId: 'warcrown', tableId: 'tbl-w', r: 'cheer' });
  assert.equal((await reacted).r, 'cheer');
  await assert.rejects(emit(ms, 'watch:react', { gameId: 'warcrown', tableId: 'tbl-w', r: 'boo' }), /reactions/);

  await emit(ds, 'friends:privacy', { watch: 'nobody' });
  await rejects(mom.call('POST', '/games/warcrown/launch', { watch: 'tbl-w' }), 403);
  // Games without "watch": true can't be watched.
  app.games.get('warcrown').manifest.watch = false;
  await emit(ds, 'friends:privacy', { watch: 'friends' });
  await rejects(mom.call('POST', '/games/warcrown/launch', { watch: 'tbl-w' }), 403);
  // Playing normally still works.
  assert.ok((await dad.call('POST', '/games/warcrown/launch')).url);
});

test('an idle TV picks up a party table by itself, with its join code', async (t) => {
  const { app, base, dad, mom, ds, ms } = await setup(t);
  app.games.get('living-room-live').manifest.playable = true;
  const pair = async (name) => {
    const tv = client(base);
    const start = await tv.call('POST', '/tv/start');
    const { tv: d } = await dad.call('POST', '/tv/pair', { code: start.code, name });
    await tv.call('GET', `/tv/poll?p=${start.poll}`);
    return { id: d.id, state: () => tv.call('GET', '/tv/state') };
  };
  const den = await pair('Den');
  const attic = await pair('Attic');
  const at = (s, gameId, table) => emit(s, 'presence:update', { where: 'game', gameId, table });

  // A card game waits for someone to tap TV. So does a party table that nobody here hosts, or that already started.
  await at(ds, 'last-card', { id: 'c1', status: 'waiting', openSeats: 3, host: true });
  await at(ms, 'living-room-live', { id: 'p1', status: 'waiting', openSeats: 19 });
  assert.equal((await den.state()).show, null);
  await at(ms, 'living-room-live', { id: 'p1', status: 'playing', openSeats: 0, host: true });
  assert.equal((await den.state()).show, null);

  await at(ms, 'living-room-live', { id: 'p1', status: 'waiting', openSeats: 19, host: true });
  const { show } = await den.state();
  assert.deepEqual([show.tableId, show.status, show.door.entry], ['p1', 'waiting', 'open']);
  assert.equal((await client(base).call('GET', `/j/${show.joinCode}`)).hostName, 'Mom');
  assert.equal((await attic.state()).show, null); // one TV per table

  // Taken off the TV, it stays off until someone puts it back. A new table shows up by itself again.
  await dad.call('POST', `/tv/devices/${den.id}/clear`);
  assert.equal((await den.state()).show, null);
  await mom.call('POST', `/tv/devices/${den.id}/show`, { gameId: 'living-room-live' });
  assert.equal((await den.state()).show.tableId, 'p1');
  await at(ms, 'living-room-live', { id: 'p2', status: 'waiting', openSeats: 19, host: true });
  assert.equal((await den.state()).show.tableId, 'p2');
});

test('a party game lets people walk right in before it starts, and nobody during it', async (t) => {
  const { app, base, dad, mom, dadUser, ds, sockets } = await setup(t);
  app.games.get('living-room-live').manifest.playable = true;
  const at = (status) => emit(ds, 'presence:update', { where: 'game', gameId: 'living-room-live', table: { id: 'tbl-p', status, openSeats: 19, host: true } });
  await at('waiting');
  const c = await dad.call('POST', '/tables/code', { gameId: 'living-room-live' });
  assert.deepEqual([c.walkIn, c.entry, c.locked, c.canManage], [true, 'open', false, true]);

  // Twenty phones in one house scan at once: all in, no questions.
  const phones = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const p = client(base);
    const r = await p.call('POST', '/guest/ask', { code: c.code, name: `Guest ${i}` });
    assert.equal(r.status, 'approved');
    assert.equal(r.next, '/game/living-room-live/play?join=tbl-p&scan=1');
    return p;
  }));
  const ava = phones[0];
  const { user: avaUser } = await ava.call('GET', '/me');
  assert.equal(avaUser.role, 'guest');
  const as = ava.socket(); sockets.push(as); await connected(as);
  await emit(as, 'presence:update', { where: 'game', gameId: 'living-room-live', table: { id: 'tbl-p', status: 'waiting' } });

  // Guests and people from the family who aren't hosting can't change the door.
  await rejects(ava.call('POST', '/tables/code/settings', { code: c.code, locked: true }), 403);
  await rejects(mom.call('POST', '/tables/code/settings', { code: c.code, locked: true }), 403);

  // Locked: no more scans until it's unlocked.
  await dad.call('POST', '/tables/code/settings', { code: c.code, locked: true });
  const late = client(base);
  assert.equal((await late.call('GET', `/j/${c.code}`)).door, 'locked');
  await rejects(late.call('POST', '/guest/ask', { code: c.code, name: 'Lou' }), 409);
  await dad.call('POST', '/tables/code/settings', { code: c.code, locked: false, entry: 'ask' });

  // Ask me first: Lou waits, the game starts, and now nobody can let Lou in.
  const ask = await late.call('POST', '/guest/ask', { code: c.code, name: 'Lou' });
  assert.ok(ask.id);
  await dad.call('POST', '/tables/code/settings', { code: c.code, entry: 'open' });
  await at('playing');
  assert.equal((await late.call('GET', `/j/${c.code}`)).door, 'playing');
  await rejects(client(base).call('POST', '/guest/ask', { code: c.code, name: 'Max' }), 409);
  await rejects(dad.call('POST', '/guest/answer', { id: ask.id, answer: 'in' }), 409);
  // Ava was at the table, so her phone can get back to her seat.
  const back = await ava.call('GET', `/j/${c.code}`);
  assert.deepEqual([back.door, back.back], ['open', true]);

  // The game ends: the door opens again and Lou's request still works.
  await at('over');
  await emit(as, 'presence:update', { where: 'game', gameId: 'living-room-live', table: { id: 'tbl-p', status: 'over' } });
  assert.equal((await late.call('GET', `/j/${c.code}`)).door, 'open');
  await dad.call('POST', '/guest/answer', { id: ask.id, answer: 'in' });

  // Removing Ava ends her pass and keeps her phone out.
  await rejects(mom.call('POST', '/guest/remove', { userId: avaUser.id, gameId: 'living-room-live', tableId: 'tbl-p' }), 403);
  await rejects(dad.call('POST', '/guest/remove', { userId: dadUser.id, gameId: 'living-room-live', tableId: 'tbl-p' }), 404);
  const cut = new Promise((r) => as.once('disconnect', r));
  await dad.call('POST', '/guest/remove', { userId: avaUser.id, gameId: 'living-room-live', tableId: 'tbl-p' });
  await cut;
  assert.equal((await ava.call('GET', '/me').catch(() => ({}))).user ?? null, null);
  await rejects(ava.call('POST', '/guest/ask', { code: c.code, name: 'Not Ava' }), 403);
  assert.equal((await phones[1].call('GET', '/me')).user.role, 'guest');

  // Everyone goes home: the code stops working.
  await emit(ds, 'presence:update', { where: 'home' });
  assert.equal((await client(base).call('GET', `/j/${c.code}`)).door, 'empty');
  await rejects(client(base).call('POST', '/guest/ask', { code: c.code, name: 'Max' }), 409);
});

test("a kid's party table starts on Ask me first, and only a parent opens it up", async (t) => {
  const { app, base, dad, sockets } = await setup(t);
  app.games.get('living-room-live').manifest.playable = true;
  const { member } = await dad.call('POST', '/members', { name: 'Kit', pin: '4821' });
  const { family } = await dad.call('GET', '/me');
  const kid = client(base);
  await kid.call('POST', '/login/pin', { familyCode: family.code, userId: member.id, pin: '4821' });
  const ks = kid.socket(); sockets.push(ks); await connected(ks);
  await emit(ks, 'presence:update', { where: 'game', gameId: 'living-room-live', table: { id: 'tbl-k', status: 'waiting', host: true } });
  const c = await kid.call('POST', '/tables/code', { gameId: 'living-room-live' });
  assert.deepEqual([c.entry, c.canManage, c.canOpen], ['ask', true, false]);
  await rejects(kid.call('POST', '/tables/code/settings', { code: c.code, entry: 'open' }), 403);
  assert.equal((await kid.call('POST', '/tables/code/settings', { code: c.code, locked: true })).locked, true);
  assert.equal((await dad.call('POST', '/tables/code/settings', { code: c.code, entry: 'open', locked: false })).entry, 'open');
});

test('guessing join codes gets slowed down', async (t) => {
  const { base } = await setup(t);
  const p = client(base);
  for (let i = 0; i < 30; i++) await rejects(p.call('GET', '/j/AAAAA'), 404);
  await rejects(p.call('GET', '/j/AAAAB'), 429);
});

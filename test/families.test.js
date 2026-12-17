'use strict';
// Several families on one site: shared tables, friends across families, family rankings
// and everyone's profiles.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');
const stats = require('../server/stats');

const quiet = { warn() {}, error() {}, log() {} };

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
  return { call, socket };
}
const emit = (s, ev, data = {}) => new Promise((resolve, reject) => s.emit(ev, data, (r) => (r.ok ? resolve(r) : reject(new Error(r.error)))));
const next = (s, ev, pred = () => true) => new Promise((resolve) => { const h = (d) => { if (pred(d)) { s.off(ev, h); resolve(d); } }; s.on(ev, h); });
const connected = (s) => new Promise((r) => (s.connected ? r() : s.once('connect', r)));

test('families share tables, add friends across families and rank against each other', async (t) => {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });

  // Caldwells: Dad (admin) and Mom. North Meridian: Ana and kid Kit, made by the admin.
  const dad = client(base);
  const { user: dadUser, family: caldwell } = await dad.call('POST', '/families', { familyName: 'Caldwell', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const momInv = await dad.call('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(base);
  const { user: momUser } = await mom.call('POST', '/signup', { inviteToken: momInv.token, name: 'Mom', email: 'm@x.com', password: 'password123' });
  await dad.call('POST', '/admin/unlock', { password: 'password123' });
  const { family: north } = await dad.call('POST', '/admin/families', { name: 'North Meridian' });
  const anaInv = await dad.call('POST', `/admin/families/${north.id}/invites`, { name: 'Ana', role: 'parent' });
  const ana = client(base);
  const { user: anaUser } = await ana.call('POST', '/signup', { inviteToken: anaInv.token, name: 'Ana', email: 'a@x.com', password: 'password123' });
  const { member: kitUser } = await ana.call('POST', '/members', { name: 'Kit', pin: '1234' });

  // Everyone sees the same library.
  assert.deepEqual((await ana.call('GET', '/games')).games.map((g) => g.id), (await dad.call('GET', '/games')).games.map((g) => g.id));

  const ds = dad.socket(); const as = ana.socket(); const ms = mom.socket(); sockets.push(ds, as, ms);
  await Promise.all([connected(ds), connected(as), connected(ms)]);

  // Before they're friends, Ana's list is only her own family, and she can't invite Dad.
  let got = await emit(as, 'friends:get');
  assert.ok(!got.friends.some((f) => f.id === dadUser.id));
  assert.equal(got.canAddAcross, true);
  await assert.rejects(emit(as, 'friends:invite', { userId: dadUser.id, gameId: 'dice-dash' }), /not one of your friends/);

  // Ana finds Dad by name and sends a request; kids never show up in search.
  const found = await emit(as, 'friends:search', { q: 'cald' });
  assert.deepEqual(found.players.map((p) => p.name).sort(), ['Dad', 'Mom']);
  assert.equal(found.players[0].familyName, 'Caldwell');
  const incoming = next(ds, 'friends:request');
  const sent = await emit(as, 'friends:request', { userId: dadUser.id });
  assert.equal(sent.request.status, 'pending');
  assert.equal((await incoming).from.name, 'Ana');
  got = await emit(ds, 'friends:get');
  assert.equal(got.requests.incoming.length, 1);
  assert.equal(got.requests.incoming[0].user.familyName, 'North Meridian');
  assert.equal((await emit(as, 'friends:get')).requests.outgoing.length, 1);

  // Dad accepts: they're in each other's friends list with presence, Mom isn't affected.
  const changed = next(as, 'friends:changed');
  await emit(ds, 'friends:accept', { userId: anaUser.id });
  await changed;
  got = await emit(as, 'friends:get');
  const dadAsFriend = got.friends.find((f) => f.id === dadUser.id);
  assert.ok(dadAsFriend);
  assert.equal(dadAsFriend.familyName, 'Caldwell');
  assert.equal(dadAsFriend.sameFamily, false);
  assert.equal(dadAsFriend.presence.status, 'online');
  assert.ok(!got.friends.some((f) => f.id === momUser.id));
  assert.ok((await emit(ds, 'friends:get')).friends.some((f) => f.id === anaUser.id));

  // Presence crosses families: Ana sees Dad open a lobby; Dad invites her and she joins his table.
  const lobby = next(as, 'friends:presence', (x) => x.userId === dadUser.id && x.status === 'lobby');
  const { room } = await emit(ds, 'room:create', { gameId: 'dice-dash' });
  await lobby;
  const inv = next(as, 'friends:invite');
  await emit(ds, 'friends:invite', { userId: anaUser.id, roomCode: room.code });
  assert.equal((await inv).roomCode, room.code);
  const joined = await emit(as, 'room:join', { code: room.code });
  assert.deepEqual(joined.room.seats.map((s) => s.userId), [dadUser.id, anaUser.id]);
  // Mom (not Ana's friend) can still sit at a table with a room code.
  await emit(ms, 'room:join', { code: room.code });

  // Mom sees the other-family player sitting with her, ready for Add friend; family members aren't listed.
  let sug = await emit(ms, 'friends:suggest');
  assert.deepEqual(sug.table.map((p) => [p.name, p.familyName, p.state, p.canAdd]), [['Ana', 'North Meridian', 'none', true]]);

  // Kids friend across families like everyone else (Cade, 2026-12-06), and show up in search.
  const kidReq = await emit(ds, 'friends:request', { userId: kitUser.id });
  assert.equal(kidReq.request.status, 'pending');
  assert.ok((await emit(ms, 'friends:search', { q: 'kit' })).players.some((p) => p.id === kitUser.id));

  // A mixed-family match counts for everyone; families rank by their best players.
  const dice = app.games.get('dice-dash').manifest;
  stats.recordMatch(app.db, { manifest: dice, familyId: caldwell.id, ranked: true, result: { players: [
    { id: anaUser.id, place: 1, stats: {} }, { id: dadUser.id, place: 2, stats: {} }, { id: momUser.id, place: 3, stats: {} }] } });
  const page = await mom.call('GET', '/games/dice-dash');
  assert.equal(page.leaderboard.rows.length, 3);
  assert.equal(page.leaderboard.rows[0].user.name, 'Ana');
  assert.equal(page.leaderboard.rows[0].user.familyName, 'North Meridian');
  assert.deepEqual(page.familyLeaderboard.rows.map((r) => r.user.name).sort(), ['Dad', 'Mom']);
  assert.deepEqual(page.families.map((f) => f.family.name), ['North Meridian', 'Caldwell']);
  assert.equal(page.families[1].top.length, 2);
  assert.equal(page.families[0].played, 1);
  assert.equal(page.recent[0].players.length, 3);

  // After the game, Mom's "Played with recently" has Ana (Dad is family, so not listed).
  sug = await emit(ms, 'friends:suggest');
  assert.deepEqual(sug.recent.map((p) => p.name), ['Ana']);
  assert.equal(sug.recent[0].lastPlayed.game, 'Dice Dash');
  assert.equal(sug.recent[0].lastPlayed.games, 1);
  // Mom sends a request and the suggestion shows it as sent.
  await emit(ms, 'friends:request', { userId: anaUser.id });
  assert.equal((await emit(ms, 'friends:suggest')).recent[0].state, 'sent');

  const rankings = await ana.call('GET', '/rankings/families');
  assert.equal(rankings.games[0].rows[0].family.name, 'North Meridian');
  assert.deepEqual(rankings.overall.map((f) => f.family.name), ['North Meridian', 'Caldwell']);

  // Anyone can open anyone's profile and see the player list across families.
  const prof = await ana.call('GET', `/players/${momUser.id}`);
  assert.equal(prof.player.familyName, 'Caldwell');
  assert.equal(prof.sameFamily, false);
  assert.equal(prof.played, 1);
  assert.equal(prof.overallPosition, 3);
  assert.equal(prof.recent.length, 1);
  const everyone = await ana.call('GET', '/players');
  assert.ok(everyone.players.some((p) => p.id === momUser.id && p.familyName === 'Caldwell'));

  // The admin's family card counts games their members played, wherever.
  const famPage = await dad.call('GET', '/admin/families');
  const fams = famPage.families;
  // Every family gets the whole library (there is no per-family list).
  assert.equal(famPage.library.gamesAvailable, (await ana.call('GET', '/games')).games.filter((g) => g.playable).length);
  assert.equal(fams.find((f) => f.id === north.id).plays, 1);

  // Unfriending takes Dad out of Ana's list.
  await emit(as, 'friends:remove', { userId: dadUser.id });
  assert.ok(!(await emit(as, 'friends:get')).friends.some((f) => f.id === dadUser.id));
});

'use strict';
// Friends: presence, privacy and game invites over sockets.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };

function client(base) {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  const socket = () => ioc(base, { extraHeaders: { cookie }, transports: ['websocket'], forceNew: true });
  return { call, socket };
}
const emit = (s, ev, data = {}) => new Promise((resolve, reject) => s.emit(ev, data, (r) => (r.ok ? resolve(r) : reject(new Error(r.error)))));
const next = (s, ev, pred = () => true) => new Promise((resolve) => { const h = (d) => { if (pred(d)) { s.off(ev, h); resolve(d); } }; s.on(ev, h); });
const connected = (s) => new Promise((r) => (s.connected ? r() : s.once('connect', r)));

test('friends see each other online, get invites and can hide', async (t) => {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });

  const dad = client(base);
  const { user: dadUser } = await dad.call('POST', '/families', { familyName: 'The Pals family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const inv = await dad.call('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(base);
  const { user: momUser } = await mom.call('POST', '/signup', { inviteToken: inv.token, name: 'Mom', email: 'm@x.com', password: 'password123' });

  const ds = dad.socket(); const ms = mom.socket(); sockets.push(ds, ms);
  await Promise.all([connected(ds), connected(ms)]);

  // Dad shows up as online in Mom's list; Mom is offline-to-online for Dad.
  const got = await emit(ms, 'friends:get');
  assert.equal(got.friends.length, 1);
  assert.equal(got.friends[0].id, dadUser.id);
  assert.equal(got.friends[0].presence.status, 'online');
  assert.deepEqual(got.privacy, { visible: true, showGame: true, invites: true, watch: 'friends' });

  // Going idle shows as away.
  let p = next(ms, 'friends:presence', (x) => x.userId === dadUser.id && x.status === 'away');
  await emit(ds, 'presence:update', { where: 'site', idle: true });
  await p;

  // Dad hosts Dice Dash: Mom sees him in a lobby with open seats.
  p = next(ms, 'friends:presence', (x) => x.userId === dadUser.id && x.status === 'lobby');
  const { room } = await emit(ds, 'room:create', { gameId: 'dice-dash' });
  const lobby = await p;
  assert.equal(lobby.roomCode, room.code);
  assert.equal(lobby.gameName, 'Dice Dash');
  assert.ok(lobby.openSeats >= 1);

  // Invite into the room; Mom answers and Dad hears back.
  const incoming = next(ms, 'friends:invite');
  const sent = await emit(ds, 'friends:invite', { userId: momUser.id, roomCode: room.code, note: 'Quick one?' });
  assert.equal(sent.invite.status, 'sent');
  const got2 = await incoming;
  assert.equal(got2.from.name, 'Dad');
  assert.equal(got2.roomCode, room.code);
  assert.equal(got2.note, 'Quick one?');
  const pending = await emit(ms, 'friends:get');
  assert.equal(pending.invites.incoming.length, 1);
  const update = next(ds, 'friends:invite-update', (x) => x.status === 'joined');
  const answered = await emit(ms, 'friends:respond', { id: got2.id, answer: 'join' });
  assert.equal(answered.invite.roomCode, room.code);
  await update;
  await assert.rejects(emit(ms, 'friends:respond', { id: got2.id, answer: 'join' }), /expired/);

  // Mom joins and the game starts: Dad shows as playing, watchable.
  await emit(ms, 'room:join', { code: room.code });
  p = next(ms, 'friends:presence', (x) => x.userId === dadUser.id && x.status === 'playing');
  await emit(ds, 'room:start');
  const playing = await p;
  assert.equal(playing.canWatch, true);

  // "Join after this game" keeps the invite alive.
  const inv2 = next(ds, 'friends:invite');
  await emit(ms, 'friends:invite', { userId: dadUser.id, gameId: 'tic-tac-toe' });
  const later = await emit(ds, 'friends:respond', { id: (await inv2).id, answer: 'later' });
  assert.equal(later.invite.status, 'later');
  assert.equal((await emit(ds, 'friends:get')).invites.incoming[0].status, 'later');

  // Mom hides: Dad sees her offline and can't invite her.
  p = next(ds, 'friends:presence', (x) => x.userId === momUser.id && x.status === 'offline');
  const priv = await emit(ms, 'friends:privacy', { visible: false });
  assert.equal(priv.privacy.visible, false);
  await p;
  await assert.rejects(emit(ds, 'friends:invite', { userId: momUser.id, gameId: 'dice-dash' }), /offline/);

  // Strangers and yourself can't be invited.
  await assert.rejects(emit(ds, 'friends:invite', { userId: dadUser.id, gameId: 'dice-dash' }), /not one of your friends/);
  await assert.rejects(emit(ds, 'friends:invite', { userId: 9999, gameId: 'dice-dash' }), /not one of your friends/);

  // Leaving: Dad sees Mom's last-seen time once she's back to visible and gone.
  await emit(ms, 'friends:privacy', { visible: true });
  p = next(ds, 'friends:presence', (x) => x.userId === momUser.id && x.status === 'offline' && x.lastSeen);
  ms.close();
  await p;
});

test('external game tables: invites carry the table, and everyone at it sees invitees with avatars', async (t) => {
  const app = createApp({ dbFile: ':memory:', log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });
  const gameId = 'warcrown';
  const g = app.games.get(gameId);
  assert.equal(g.manifest.kind, 'external');
  g.manifest.playable = true;

  const dad = client(base);
  const { user: dadUser } = await dad.call('POST', '/families', { familyName: 'The Tables family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const inv = await dad.call('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(base);
  const { user: momUser } = await mom.call('POST', '/signup', { inviteToken: inv.token, name: 'Mom', email: 'm@x.com', password: 'password123' });
  const ds = dad.socket(); const ms = mom.socket(); sockets.push(ds, ms);
  await Promise.all([connected(ds), connected(ms)]);

  // Dad sits at a waiting table: he gets the lobby (family avatars, no invites yet), Mom sees him in a lobby.
  let lobbyMsg = next(ds, 'table:lobby');
  let p = next(ms, 'friends:presence', (x) => x.userId === dadUser.id && x.status === 'lobby');
  await emit(ds, 'presence:update', { where: 'game', gameId, table: { id: 'room-abc', name: "Dad's table", status: 'waiting', openSeats: 1 } });
  let lobby = await lobbyMsg;
  assert.equal(lobby.tableId, 'room-abc');
  assert.equal(lobby.invites.length, 0);
  assert.deepEqual(lobby.members.map((m) => m.name).sort(), ['Dad', 'Mom']);
  assert.match(lobby.members[0].avatar, /^data:image\/svg\+xml/);
  const pres = await p;
  assert.equal(pres.tableId, 'room-abc');
  assert.equal(pres.openSeats, 1);

  // Invite Mom to the game: it goes to Dad's table, and the table hears about it.
  const incoming = next(ms, 'friends:invite');
  lobbyMsg = next(ds, 'table:lobby', (x) => x.invites.length === 1);
  await emit(ds, 'friends:invite', { userId: momUser.id, gameId });
  const got = await incoming;
  assert.equal(got.tableId, 'room-abc');
  lobby = await lobbyMsg;
  assert.equal(lobby.invites[0].id, String(momUser.id));
  assert.equal(lobby.invites[0].status, 'sent');
  assert.equal(lobby.invites[0].name, 'Mom');
  assert.match(lobby.invites[0].avatar, /^data:image\/svg\+xml/);

  // Mom accepts: "on the way"; then she sits down and drops off the invited list.
  lobbyMsg = next(ds, 'table:lobby', (x) => x.invites[0]?.status === 'joined');
  const answered = await emit(ms, 'friends:respond', { id: got.id, answer: 'join' });
  assert.equal(answered.invite.tableId, 'room-abc');
  await lobbyMsg;
  lobbyMsg = next(ds, 'table:lobby', (x) => x.invites.length === 0);
  const momLobby = next(ms, 'table:lobby');
  await emit(ms, 'presence:update', { where: 'game', gameId, table: { id: 'room-abc', status: 'waiting', openSeats: 0 } });
  await lobbyMsg;
  assert.equal((await momLobby).tableId, 'room-abc');

  // The sync API's /me includes the avatar too.
  const { url } = await dad.call('POST', `/games/${gameId}/launch`);
  const token = decodeURIComponent(url.split('#lt=')[1]);
  const me = await (await fetch(`${base}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.match(me.avatar, /^data:image\/svg\+xml/);
});

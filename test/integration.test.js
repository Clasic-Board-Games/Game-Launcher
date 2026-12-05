'use strict';
// Full flow over HTTP and sockets: create a family, invite, sign up, host, play, record.
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };

async function startServer() {
  const app = createApp({ dbFile: ':memory:', gamesDir: require('node:path').join(__dirname, '..', 'examples'), log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { ...app, base };
}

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
  return { call, socket, get cookie() { return cookie; } };
}

const emit = (s, ev, data = {}) => new Promise((resolve, reject) => s.emit(ev, data, (r) => (r.ok ? resolve(r) : reject(new Error(r.error)))));
const next = (s, ev, pred = () => true) => new Promise((resolve) => { const h = (d) => { if (pred(d)) { s.off(ev, h); resolve(d); } }; s.on(ev, h); });

test('family, invites, kid PIN and a full Dice Dash game', async (t) => {
  const srv = await startServer();
  t.after(() => { srv.io.close(); srv.server.close(); });

  const dad = client(srv.base);
  const created = await dad.call('POST', '/families', { familyName: 'The Test family', name: 'Dad', email: 'dad@x.com', password: 'password123' });
  assert.equal(created.user.role, 'parent');
  assert.match(created.family.code, /^TEST-/);

  // Only the first family can be made from the sign-in page.
  await assert.rejects(client(srv.base).call('POST', '/families', { familyName: 'Another', name: 'Eve', email: 'eve@x.com', password: 'password123' }), (e) => e.status === 403);

  // Invite an adult
  const inv = await dad.call('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(srv.base);
  const info = await mom.call('GET', `/invites/${inv.token}`);
  assert.equal(info.invitedBy, 'Dad');
  await mom.call('POST', '/signup', { inviteToken: inv.token, name: 'Mom', email: 'mom@x.com', password: 'password123' });
  await assert.rejects(mom.call('POST', '/signup', { inviteToken: inv.token, name: 'Again', email: 'm2@x.com', password: 'password123' }), /expired or was already used/);

  // Kid added by a parent signs in with a PIN
  const { member } = await dad.call('POST', '/members', { name: 'Kiddo', pin: '4321' });
  const kid = client(srv.base);
  await assert.rejects(kid.call('POST', '/login/pin', { familyCode: created.family.code, userId: member.id, pin: '0000' }), /PIN is not right/);
  await kid.call('POST', '/login/pin', { familyCode: created.family.code, userId: member.id, pin: '4321' });
  await assert.rejects(kid.call('POST', '/invites', { name: 'X' }), /Only a parent/);

  // Family-code sign-ups wait for approval
  const cousin = client(srv.base);
  const pend = await cousin.call('POST', '/signup', { familyCode: created.family.code, name: 'Cousin', email: 'c@x.com', password: 'password123' });
  assert.equal(pend.pending, true);
  await assert.rejects(cousin.call('POST', '/login', { email: 'c@x.com', password: 'password123' }), /approve/);
  const fam = await dad.call('GET', '/family');
  assert.equal(fam.pending.length, 1);
  await dad.call('POST', `/members/${fam.pending[0].id}/approve`);
  await cousin.call('POST', '/login', { email: 'c@x.com', password: 'password123' });

  // Rooms
  const sd = dad.socket(); const sm = mom.socket();
  t.after(() => { sd.close(); sm.close(); });
  const { room } = await emit(sd, 'room:create', { gameId: 'dice-dash' });
  await emit(sd, 'room:settings', { options: { target: 30, bogus: 1 } });
  await emit(sm, 'room:join', { code: room.code.toLowerCase() });
  await assert.rejects(emit(sm, 'room:start'), /Only the host/);
  const momState = next(sm, 'game:state');
  await emit(sd, 'room:start');
  const first = await momState;
  assert.equal(first.view.target, 30);
  assert.equal(first.ctx.players.length, 2);

  // Play until someone wins: roll twice, then bank.
  const sockets = { [created.user.id]: sd };
  const momId = first.ctx.you.id;
  sockets[momId] = sm;
  let state = first.view;
  let seq = first.ctx.seq;
  const over = next(sd, 'room:update', (r) => r.status === 'finished');
  for (let i = 0; i < 2000 && !state.winner; i++) {
    const s = sockets[state.turn];
    // Wait for the state after this move: an older broadcast can still be in flight.
    const got = next(s, 'game:state', (d) => d.ctx.seq > seq);
    await emit(s, 'game:move', { move: state.turnTotal >= 10 ? { type: 'bank' } : { type: 'roll' } });
    const d = await got;
    state = d.view; seq = d.ctx.seq;
  }
  const finished = await over;
  assert.equal(finished.result.players.length, 2);
  assert.equal(finished.result.players[0].place, 1);
  assert.equal(finished.result.players[0].delta, 16);

  const detail = await dad.call('GET', '/games/dice-dash');
  assert.equal(detail.leaderboard.rows.length, 2);
  assert.equal(detail.familyTotals[0].value, 1);
  const profile = await mom.call('GET', `/players/${momId}`);
  assert.equal(profile.played, 1);
  const recent = await kid.call('GET', '/recent');
  assert.equal(recent.matches.length, 1);
});

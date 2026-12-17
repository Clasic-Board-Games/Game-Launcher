'use strict';
// Party voice: start, invite, join, leader hand-over, open-to-friends, bring the party to a game, voice tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { io: ioc } = require('socket.io-client');
const { createApp } = require('../server/index');
const { livekitToken } = require('../server/party');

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

async function family(t, voice) {
  const app = createApp({ dbFile: ':memory:', gamesDir: path.join(__dirname, '..', 'examples'), log: quiet, partyVoice: voice });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const sockets = [];
  t.after(() => { for (const s of sockets) s.close(); app.io.close(); app.server.close(); });
  const dad = client(base);
  const { user: dadUser } = await dad.call('POST', '/families', { familyName: 'The Pals family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const people = { dad: { c: dad, user: dadUser } };
  for (const [key, name] of [['mom', 'Mom'], ['kid', 'Kit']]) {
    const inv = await dad.call('POST', '/invites', { name, role: 'player' });
    const c = client(base);
    const { user } = await c.call('POST', '/signup', { inviteToken: inv.token, name, email: `${key}@x.com`, password: 'password123' });
    people[key] = { c, user };
  }
  for (const p of Object.values(people)) { p.s = p.c.socket(); sockets.push(p.s); }
  await Promise.all(Object.values(people).map((p) => connected(p.s)));
  return { app, base, people, sockets };
}

test('start a party, invite, join, and the leader hands over when they leave', async (t) => {
  const { people: { dad, mom, kid } } = await family(t, { apiKey: 'family', apiSecret: 'secret', url: 'wss://voice.example' });

  const cands = await emit(dad.s, 'party:candidates');
  assert.deepEqual(cands.people.map((p) => p.name).sort(), ['Kit', 'Mom']);

  const invited = next(mom.s, 'party:invite');
  const { party } = await emit(dad.s, 'party:create', { name: '  Game night  ', invite: [mom.user.id] });
  assert.equal(party.name, 'Game night');
  assert.equal(party.access, 'invite');
  assert.equal(party.hostId, dad.user.id);
  assert.equal(party.members.length, 1);
  assert.equal(party.pending.length, 1);
  const inv = await invited;
  assert.equal(inv.from.name, 'Dad');
  assert.equal(inv.partyId, party.id);

  // Kit wasn't invited and the party is invite only.
  await assert.rejects(emit(kid.s, 'party:join', { partyId: party.id }), /invite only/);

  // Mom joins; Dad's panel updates.
  const upd = next(dad.s, 'party:update', (p) => p?.members.length === 2);
  const joined = await emit(mom.s, 'party:respond', { partyId: party.id, answer: 'join' });
  assert.equal(joined.party.members.length, 2);
  const seen = await upd;
  assert.deepEqual(seen.members.map((m) => m.name), ['Dad', 'Mom']);
  assert.equal(seen.pending.length, 0);

  // Mute shows to the others.
  const muted = next(dad.s, 'party:update', (p) => p?.members.find((m) => m.name === 'Mom')?.muted);
  await emit(mom.s, 'party:state', { muted: true });
  await muted;

  // A voice token for the party's own LiveKit room, signed with the shared secret.
  const tok = await emit(mom.s, 'party:token');
  assert.equal(tok.url, 'wss://voice.example');
  assert.equal(tok.room, `party-${party.id}`);
  const [h, b, sig] = tok.token.split('.');
  assert.equal(crypto.createHmac('sha256', 'secret').update(`${h}.${b}`).digest('base64url'), sig);
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString());
  assert.equal(claims.iss, 'family');
  assert.equal(claims.sub, `u${mom.user.id}`);
  assert.equal(claims.video.room, `party-${party.id}`);
  assert.deepEqual(claims.video.canPublishSources, ['microphone']);
  await assert.rejects(emit(kid.s, 'party:token'), /not in a party/);

  // The leader can open it to friends; then Kit can join without an invite.
  await assert.rejects(emit(mom.s, 'party:settings', { access: 'friends' }), /leader/);
  await emit(dad.s, 'party:settings', { access: 'friends' });
  const k = await emit(kid.s, 'party:join', { partyId: party.id });
  assert.equal(k.party.members.length, 3);

  // Dad leaves: Mom (in longest) leads now.
  const lead = next(mom.s, 'party:update', (p) => p && p.members.length === 2);
  const gone = next(dad.s, 'party:update', (p) => p === null);
  await emit(dad.s, 'party:leave');
  await gone;
  assert.equal((await lead).hostId, mom.user.id);

  // Everyone leaves: the party ends.
  await emit(kid.s, 'party:leave');
  await emit(mom.s, 'party:leave');
  assert.equal((await emit(mom.s, 'party:get')).party, null);
});

test('bring the party to a game: members see where the leader sits', async (t) => {
  const { people: { dad, mom } } = await family(t, { apiKey: 'family', apiSecret: '', url: '' });
  const invited = next(mom.s, 'party:invite');
  const { party } = await emit(dad.s, 'party:create', { invite: [mom.user.id] });
  assert.equal(party.name, "Dad's party");
  assert.equal(party.voiceReady, false);
  await invited;
  await emit(mom.s, 'party:respond', { partyId: party.id, answer: 'join' });
  await assert.rejects(emit(mom.s, 'party:token'), /not set up/);

  await assert.rejects(emit(mom.s, 'party:bring', { gameId: 'dice-dash' }), /leader/);
  const tripSeen = next(mom.s, 'party:update', (p) => p?.trip?.gameId === 'dice-dash');
  await emit(dad.s, 'party:bring', { gameId: 'dice-dash' });
  const trip = (await tripSeen).trip;
  assert.equal(trip.gameName, 'Dice Dash');
  assert.equal(trip.target, null);
  assert.ok(trip.expiresAt - trip.startedAt === 60 * 1000);

  // Dad opens a table: Mom's trip now points at his room.
  const target = next(mom.s, 'party:update', (p) => p?.trip?.target?.roomCode);
  const { room } = await emit(dad.s, 'room:create', { gameId: 'dice-dash' });
  assert.equal((await target).trip.target.roomCode, room.code);
  const answer = await emit(mom.s, 'party:trip', { answer: 'join' });
  assert.equal(answer.target.roomCode, room.code);
});

test('livekit tokens carry the grant LiveKit expects', () => {
  const tok = livekitToken({ apiKey: 'k', apiSecret: 's', room: 'party-x', identity: 'u1', name: 'Dad' });
  const claims = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString());
  assert.equal(claims.name, 'Dad');
  assert.equal(claims.video.roomJoin, true);
  assert.ok(claims.exp > claims.nbf);
});

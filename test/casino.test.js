'use strict';
// Paper Moon Casino chip bank: wallet rules, the parent switch for kids, signed calls from the
// casino server, and chip bonuses for wins in other games.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.GAME_RESULT_SECRET_PAPER_MOON = 'casino-secret';
process.env.GAME_RESULT_SECRET_KINGFALL = 'kingfall-secret';
const { createApp } = require('../server/index');
const { openDb } = require('../server/db');
const { createCasino } = require('../server/casino');

const quiet = { warn() {}, error() {}, log() {} };

async function start() {
  const app = createApp({ dbFile: ':memory:', log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  return { ...app, base: `http://127.0.0.1:${app.server.address().port}` };
}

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

function signed(base, path, payload, { game = 'paper-moon', secret = 'casino-secret' } = {}) {
  const body = JSON.stringify(payload);
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return fetch(base + '/api/v1' + path, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-game-id': game, 'x-game-signature': `t=${t},v1=${v1}` } })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
}

function userRow(db, name) {
  return db.prepare('SELECT * FROM users WHERE name = ?').get(name);
}

test('wallet rules: start, streak, top-up, rescue, settle', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'F', 'F-1', 0)`).run();
  db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (1, 1, 'Ana', '#000', 'player', 0)`).run();
  let clock = Date.parse('2026-12-06T18:00:00Z');
  const c = createCasino({ db, timeZone: 'America/Denver', now: () => clock });

  assert.equal(c.summary(1).chips, 10000);
  assert.deepEqual(c.checkin(1), { bonus: 100, day: 1 });
  assert.equal(c.checkin(1), null, 'one streak bonus a day');
  assert.equal(c.summary(1).chips, 10100);
  assert.equal(c.summary(1).canTopUp, false, 'no top-up over 5,000');

  for (let d = 2; d <= 8; d++) { clock += 864e5; c.checkin(1); }
  assert.equal(c.summary(1).streak, 8);
  assert.equal(c.summary(1).chips, 10100 + 150 + 200 + 300 + 400 + 500 + 1000 + 1000);
  clock += 3 * 864e5;
  assert.deepEqual(c.checkin(1), { bonus: 100, day: 1 }, 'a missed day restarts the streak');

  // Lose it all at a table, then the rescue grant, then top-up back to 5,000.
  const before = c.summary(1).chips;
  const s1 = c.settle('r1', [{ userId: 1, delta: -before - 500 }], 'paper-moon');
  assert.equal(s1.balances[1], 0, 'a bank never goes below zero');
  assert.equal(c.settle('r1', [{ userId: 1, delta: -999 }], 'paper-moon').duplicate, true, 'same ref pays once');
  assert.equal(c.claim(1, 'topup').ok, true);
  assert.equal(c.summary(1).chips, 5000);
  assert.equal(c.claim(1, 'topup').ok, false, 'one top-up a day');
  assert.equal(c.claim(1, 'rescue').ok, false, 'rescue only at zero');
  c.settle('r2', [{ userId: 1, delta: -5000 }], 'paper-moon');
  assert.equal(c.summary(1).canRescue, true);
  assert.equal(c.claim(1, 'rescue').ok, true);
  assert.equal(c.summary(1).chips, 1000);
  assert.equal(c.claim(1, 'rescue').ok, false, 'one rescue a day');

  c.settle('r3', [{ userId: 1, delta: 4200 }], 'paper-moon');
  assert.equal(c.leaderboard({ board: 'win' })[0].value, 4200);
  assert.equal(c.leaderboard({ board: 'chips' })[0].value, 5200);
});

test('casino in the launcher: kid switch, chip bank calls, win bonuses', async (t) => {
  const srv = await start();
  t.after(() => { srv.io.close(); srv.server.close(); });

  const dad = client(srv.base);
  const { user: dadUser } = await dad('POST', '/families', { familyName: 'The Moon family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const { member: kid } = await dad('POST', '/members', { name: 'Sam', pin: '1234', color: '#1D4ED8' });

  // Grown-ups see the casino; the kid doesn't until a parent switches it on.
  assert.ok((await dad('GET', '/games')).games.some((g) => g.id === 'paper-moon' && g.casino));
  const fam = await dad('GET', '/family');
  assert.equal(fam.members.find((m) => m.id === kid.id).casinoEnabled, false);
  const kidClient = client(srv.base);
  const famCode = fam.family.code;
  await kidClient('POST', '/login/pin', { familyCode: famCode, userId: kid.id, pin: '1234' });
  assert.ok(!(await kidClient('GET', '/games')).games.some((g) => g.id === 'paper-moon'), 'hidden from kids');
  await assert.rejects(kidClient('GET', '/games/paper-moon'), { status: 404 });
  await assert.rejects(kidClient('POST', '/games/paper-moon/launch'), { status: 404 });
  await assert.rejects(kidClient('GET', '/casino'), { status: 403 });
  await assert.rejects(kidClient('PATCH', `/members/${kid.id}`, { casinoEnabled: true }), { status: 403 });

  const blocked = await signed(srv.base, '/casino/wallets', { playerIds: [String(kid.id)] });
  assert.equal(blocked.body.wallets[kid.id].allowed, false);

  await dad('PATCH', `/members/${kid.id}`, { casinoEnabled: true });
  assert.ok((await kidClient('GET', '/games')).games.some((g) => g.id === 'paper-moon'));

  // The casino server: wallets with the daily check-in, a settled round, a claim.
  const w = await signed(srv.base, '/casino/wallets', { playerIds: [String(dadUser.id), String(kid.id)], checkin: true });
  assert.equal(w.status, 200);
  assert.equal(w.body.wallets[dadUser.id].chips, 10100);
  assert.equal(w.body.wallets[dadUser.id].checkin.bonus, 100);
  const st = await signed(srv.base, '/casino/settle', { ref: 'dome-1-r1', entries: [{ playerId: String(dadUser.id), delta: 900 }, { playerId: String(kid.id), delta: -100 }] });
  assert.equal(st.status, 201);
  assert.equal(st.body.balances[dadUser.id], 11000);
  assert.equal(st.body.balances[kid.id], 10000);
  assert.equal((await signed(srv.base, '/casino/settle', { ref: 'dome-1-r1', entries: [{ playerId: String(dadUser.id), delta: 900 }] })).status, 200);
  const topup = await signed(srv.base, '/casino/claim', { playerId: String(dadUser.id), kind: 'topup' });
  assert.equal(topup.status, 409, 'over 5,000: no top-up');
  const lb = await signed(srv.base, '/casino/leaderboard', { playerId: String(kid.id), board: 'chips', scope: 'family' });
  assert.deepEqual(lb.body.rows.map((r) => r.displayName), ['Dad', 'Sam']);
  assert.equal((await signed(srv.base, '/casino/history', { playerId: String(dadUser.id) })).body.entries[0].delta, 900);

  // Only the casino may move chips.
  const other = await signed(srv.base, '/casino/settle', { ref: 'x', entries: [{ playerId: String(dadUser.id), delta: 1e6 }] }, { game: 'kingfall', secret: 'kingfall-secret' });
  assert.equal(other.status, 403);
  const forged = await signed(srv.base, '/casino/settle', { ref: 'y', entries: [] }, { secret: 'wrong' });
  assert.equal(forged.status, 401);

  // Beating bots in another game pays +50 chips once.
  const result = { schema: 1, matchId: 'kf-1', game: 'kingfall', ranked: false, seats: [
    { seat: 0, playerId: String(dadUser.id), displayName: 'Dad', bot: false, place: 1 },
    { seat: 1, playerId: null, displayName: 'Bot', bot: true, botLevel: 1, place: 2 }] };
  const r1 = await signed(srv.base, '/matches', result, { game: 'kingfall', secret: 'kingfall-secret' });
  assert.equal(r1.status, 201);
  assert.deepEqual(r1.body.chipBonuses, [{ playerId: String(dadUser.id), chips: 50 }]);
  await signed(srv.base, '/matches', result, { game: 'kingfall', secret: 'kingfall-secret' });
  const page = await dad('GET', '/casino');
  assert.equal(page.me.chips, 11050);
  assert.equal(page.family.chips[0].displayName, 'Dad');

  // Profiles show the chip bank; the casino gets no rank card.
  const prof = await dad('GET', `/players/${dadUser.id}`);
  assert.equal(prof.casino.chips, 11050);
  assert.ok(!prof.games.some((g) => g.gameId === 'paper-moon'));
  assert.ok(userRow(srv.db, 'Sam').casino_enabled === 1);
});

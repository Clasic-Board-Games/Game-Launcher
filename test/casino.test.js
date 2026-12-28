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

test('Paper Moon Bank: borrow with 5% once, 100K limit, repay, 10% auto-repay, loan board', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'F', 'F-1', 0)`).run();
  db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (1, 1, 'Ana', '#000', 'player', 0)`).run();
  db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (2, 1, 'Bo', '#000', 'player', 0)`).run();
  const clock = Date.parse('2026-12-16T18:00:00Z');
  const c = createCasino({ db, timeZone: 'America/Denver', now: () => clock });

  assert.equal(c.summary(1).loan.owed, 0);
  assert.equal(c.summary(1).loan.room, 100000);
  assert.equal(c.borrow(1, 50).ok, false, 'at least 100');
  const b = c.borrow(1, 20000);
  assert.deepEqual([b.ok, b.interest, b.owed], [true, 1000, 21000]);
  assert.equal(c.summary(1).chips, 30000);
  assert.equal(c.summary(1).loan.borrowed, 20000);
  assert.equal(c.summary(1).loan.room, 80000);
  assert.equal(c.borrow(1, 80001).ok, false, 'over the limit');
  assert.equal(c.borrow(1, 80000).owed, 105000, 'up to 100,000 borrowed = 105,000 owed');
  assert.equal(c.summary(1).loan.room, 0);
  assert.match(c.borrow(1, 100).error, /limit/);

  // 10% of a win pays the loan; losses don't.
  const s1 = c.settle('t-1', [{ userId: 1, delta: 2000 }, { userId: 2, delta: 500 }], 'paper-moon');
  assert.equal(s1.repaid[1], 200);
  assert.equal(s1.loans[1], 104800);
  assert.equal(s1.balances[1], 110000 + 1800);
  assert.equal(s1.repaid[2], undefined, 'no loan, nothing taken');
  assert.equal(s1.balances[2], 10500);
  const s2 = c.settle('t-2', [{ userId: 1, delta: -500 }], 'paper-moon');
  assert.equal(s2.loans[1], 104800);
  assert.equal(c.settle('t-1', [{ userId: 1, delta: 2000 }], 'paper-moon').duplicate, true);
  // Biggest-win board still counts the whole win.
  assert.equal(c.leaderboard({ board: 'win' })[0].value, 2000);

  // Repay by hand: not more than the bank or the debt.
  assert.equal(c.repay(2, 100).ok, false);
  const r = c.repay(1, 4800);
  assert.deepEqual([r.ok, r.paid, r.owed], [true, 4800, 100000]);
  assert.deepEqual(c.loanBoard().map((x) => [x.displayName, x.owed, x.paid]), [['Ana', 100000, 5000]]);
  assert.equal(c.leaderboard({ board: 'chips' })[0].owes, 100000);
  const all = c.repay(1, 999999);
  assert.deepEqual([all.paid, all.owed], [100000, 0]);
  assert.equal(c.loanBoard().length, 0, 'paid loans leave the board');
  assert.equal(c.summary(1).loan.borrowed, 0);
  assert.deepEqual(c.loanHistory(1).map((h) => h.kind), ['repay', 'repay', 'auto', 'borrow', 'borrow']);

  // Auto-repay stops at what is owed; top-up and rescue still work while owing.
  c.borrow(2, 100); // owes 105
  c.settle('t-3', [{ userId: 2, delta: 5000 }], 'paper-moon');
  assert.equal(c.summary(2).loan.owed, 0);
  assert.equal(c.summary(2).chips, 10500 + 100 + 5000 - 105);
  db.prepare('UPDATE casino_wallets SET chips = 0 WHERE user_id = 2').run();
  c.borrow(2, 100);
  db.prepare('UPDATE casino_wallets SET chips = 0 WHERE user_id = 2').run();
  assert.equal(c.claim(2, 'rescue').ok, true);
  assert.equal(c.claim(2, 'topup').ok, true);
  assert.equal(c.summary(2).chips, 5000);
  assert.equal(c.summary(2).loan.owed, 105);

  // Admin grants: reason required, go to the wallet (not the loan), logged.
  assert.equal(c.grant(1, 2, 500, '  ').ok, false);
  assert.equal(c.grant(1, 2, 2_000_000, 'x').ok, false);
  const g = c.grant(1, 2, 2500, 'Birthday bonus');
  assert.deepEqual([g.before, g.after], [5000, 7500]);
  assert.equal(c.summary(2).loan.owed, 105);
  assert.equal(c.grants()[0].reason, 'Birthday bonus');
  assert.equal(c.grants()[0].adminName, 'Ana');
  assert.ok(!c.history(2).some((h) => h.reason === 'gift'), 'grants are silent: not in the player\'s own history');
});

test('Paper Moon Bank over the signed calls, and admin chip grants', async (t) => {
  const srv = await start();
  t.after(() => { srv.io.close(); srv.server.close(); });
  const jar = new Map();
  const call = async (method, url, body) => {
    const res = await fetch(srv.base + '/api' + url, { method, headers: { 'Content-Type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, body: body && JSON.stringify(body) });
    for (const set of res.headers.getSetCookie()) { const [kv] = set.split(';'); const i = kv.indexOf('='); if (kv.slice(i + 1)) jar.set(kv.slice(0, i), kv.slice(i + 1)); else jar.delete(kv.slice(0, i)); }
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
    return data;
  };
  const { user: dad } = await call('POST', '/families', { familyName: 'The Moon family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const { member: kid } = await call('POST', '/members', { name: 'Sam', pin: '1234', color: '#1D4ED8' });
  const id = String(dad.id);

  const b = await signed(srv.base, '/casino/loan', { playerId: id, action: 'borrow', amount: 20000 });
  assert.equal(b.status, 200);
  assert.equal(b.body.wallet.loan.owed, 21000);
  assert.equal(b.body.wallet.chips, 30000);
  assert.equal((await signed(srv.base, '/casino/loan', { playerId: id, action: 'borrow', amount: 90000 })).status, 409);
  assert.equal((await signed(srv.base, '/casino/loan', { playerId: id, action: 'steal', amount: 1 })).status, 422);
  const st = await signed(srv.base, '/casino/settle', { ref: 'r-1', entries: [{ playerId: id, delta: 1000 }] });
  assert.deepEqual([st.body.balances[id], st.body.loans[id], st.body.repaid[id]], [30900, 20900, 100]);
  const rp = await signed(srv.base, '/casino/loan', { playerId: id, action: 'repay', amount: 900 });
  assert.equal(rp.body.owed, 20000);
  const board = await signed(srv.base, '/casino/loans', {});
  assert.deepEqual(board.body.rows.map((r) => [r.displayName, r.owed]), [['Dad', 20000]]);
  const hist = await signed(srv.base, '/casino/history', { playerId: id });
  assert.equal(hist.body.loans[0].kind, 'repay');
  const page = await call('GET', '/casino');
  assert.equal(page.me.loan.owed, 20000);
  assert.equal(page.loans[0].owed, 20000);

  // Admin page: needs the unlock; kids need the parent switch before a grant.
  await assert.rejects(call('GET', '/admin/casino'), { status: 423 });
  await call('POST', '/admin/unlock', { password: 'password123' });
  const before = await call('GET', '/admin/casino');
  assert.equal(before.totals.owed, 20000);
  assert.equal(before.wallets.find((w) => w.id === kid.id).allowed, false);
  await assert.rejects(call('POST', '/admin/casino/grant', { userId: kid.id, amount: 500, reason: 'hi' }), /switch the casino on/);
  await assert.rejects(call('POST', '/admin/casino/grant', { userId: dad.id, amount: 500, reason: '' }), /reason/);
  const g = await call('POST', '/admin/casino/grant', { userId: dad.id, amount: 5000, reason: 'Make up for a bug' });
  assert.deepEqual([g.before, g.after], [30000, 35000]);
  const after = await call('GET', '/admin/casino');
  assert.equal(after.grants[0].reason, 'Make up for a bug');
  assert.equal(after.grants[0].adminName, 'Dad');
  assert.equal(after.totals.grants7d, 5000);
  assert.equal(after.wallets.find((w) => w.id === dad.id).chips, 35000);
});

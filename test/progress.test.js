'use strict';
// Player levels and rewards (docs/PROGRESS.md): XP per game, level-ups paying Moon Points, no cap,
// casino XP cap, streak skip, quests, family goal, Prize Counter and the parent switch.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../server/db');
const { createCasino } = require('../server/casino');
const { createProgress } = require('../server/progress');
const K = require('../server/rewards-catalog');

const quiet = { warn() {}, error() {}, log() {} };
const MIN = 60000;
const matchXp = (db, id, reason = 'match') => db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM xp_log WHERE user_id = ? AND reason = ?').get(id, reason).n;

function setup(start = '2026-11-02T18:00:00Z') {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'Hardy', 'F-1', 0), (2, 'Other', 'F-2', 0)`).run();
  const add = db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (?, ?, ?, '#123456', ?, 0)`);
  add.run(1, 1, 'Ana', 'parent'); add.run(2, 1, 'Bo', 'player'); add.run(3, 1, 'Kid', 'kid'); add.run(4, 2, 'Zed', 'player');
  const clock = { t: Date.parse(start) };
  const now = () => clock.t;
  const games = new Map([['kingfall', { manifest: { id: 'kingfall', name: 'Kingfall', category: 'Board' } }], ['paper-moon', { manifest: { id: 'paper-moon', name: 'Paper Moon', casino: true } }]]);
  const casino = createCasino({ db, now });
  const p = createProgress({ db, games, casino, timeZone: 'America/Denver', now, log: quiet });
  let n = 0;
  const play = (players, minutes = 20, gameId = 'kingfall') => p.recordMatch({ gameId, ref: `t:${++n}`, startedAt: clock.t - minutes * MIN, endedAt: clock.t, players });
  return { db, p, clock, play, casino };
}

test('the level curve has no cap', () => {
  assert.equal(K.xpToNext(1), 300);
  assert.equal(K.xpToNext(2), 375);
  assert.equal(K.xpToNext(49), 300 + 75 * 48);
  assert.equal(K.xpToNext(50), 4000);
  assert.equal(K.xpToNext(250), 4000);
  assert.equal(K.levelPoints(4), 250);
  assert.equal(K.levelPoints(5), 500);
});

test('XP for a finished game: time, first game, family, small win bonus; retries change nothing', () => {
  const { db, p, play } = setup();
  const r = play([{ userId: 1, place: 1 }, { userId: 2, place: 2 }], 20);
  // 50 finish + 40 (20 min) + 100 first today + 20 family + 30 win (25 + 5 per person beaten)
  const sum = (x) => x.breakdown.reduce((a, b) => a + b.xp, 0);
  assert.equal(sum(r[1]), 240);
  assert.equal(sum(r[2]), 210);
  assert.ok(r[1].gained >= 240, 'quests finished by this game add more');
  assert.deepEqual(r[1].breakdown.map((x) => x.xp), [50, 40, 100, 20, 30]);
  // Time counts up to 30 minutes.
  const long = play([{ userId: 1, place: 1 }, { userId: 2, place: 2 }], 90);
  assert.equal(sum(long[2]), 50 + 60 + 20);
  // Same ref twice: nothing more.
  const again = p.recordMatch({ gameId: 'kingfall', ref: 't:1', startedAt: 0, endedAt: 1, players: [{ userId: 1, place: 1 }] });
  assert.deepEqual(again, {});
  assert.equal(matchXp(db, 1), 240 + 50 + 60 + 20 + 30);
});

test('leaving early earns nothing', () => {
  const { play, p } = setup();
  const r = play([{ userId: 1, place: 2, leftEarly: true }, { userId: 2, place: 1 }]);
  assert.equal(r[1].gained, 0);
  assert.equal(p.summary(1).xpTotal, 0);
  assert.equal(p.full(1).streakInfo.days, 0, 'leaving early does not keep a streak');
});

test('level-ups pay Moon Points, and there is no cap after level 50', () => {
  const { db, p, play } = setup();
  db.prepare('INSERT INTO player_progress (user_id, level, xp_in, updated_at) VALUES (1, 4, 400, 0)').run();
  const r = play([{ userId: 1, place: 1 }, { userId: 2, place: 2 }]); // +240 or more: past 525 -> level 5
  assert.ok(r[1].levelsReached.includes(5));
  assert.ok(p.summary(1).points >= 500, 'level 5 pays 500');
  db.prepare('UPDATE player_progress SET level = 50, xp_in = 3990 WHERE user_id = 1').run();
  const r2 = play([{ userId: 1, place: 1 }, { userId: 2, place: 2 }]);
  assert.deepEqual(r2[1].levelsReached, [51]);
  assert.equal(p.summary(1).level, 51);
  assert.equal(p.summary(1).xpNeed, 4000);
});

test('casino rounds: 5 XP each, at most 300 a day, then the next day again', () => {
  const { db, p: p0, clock } = setup();
  const p = { ...p0, db };
  for (let i = 0; i < 70; i++) p.recordCasinoRound(`r${i}`, [1]);
  assert.equal(matchXp(p.db, 1, 'casino'), 300);
  p.recordCasinoRound('r1', [1]);
  assert.equal(matchXp(p.db, 1, 'casino'), 300, 'same round twice counts once');
  clock.t += 864e5;
  p.recordCasinoRound('next-day', [1]);
  assert.equal(matchXp(p.db, 1, 'casino'), 305);
});

test('streak: one free skip day a week', () => {
  const { p, play, clock } = setup('2026-11-02T18:00:00Z'); // Monday
  play([{ userId: 1, place: 1 }]);
  clock.t += 2 * 864e5; // Wednesday, skipped Tuesday
  play([{ userId: 1, place: 1 }]);
  assert.equal(p.full(1).streakInfo.days, 2);
  clock.t += 2 * 864e5; // Friday, skipped Thursday: skip already used this week
  play([{ userId: 1, place: 1 }]);
  assert.equal(p.full(1).streakInfo.days, 1);
});

test('daily quests are picked, progress with play, and one can be swapped', () => {
  const { p, play } = setup();
  const q = p.full(1).quests;
  assert.equal(q.daily.quests.length, K.DAILY_COUNT);
  assert.equal(q.weekly.quests.length, K.WEEKLY_COUNT);
  const target = q.daily.quests.find((x) => x.type === 'play' || x.type === 'minutes');
  play([{ userId: 1, place: 1 }, { userId: 2, place: 2 }], 30);
  if (target) assert.ok(p.full(1).quests.daily.quests.find((x) => x.id === target.id).progress > 0);
  const open = p.full(1).quests.daily.quests.find((x) => !x.done);
  if (open) {
    assert.equal(p.swapQuest(1, open.id).ok, true);
    assert.equal(p.swapQuest(1, p.full(1).quests.daily.quests.find((x) => !x.done)?.id).ok, false, 'one swap a day');
    assert.ok(!p.full(1).quests.daily.quests.some((x) => x.id === open.id));
  }
});

test('family goal counts games with two or more of the family', () => {
  const { p, play } = setup();
  play([{ userId: 1, place: 1 }, { userId: 2, place: 2 }]);
  play([{ userId: 1, place: 1 }, { userId: 4, place: 2 }]); // only one of family 1
  const g = p.full(1).familyGoal;
  assert.equal(g.count, 1);
  assert.equal(g.target, K.familyGoalTarget(3));
});

test('Prize Counter: chips and cosmetics for Moon Points, kids need the casino on, parents can switch it off', () => {
  const { db, p, casino } = setup();
  db.prepare('INSERT INTO player_progress (user_id, points, updated_at) VALUES (1, 1200, 0), (3, 1200, 0)').run();
  assert.equal(p.buy(1, 'chips:5000').ok, true);
  assert.equal(casino.summary(1).chips, 15000);
  assert.equal(p.summary(1).points, 950);
  const shop = K.COSMETICS.find((c) => c.unlock?.points && c.unlock.points <= 950);
  assert.equal(p.buy(1, shop.id).ok, true);
  assert.equal(p.buy(1, shop.id).ok, false, 'already owned');
  assert.equal(p.equip(1, shop.id).ok, true);
  assert.equal(p.buy(1, 'chips:25000').ok, false, 'not enough points');
  // Kid without the casino switched on can't buy chips, but can buy cosmetics.
  assert.equal(p.buy(3, 'chips:5000').ok, false);
  assert.equal(p.buy(3, shop.id).ok, true);
  db.prepare('UPDATE player_progress SET prize_off = 1 WHERE user_id = 3').run();
  assert.equal(p.buy(3, K.COSMETICS.find((c) => c.unlock?.points && c.id !== shop.id).id).ok, false);
});

test('equip only what you have unlocked; the game look lists what a game may draw', () => {
  const { db, p } = setup();
  assert.equal(p.equip(1, 'avatar:frog').ok, false);
  db.prepare('UPDATE player_progress SET level = 12 WHERE user_id = 1').run();
  assert.equal(p.equip(1, 'avatar:frog').ok, true);
  assert.equal(p.equip(1, 'frame:bronze').ok, true);
  assert.equal(p.equip(1, 'avatar:moon').ok, false);
  const g = p.gameLook(1, 'kingfall');
  assert.equal(g.level, 12);
  assert.equal(g.look.avatar, 'frog');
  assert.equal(g.cosmetics.game.id, 'game-kingfall:walnut');
  assert.ok(g.emotes.length >= 3);
  assert.equal(p.lookFor(1).frame, 'bronze');
});

test('sync API: GET /v1/looks gives other players\' looks to a game', async () => {
  process.env.GAME_RESULT_SECRET_KINGFALL = process.env.GAME_RESULT_SECRET_KINGFALL || 'k';
  const { createApp } = require('../server/index');
  const app = createApp({ dbFile: ':memory:', log: quiet });
  await new Promise((r) => app.server.listen(0, r));
  try {
    const db = app.db;
    db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'F', 'F-1', 0)`).run();
    db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (1, 1, 'Ana', '#123456', 'player', 0), (2, 1, 'Bo', '#654321', 'player', 0)`).run();
    db.prepare('INSERT INTO player_progress (user_id, level, updated_at) VALUES (2, 20, 0)').run();
    app.progress.equip(2, 'game-kingfall:marble');
    const token = app.tokens.issue(db.prepare('SELECT * FROM users WHERE id = 1').get(), 'kingfall');
    const r = await fetch(`http://127.0.0.1:${app.server.address().port}/api/v1/looks?ids=2,99,x`, { headers: { authorization: `Bearer ${token}` } });
    const d = await r.json();
    assert.deepEqual(Object.keys(d.looks), ['2']);
    assert.equal(d.looks[2].level, 20);
    assert.equal(d.looks[2].cosmetics.game.id, 'game-kingfall:marble');
  } finally { app.io.close(); app.server.close(); }
});

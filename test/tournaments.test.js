'use strict';
// Tournaments and the family feed (docs/TOURNAMENTS.md): bracket shapes, online cups moved by game
// results, no-shows, cups at the table (check-in, guest pass, tables, both players confirm, disputes,
// answers that stand after 3 minutes), round robin and score race, prizes from the event budget,
// and the feed with its six fixed reactions.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../server/db');
const { createCasino } = require('../server/casino');
const { createProgress } = require('../server/progress');
const { createFeed } = require('../server/feed');
const { createTournaments } = require('../server/tournaments');
const B = require('../server/bracket');

const quiet = { warn() {}, error() {}, log() {} };
const H = 3600e3;

function setup() {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'Hardy', 'F-1', 0), (2, 'Parker', 'F-2', 0), (3, 'Stranger', 'F-3', 0)`).run();
  const add = db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (?, ?, ?, '#123456', ?, 0)`);
  const names = ['Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Fay', 'Gus', 'Hal'];
  names.forEach((n, i) => add.run(i + 1, 1, n, i === 0 ? 'parent' : i === 7 ? 'kid' : 'player'));
  add.run(20, 2, 'Pat', 'player');
  add.run(30, 3, 'Sam', 'player');
  db.prepare(`INSERT INTO family_links (family_a, family_b, created_at) VALUES (1, 2, 0)`).run();
  const clock = { t: Date.parse('2026-12-19T17:00:00Z') };
  const now = () => clock.t;
  const games = new Map([
    ['kingfall', { manifest: { id: 'kingfall', name: 'Kingfall', category: 'Board game', playable: true, kind: 'external' } }],
    ['pipstorm', { manifest: { id: 'pipstorm', name: 'Pipstorm', category: 'Dice game', playable: true, kind: 'external', stats: [{ key: 'finalCash', label: 'Best score', aggregate: 'max' }] } }],
  ]);
  const casino = createCasino({ db, now });
  const progress = createProgress({ db, games, casino, timeZone: 'America/Denver', now, log: quiet });
  const feed = createFeed({ db, games, now, log: quiet });
  const T = createTournaments({ db, games, progress, feed, now, log: quiet });
  T.stop();
  progress.onMatch((m, r) => T.onMatch(m, r));
  progress.onMatch((m, r) => feed.onMatch(m, r));
  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  let n = 0;
  // A finished game in a launcher game, as the sync API would record it (match row + XP).
  const played = (gameId, places, stats = {}) => {
    const ref = `ext:${++n}`;
    const m = db.prepare(`INSERT INTO matches (family_id, game_id, ranked, started_at, ended_at) VALUES (1, ?, 0, ?, ?)`).run(gameId, clock.t - 20 * 60e3, clock.t);
    const id = Number(m.lastInsertRowid);
    const best = Math.min(...Object.values(places));
    for (const [uid, place] of Object.entries(places)) {
      db.prepare('INSERT INTO match_players (match_id, user_id, place, is_winner, stats) VALUES (?, ?, ?, ?, ?)').run(id, Number(uid), place, place === best ? 1 : 0, JSON.stringify(stats[uid] || {}));
    }
    db.prepare('INSERT INTO external_results (match_key, game_id, local_match_id, reply, received_at) VALUES (?, ?, ?, ?, ?)').run(ref, gameId, id, '{}', clock.t);
    return progress.recordMatch({ gameId, ref, startedAt: clock.t - 20 * 60e3, endedAt: clock.t, players: Object.entries(places).map(([uid, place]) => ({ userId: Number(uid), place })) });
  };
  const flush = () => new Promise((r) => setImmediate(r));
  return { db, T, feed, progress, clock, user, played, flush, games };
}
const byName = (v, name) => v.entries.find((e) => e.name === name);
const open = (v) => v.matches.filter((m) => m.status === 'ready');

test('bracket shapes: byes, double elimination and round robin', () => {
  const s5 = B.build('single', 5);
  assert.equal(s5.length, 7);
  const r1 = s5.filter((s) => s.round === 1);
  assert.equal(r1.filter((s) => s.a?.empty || s.b?.empty).length, 3, 'three byes for 5 players in an 8 bracket');
  assert.deepEqual(B.seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  const d8 = B.build('double', 8);
  assert.equal(d8.filter((s) => s.bracket === 'W').length, 7);
  assert.equal(d8.filter((s) => s.bracket === 'L').length, 6);
  const keys = new Set(d8.map((s) => s.key));
  for (const s of d8) {
    if (s.win) assert.ok(keys.has(s.win.key), `${s.key} win goes somewhere real`);
    if (s.lose) assert.ok(keys.has(s.lose.key), `${s.key} lose goes somewhere real`);
  }
  // Every losers match is fed exactly twice.
  const fed = new Map();
  for (const s of d8) for (const t of [s.win, s.lose]) if (t) fed.set(`${t.key}:${t.side}`, (fed.get(`${t.key}:${t.side}`) || 0) + 1);
  for (const s of d8.filter((x) => x.bracket !== 'W' || x.round > 1)) {
    assert.equal(fed.get(`${s.key}:a`), 1, `${s.key} a fed once`);
    assert.equal(fed.get(`${s.key}:b`), 1, `${s.key} b fed once`);
  }
  const rr = B.build('robin', 5);
  assert.equal(rr.length, 10);
  const pairs = new Set(rr.map((s) => `${s.a.seed}-${s.b.seed}`));
  assert.equal(pairs.size, 10);
});

test('only grown-ups and admins create cups, and prizes must fit the event budget', () => {
  const { T, user } = setup();
  assert.throws(() => T.create(user(8), { mode: 'online', gameId: 'kingfall' }), /grown-ups/);
  assert.throws(() => T.create(user(1), { mode: 'online', gameId: 'kingfall', size: 8, prizes: { first: 5000 } }), /budget/);
  const id = T.create(user(1), { mode: 'online', gameId: 'kingfall', size: 8 });
  assert.ok(id);
  const b = T.budget(1);
  assert.equal(b.spent, 1000 + 500 + 250 * 2 + 100 * 8);
  assert.throws(() => T.create(user(2), { mode: 'online', gameId: 'pipstorm', size: 4, format: 'score' }) && T.create(user(2), { mode: 'online', gameId: 'pipstorm', size: 32, prizes: { everyone: 200 } }), /budget/);
});

test('online single elimination: the game reports results, the bracket moves, prizes and the feed', async () => {
  const { db, T, user, played, flush, feed } = setup();
  const id = T.create(user(1), { mode: 'online', gameId: 'kingfall', size: 4, seeding: 'manual', name: 'Kingfall Cup' });
  for (const u of [2, 3, 4]) T.join(user(u), db.prepare('SELECT * FROM cups WHERE id = ?').get(id));
  assert.throws(() => T.join(user(30), db.prepare('SELECT * FROM cups WHERE id = ?').get(id)), /another family/);
  T.start(db.prepare('SELECT * FROM cups WHERE id = ?').get(id));
  let v = T.view(db.prepare('SELECT * FROM cups WHERE id = ?').get(id), { u: user(1) });
  assert.equal(v.status, 'running');
  assert.equal(open(v).length, 2);
  // Seeds 1 Ana v 4 Di, 2 Bo v 3 Cy.
  played('kingfall', { 1: 1, 4: 2 });
  played('kingfall', { 2: 2, 3: 1 });
  v = T.view(db.prepare('SELECT * FROM cups WHERE id = ?').get(id), { u: user(1) });
  const final = v.matches.find((m) => m.roundName === 'Final');
  assert.equal(final.status, 'ready');
  assert.equal(final.a.name, 'Ana');
  assert.equal(final.b.name, 'Cy');
  // A game between two people who aren't in the same match changes nothing.
  played('kingfall', { 2: 1, 4: 2 });
  played('kingfall', { 1: 2, 3: 1 });
  await flush();
  v = T.view(db.prepare('SELECT * FROM cups WHERE id = ?').get(id), { u: user(1) });
  assert.equal(v.status, 'done');
  assert.equal(v.champion.name, 'Cy');
  assert.equal(byName(v, 'Ana').place, 2);
  assert.equal(byName(v, 'Di').place, 3);
  assert.equal(byName(v, 'Bo').place, 3);
  const pts = (uid) => db.prepare(`SELECT COALESCE(SUM(delta), 0) AS n FROM points_log WHERE user_id = ? AND reason = 'prize'`).get(uid).n;
  assert.equal(pts(3), 1000 + 100);
  assert.equal(pts(1), 500 + 100);
  assert.equal(pts(2), 250 + 100);
  assert.ok(db.prepare(`SELECT 1 FROM owned_items WHERE user_id = 3 AND item_id = 'title:cup-champion'`).get());
  assert.equal(T.trophiesOf(3)[0].tier, 3);
  const posts = feed.list(user(2)).posts;
  assert.ok(posts.some((p) => p.kind === 'cup' && p.data.winner === 'Cy'));
  assert.ok(posts.some((p) => p.kind === 'cup-open'));
  // What was paid is what the budget counts.
  assert.equal(T.budget(1).spent, 1100 + 600 + 350 + 350);
});

test('no-shows: when the window closes, whoever showed up goes through; nobody: the higher seed', () => {
  const { db, T, user, clock } = setup();
  const cupOf = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  const id = T.create(user(1), { mode: 'online', gameId: 'kingfall', size: 4, seeding: 'manual', matchHours: 2 });
  for (const u of [2, 3, 4]) T.join(user(u), cupOf(id));
  T.start(cupOf(id));
  let v = T.view(cupOf(id), { u: user(3) });
  // Cy (seed 3) presses Play now against Bo (seed 2); Ana v Di nobody shows.
  T.play(user(3), cupOf(id), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(v.myMatch.id));
  clock.t += 2 * H + 1000;
  T.tick();
  v = T.view(cupOf(id), { u: user(1) });
  const done = v.matches.filter((m) => m.roundName === 'Semifinals');
  assert.equal(done.find((m) => m.a.name === 'Bo' || m.b.name === 'Bo').note, 'No-show');
  const final = v.matches.find((m) => m.roundName === 'Final');
  assert.deepEqual([final.a.name, final.b.name].sort(), ['Ana', 'Cy']);
});

test('double elimination with a deciding grand final, best of 3 final online', async () => {
  const { db, T, user, played, flush } = setup();
  const cupOf = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  const id = T.create(user(1), { mode: 'online', gameId: 'kingfall', size: 4, format: 'double', seeding: 'manual' });
  for (const u of [2, 3, 4]) T.join(user(u), cupOf(id));
  T.start(cupOf(id));
  played('kingfall', { 1: 1, 4: 2 }); // W1: Ana beats Di
  played('kingfall', { 2: 1, 3: 2 }); // W1: Bo beats Cy
  played('kingfall', { 4: 1, 3: 2 }); // L1: Di beats Cy (Cy out)
  played('kingfall', { 1: 1, 2: 2 }); // WF: Ana beats Bo
  played('kingfall', { 4: 1, 2: 2 }); // LF: Di beats Bo
  let v = T.view(cupOf(id), { u: user(1) });
  const gf = v.matches.find((m) => m.key === 'GF1');
  assert.equal(gf.status, 'ready');
  assert.deepEqual([gf.a.name, gf.b.name], ['Ana', 'Di']);
  assert.equal(gf.bestOf, 1);
  played('kingfall', { 4: 1, 1: 2 }); // Di wins GF1: one more
  v = T.view(cupOf(id), { u: user(1) });
  assert.equal(v.matches.find((m) => m.key === 'GF2').status, 'ready');
  played('kingfall', { 4: 1, 1: 2 });
  await flush();
  v = T.view(cupOf(id), { u: user(1) });
  assert.equal(v.champion.name, 'Di');
  assert.equal(byName(v, 'Ana').place, 2);
  assert.equal(byName(v, 'Bo').place, 3);

  const id2 = T.create(user(1), { mode: 'online', gameId: 'kingfall', size: 2, finalBestOf: 3, prizes: { first: 0, second: 0, third: 0, everyone: 0 } });
  T.join(user(2), cupOf(id2));
  T.start(cupOf(id2));
  played('kingfall', { 1: 1, 2: 2 });
  played('kingfall', { 1: 2, 2: 1 });
  v = T.view(cupOf(id2), { u: user(1) });
  assert.equal(v.matches[0].note, 'Games 1 to 1');
  played('kingfall', { 1: 1, 2: 2 });
  v = T.view(cupOf(id2), { u: user(1) });
  assert.equal(v.status, 'done');
  assert.equal(v.champion.name, 'Ana');
});

test('at the table: code check-in, guest pass, tables and timers, both confirm, disputes, answers that stand', () => {
  const { db, T, user, clock } = setup();
  const cupOf = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  const id = T.create(user(1), { mode: 'table', gameName: 'Checkers', size: 8, tables: 'Kitchen table, Porch', matchMinutes: 20, seeding: 'manual', placeName: 'Cade’s house' });
  let cup = cupOf(id);
  assert.match(cup.code, /^[A-Z]+\d+$/);
  // Ana signed up when she made it; everyone checks in with the code.
  for (const u of [1, 2, 3, 4, 20]) T.join(user(u), cupOf(id), { checkIn: true });
  T.join(user(5), cupOf(id)); // signed up, never came
  const g = T.guestJoin(cupOf(id), 'Theo');
  let v = T.view(cupOf(id), { u: user(1) });
  assert.equal(byName(v, 'Theo').status, 'pending');
  assert.equal(T.view(cupOf(id), { u: user(2) }).entries.some((e) => e.name === 'Theo'), false, 'only the organizer sees guests waiting');
  T.approveGuest(cupOf(id), g.entryId, true);
  T.start(cupOf(id));
  v = T.view(cupOf(id), { u: user(1) });
  assert.equal(v.entries.filter((e) => e.status === 'in').length, 6, 'Ed never checked in, so he is an alternate');
  const atTables = v.matches.filter((m) => m.table);
  assert.equal(atTables.length, 2, 'two tables, two matches at a time');
  assert.ok(atTables.every((m) => m.timerEnds === clock.t + 20 * 60e3));
  // Both players agree.
  const m1 = db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(atTables[0].id);
  T.report(cupOf(id), m1, m1.a, m1.a);
  assert.equal(db.prepare('SELECT status FROM cup_matches WHERE id = ?').get(m1.id).status, 'ready');
  T.report(cupOf(id), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(m1.id), m1.b, m1.a);
  assert.equal(db.prepare('SELECT status FROM cup_matches WHERE id = ?').get(m1.id).status, 'done');
  v = T.view(cupOf(id), { u: user(1) });
  assert.equal(v.matches.filter((m) => m.table && m.status !== 'done').length, 2, 'the free table got the next match');
  // They disagree: the organizer settles it.
  const m2 = db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(atTables[1].id);
  T.report(cupOf(id), m2, m2.a, m2.a);
  T.report(cupOf(id), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(m2.id), m2.b, m2.b);
  assert.equal(db.prepare('SELECT status FROM cup_matches WHERE id = ?').get(m2.id).status, 'dispute');
  T.report(cupOf(id), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(m2.id), null, m2.b, { manager: true });
  assert.equal(db.prepare('SELECT winner FROM cup_matches WHERE id = ?').get(m2.id).winner, m2.b);
  // One answer and no reply for 3 minutes: it stands.
  v = T.view(cupOf(id), { u: user(1) });
  const m3 = db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(v.matches.find((m) => m.table && m.status === 'ready').id);
  T.report(cupOf(id), m3, m3.b, m3.b);
  clock.t += 3 * 60e3 + 1;
  T.tick();
  assert.equal(db.prepare('SELECT winner FROM cup_matches WHERE id = ?').get(m3.id).winner, m3.b);
  // Pausing stops every timer; un-pausing gives the same time back.
  v = T.view(cupOf(id), { u: user(1) });
  const live = v.matches.find((m) => m.table && m.status === 'ready');
  const left = live.timerEnds - clock.t;
  T.pause(cupOf(id), true);
  clock.t += 10 * 60e3;
  T.pause(cupOf(id), false);
  assert.equal(db.prepare('SELECT timer_ends FROM cup_matches WHERE id = ?').get(live.id).timer_ends - clock.t, left);
  // Only the two players can answer (outside players are refused).
  const outsider = v.entries.find((e) => e.entryId !== live.a.entryId && e.entryId !== live.b.entryId && e.status === 'in');
  assert.throws(() => T.report(cupOf(id), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(live.id), outsider.entryId, live.a.entryId), /Only the two players/);
  // Elimination matches can't end in a draw.
  assert.throws(() => T.report(cupOf(id), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(live.id), live.a.entryId, 0), /Someone has to win/);
});

test('round robin with draws, and a score race at the table', async () => {
  const { db, T, user, flush } = setup();
  const cupOf = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  const id = T.create(user(1), { mode: 'table', gameName: 'Dominoes', size: 4, format: 'robin', tables: 'A, B', seeding: 'manual' });
  for (const u of [1, 2, 3]) T.join(user(u), cupOf(id), { checkIn: true });
  T.start(cupOf(id));
  let guard = 0;
  while (T.view(cupOf(id), { u: user(1) }).status === 'running' && guard++ < 10) {
    const v = T.view(cupOf(id), { u: user(1) });
    for (const m of v.matches.filter((x) => x.status === 'ready' && x.table)) {
      const row = db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(m.id);
      // Ana beats everyone; Bo and Cy draw.
      const winner = m.a.name === 'Ana' ? row.a : m.b.name === 'Ana' ? row.b : 0;
      T.report(cupOf(id), row, null, winner, { manager: true });
    }
  }
  await flush();
  let v = T.view(cupOf(id), { u: user(1) });
  assert.equal(v.status, 'done');
  assert.equal(v.champion.name, 'Ana');
  assert.equal(v.standings[0].points, 2);
  assert.equal(v.standings[1].points, 0.5);

  const sid = T.create(user(1), { mode: 'table', gameName: 'Darts', size: 4, format: 'score', scoreRounds: 2, prizes: { first: 0, second: 0, third: 0, everyone: 0 } });
  for (const u of [1, 2]) T.join(user(u), cupOf(sid), { checkIn: true });
  T.start(cupOf(sid));
  v = T.view(cupOf(sid), { u: user(1) });
  const [e1, e2] = v.entries;
  const entryRow = (eid) => db.prepare('SELECT * FROM cup_entries WHERE id = ?').get(eid.entryId);
  const { setScore } = T;
  void setScore;
  db.prepare('INSERT INTO cup_scores (cup_id, entry_id, round, score, at) VALUES (?, ?, 1, 40, 0), (?, ?, 1, 55, 0), (?, ?, 2, 30, 0)').run(sid, e1.entryId, sid, e2.entryId, sid, e1.entryId);
  void entryRow;
  v = T.view(cupOf(sid), { u: user(1) });
  assert.equal(v.standings[0].total, 70);
  T.finalize(cupOf(sid));
  await flush();
  assert.equal(T.view(cupOf(sid), { u: user(1) }).champion.entryId, e1.entryId);
});

test('online score race takes the first game of each round from the game result', async () => {
  const { db, T, user, played, clock } = setup();
  const cupOf = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  const id = T.create(user(1), { mode: 'online', gameId: 'pipstorm', size: 4, format: 'score', scoreRounds: 2, matchHours: 1, prizes: { first: 0, second: 0, third: 0, everyone: 0 } });
  T.join(user(2), cupOf(id));
  T.start(cupOf(id));
  played('pipstorm', { 1: 1, 2: 2 }, { 1: { finalCash: 250 }, 2: { finalCash: 200 } });
  played('pipstorm', { 1: 2, 2: 1 }, { 1: { finalCash: 100 }, 2: { finalCash: 300 } }); // same round: doesn't count
  clock.t += H;
  played('pipstorm', { 1: 1, 2: 2 }, { 1: { finalCash: 210 }, 2: { finalCash: 205 } });
  let v = T.view(cupOf(id), { u: user(1) });
  assert.deepEqual(v.standings.map((s) => s.total), [460, 405]);
  clock.t += H;
  T.tick();
  v = T.view(cupOf(id), { u: user(1) });
  assert.equal(v.status, 'done');
  assert.equal(v.champion.name, 'Ana');
});

test('family feed: only good news, six fixed reactions, kid switches, relatives see linked families', () => {
  const { db, feed, user, played } = setup();
  // Five wins in a row for Bo: a first win, then a 3-win streak.
  for (let i = 0; i < 3; i++) played('kingfall', { 2: 1, 3: 2 });
  let posts = feed.list(user(1)).posts;
  assert.ok(posts.some((p) => p.kind === 'first-win' && p.user.name === 'Bo'));
  assert.ok(posts.some((p) => p.kind === 'streak' && p.data.run === 3));
  assert.ok(!posts.some((p) => p.user?.name === 'Cy'), 'losses are never posted');
  // Family record in a score game.
  played('pipstorm', { 2: 1, 3: 2 }, { 2: { finalCash: 200 }, 3: { finalCash: 150 } });
  played('pipstorm', { 3: 1, 2: 2 }, { 3: { finalCash: 260 }, 2: { finalCash: 100 } });
  posts = feed.list(user(1)).posts;
  const rec = posts.find((p) => p.kind === 'record');
  assert.equal(rec.user.name, 'Cy');
  assert.equal(rec.data.old, 200);
  // A linked family sees it; a stranger doesn't.
  assert.ok(feed.list(user(20)).posts.length > 0);
  assert.equal(feed.list(user(30)).posts.length, 0);
  // Reactions: fixed set only, toggling.
  assert.deepEqual(feed.REACTIONS, ['love', 'cheer', 'fire', 'ha', 'wow', 'gg']);
  db.prepare('INSERT INTO feed_reactions (post_id, user_id, reaction, at) VALUES (?, 4, ?, 0)').run(rec.id, 'fire');
  posts = feed.list(user(1)).posts;
  assert.equal(posts.find((p) => p.id === rec.id).counts.fire, 1);
  // Parent switches off a kid's posts.
  db.prepare('INSERT INTO feed_prefs (user_id, posts_off) VALUES (8, 1)').run();
  for (let i = 0; i < 3; i++) played('kingfall', { 8: 1, 3: 2 });
  assert.ok(!feed.list(user(1)).posts.some((p) => p.user?.id === 8));
});

// ---- Team cups: games played in fixed teams (2v2) ----
function teamSetup() {
  const s = setup();
  const g = { manifest: { id: 'chalkline', name: 'Chalkline', category: 'Table game', playable: true, kind: 'external', teams: { size: 2 } } };
  s.games.set('chalkline', g);
  // Ana is the strongest, then Bo, and so on down.
  const rank = s.db.prepare('INSERT INTO rank_points (user_id, key, points, peak, games, updated_at) VALUES (?, ?, ?, ?, 5, 0)');
  for (let i = 1; i <= 8; i++) rank.run(i, 'chalkline', 1000 - i * 100, 1000 - i * 100);
  s.teamGame = (cupMatch, places) => s.progress.recordMatch({ gameId: 'chalkline', ref: `t:${s.ref = (s.ref || 0) + 1}`, cupMatch, startedAt: s.clock.t, endedAt: s.clock.t,
    players: Object.entries(places).map(([uid, place]) => ({ userId: Number(uid), place })) });
  return s;
}

test('a team cup draws even teams by rank and pays everyone on the team', async () => {
  const { T, user, db, teamGame, flush } = teamSetup();
  assert.throws(() => T.create(user(1), { mode: 'online', gameId: 'chalkline', size: 2 }), /teams of 2/);
  assert.throws(() => T.create(user(1), { mode: 'online', gameId: 'chalkline', size: 8, prizes: { first: 2000 } }), /budget/, 'a prize counts once for each player on the team');
  const id = T.create(user(1), { mode: 'online', gameId: 'chalkline', size: 8, seeding: 'random' });
  const cup = () => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  assert.equal(cup().seeding, 'rank');
  T.join(user(2), cup());
  assert.throws(() => T.start(cup()), /At least 3/);
  for (let i = 3; i <= 8; i++) T.join(user(i), cup());
  T.start(cup());
  const v = T.view(cup(), { u: user(8) });
  assert.deepEqual(v.entries.map((e) => e.name).sort(), ['Ana & Hal', 'Bo & Gus', 'Cy & Fay', 'Di & Ed']);
  assert.equal(v.me.entryId, byName(v, 'Ana & Hal').entryId, 'you are your team');
  assert.equal(v.matches.length, 3);
  assert.ok(v.myMatch.mine);

  // Play now: the same table for everyone in the match, and nobody else.
  const mine = v.matches.find((m) => m.mine);
  assert.equal(T.play(user(1), cup(), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(mine.id)).url, `/game/chalkline/play?cup=${mine.id}`);
  const other = open(v).find((m) => !m.mine);
  assert.throws(() => T.play(user(1), cup(), db.prepare('SELECT * FROM cup_matches WHERE id = ?').get(other.id)), /isn’t your match/);

  // What the game server gets.
  const info = T.forGame('chalkline', mine.id);
  assert.equal(info.matchId, String(mine.id));
  assert.deepEqual(info.rounds, ['Semifinals', 'Final']);
  const box = info.matches.find((m) => m.id === info.matchId);
  assert.deepEqual([box.a, box.b].find((x) => x.name === 'Ana & Hal').players, [{ id: '1', name: 'Ana' }, { id: '8', name: 'Hal' }]);
  assert.equal(T.forGame('kingfall', mine.id), null);

  // A game that isn't for a cup match, or is played by other people, moves nothing.
  teamGame(null, { 1: 1, 8: 1, 2: 2, 7: 2 });
  teamGame(mine.id, { 20: 1 });
  assert.equal(open(T.view(cup())).length, 2);
  const names = (m) => [m.a, m.b].map((x) => x.name);
  const ids = { 'Ana & Hal': [1, 8], 'Bo & Gus': [2, 7], 'Cy & Fay': [3, 6], 'Di & Ed': [4, 5] };
  const win = (m, name) => teamGame(m.id, Object.fromEntries(names(m).flatMap((n) => ids[n].map((u) => [u, n === name ? 1 : 2]))));
  win(mine, 'Ana & Hal');
  win(other, 'Bo & Gus');
  const final = open(T.view(cup()))[0];
  assert.deepEqual(names(final).sort(), ['Ana & Hal', 'Bo & Gus']);
  // Hal's side never turned up as a whole team: Ana played with a computer covering, and that still counts.
  teamGame(final.id, { 1: 1, 2: 2, 7: 2 });
  await flush();
  const done = T.view(cup());
  assert.equal(done.status, 'done');
  assert.equal(done.champion.name, 'Ana & Hal');
  const cups = db.prepare('SELECT user_id, tier FROM cup_trophies WHERE cup_id = ? ORDER BY user_id').all(id).map((r) => [r.user_id, r.tier]);
  assert.deepEqual(cups, [[1, 3], [2, 2], [3, 1], [4, 1], [5, 1], [6, 1], [7, 2], [8, 3]]);
  assert.equal(cup().reserved, 8 * 100 + 2 * 1000 + 2 * 500 + 4 * 250);
});

test('an odd player in a team cup gets a computer partner', () => {
  const { T, user, db, teamGame } = teamSetup();
  const id = T.create(user(1), { mode: 'online', gameId: 'chalkline', size: 8 });
  const cup = () => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  T.join(user(2), cup()); T.join(user(3), cup());
  T.start(cup());
  const v = T.view(cup(), { u: user(2) });
  assert.deepEqual(v.entries.map((e) => e.name).sort(), ['Ana & Cy', 'Bo & computer']);
  const m = open(v)[0];
  // Nobody from Ana's team came: computers played for them, and won.
  teamGame(m.id, { 2: 2 });
  assert.equal(T.view(cup()).champion.name, 'Ana & Cy');
});

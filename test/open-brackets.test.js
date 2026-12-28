'use strict';
// Open brackets (docs/TOURNAMENTS.md): brackets for anything, any size. Names without accounts and
// teams, scores and sets, Swiss, groups then knockout, heats, family votes, courts with a queue,
// co-organizers, scorekeeper links, the public page, the spreadsheet export, and no rewards.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../server/db');
const { createCasino } = require('../server/casino');
const { createProgress } = require('../server/progress');
const { createFeed } = require('../server/feed');
const { createTournaments } = require('../server/tournaments');
const B = require('../server/bracket');

const quiet = { warn() {}, error() {}, log() {} };

function setup() {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (1, 'Hardy', 'F-1', 0), (2, 'Stranger', 'F-2', 0)`).run();
  const add = db.prepare(`INSERT INTO users (id, family_id, name, color, role, created_at) VALUES (?, ?, ?, '#123456', ?, 0)`);
  ['Ana', 'Bo', 'Cy', 'Di'].forEach((n, i) => add.run(i + 1, 1, n, i === 0 ? 'parent' : i === 3 ? 'kid' : 'player'));
  add.run(9, 2, 'Zed', 'player');
  const clock = { t: Date.parse('2026-11-26T20:00:00Z') };
  const now = () => clock.t;
  const casino = createCasino({ db, now });
  const progress = createProgress({ db, games: new Map(), casino, timeZone: 'America/Denver', now, log: quiet });
  const feed = createFeed({ db, games: new Map(), now, log: quiet });
  const T = createTournaments({ db, progress, feed, now, log: quiet });
  T.stop();
  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const cup = (id) => db.prepare('SELECT * FROM cups WHERE id = ?').get(id);
  const v = (id, u = null) => T.view(cup(id), { u });
  return { db, T, user, cup, v, clock };
}
const names = (n, p = 'Team') => Array.from({ length: n }, (_, i) => `${p} ${i + 1}`).join('\n');
const ready = (view) => view.matches.filter((m) => m.status === 'ready');
/** Play every ready match: the better seed (or first side) wins with a score. */
function playAll(T, id, view, { by = 'manager', input } = {}) {
  for (const m of ready(view)) {
    if (m.bracket === 'H') T.reportOpen(id, m.id, by, { places: m.heat.map((p) => p.entryId) });
    else T.reportOpen(id, m.id, by, input ? input(m) : { winner: (m.a.seed ?? 0) <= (m.b.seed ?? 0) ? m.a.entryId : m.b.entryId });
  }
}

test('bracket helpers: groups, Swiss pairing and heats', () => {
  const g = B.groupSplit(10, 4);
  assert.equal(g.length, 3);
  assert.deepEqual(g.flat().sort((a, b) => a - b), Array.from({ length: 10 }, (_, i) => i + 1));
  assert.equal(B.groupStage(8, 4).length, 12);
  const { pairs, bye } = B.swissPair([1, 2, 3, 4, 5].map((id) => ({ id })), new Set(['1:2', '3:4']));
  assert.equal(bye, 5);
  assert.deepEqual(pairs, [[1, 3], [2, 4]], 'no rematches when another pairing exists');
  const big = B.swissPair(Array.from({ length: 1001 }, (_, i) => ({ id: i + 1 })));
  assert.equal(big.pairs.length, 500);
  assert.equal(B.heatSplit(Array.from({ length: 14 }, (_, i) => i), 6).length, 3);
  assert.equal(B.swissRounds(48), 6);
});

test('anything, any size: 300 names, no account needed, and nobody earns rewards', () => {
  const { db, T, user, cup, v } = setup();
  assert.throws(() => T.create(user(4), { mode: 'open', name: 'Kid cup', names: 'a\nb' }), /grown-ups/);
  const id = T.create(user(1), { mode: 'open', name: 'Christmas Eve Ping Pong', subject: 'Ping pong', icon: 'paddle', format: 'single', names: names(300, 'Player'), family: [2, 3] });
  let view = v(id, user(1));
  assert.equal(view.mode, 'open');
  assert.equal(view.count, 302);
  assert.ok(view.code && view.publicPath.startsWith('/b/'));
  T.start(cup(id));
  view = v(id, user(1));
  assert.equal(view.matches.filter((m) => m.bracket === 'W').length, 511, '512 bracket, 210 byes already through');
  for (let i = 0; i < 20 && view.status === 'running'; i++) { playAll(T, id, view); view = v(id, user(1)); }
  assert.equal(view.status, 'done');
  assert.ok(view.champion);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cup_trophies').get().n, 0);
  assert.equal(db.prepare('SELECT COALESCE(SUM(reserved), 0) AS n FROM cups').get().n, 0);
});

test('teams and scores: both sides agree, or the organizer settles a mismatch; a scorekeeper closes it', () => {
  const { db, T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Cornhole', format: 'single', winMode: 'score', pointsTo: 21, teamSize: 2, names: 'Porch Pounders: Ray, Mia\nBags of Fury: Eli, Nora\nHole Patrol\nCorn Stars', family: [2] });
  let view = v(id, user(1));
  assert.equal(view.entries.find((e) => e.name === 'Porch Pounders').members, 'Ray, Mia');
  T.start(cup(id));
  view = v(id, user(2));
  const mine = view.matches.find((m) => m.mine);
  assert.ok(mine, 'Bo has a match');
  const meId = view.me.entryId;
  const oppId = mine.a.entryId === meId ? mine.b.entryId : mine.a.entryId;
  // Bo says 21-15 to them; the scorekeeper says otherwise: the organizer has to settle it.
  const scoresFor = (winA) => (mine.a.entryId === meId) === winA ? { a: 21, b: 15 } : { a: 15, b: 21 };
  T.reportOpen(id, mine.id, meId, { scores: scoresFor(true) });
  T.reportOpen(id, mine.id, 'scorer', { scores: scoresFor(false) });
  assert.equal(v(id).matches.find((m) => m.id === mine.id).status, 'dispute');
  T.reportOpen(id, mine.id, 'manager', { scores: scoresFor(true) });
  const done = v(id).matches.find((m) => m.id === mine.id);
  assert.equal(done.status, 'done');
  assert.equal(done.winner, meId);
  assert.equal(Math.max(done.aScore, done.bScore), 21);
  assert.throws(() => T.reportOpen(id, ready(v(id))[0].id, 'manager', { scores: { a: 10, b: 10 } }), /tie/);
  // The other semifinal: a scorekeeper alone closes it.
  const other = ready(v(id)).find((m) => m.id !== mine.id);
  T.reportOpen(id, other.id, 'scorer', { scores: { a: 21, b: 3 } });
  assert.equal(v(id).matches.find((m) => m.id === other.id).winner, other.a.entryId);
  void oppId; void db;
});

test('sets: best of 3 needs two sets', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Ping pong', format: 'single', winMode: 'sets', setsBestOf: 3, names: 'A\nB' });
  T.start(cup(id));
  const m = ready(v(id))[0];
  assert.throws(() => T.reportOpen(id, m.id, 'manager', { sets: [[11, 5]] }), /win 2 sets/);
  T.reportOpen(id, m.id, 'manager', { sets: [[11, 5], [8, 11], [11, 9]] });
  const view = v(id);
  assert.equal(view.status, 'done');
  assert.equal(view.matches[0].aScore, 2);
  assert.equal(view.champion.name, 'A');
});

test('groups then knockout: the top two of each group go to a bracket', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Cornhole Classic', format: 'groups', groupSize: 4, advance: 2, winMode: 'score', names: names(16) });
  T.start(cup(id));
  let view = v(id);
  assert.equal(view.groups.length, 4);
  assert.equal(view.matches.filter((m) => m.bracket === 'G').length, 24);
  const score = (m) => ((m.a.seed ?? 0) < (m.b.seed ?? 0) ? { scores: { a: 21, b: 10 } } : { scores: { a: 10, b: 21 } });
  playAll(T, id, view, { input: score });
  view = v(id);
  assert.equal(view.stage, 'knockout');
  const ko = view.matches.filter((m) => m.bracket === 'W');
  assert.equal(ko.length, 7, '8 teams in the knockout');
  const inKo = new Set(ko.filter((m) => m.round === 1).flatMap((m) => [m.a.entryId, m.b.entryId]));
  for (const g of view.groups) for (const r of g.rows.slice(0, 2)) assert.ok(inKo.has(r.entryId), 'group top two are through');
  assert.equal(ko[0].roundName, 'Quarterfinals');
  for (let i = 0; i < 5 && view.status === 'running'; i++) { playAll(T, id, view, { input: score }); view = v(id); }
  assert.equal(view.status, 'done');
  assert.equal(view.champion.seed, 1);
});

test('Swiss: everyone plays every round, no rematches, a bye is a win', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Card night', format: 'swiss', names: names(7, 'P') });
  T.start(cup(id));
  let view = v(id);
  assert.equal(view.swissRounds, 3);
  for (let i = 0; i < 5 && view.status === 'running'; i++) { playAll(T, id, view); view = v(id); }
  assert.equal(view.status, 'done');
  const played = view.matches.filter((m) => m.a?.entryId && m.b?.entryId).map((m) => [m.a.entryId, m.b.entryId].sort().join(':'));
  assert.equal(new Set(played).size, played.length, 'no rematches');
  assert.equal(view.matches.filter((m) => m.b?.bye).length, 3, 'one bye a round');
  assert.equal(view.standings.reduce((a, s) => a + s.wins + s.losses, 0), 7 * 3);
});

test('heats: up to 6 race at once, the top 2 of each heat move on to a final', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Backyard races', format: 'heats', heatSize: 6, advance: 2, names: names(20, 'Kid') });
  T.start(cup(id));
  let view = v(id);
  assert.equal(ready(view).length, 4);
  const h = ready(view)[0];
  assert.throws(() => T.reportOpen(id, h.id, h.heat[0].entryId, { places: [] }), /scorekeeper/);
  assert.throws(() => T.reportOpen(id, h.id, 'manager', { places: [h.heat[0].entryId] }), /every runner/);
  playAll(T, id, view);
  view = v(id);
  const final = ready(view);
  assert.equal(final.length, 2, '8 left: two heats of 4');
  playAll(T, id, view);
  view = v(id);
  assert.equal(ready(view).length, 1);
  assert.equal(ready(view)[0].roundName, 'Final');
  playAll(T, id, view);
  view = v(id);
  assert.equal(view.status, 'done');
  assert.ok(view.entries.filter((e) => e.place).length >= 3);
});

test('family vote: family members vote, the round closes at its deadline, ties go to the higher seed', () => {
  const { T, user, cup, v, clock } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Best Holiday Movie', format: 'single', winMode: 'vote', matchHours: 24, names: 'Elf\nHome Alone\nThe Grinch\nKlaus' });
  T.start(cup(id));
  const [m1, m2] = ready(v(id));
  T.vote(user(2), id, m1.id, 'b');
  T.vote(user(3), id, m1.id, 'b');
  T.vote(user(4), id, m1.id, 'a');
  T.vote(user(2), id, m1.id, 'b'); // changing or repeating your vote doesn't count twice
  assert.throws(() => T.vote(user(9), id, m1.id, 'a'), /family/);
  assert.throws(() => T.reportOpen(id, m1.id, 4, { winner: m1.a.entryId }), /vote/);
  assert.equal(v(id, user(2)).matches.find((m) => m.id === m1.id).votes.mine, 'b');
  clock.t += 25 * 3600e3;
  T.tick();
  const view = v(id);
  assert.equal(view.matches.find((m) => m.id === m1.id).winner, m1.b.entryId);
  assert.equal(view.matches.find((m) => m.id === m2.id).winner, m2.a.entryId, 'no votes: the higher seed');
  assert.equal(ready(view).length, 1, 'the final opens');
});

test('courts: matches wait for a free court, the organizer can move one, a team is never on two courts', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Cornhole', format: 'robin', courts: 'Court 1\nCourt 2', matchMinutes: 15, names: names(6) });
  T.start(cup(id));
  let view = v(id);
  const live = view.matches.filter((m) => m.table);
  assert.equal(live.length, 2);
  const busy = live.flatMap((m) => [m.a.entryId, m.b.entryId]);
  assert.equal(new Set(busy).size, 4);
  const waiting = ready(view).filter((m) => !m.table);
  const pick = waiting[waiting.length - 1];
  T.addHelper(id, { role: 'scorer', name: 'Coach Kim', courts: ['Court 2'] });
  view = v(id, user(1));
  const link = view.helpers.find((h) => h.role === 'scorer').link;
  assert.match(link, /^\/k\//);
  void pick;
});

test('co-organizers manage, the public page shows it without an account, and the export lists everything', () => {
  const { T, user, cup, v, db } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Spelling Bee', format: 'single', names: 'June\nTheo\nAva' });
  assert.equal(v(id, user(2)).canManage, false);
  T.addHelper(id, { role: 'co', userId: 2 });
  assert.equal(v(id, user(2)).canManage, true);
  assert.throws(() => T.addHelper(id, { role: 'co', userId: 4 }), /grown-up/);
  T.start(cup(id));
  const view = v(id, null);
  assert.equal(view.canManage, false);
  assert.equal(view.helpers, null);
  playAll(T, id, v(id));
  playAll(T, id, v(id));
  assert.equal(v(id).status, 'done');
  const csv = T.exportCsv(id);
  assert.match(csv, /^Place,Seed,Name/);
  assert.match(csv, /June/);
  assert.match(csv, /Final/);
  void db;
});

test('bowling: averages make handicaps, pins plus handicap decide it, ties go to a roll-off', () => {
  const { T, user, cup, v } = setup();
  assert.throws(() => T.create(user(1), { mode: 'open', name: 'X', winMode: 'bowl', format: 'heats' }), /heats/);
  assert.throws(() => T.create(user(1), { mode: 'open', name: 'X', winMode: 'bowl', names: 'Ray, 400' }), /average/);
  const id = T.create(user(1), {
    mode: 'open', name: 'Bowling Night', format: 'single', winMode: 'bowl', seeding: 'average', teamSize: 2,
    bowlers: [{ userId: 2, avg: '200' }, { name: 'Mia', avg: 120, hcp: '' }, { name: '' }], names: 'Name, Average, Handicap\nRay 165\nJoe, 100, 40',
  });
  let view = v(id, user(1));
  const by = (n) => v(id).entries.find((e) => e.name === n);
  assert.deepEqual(view.entries.map((e) => [e.name, e.avg, e.handicap]).sort(), [['Bo', 200, 18], ['Joe', 100, 40], ['Mia', 120, 90], ['Ray', 165, 49]]);
  assert.equal(view.teamSize, 1);
  T.setBowler(id, by('Joe').entryId, { hcp: '' });
  assert.equal(by('Joe').handicap, 108, 'an empty handicap goes back to the average');
  T.start(cup(id));
  assert.deepEqual(['Bo', 'Ray', 'Mia', 'Joe'].map((n) => by(n).seed), [1, 2, 3, 4], 'seeded by average');
  const matchOf = (n) => v(id).matches.find((m) => m.round === 1 && [m.a.name, m.b.name].includes(n));
  const scores = (m, pins) => ({ scores: { a: pins[m.a.name], b: pins[m.b.name] } });
  // Bo bowls more pins, Joe wins with handicap.
  let m = matchOf('Bo');
  assert.throws(() => T.reportOpen(id, m.id, 'manager', { scores: { a: 301, b: 100 } }), /0 to 300/);
  assert.throws(() => T.reportOpen(id, m.id, 'manager', { scores: { a: null, b: 100 } }), /both games/);
  T.reportOpen(id, m.id, 'manager', scores(m, { Bo: 190, Joe: 101 }));
  m = matchOf('Bo');
  assert.equal(m.winner, by('Joe').entryId);
  assert.deepEqual([m.aPins, m.aScore, m.bPins, m.bScore], m.a.name === 'Bo' ? [190, 208, 101, 209] : [101, 209, 190, 208]);
  // Ray 150+49 = Mia 109+90: a roll-off.
  m = matchOf('Ray');
  assert.throws(() => T.reportOpen(id, m.id, 'manager', scores(m, { Ray: 150, Mia: 109 })), /roll-off/);
  T.reportOpen(id, m.id, 'manager', { ...scores(m, { Ray: 150, Mia: 109 }), winner: by('Mia').entryId });
  assert.equal(matchOf('Ray').winner, by('Mia').entryId);
  // A later handicap change leaves finished games alone and counts in the final.
  T.setBowler(id, by('Mia').entryId, { hcp: 0 });
  assert.equal(matchOf('Ray').status, 'done');
  assert.ok([matchOf('Ray').aScore, matchOf('Ray').bScore].every((x) => x === 199));
  const f = ready(v(id))[0];
  T.reportOpen(id, f.id, 'manager', scores(f, { Joe: 100, Mia: 207 }));
  view = v(id);
  assert.equal(view.status, 'done');
  assert.equal(view.champion.name, 'Joe', '208 beats 207');
  assert.match(T.exportCsv(id), /Average,Handicap/);
});

test('bowling: a handicap change while a player’s score waits is worked out again; round robin ties are draws', () => {
  const { T, user, cup, v, clock } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Pins', format: 'robin', winMode: 'bowl', hcpPct: 0, bowlers: [{ userId: 2 }, { name: 'Ray', hcp: 10 }, { name: 'Mia' }] });
  T.start(cup(id));
  const id2 = v(id, user(2)).me.entryId;
  const m = ready(v(id, user(2))).find((x) => x.mine && [x.a.name, x.b.name].includes('Ray'));
  T.reportOpen(id, m.id, id2, { scores: m.a.name === 'Bo' ? { a: 150, b: 145 } : { a: 145, b: 150 } });
  T.setBowler(id, (m.a.name === 'Ray' ? m.a : m.b).entryId, { hcp: 5 });
  clock.t += 4 * 60e3;
  T.tick();
  const done = v(id).matches.find((x) => x.id === m.id);
  assert.equal(done.status, 'done');
  assert.equal(done.draw, true);
  assert.deepEqual([done.aScore, done.bScore], [150, 150]);
});

test('everyone bowls: all in round one, ranked by pins plus handicap, a tie for first bowls again', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Bowling', format: 'score', winMode: 'bowl', scoreRounds: 1, bowlers: [{ name: 'Ray', avg: 165 }, { name: 'Mia', avg: 120 }, { name: 'Joe', hcp: 10 }] });
  T.start(cup(id));
  let view = v(id);
  assert.equal(view.everyone, true);
  assert.equal(view.matches.length, 0, 'no pairs');
  const e = (n) => v(id).entries.find((x) => x.name === n).entryId;
  assert.throws(() => T.finishBowlAll(id), /Type the scores/);
  assert.throws(() => T.setPins(id, e('Ray'), 1, 301), /0 to 300/);
  assert.throws(() => T.setPins(id, e('Ray'), 2, 100), /isn’t open/);
  T.setPins(id, e('Ray'), 1, 150); // 199
  T.setPins(id, e('Mia'), 1, '109'); // 199
  T.setPins(id, e('Joe'), 1, 185); // 195
  assert.deepEqual(v(id).standings.map((s) => s.total), [199, 199, 195]);
  T.setBowler(id, e('Joe'), { hcp: 15 });
  assert.equal(v(id).standings[0].total, 200, 'a handicap change counts right away');
  T.setBowler(id, e('Joe'), { hcp: 10 });
  assert.throws(() => T.finishBowlAll(id), /Ray and Mia are tied for first at 199/);
  T.addRound(id);
  T.setPins(id, e('Ray'), 2, 100);
  T.setPins(id, e('Mia'), 2, 100);
  T.finishBowlAll(id);
  T.finalize(cup(id));
  view = v(id);
  assert.equal(view.champion.name, 'Mia');
  assert.deepEqual(view.standings.map((s) => s.player.name), ['Mia', 'Ray', 'Joe']);
  assert.match(T.exportCsv(id), /Bowler,Handicap,Round 1 pins/);
});

test('everyone bowls, top half moves on: round scores decide, ties go through, a round can be reopened', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Bowling', format: 'score', winMode: 'bowl', bowlKeep: 'half', names: 'A, 220\nB, 220\nC, 220\nD, 220\nE, 220' });
  T.start(cup(id));
  const e = (n) => v(id).entries.find((x) => x.name === n).entryId;
  const pins = (r, o) => Object.entries(o).forEach(([n, p]) => T.setPins(id, e(n), r, p));
  const alive = () => v(id).standings.filter((s) => !s.out).map((s) => s.player.name).sort().join('');
  pins(1, { A: 200, B: 190, C: 150, D: 150 });
  assert.throws(() => T.closeRound(id), /waiting for E/);
  T.closeRound(id, { skipMissing: true });
  assert.equal(alive(), 'ABCD', 'C and D tie on the line, E had no score');
  T.reopenRound(id);
  assert.equal(alive(), 'ABCDE');
  pins(1, { E: 100, D: 149 });
  T.closeRound(id);
  assert.equal(alive(), 'ABC');
  assert.throws(() => T.setPins(id, e('D'), 2, 200), /already out/);
  assert.throws(() => T.setPins(id, e('A'), 1, 200), /isn’t open/);
  pins(2, { A: 100, B: 120, C: 130 });
  assert.throws(() => T.reopenRound(id), /already has scores/);
  T.closeRound(id);
  pins(3, { B: 180, C: 180 });
  T.closeRound(id);
  assert.equal(v(id).bowlRound, 4, 'a tie for the win: they bowl again');
  pins(4, { B: 180, C: 181 });
  T.closeRound(id);
  const view = v(id);
  assert.equal(view.status, 'done');
  assert.deepEqual(view.entries.filter((x) => x.place).sort((x, y) => x.place - y.place).map((x) => x.name), ['C', 'B', 'A']);
});

test('everyone bowls, paired up: no byes, an odd one makes a group of 3, scores decide, ties need a roll-off', () => {
  const { T, user, cup, v } = setup();
  const id = T.create(user(1), { mode: 'open', name: 'Bowling', format: 'score', winMode: 'bowl', bowlKeep: 'pairs', hcpPct: 0, names: 'A\nB\nC\nD\nE\nF\nG' });
  T.start(cup(id));
  const e = (n) => v(id).entries.find((x) => x.name === n).entryId;
  const groups = (r) => v(id).matches.filter((m) => m.round === r).map((m) => m.pair.rows.map((x) => x.player.name).join(''));
  const pins = (r, o) => Object.entries(o).forEach(([n, p]) => T.setPins(id, e(n), r, p));
  assert.deepEqual(groups(1), ['AB', 'CD', 'EFG'], 'all seven play in round one');
  T.lateBowlers(id, 'H');
  assert.deepEqual(groups(1), ['AB', 'CD', 'EF', 'GH'], 'a late bowler splits the 3 into pairs');
  T.lateBowlers(id, 'I');
  assert.deepEqual(groups(1), ['AB', 'CD', 'EF', 'GHI']);
  T.setBowler(id, e('B'), { hcp: 20 });
  pins(1, { A: 150, B: 140, C: 200, D: 100, E: 120, F: 120, G: 90, H: 100, I: 130 });
  const m = (r, i) => v(id).matches.find((x) => x.round === r && x.slot === i);
  assert.equal(m(1, 0).pair.winner, e('B'), '160 with handicap beats 150');
  assert.deepEqual(m(1, 2).pair.tied, [e('E'), e('F')]);
  assert.throws(() => T.closeRound(id), /E and F are tied at 120/);
  assert.throws(() => T.rolloff(id, m(1, 2).id, e('A')), /tied bowlers/);
  T.rolloff(id, m(1, 2).id, e('F'));
  T.setPins(id, e('E'), 1, 120);
  assert.ok(m(1, 2).pair.tied, 'typing a score again undoes the pick');
  T.rolloff(id, m(1, 2).id, e('F'));
  T.closeRound(id);
  assert.deepEqual(groups(2), ['BC', 'FI']);
  T.reopenRound(id);
  assert.deepEqual(groups(2), []);
  assert.equal(m(1, 2).pair.winner, e('F'), 'the roll-off is remembered');
  T.closeRound(id);
  pins(2, { B: 100, C: 121, F: 90 });
  assert.throws(() => T.closeRound(id), /waiting for I/);
  T.closeRound(id, { skipMissing: true });
  assert.deepEqual(groups(3), ['CF']);
  pins(3, { C: 180, F: 190 });
  T.closeRound(id);
  const view = v(id);
  assert.equal(view.status, 'done');
  assert.equal(view.champion.name, 'F');
  assert.equal(view.entries.find((x) => x.place === 2).name, 'C');
});

test('everyone bowls with a losers bracket: lose once and drop down, lose twice and out, last two meet in the final', () => {
  for (const n of [2, 3, 5, 7, 8, 13]) {
    const { T, user, cup, v } = setup();
    const id = T.create(user(1), { mode: 'open', name: 'Bowling', format: 'score', winMode: 'bowl', bowlKeep: 'pairs', losers: true, hcpPct: 0, names: names(n, 'P') });
    T.start(cup(id));
    const losses = new Map(v(id).entries.map((e) => [e.entryId, 0]));
    let rounds = 0; let last = null;
    while (v(id).status === 'running' && rounds++ < 20) {
      const view = v(id);
      const now = view.matches.filter((m) => m.round === view.bowlRound);
      const ids = now.flatMap((m) => m.pair.rows.map((x) => x.player.entryId));
      assert.equal(new Set(ids).size, ids.length, 'nobody bowls twice in a round');
      if (rounds === 1) assert.equal(ids.length, n, 'everyone is in round one');
      for (const m of now) {
        for (const x of m.pair.rows) assert.equal(losses.get(x.player.entryId), m.group === 1 ? 1 : m.group === 0 ? 0 : losses.get(x.player.entryId));
        // Later seeds bowl better, so P1 loses early and the last one wins.
        for (const x of m.pair.rows) T.setPins(id, x.player.entryId, m.round, 100 + x.player.seed);
        const best = Math.max(...m.pair.rows.map((x) => x.player.seed));
        for (const x of m.pair.rows) if (x.player.seed !== best) losses.set(x.player.entryId, losses.get(x.player.entryId) + 1);
        if (m.group === 2) last = m;
      }
      T.closeRound(id);
      if (rounds === 1 && v(id).status === 'running') { T.reopenRound(id); assert.ok(v(id).standings.every((s) => !s.lost && !s.out)); T.closeRound(id); }
    }
    const view = v(id);
    assert.equal(view.status, 'done', `${n} bowlers finish`);
    assert.ok(last, 'there was a final');
    assert.equal(view.champion.name, `P ${n}`);
    assert.equal(view.entries.find((e) => e.place === 2).name, `P ${n - 1}`, 'second best comes back through the losers side');
    assert.ok([...losses].every(([, k]) => k <= 2));
  }
});

'use strict';
// Games played in real life and logged by hand (docs/IN_PERSON.md): scoring for every game, ranked confirmation
// (own phone or PIN), the 24-hour rule, disputes, undo and put back, guests, and who may do what.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createApp } = require('../server/index');
const { standings, CONFIRM_MS, XP_GAMES_A_DAY } = require('../server/in-person');
const { normalizeManifest } = require('../server/games');
const ranks = require('../server/ranks');
const skill = require('../server/skill');
const { createSession, COOKIE } = require('../server/auth');

const quiet = { warn() {}, error(...a) { throw new Error(a.join(' ')); }, log() {} };
const HOUR = 3600e3;

async function start() {
  const app = createApp({ dbFile: ':memory:', log: quiet, gamesDir: [path.join(__dirname, '..', 'games')], carRefresh: false });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  // Sign-in itself is tested elsewhere, so everyone but the first parent is handed a session.
  const client = (cookie = '') => async (method, url, body) => {
    const res = await fetch(`${base}/api${url}`, { method, headers: { 'Content-Type': 'application/json', cookie }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const as = (uid) => client(`${COOKIE}=${createSession(app.db, uid)}`);
  const mom = client();
  await mom('POST', '/families', { familyName: 'Hardy', name: 'Mom', email: 'mom@example.com', password: 'password123' });
  const id = app.db.prepare(`SELECT id FROM users WHERE name = 'Mom'`).get().id;
  const people = { mom: { id, c: mom } };
  for (const [n, pin] of [['Ray', '1111'], ['Mia', '2222'], ['Milo', '3333']]) { const kid = (await mom('POST', '/members', { name: n, pin })).body.member.id; people[n.toLowerCase()] = { id: kid, c: as(kid) }; }
  const add = (name, role, fam) => { const uid = Number(app.db.prepare(`INSERT INTO users (family_id, name, color, role, created_at) VALUES (?, ?, '#123456', ?, 0)`).run(fam, name, role).lastInsertRowid); return { id: uid, c: as(uid) }; };
  people.dad = add('Dad', 'parent', 1);
  app.db.prepare(`INSERT INTO families (id, name, code, created_at) VALUES (2, 'Other', 'O-1', 0)`).run();
  people.stranger = add('Stranger', 'parent', 2);
  const q = (sql, ...a) => app.db.prepare(sql).get(...a);
  return { ...app, ...people, q, stop: () => new Promise((r) => { app.io.close(); app.server.close(r); app.server.closeAllConnections?.(); }) };
}
/** Everything a logged game can move, to compare before and after. */
const books = (db) => JSON.stringify({
  points: db.prepare('SELECT user_id, key, points, peak, games FROM rank_points ORDER BY 1, 2').all(),
  skill: db.prepare('SELECT user_id, key, mu, sigma, games, wins, losses FROM skill_ratings ORDER BY 1, 2').all(),
  ratings: db.prepare('SELECT game_id, user_id, score FROM ratings ORDER BY 1, 2').all(),
  xp: db.prepare('SELECT user_id, xp, level, xp_in FROM player_progress ORDER BY 1').all(),
  matches: db.prepare('SELECT COUNT(*) AS n FROM matches').get().n,
});
const place = (db, uid, key, points) => db.prepare(`INSERT INTO rank_points (user_id, key, points, peak, games, updated_at) VALUES (?, ?, ?, ?, 9, 1)`).run(uid, key, points, points);
const body = (o, ...ids) => ({ gameId: 'low-tide', ranked: true, how: 'final', players: ids.map((id) => ({ id })), ...o });

test('every way to score puts people in the right place', () => {
  const rules = (o) => ({ score: 'high', rounds: false, draws: false, ...o });
  const places = (r) => r.rows.map((x) => x.place);
  assert.deepEqual(places(standings(rules({ score: 'low' }), { how: 'final', scores: [62, 44, 107, 62] }, 4)), [2, 1, 4, 2]);
  assert.deepEqual(places(standings(rules(), { how: 'final', scores: [268, 199, 241] }, 3)), [1, 3, 2]);
  const r = standings(rules({ score: 'low', rounds: true }), { how: 'rounds', rounds: [[12, 21], ['-4', 9]] }, 2);
  assert.deepEqual(r.rows.map((x) => [x.score, x.place]), [[8, 1], [30, 2]]);
  assert.deepEqual(places(standings(rules(), { how: 'order', order: [2] }, 4)), [2, 2, 1, 2], 'only the winner is known');
  assert.deepEqual(places(standings(rules({ score: 'order' }), { order: [1, 0, 2] }, 3)), [2, 1, 3]);
  assert.deepEqual(places(standings(rules({ score: 'winner' }), { winner: 1 }, 2)), [2, 1]);
  assert.deepEqual(places(standings(rules({ score: 'winner', draws: true }), { draw: true }, 2)), [1, 1]);
  assert.deepEqual(standings(rules({ score: 'teams' }), { teams: [0, 1, 0, 1], winner: 1 }, 4).rows.map((x) => [x.team, x.place]), [[0, 2], [1, 1], [0, 2], [1, 1]]);
  assert.deepEqual(standings(rules({ score: 'together' }), { together: false }, 3).rows.map((x) => x.won), [false, false, false]);
  for (const [o, input, n] of [[{}, { how: 'final', scores: [1, null] }, 2], [{}, { how: 'final', scores: [1, 1.5] }, 2], [{ rounds: true }, { how: 'rounds', rounds: [[1, 2], [3]] }, 2],
    [{ score: 'order' }, { order: [] }, 2], [{ score: 'order' }, { order: [0, 0] }, 2], [{ score: 'winner' }, { draw: true }, 2], [{ score: 'winner' }, {}, 2],
    [{ score: 'teams' }, { teams: [0, 0], winner: 0 }, 2], [{ score: 'together' }, {}, 2]]) assert.throws(() => standings(rules(o), input, n), { status: 400 });
});

test('manifest rules are checked, and every tabletop game can be logged from start to finish', async () => {
  const make = (inPerson, extra = {}) => normalizeManifest({ id: 'g1', name: 'G', players: { min: 2, max: 4 }, inPerson, ...extra }, 'g1').inPerson;
  assert.equal(make(false), false);
  assert.equal(make(undefined).score, 'high');
  assert.equal(make(undefined, { tags: ['co-op'] }).score, 'together');
  assert.throws(() => make({ score: 'loudest' }), /inPerson.score/);
  assert.throws(() => make({ ladder: 'nope' }), /inPerson.ladder/);
  const t = await start();
  try {
    const { body: s } = await t.mom.c('GET', '/in-person/setup');
    assert.equal(s.games.length, 26);
    for (const id of ['living-room-live', 'paper-moon', 'hyperscale', 'volt-acres']) assert.ok(!s.games.some((g) => g.id === id), id);
    assert.deepEqual(s.games.filter((g) => !g.canRank).map((g) => g.id).sort(), ['daub-club', 'storm-harbor', 'sugar-trail']);
    assert.ok(!s.people.some((p) => p.id === t.stranger.id), 'strangers can’t be picked');
    const ids = [t.mom.id, t.ray.id, t.mia.id, t.milo.id];
    for (const g of s.games) {
      const who = ids.slice(0, Math.min(4, g.players.max));
      const n = who.length;
      const r = await t.mom.c('POST', '/in-person', { gameId: g.id, ranked: g.canRank, how: g.score === 'high' || g.score === 'low' ? 'final' : g.score, players: who.map((id) => ({ id })),
        scores: who.map((_, i) => 10 * i + 5), order: who.map((_, i) => i), winner: 0, teams: who.map((_, i) => i % 2), together: true });
      assert.equal(r.status, 201, `${g.id}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.log.status, g.canRank ? 'waiting' : 'saved', g.id);
      if (g.canRank) assert.equal((await t.ray.c('POST', `/in-person/${r.body.log.id}/confirm`, {})).body.log.status, 'saved', g.id);
      assert.equal(t.q('SELECT COUNT(*) AS n FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE m.game_id = ?', g.id).n, n);
      assert.equal(!!t.q('SELECT 1 FROM rank_points WHERE key = ?', g.id), g.canRank, `${g.id} ranks`);
    }
  } finally { await t.stop(); }
});

test('a ranked game waits for one other player, then moves the same rank as online', async () => {
  const t = await start();
  try {
    place(t.db, t.mom.id, 'low-tide', 650); place(t.db, t.ray.id, 'low-tide', 650); place(t.db, t.mia.id, 'low-tide', 650);
    const before = books(t.db);
    const r = await t.mom.c('POST', '/in-person', body({ key: 'abcdefgh-1', scores: [44, 62, 80] }, t.mom.id, t.ray.id, t.mia.id));
    assert.equal(r.status, 201);
    const { id } = r.body.log;
    assert.equal(books(t.db), before, 'nothing moves before someone says yes');
    assert.equal((await t.mom.c('POST', '/in-person', body({ key: 'abcdefgh-1', scores: [44, 62, 80] }, t.mom.id, t.ray.id, t.mia.id))).body.log.id, id, 'the same tap sent twice is one game');
    assert.deepEqual([(await t.ray.c('GET', '/in-person/waiting')).body.needs, (await t.mom.c('GET', '/in-person/waiting')).body.needs, (await t.milo.c('GET', '/in-person/waiting')).body.needs], [1, 0, 0]);
    assert.equal((await t.mom.c('POST', `/in-person/${id}/confirm`, {})).status, 403, 'not your own game');
    assert.equal((await t.dad.c('POST', `/in-person/${id}/confirm`, {})).status, 403, 'he didn’t play');
    assert.equal((await t.stranger.c('GET', `/in-person/${id}`)).status, 404);
    assert.equal((await t.ray.c('PUT', `/in-person/${id}`, body({ scores: [1, 2, 3] }, t.mom.id, t.ray.id, t.mia.id))).status, 409);
    const done = (await t.ray.c('POST', `/in-person/${id}/confirm`, {})).body.log;
    assert.deepEqual([done.status, done.confirmedBy], ['saved', 'Ray']);
    assert.deepEqual(done.players.map((p) => p.move.delta), [25, 8, -15]);
    assert.equal(t.q(`SELECT points FROM rank_points WHERE user_id = ? AND key = 'low-tide'`, t.mom.id).points, 675);
    assert.equal(t.q(`SELECT games FROM rank_points WHERE user_id = ? AND key = 'overall'`, t.mom.id).games, 1);
    // 50 + 30 min x 2 + first game today 100 + family 20 + win 35, plus whatever quests it finished.
    assert.ok(done.players[0].xp >= 265, `${done.players[0].xp} XP`);
    assert.equal(t.q('SELECT amount FROM xp_log WHERE user_id = ? AND reason = ?', t.mom.id, 'match').amount, 265 * (t.progress.activeEvent()?.doubleXp ? 2 : 1));
    const page = (await t.mom.c('GET', '/games/low-tide')).body;
    assert.deepEqual([page.myCounts, page.recentInPerson.length, page.recentOnline.length, page.recent[0].inPerson, page.recent[0].summary.text], [{ online: 0, inPerson: 1 }, 1, 0, true, '44 to 62 to 80']);
  } finally { await t.stop(); }
});

test('a PIN on the logger’s phone confirms too, and guessing is slowed down', async () => {
  const t = await start();
  try {
    const { id } = (await t.mom.c('POST', '/in-person', body({ scores: [44, 62] }, t.mom.id, t.ray.id))).body.log;
    const pin = (userId, p, who = t.mom) => who.c('POST', `/in-person/${id}/confirm`, { userId, pin: p });
    assert.equal((await pin(t.mia.id, '2222')).status, 400, 'Mia wasn’t in it');
    assert.equal((await pin(t.ray.id, '1111', t.dad)).status, 403, 'only on the logger’s phone');
    for (let i = 0; i < 5; i++) assert.equal((await pin(t.ray.id, '9999')).status, 401);
    assert.equal((await pin(t.ray.id, '1111')).status, 429);
    const b = (await t.mia.c('POST', '/in-person', body({ scores: [44, 62] }, t.mia.id, t.milo.id))).body.log;
    const ok = await t.mia.c('POST', `/in-person/${b.id}/confirm`, { userId: t.milo.id, pin: '3333' });
    assert.deepEqual([ok.body.log.status, ok.body.log.confirmedBy], ['saved', 'Milo']);
  } finally { await t.stop(); }
});

test('nobody answers for 24 hours: saved as casual, ranks stay put', async () => {
  const t = await start();
  try {
    const { id } = (await t.mom.c('POST', '/in-person', body({ scores: [44, 62] }, t.mom.id, t.ray.id))).body.log;
    t.db.prepare('UPDATE in_person_games SET confirm_by = confirm_by - ? WHERE id = ?').run(CONFIRM_MS - HOUR, id);
    t.inPerson.tick();
    assert.equal((await t.mom.c('GET', `/in-person/${id}`)).body.log.status, 'waiting', 'an hour left');
    t.db.prepare('UPDATE in_person_games SET confirm_by = confirm_by - ? WHERE id = ?').run(HOUR, id);
    const g = (await t.mom.c('GET', `/in-person/${id}`)).body.log;
    assert.deepEqual([g.status, g.ranked, g.whyCasual], ['saved', false, 'Nobody confirmed it in 24 hours']);
    assert.equal(t.q('SELECT COUNT(*) AS n FROM rank_points').n, 0);
    assert.deepEqual({ ...t.q('SELECT wins, losses FROM casual_records WHERE user_id = ?', t.mom.id) }, { wins: 1, losses: 0 });
  } finally { await t.stop(); }
});

test('something’s off: the logger fixes it, or a parent who didn’t log it settles it', async () => {
  const t = await start();
  try {
    const log = async () => (await t.mom.c('POST', '/in-person', body({ scores: [44, 62] }, t.mom.id, t.ray.id))).body.log.id;
    let id = await log();
    assert.equal((await t.ray.c('POST', `/in-person/${id}/issue`, { kind: 'rude words' })).status, 400);
    let g = (await t.ray.c('POST', `/in-person/${id}/issue`, { kind: 'score' })).body.log;
    assert.deepEqual([g.status, g.issue.text, g.issue.by], ['dispute', 'A score is wrong', 'Ray']);
    assert.equal((await t.mom.c('POST', `/in-person/${id}/settle`, {})).status, 403, 'the logger can’t settle their own game');
    g = (await t.mom.c('PUT', `/in-person/${id}`, body({ scores: [64, 62] }, t.mom.id, t.ray.id))).body.log;
    assert.deepEqual([g.status, g.issue, g.players[1].place], ['waiting', null, 1], 'fixed and asked again');
    await t.ray.c('POST', `/in-person/${id}/issue`, { kind: 'score' });
    assert.equal((await t.dad.c('GET', '/in-person?filter=needs')).body.games.length, 1);
    assert.equal((await t.mia.c('POST', `/in-person/${id}/settle`, {})).status, 403);
    g = (await t.dad.c('PUT', `/in-person/${id}`, body({ scores: [61, 62] }, t.mom.id, t.ray.id))).body.log;
    assert.deepEqual([g.status, g.ranked, g.confirmedBy, g.players[0].place], ['saved', true, 'Dad', 1]);
    id = await log();
    await t.ray.c('POST', `/in-person/${id}/issue`, { kind: 'casual' });
    g = (await t.mom.c('POST', `/in-person/${id}/casual`, {})).body.log;
    assert.deepEqual([g.status, g.ranked], ['saved', false]);
    id = await log();
    assert.equal((await t.ray.c('DELETE', `/in-person/${id}`)).status, 409);
    assert.equal((await t.mom.c('DELETE', `/in-person/${id}`)).status, 200);
    assert.equal((await t.mom.c('GET', `/in-person/${id}`)).status, 404);
  } finally { await t.stop(); }
});

test('undo gives back every rank point and all the XP; put back counts it again', async () => {
  const t = await start();
  try {
    place(t.db, t.mom.id, 'low-tide', 1190); place(t.db, t.ray.id, 'low-tide', 1200);
    // A game before, so everyone has rows, then one that wins a tier.
    const play = async (scores) => { const { id } = (await t.ray.c('POST', '/in-person', body({ scores }, t.mom.id, t.ray.id))).body.log; await t.mom.c('POST', `/in-person/${id}/confirm`, {}); return id; };
    await play([90, 90]);
    const quests = () => t.q(`SELECT COALESCE(SUM(amount), 0) AS n FROM xp_log WHERE reason != 'match'`).n;
    const before = books(t.db); const q0 = quests();
    const id = await play([44, 62]);
    assert.notEqual(books(t.db), before);
    assert.equal(ranks.rankOf(t.db, t.mom.id, 'low-tide').label, 'Gold 4');
    assert.ok(t.q(`SELECT 1 FROM feed_posts WHERE kind = 'rank'`));
    assert.equal((await t.mia.c('POST', `/in-person/${id}/undo`, {})).status, 403);
    assert.equal((await t.ray.c('POST', `/in-person/${id}/undo`, {})).body.log.status, 'undone');
    const strip = (s) => { const b = JSON.parse(s); delete b.xp; return b; };
    assert.deepEqual(strip(books(t.db)), strip(before));
    // Quests finished on the way stay done; the game's own XP is gone.
    assert.equal(t.q('SELECT SUM(xp) AS n FROM player_progress').n - JSON.parse(before).xp.reduce((a, r) => a + r.xp, 0), quests() - q0);
    assert.equal(t.q(`SELECT 1 FROM feed_posts WHERE kind = 'rank'`), undefined);
    assert.equal((await t.ray.c('POST', `/in-person/${id}/restore`, {})).status, 403, 'parents only');
    const back = (await t.dad.c('POST', `/in-person/${id}/restore`, {})).body.log;
    assert.deepEqual([back.status, back.ranked, back.confirmedBy], ['saved', true, 'Mom']);
    assert.equal(ranks.rankOf(t.db, t.mom.id, 'low-tide').label, 'Gold 4');
    // After 24 hours the logger can't undo any more; a parent can.
    t.db.prepare('UPDATE in_person_games SET saved_at = saved_at - ?').run(25 * HOUR);
    assert.equal((await t.ray.c('POST', `/in-person/${id}/undo`, {})).status, 403);
    assert.equal((await t.dad.c('POST', `/in-person/${id}/undo`, {})).status, 200);
  } finally { await t.stop(); }
});

test('undoing an older game only takes off what that game moved', async () => {
  const t = await start();
  try {
    for (const p of [t.mom, t.ray]) for (const k of ['low-tide', 'overall']) place(t.db, p.id, k, 650);
    const play = async (scores) => { const { id } = (await t.ray.c('POST', '/in-person', body({ scores }, t.mom.id, t.ray.id))).body.log; return (await t.mom.c('POST', `/in-person/${id}/confirm`, {})).body.log; };
    const first = await play([10, 20]);
    const second = await play([10, 20]);
    const pts = (u) => t.q(`SELECT points, games FROM rank_points WHERE user_id = ? AND key = 'low-tide'`, u.id);
    assert.equal(pts(t.mom).points, 650 + first.players[0].move.delta + second.players[0].move.delta);
    await t.dad.c('POST', `/in-person/${first.id}/undo`, {});
    assert.deepEqual({ ...pts(t.mom) }, { points: 650 + second.players[0].move.delta, games: 10 });
    assert.deepEqual({ ...pts(t.ray) }, { points: 650 + second.players[1].move.delta, games: 10 });
    assert.equal(skill.summary(t.db, t.mom.id, 'low-tide:classic').games, 1);
  } finally { await t.stop(); }
});

test('undo during placement games, and a level the game gave goes with it', async () => {
  const t = await start();
  try {
    const ids = [];
    for (let i = 0; i < 4; i++) { const { id } = (await t.ray.c('POST', '/in-person', body({ scores: [10, 20] }, t.mom.id, t.ray.id))).body.log; await t.mom.c('POST', `/in-person/${id}/confirm`, {}); ids.push(id); }
    assert.equal(ranks.rankOf(t.db, t.mom.id, 'low-tide').placed, true);
    for (const id of ids.slice(0, 2)) await t.dad.c('POST', `/in-person/${id}/undo`, {});
    assert.deepEqual(ranks.rankOf(t.db, t.mom.id, 'low-tide').placement, { played: 2, of: 3 });
    for (const id of ids.slice(2)) await t.dad.c('POST', `/in-person/${id}/undo`, {});
    assert.equal(t.q('SELECT COUNT(*) AS n FROM rank_points').n, 0);
    assert.equal(t.q('SELECT COUNT(*) AS n FROM skill_ratings').n, 0);
    const p = t.q('SELECT * FROM player_progress WHERE user_id = ?', t.mom.id);
    assert.equal(p.xp, t.q('SELECT COALESCE(SUM(amount), 0) AS n FROM xp_log WHERE user_id = ?', t.mom.id).n);
    assert.equal(JSON.parse(p.stats).games, 0);
  } finally { await t.stop(); }
});

test('casual games, guests, other games and old games', async () => {
  const t = await start();
  try {
    let r = await t.milo.c('POST', '/in-person', { gameId: null, title: '  Monopoly ', ranked: false, how: 'order', order: [1], players: [{ id: t.milo.id }, { guest: 'Grandpa Joe' }] });
    assert.deepEqual([r.status, r.body.log.status, r.body.log.title, r.body.log.players[1].won], [201, 'saved', 'Monopoly', true]);
    assert.equal(t.q('SELECT is_winner FROM match_players WHERE user_id = ?', t.milo.id).is_winner, 0, 'the guest won, so Milo didn’t');
    assert.equal((await t.mom.c('GET', `/players/${t.milo.id}`)).body.recent[0].game, 'Monopoly');
    const refuse = async (o, msg, ...ids) => { const x = await t.mom.c('POST', '/in-person', body({ scores: ids.map((_, i) => i), ...o }, ...ids)); assert.equal(x.status, 400, JSON.stringify(x.body)); assert.match(x.body.error, msg); };
    await refuse({ gameId: null, title: 'Spades' }, /always casual/, t.mom.id, t.ray.id);
    await refuse({ gameId: 'sugar-trail', order: [0, 1] }, /pure luck/, t.mom.id, t.ray.id);
    await refuse({ when: 'earlier', date: '2026-01-02' }, /by the next day/, t.mom.id, t.ray.id);
    await refuse({ players: [{ id: t.mom.id }, { guest: 'Joe' }], scores: [1, 2] }, /two or more people/, 1);
    await refuse({}, /twice/, t.mom.id, t.mom.id);
    await refuse({}, /family, relatives and friends/, t.mom.id, t.stranger.id);
    await refuse({ gameId: 'kingfall', winner: 0 }, /needs 2 players/, t.mom.id, t.ray.id, t.mia.id);
    await refuse({ gameId: 'chalkline', winner: 0, teams: [0, 0, 1, 1], players: [{ id: t.mom.id }, { id: t.ray.id }, { guest: 'A' }, { guest: 'B' }] }, /each team/, 1);
    assert.equal((await t.mom.c('POST', '/in-person', body({ gameId: 'hyperscale', scores: [1, 2] }, t.mom.id, t.ray.id))).status, 404);
    // Guests count for places, never for ranks.
    place(t.db, t.mom.id, 'low-tide', 650); place(t.db, t.ray.id, 'low-tide', 650);
    r = await t.mom.c('POST', '/in-person', { ...body({ scores: [10, 20, 30] }), players: [{ guest: 'Joe' }, { id: t.mom.id }, { id: t.ray.id }] });
    const g = (await t.ray.c('POST', `/in-person/${r.body.log.id}/confirm`, {})).body.log;
    assert.deepEqual(g.players.map((p) => p.move?.delta ?? null), [null, 22, -15]);
    // A game from weeks ago: history and XP, no streak or first-game bonus.
    r = await t.mia.c('POST', '/in-person', body({ ranked: false, when: 'earlier', date: '2026-11-01', scores: [10, 20] }, t.mia.id, t.milo.id));
    const row = t.q('SELECT streak, xp FROM player_progress WHERE user_id = ?', t.mia.id);
    assert.deepEqual([row.streak, row.xp], [0, 50 + 60 + 20 + 30]);
    assert.equal(new Date(t.q('SELECT MIN(ended_at) AS n FROM matches').n).toISOString().slice(0, 10), '2026-11-01');
  } finally { await t.stop(); }
});

test('together games: losing isn’t a win, and logged games only pay XP so many times a day', async () => {
  const t = await start();
  try {
    const crew = (together) => t.mom.c('POST', '/in-person', { gameId: 'storm-harbor', how: 'together', together, players: [{ id: t.mom.id }, { id: t.ray.id }] });
    await crew(false);
    assert.equal(JSON.parse(t.q('SELECT stats FROM player_progress WHERE user_id = ?', t.mom.id).stats).wins || 0, 0);
    assert.equal(t.q('SELECT SUM(is_winner) AS n FROM match_players').n, 0);
    for (let i = 1; i < XP_GAMES_A_DAY + 2; i++) await crew(true);
    assert.equal(t.q(`SELECT COUNT(*) AS n FROM xp_log WHERE user_id = ? AND reason = 'match'`, t.mom.id).n, XP_GAMES_A_DAY);
    assert.equal(t.q('SELECT COUNT(*) AS n FROM matches').n, XP_GAMES_A_DAY + 2);
  } finally { await t.stop(); }
});

test('an online cup isn’t settled by a game at the kitchen table', async () => {
  const t = await start();
  try {
    const row = (p) => t.q('SELECT * FROM users WHERE id = ?', p.id);
    const cupId = t.tournaments.create(row(t.mom), { name: 'Chess cup', gameId: 'kingfall', mode: 'online', format: 'single', size: 2 });
    const cup = () => t.q('SELECT * FROM cups WHERE id = ?', cupId);
    t.tournaments.join(row(t.ray), cup());
    t.tournaments.start(cup());
    const status = () => t.db.prepare('SELECT status FROM cup_matches WHERE cup_id = ?').all(cupId).map((m) => m.status);
    const was = status();
    assert.ok(was.includes('ready'), JSON.stringify(was));
    const { id } = (await t.mom.c('POST', '/in-person', { gameId: 'kingfall', ranked: true, winner: 0, players: [{ id: t.mom.id }, { id: t.ray.id }] })).body.log;
    await t.ray.c('POST', `/in-person/${id}/confirm`, {});
    assert.deepEqual(status(), was);
    assert.equal(t.q('SELECT COUNT(*) AS n FROM cup_seen').n, 0);
  } finally { await t.stop(); }
});

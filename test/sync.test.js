'use strict';
// The sync API external games (Skyline Syndicate) use: player tokens, settings, stats, signed results.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.GAME_URL_SKYLINE_SYNDICATE = 'https://play.test.example';
process.env.GAME_RESULT_SECRET_SKYLINE_SYNDICATE = 'test-result-secret';
const { createApp } = require('../server/index');

const quiet = { warn() {}, error() {}, log() {} };
const GAME = 'skyline-syndicate';
const ORIGIN = 'https://play.test.example';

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

const bearer = (base, token) => async (method, url, body) => {
  const res = await fetch(base + '/api/v1' + url, { method, headers: { 'Content-Type': 'application/json', authorization: `Bearer ${token}`, origin: ORIGIN }, body: body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
};

function signedPost(base, path, payload, { secret = 'test-result-secret', t = Math.floor(Date.now() / 1000) } = {}) {
  const body = JSON.stringify(payload);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return fetch(base + '/api/v1' + path, {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-skyline-game': GAME, 'x-skyline-signature': `t=${t},v1=${v1}`, 'idempotency-key': payload.matchId || '' },
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

function tokenFrom(url) {
  const m = /#lt=([^&]+)/.exec(url);
  return decodeURIComponent(m[1]);
}

test('external game sync: tokens, settings, results, ratings', async (t) => {
  const srv = await start();
  t.after(() => { srv.io.close(); srv.server.close(); });

  const dad = client(srv.base);
  const { user: dadUser } = await dad('POST', '/families', { familyName: 'The Sync family', name: 'Dad', email: 'd@x.com', password: 'password123' });
  const inv = await dad('POST', '/invites', { name: 'Mom', role: 'player' });
  const mom = client(srv.base);
  const { user: momUser } = await mom('POST', '/signup', { inviteToken: inv.token, name: 'Mom', email: 'm@x.com', password: 'password123' });

  // Library lists the game as playable, and rooms refuse it (it has its own lobby).
  const { games } = await dad('GET', '/games');
  const sky = games.find((g) => g.id === GAME);
  assert.equal(sky.kind, 'external');
  assert.equal(sky.playable, true);

  // Launch: URL with the token in the fragment. Verify it against the published JWKS like the game does.
  const { url } = await dad('POST', `/games/${GAME}/launch`);
  assert.ok(url.startsWith(`${ORIGIN}/#lt=`));
  const token = tokenFrom(url);
  const [h, p, sig] = token.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(header.alg, 'ES256');
  assert.equal(claims.aud, GAME);
  assert.equal(claims.sub, String(dadUser.id));
  assert.equal(claims.name, 'Dad');
  assert.ok(claims.exp - claims.iat <= 3600);
  const jwks = await (await fetch(srv.base + '/api/v1/jwks.json')).json();
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  const pub = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));

  const dadApi = bearer(srv.base, token);
  // CORS preflight from the game origin
  const pre = await fetch(srv.base + '/api/v1/me', { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
  const other = await fetch(srv.base + '/api/v1/me', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);

  const me = await dadApi('GET', '/me');
  assert.deepEqual([me.status, me.body.id, me.body.displayName], [200, String(dadUser.id), 'Dad']);
  assert.equal(me.headers.get('access-control-allow-origin'), ORIGIN);
  assert.equal((await bearer(srv.base, 'nope')('GET', '/me')).status, 401);

  // Refresh
  const ref = await dadApi('POST', `/games/${GAME}/token`);
  assert.equal(ref.status, 200);
  assert.equal(JSON.parse(Buffer.from(ref.body.token.split('.')[1], 'base64url')).sub, String(dadUser.id));
  assert.equal((await dadApi('POST', '/games/dice-dash/token')).status, 403);

  // Settings: defaults, merge, unknown keys kept, shared settings visible to the launcher's own page.
  let s = await dadApi('GET', `/me/settings?game=${GAME}`);
  assert.deepEqual(s.body, { shared: { micVolume: 80, speakerVolume: 70, gameVolume: 80, noiseSuppression: true, echoCancellation: true, autoGainControl: true, pushToTalk: false, pttKey: 'Space', joinMuted: false, joinCamera: false, turnSounds: true, turnVolume: 70, turnPack: 'chime', turnOthers: 'off', turnNames: false, turnVibrate: true, turnBlink: true, turnNudge: 15 }, game: {} });
  s = await dadApi('PUT', `/me/settings?game=${GAME}`, { shared: { micVolume: 40 }, game: { avatar: 'tower', futureKey: [1, 2] } });
  assert.equal(s.body.shared.micVolume, 40);
  assert.equal(s.body.shared.speakerVolume, 70);
  s = await dadApi('PUT', `/me/settings?game=${GAME}`, { game: { seatColor: '#ff5a36' } });
  assert.deepEqual(s.body.game, { avatar: 'tower', futureKey: [1, 2], seatColor: '#ff5a36' });
  assert.equal((await dad('GET', '/me/settings')).shared.micVolume, 40);
  assert.equal((await dadApi('GET', '/me/settings?game=dice-dash')).status, 403);

  // The launcher's Audio & video page: new keys are checked, bad values are ignored or clamped.
  let av = await dad('PUT', '/me/settings', { shared: { pushToTalk: 1, pttKey: 'KeyV', joinMuted: true, gameVolume: 250, speakerVolume: -4, nope: 1 } });
  assert.equal(av.shared.pushToTalk, true);
  assert.equal(av.shared.pttKey, 'KeyV');
  assert.equal(av.shared.joinMuted, true);
  assert.equal(av.shared.gameVolume, 100);
  assert.equal(av.shared.speakerVolume, 0);
  assert.equal(av.shared.nope, undefined);
  av = await dad('PUT', '/me/settings', { shared: { pttKey: '<script>' } });
  assert.equal(av.shared.pttKey, 'KeyV');
  assert.equal((await dadApi('GET', `/me/settings?game=${GAME}`)).body.shared.pttKey, 'KeyV');
  // Turn alerts: only the listed choices are kept.
  av = await dad('PUT', '/me/settings', { shared: { turnPack: 'marimba', turnOthers: 'name', turnNudge: 30, turnVolume: 55, turnSounds: false } });
  assert.deepEqual([av.shared.turnPack, av.shared.turnOthers, av.shared.turnNudge, av.shared.turnVolume, av.shared.turnSounds], ['marimba', 'name', 30, 55, false]);
  av = await dad('PUT', '/me/settings', { shared: { turnPack: 'siren', turnOthers: 1, turnNudge: 7 } });
  assert.deepEqual([av.shared.turnPack, av.shared.turnOthers, av.shared.turnNudge], ['marimba', 'name', 30]);

  // Results: bad signature, then a ranked match with a bot.
  const result = {
    schema: 1, matchId: 'm-1', game: GAME, ranked: true, ladder: 'classic', tableName: 'Saturday', rules: { cash: 6000 },
    startedAt: new Date(Date.now() - 3600e3).toISOString(), endedAt: new Date().toISOString(), endReason: 'Dad called it', rounds: 19, seed: 1,
    seats: [
      { seat: 0, playerId: String(dadUser.id), displayName: 'Dad', bot: false, botLevel: null, place: 1, finalCash: 61200, timedOutTurns: 0, leftEarly: false,
        stats: { chainsFounded: 2, mergersStarted: 1, bonusesEarned: 15000, 'bad key': 5, note: 'x' } },
      { seat: 1, playerId: null, displayName: 'Teo', bot: true, botLevel: 2, place: 2, finalCash: 54800, timedOutTurns: 0, leftEarly: false },
      { seat: 2, playerId: String(momUser.id), displayName: 'Mom', bot: false, botLevel: null, place: 3, finalCash: 40100, timedOutTurns: 1, leftEarly: false },
    ],
  };
  assert.equal((await signedPost(srv.base, '/matches', result, { secret: 'wrong' })).status, 401);
  assert.equal((await signedPost(srv.base, '/matches', result, { t: Math.floor(Date.now() / 1000) - 600 })).status, 401);
  const first = await signedPost(srv.base, '/matches', result);
  assert.equal(first.status, 201);
  const dadR = first.body.ratings.find((r) => r.playerId === String(dadUser.id));
  const momR = first.body.ratings.find((r) => r.playerId === String(momUser.id));
  assert.equal(first.body.ratings.length, 2, 'bots are never rated');
  assert.equal(dadR.ladder, 'classic');
  assert.ok(dadR.after > dadR.before && momR.after < momR.before);
  assert.ok(dadR.overallAfter > dadR.overallBefore);

  // Retry with the same matchId: same reply, nothing counted twice.
  const again = await signedPost(srv.base, '/matches', result);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, first.body);

  // A casual match
  const casual = await signedPost(srv.base, '/matches', { ...result, matchId: 'm-2', ranked: false, ladder: null });
  assert.equal(casual.status, 201);
  assert.deepEqual(casual.body.ratings, []);
  assert.equal((await signedPost(srv.base, '/matches', { ...result, matchId: 'm-3', ladder: 'nope' })).status, 422);

  const st = await dadApi('GET', `/me/stats?game=${GAME}`);
  assert.equal(st.body.ladders.classic.games, 1);
  assert.equal(st.body.ladders.classic.wins, 1);
  assert.equal(st.body.ladders.classic.rating, dadR.after);
  assert.equal(st.body.overall.rating, dadR.overallAfter);
  assert.deepEqual(st.body.casual, { wins: 1, losses: 0 });
  assert.equal(st.body.recent.length, 2);
  assert.equal(st.body.recent.find((r) => r.matchId === 'm-1').delta, null, 'placement games move no points');
  assert.deepEqual([dadR.rank.after.label, dadR.rank.after.placement.played, dadR.rank.delta], ['Unranked', 1, null]);
  // Badges for the people at a table. Names the launcher doesn't know are left out, and the pictures work on a canvas.
  const seats = await dadApi('GET', `/ranks?ids=${dadUser.id},${momUser.id},99999,bot-1`);
  assert.equal(seats.body.enabled, true);
  assert.deepEqual(Object.keys(seats.body.ranks).sort(), [String(dadUser.id), String(momUser.id)].sort());
  assert.deepEqual([seats.body.ranks[dadUser.id].label, seats.body.ranks[dadUser.id].placement.played], ['Unranked', 1]);
  assert.equal((await fetch(`${srv.base}/api/v1/ranks?ids=${dadUser.id}`)).status, 401);
  const pic = await fetch(`${srv.base}/ranks/m-gold-4.webp`);
  assert.deepEqual([pic.status, pic.headers.get('access-control-allow-origin')], [200, '*']);

  const board = await dadApi('GET', `/leaderboards/${GAME}/classic`);
  assert.deepEqual(board.body.map((r) => r.displayName), ['Dad', 'Mom']);
  const overall = await dadApi('GET', '/leaderboards/all/overall');
  assert.equal(overall.body.length, 2);

  // The launcher's own pages see the match too.
  const page = await dad('GET', `/games/${GAME}`);
  assert.equal(page.leaderboard.rows[0].user.name, 'Dad');
  assert.deepEqual(page.ladders.map((l) => [l.key, l.rows.length]), [['classic', 2], ['quick', 0], ['marathon', 0]]);
  const totals = Object.fromEntries(page.familyTotals.map((t) => [t.label, t.value]));
  assert.equal(totals['Games played'], 2);
  assert.equal(totals['Hotels founded'], 4, 'two matches with chainsFounded 2 each');
  assert.equal(totals['Bonuses paid out'], 30000);
  assert.equal(totals['Richest finish'], 61200);
  const stored = JSON.parse(srv.db.prepare('SELECT stats FROM match_players LIMIT 1').get().stats);
  assert.equal(stored['bad key'], undefined);
  assert.equal(stored.note, undefined);
  const prof = await dad('GET', `/players/${dadUser.id}`);
  assert.equal(prof.overall.rating, dadR.overallAfter);

  // Reports
  const rep = await signedPost(srv.base, '/reports', { at: new Date().toISOString(), room: 'r1', matchId: 'm-1', from: String(dadUser.id), about: String(momUser.id), reason: 'test', recentChat: [] });
  assert.equal(rep.status, 202);
  assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM reports').get().n, 1);

  // Tables can mix families: Mom moves to another family and a shared ranked match still counts.
  const fam2 = srv.db.prepare(`INSERT INTO families (name, code, created_at) VALUES ('North', 'NORTH-1', 1)`).run().lastInsertRowid;
  srv.db.prepare('UPDATE users SET family_id = ? WHERE id = ?').run(fam2, momUser.id);
  const mixed = await signedPost(srv.base, '/matches', { ...result, matchId: 'm-mixed' });
  assert.equal(mixed.status, 201);
  assert.equal(mixed.body.ratings.length, 2);
  const everyone = await dadApi('GET', `/leaderboards/${GAME}/classic`);
  assert.deepEqual(everyone.body.map((r) => r.familyName).sort(), ['North', 'The Sync family']);
  assert.equal((await dadApi('GET', `/leaderboards/${GAME}/classic?scope=family`)).body.length, 1);

  // A new tier pays its frame and Moon Points once, and goes in the family feed.
  const put = (points) => srv.db.prepare('UPDATE rank_points SET points = ?, peak = ? WHERE user_id = ? AND key = ?').run(points, points, dadUser.id, GAME);
  const ranked = async (matchId) => (await signedPost(srv.base, '/matches', { ...result, matchId })).body.ratings.find((r) => r.playerId === String(dadUser.id)).rank.change;
  const rankPay = () => srv.db.prepare(`SELECT COALESCE(SUM(delta), 0) AS n FROM points_log WHERE user_id = ? AND reason = 'rank'`).get(dadUser.id).n;
  srv.db.prepare('DELETE FROM rank_points WHERE key = ?').run('overall');
  put(799);
  assert.equal(await ranked('m-tier'), 'tier-up');
  assert.equal(rankPay(), 100 + 250 + 500, 'Iron and Bronze are paid along with Silver');
  put(799);
  assert.equal(await ranked('m-tier-2'), 'tier-up');
  assert.equal(rankPay(), 850, 'never twice');
  const owned = (await dad('GET', '/progress/me')).owned;
  assert.ok(owned.includes('frame:rank-silver') && !owned.includes('frame:rank-gold'));
  assert.deepEqual((await dad('POST', '/progress/equip', { item: 'frame:rank-silver' })).look.frame, 'rank');
  const { posts } = await dad('GET', '/feed?kind=ranks');
  assert.deepEqual(posts.map((p) => [p.user.name, p.data.tier, p.data.game]), [['Dad', 'Silver', 'Skyline Syndicate']]);
  assert.deepEqual(await dad('GET', '/ranks/season').then((x) => [typeof x.number, x.last]), ['number', null]);
});

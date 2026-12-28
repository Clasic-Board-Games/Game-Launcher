'use strict';
const express = require('express');
const auth = require('./auth');
const stats = require('./stats');
const { publicManifest, showcaseEntry } = require('./games');
const { tx, ensureAdmin } = require('./db');
const skill = require('./skill');
const ranks = require('./ranks');
const library = require('./library');
const { SHARED_DEFAULTS } = require('./sync');
const { createCasino, casinoAllowed, isCasinoGame } = require('./casino');

const COLORS = ['#1D4ED8', '#B4235A', '#0F766E', '#7C3AED', '#B45309', '#334155', '#BE123C', '#15803D'];
const INVITE_DAYS = 7;

function createApi({ db, games, tokens, casino = createCasino({ db }), secureCookies = false, live = {}, updates = null }) {
  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));

  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

  // Slow down guessing: 5 wrong passwords or PINs per account per 10 minutes.
  const failures = new Map();
  const LOCK_MS = 10 * 60 * 1000;
  const locked = (key) => {
    const f = failures.get(key);
    if (!f || Date.now() - f.first > LOCK_MS) { failures.delete(key); return false; }
    return f.count >= 5;
  };
  const failed = (key) => {
    const f = failures.get(key);
    if (!f || Date.now() - f.first > LOCK_MS) failures.set(key, { first: Date.now(), count: 1 });
    else f.count += 1;
  };
  const clean = (s, max = 60) => String(s ?? '').trim().slice(0, max);
  const validColor = (c) => (COLORS.includes(c) ? c : COLORS[0]);
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const validPin = (p) => /^\d{4}$/.test(String(p ?? ''));

  const family = (id) => db.prepare('SELECT * FROM families WHERE id = ?').get(id);
  const familyByCode = (code) => db.prepare('SELECT * FROM families WHERE code = ?').get(clean(code, 20).toUpperCase());
  const emailTaken = (email) => !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);

  function makeFamilyCode(name) {
    const word = (name.replace(/^the\s+/i, '').split(/\s+/)[0] || 'FAMILY').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8) || 'FAMILY';
    let code;
    do code = `${word}-${auth.randomCode(4)}`; while (familyByCode(code));
    return code;
  }

  function signIn(res, user) {
    auth.setSessionCookie(res, auth.createSession(db, user.id), secureCookies);
  }

  function mePayload(user) {
    const f = family(user.family_id);
    return { user: { ...auth.publicUser(user), admin: !!user.site_admin }, family: { id: f.id, name: f.name, code: user.role === 'guest' ? null : f.code } };
  }

  // ---- Session ---------------------------------------------------------
  api.get('/me', (req, res) => {
    const hasFamilies = !!db.prepare('SELECT 1 FROM families LIMIT 1').get();
    res.json({ ...(req.user ? mePayload(req.user) : { user: null }), hasFamilies, colors: COLORS });
  });

  // Every game in the room, for the sign-in page. Open to visitors who aren't
  // signed in; built from the loaded manifests, so a new game shows up on its own.
  api.get('/showcase', (_req, res) => {
    const order = { live: 0, beta: 1, 'coming-soon': 2 };
    const list = [...games.values()].filter((g) => g.manifest.showcase !== false).map((g) => showcaseEntry(g.manifest))
      .sort((a, b) => (order[a.status] - order[b.status]) || a.name.localeCompare(b.name));
    res.set('Cache-Control', 'no-cache');
    res.json({ games: list });
  });

  // Only the first family can be made here (first-run setup). After that,
  // people join through an invite link or the family code.
  api.post('/families', (req, res) => {
    if (db.prepare('SELECT 1 FROM families LIMIT 1').get()) return bad(res, 'This game room already has a family. Ask a parent for an invite link or the family code.', 403);
    const familyName = clean(req.body.familyName);
    const name = clean(req.body.name, 30);
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    if (!familyName || !name) return bad(res, 'Family name and your name are required.');
    if (!validEmail(email)) return bad(res, 'Enter a valid email.');
    if (password.length < 8) return bad(res, 'Password must be at least 8 characters.');
    if (emailTaken(email)) return bad(res, 'That email already has an account. Sign in instead.');
    const user = tx(db, () => {
      const f = db.prepare('INSERT INTO families (name, code, created_at) VALUES (?, ?, ?)').run(familyName, makeFamilyCode(familyName), Date.now());
      const u = db.prepare(`INSERT INTO users (family_id, name, color, role, email, password_hash, created_at)
        VALUES (?, ?, ?, 'parent', ?, ?, ?)`).run(Number(f.lastInsertRowid), name, validColor(req.body.color), email, auth.hashSecret(password), Date.now());
      ensureAdmin(db); // whoever sets the site up runs it
      return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(u.lastInsertRowid));
    });
    signIn(res, user);
    res.json(mePayload(user));
  });

  api.post('/login', (req, res) => {
    const email = clean(req.body.email, 120).toLowerCase();
    const key = `email:${email}`;
    if (locked(key)) return bad(res, 'Too many tries. Wait 10 minutes and try again.', 429);
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !auth.checkSecret(String(req.body.password || ''), user.password_hash)) { failed(key); return bad(res, 'Email or password is wrong.', 401); }
    failures.delete(key);
    if (user.disabled) return bad(res, 'This account is switched off. Ask whoever runs the site.', 403);
    if (user.status !== 'active') return bad(res, 'A parent still needs to approve your account.', 403);
    signIn(res, user);
    res.json(mePayload(user));
  });

  // Kid sign-in: family code, pick your face, type your PIN.
  api.get('/families/:code/profiles', (req, res) => {
    const f = familyByCode(req.params.code);
    if (!f) return bad(res, 'No family with that code.', 404);
    const kids = db.prepare(`SELECT id, name, color FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0 AND pin_hash IS NOT NULL ORDER BY name`).all(f.id);
    res.json({ family: { name: f.name }, profiles: kids });
  });

  api.post('/login/pin', (req, res) => {
    const f = familyByCode(req.body.familyCode);
    const key = `pin:${Number(req.body.userId)}`;
    if (locked(key)) return bad(res, 'Too many tries. Ask a parent, or wait 10 minutes.', 429);
    const user = f && db.prepare('SELECT * FROM users WHERE id = ? AND family_id = ?').get(Number(req.body.userId), f.id);
    if (!user || !auth.checkSecret(String(req.body.pin || ''), user.pin_hash)) { failed(key); return bad(res, 'That PIN is not right.', 401); }
    failures.delete(key);
    if (user.disabled) return bad(res, 'This account is switched off. Ask a parent.', 403);
    if (user.status !== 'active') return bad(res, 'A parent still needs to approve your account.', 403);
    signIn(res, user);
    res.json(mePayload(user));
  });

  api.post('/logout', (req, res) => {
    const token = auth.parseCookies(req.headers.cookie)[auth.COOKIE];
    if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    auth.clearSessionCookie(res);
    res.json({ ok: true });
  });

  // ---- Invites and sign-up --------------------------------------------
  api.get('/invites/:token', (req, res) => {
    const inv = db.prepare(`SELECT i.*, f.name AS family_name, u.name AS inviter FROM invites i
      JOIN families f ON f.id = i.family_id LEFT JOIN users u ON u.id = i.invited_by WHERE i.token = ?`).get(req.params.token);
    if (!inv || inv.used_by || inv.expires_at < Date.now()) return bad(res, 'This invite has expired or was already used. Ask for a new one.', 404);
    res.json({ name: inv.name, role: inv.role, familyName: inv.family_name, invitedBy: inv.inviter });
  });

  api.post('/signup', (req, res) => {
    const name = clean(req.body.name, 30);
    if (!name) return bad(res, 'Pick a display name.');
    let familyId; let role; let status; let invite = null;
    if (req.body.inviteToken) {
      invite = db.prepare('SELECT * FROM invites WHERE token = ?').get(String(req.body.inviteToken));
      if (!invite || invite.used_by || invite.expires_at < Date.now()) return bad(res, 'This invite has expired or was already used.');
      familyId = invite.family_id; role = invite.role;
      status = role === 'kid' ? 'pending' : 'active'; // kids wait for a parent
    } else if (req.body.familyCode) {
      const f = familyByCode(req.body.familyCode);
      if (!f) return bad(res, 'No family with that code.');
      familyId = f.id; role = req.body.asKid ? 'kid' : 'player'; status = 'pending'; // any family-code sign-up waits for a parent
    } else {
      return bad(res, 'You need an invite link or a family code to join.');
    }
    let email = null; let passwordHash = null; let pinHash = null;
    if (role === 'kid') {
      if (!validPin(req.body.pin)) return bad(res, 'Pick a 4-digit PIN.');
      pinHash = auth.hashSecret(req.body.pin);
    } else {
      email = clean(req.body.email, 120).toLowerCase();
      if (!validEmail(email)) return bad(res, 'Enter a valid email.');
      if (String(req.body.password || '').length < 8) return bad(res, 'Password must be at least 8 characters.');
      if (emailTaken(email)) return bad(res, 'That email already has an account. Sign in instead.');
      passwordHash = auth.hashSecret(req.body.password);
    }
    const user = tx(db, () => {
      const r = db.prepare(`INSERT INTO users (family_id, name, color, role, email, password_hash, pin_hash, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(familyId, name, validColor(req.body.color), role, email, passwordHash, pinHash, status, Date.now());
      const id = Number(r.lastInsertRowid);
      if (invite) db.prepare('UPDATE invites SET used_by = ? WHERE token = ?').run(id, invite.token);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    });
    if (status === 'active') {
      signIn(res, user);
      return res.json({ ...mePayload(user), pending: false });
    }
    res.json({ pending: true, message: 'Your profile is made. A parent needs to approve it before you can play.' });
  });

  // ---- Family management ------------------------------------------------
  api.get('/family', auth.requireUser, (req, res) => {
    const f = family(req.user.family_id);
    const members = db.prepare(`SELECT * FROM users WHERE family_id = ? ORDER BY CASE role WHEN 'parent' THEN 0 WHEN 'player' THEN 1 WHEN 'kid' THEN 2 ELSE 3 END, created_at`)
      .all(f.id).map((u) => ({ ...auth.publicUser(u), hasPin: !!u.pin_hash, hasEmail: !!u.email }));
    const isParent = req.user.role === 'parent';
    const invites = isParent ? db.prepare(`SELECT i.token, i.name, i.contact, i.role, i.created_at, i.expires_at, u.name AS inviter
      FROM invites i LEFT JOIN users u ON u.id = i.invited_by WHERE i.family_id = ? AND i.used_by IS NULL AND i.expires_at > ? ORDER BY i.created_at DESC`).all(f.id, Date.now()) : [];
    res.json({
      family: { id: f.id, name: f.name, code: req.user.role === 'guest' ? null : f.code },
      members: members.filter((m) => m.status === 'active'),
      pending: isParent ? members.filter((m) => m.status === 'pending') : [],
      invites: invites.map((i) => ({ token: i.token, name: i.name, contact: i.contact, role: i.role, createdAt: i.created_at, expiresAt: i.expires_at, inviter: i.inviter })),
    });
  });

  api.post('/invites', auth.requireParent, (req, res) => {
    const name = clean(req.body.name, 30);
    const role = ['parent', 'player', 'kid', 'guest'].includes(req.body.role) ? req.body.role : 'player';
    if (!name) return bad(res, 'Who are you inviting?');
    const token = auth.randomToken(18);
    const now = Date.now();
    db.prepare(`INSERT INTO invites (token, family_id, name, contact, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(token, req.user.family_id, name, clean(req.body.contact, 120) || null, role, req.user.id, now, now + INVITE_DAYS * 864e5);
    res.json({ token, path: `/join/${token}` });
  });

  api.delete('/invites/:token', auth.requireParent, (req, res) => {
    db.prepare('DELETE FROM invites WHERE token = ? AND family_id = ?').run(req.params.token, req.user.family_id);
    res.json({ ok: true });
  });

  // A parent adds a kid profile directly, with a PIN.
  api.post('/members', auth.requireParent, (req, res) => {
    const name = clean(req.body.name, 30);
    if (!name) return bad(res, 'Pick a name.');
    if (!validPin(req.body.pin)) return bad(res, 'Pick a 4-digit PIN.');
    const r = db.prepare(`INSERT INTO users (family_id, name, color, role, pin_hash, created_at) VALUES (?, ?, ?, 'kid', ?, ?)`)
      .run(req.user.family_id, name, validColor(req.body.color), auth.hashSecret(req.body.pin), Date.now());
    res.json({ member: auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid))) });
  });

  const familyMember = (req, id) => db.prepare('SELECT * FROM users WHERE id = ? AND family_id = ?').get(Number(id), req.user.family_id);

  api.post('/members/:id/approve', auth.requireParent, (req, res) => {
    const m = familyMember(req, req.params.id);
    if (!m) return bad(res, 'Not found.', 404);
    db.prepare(`UPDATE users SET status = 'active' WHERE id = ?`).run(m.id);
    res.json({ ok: true });
  });

  api.delete('/members/:id', auth.requireParent, (req, res) => {
    const m = familyMember(req, req.params.id);
    if (!m) return bad(res, 'Not found.', 404);
    if (m.status !== 'pending') return bad(res, 'Only sign-ups waiting for approval can be removed here.');
    db.prepare('DELETE FROM users WHERE id = ?').run(m.id);
    res.json({ ok: true });
  });

  api.patch('/members/:id', auth.requireUser, (req, res) => {
    const m = familyMember(req, req.params.id);
    if (!m) return bad(res, 'Not found.', 404);
    const self = m.id === req.user.id;
    const parent = req.user.role === 'parent';
    if (!self && !parent) return bad(res, 'You can only change your own profile.', 403);
    const b = req.body;
    if (b.name !== undefined) {
      const name = clean(b.name, 30);
      if (!name) return bad(res, 'Name cannot be empty.');
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, m.id);
    }
    if (b.color !== undefined) db.prepare('UPDATE users SET color = ? WHERE id = ?').run(validColor(b.color), m.id);
    if (b.pin !== undefined) {
      if (!parent) return bad(res, 'Ask a parent to change a PIN.', 403);
      if (!validPin(b.pin)) return bad(res, 'Pick a 4-digit PIN.');
      db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(auth.hashSecret(b.pin), m.id);
    }
    if (b.role !== undefined) {
      if (!parent || self) return bad(res, 'A parent can change other people’s account type.', 403);
      if (!['parent', 'player', 'kid', 'guest'].includes(b.role)) return bad(res, 'Unknown account type.');
      if (b.role !== 'kid' && !m.email) return bad(res, 'This profile has no email, so it can only be a kid account.');
      if (b.role === 'kid' && !m.pin_hash) return bad(res, 'Set a PIN first.');
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role, m.id);
    }
    // The parent switch that lets a kid account into Paper Moon Casino (play chips only).
    if (b.casinoEnabled !== undefined) {
      if (!parent) return bad(res, 'Ask a parent to switch the casino on or off.', 403);
      db.prepare('UPDATE users SET casino_enabled = ? WHERE id = ?').run(b.casinoEnabled ? 1 : 0, m.id);
    }
    if (b.password !== undefined) {
      if (!self) return bad(res, 'You can only change your own password.', 403);
      if (String(b.password).length < 8) return bad(res, 'Password must be at least 8 characters.');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashSecret(b.password), m.id);
    }
    res.json({ member: auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(m.id)) });
  });

  // ---- Games, stats, leaderboards ------------------------------------------
  // Kid accounts without the parent switch don't see the casino at all.
  const visible = (user, g) => !isCasinoGame(g.manifest) || casinoAllowed(user);
  const gameList = (user) => {
    const list = [...games.values()].filter((g) => visible(user, g)).map((g) => ({ ...publicManifest(g.manifest), recentUpdate: updates?.recentFor(g.manifest.id) || null }));
    const order = { live: 0, beta: 1, 'coming-soon': 2 };
    return list.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));
  };
  api.get('/games', auth.requireUser, (req, res) => {
    res.json({ games: gameList(req.user) });
  });

  // ---- Library: favorites, recently played, family plays and the family pick (server/library.js)
  api.get('/library', auth.requireUser, (req, res) => {
    const list = gameList(req.user);
    const seen = new Set(list.map((g) => g.id));
    const plays = library.familyPlays(db, req.user.family_id);
    res.json({
      favorites: library.favorites(db, req.user.id).filter((id) => seen.has(id)),
      recent: library.recent(db, req.user.id).filter((r) => seen.has(r.gameId)),
      plays: Object.fromEntries(Object.entries(plays).filter(([id]) => seen.has(id))),
      pick: library.familyPick(db, req.user.family_id, list, plays),
      canPick: req.user.role === 'parent',
    });
  });

  api.put('/library/favorites/:id', auth.requireUser, (req, res) => {
    const g = games.get(req.params.id);
    if (!g || !visible(req.user, g)) return bad(res, 'No such game.', 404);
    library.setFavorite(db, req.user.id, g.manifest.id, req.body?.on !== false);
    res.json({ favorites: library.favorites(db, req.user.id) });
  });

  // Parents pin the family pick of the week; gameId null goes back to the automatic pick.
  api.put('/library/pick', auth.requireUser, (req, res) => {
    if (req.user.role !== 'parent') return bad(res, 'Only a parent can pick the family game of the week.', 403);
    const id = req.body?.gameId ?? null;
    if (id !== null) {
      const g = games.get(String(id));
      if (!g || !g.manifest.playable || !visible(req.user, g)) return bad(res, 'Pick a game the family can play.', 400);
    }
    library.setFamilyPick(db, req.user.family_id, req.user.id, id === null ? null : String(id));
    res.json({ pick: library.familyPick(db, req.user.family_id, gameList(req.user)) });
  });

  api.get('/games/:id', auth.requireUser, (req, res) => {
    const g = games.get(req.params.id);
    if (!g || !visible(req.user, g)) return bad(res, 'No such game.', 404);
    const mine = stats.playerSummaries(db, g.manifest, null, { userId: req.user.id })[0];
    const fam = family(req.user.family_id);
    res.json({
      game: { ...publicManifest(g.manifest), recentUpdate: updates?.recentFor(g.manifest.id) || null },
      // Every player on the site, and the same board for just your family.
      leaderboard: stats.leaderboard(db, g.manifest, null),
      familyLeaderboard: stats.leaderboard(db, g.manifest, req.user.family_id),
      // Extra boards the manifest asks for (leaderboard.boards), each sorted its own way, everyone on the site.
      boards: (g.manifest.leaderboard.boards || []).map((b) => ({ key: b.key, label: b.label,
        board: stats.leaderboard(db, { ...g.manifest, leaderboard: { ...g.manifest.leaderboard, sortBy: b.sortBy || g.manifest.leaderboard.sortBy, columns: b.columns || g.manifest.leaderboard.columns } }, null) })),
      // Families ranked by the average of their best players (stats.familyBoard).
      families: stats.familyBoard(db, g.manifest),
      myFamily: { id: fam.id, name: fam.name },
      // OpenSkill games: one leaderboard per ladder (Classic, Quick, Marathon...), everyone on the site.
      ladders: g.manifest.ranking.type === 'openskill'
        ? g.manifest.ranking.ladders.map((l) => ({ key: l.key, label: l.label, rows: skill.board(db, `${g.manifest.id}:${l.key}`, null, 20) }))
        : null,
      familyTotals: stats.familyTotals(db, g.manifest, req.user.family_id),
      me: mine ? stats.profileCard(g.manifest, mine) : null,
      recent: stats.recentMatches(db, null, games, 8, { gameId: g.manifest.id }),
      // The Online and In person filters on Recent games, and how many of each you have played.
      recentOnline: stats.recentMatches(db, null, games, 8, { gameId: g.manifest.id, inPerson: false }),
      recentInPerson: stats.recentMatches(db, null, games, 8, { gameId: g.manifest.id, inPerson: true }),
      myCounts: stats.whereCounts(db, g.manifest.id, req.user.id),
    });
  });

  // Everyone on the site, from every family: the Players page lists them and links to profiles.
  const overallOf = (userId) => { const s = skill.summary(db, userId, skill.OVERALL); return s && { ...s, rank: ranks.rankOf(db, userId, skill.OVERALL) }; };
  api.get('/players', auth.requireUser, (req, res) => {
    const rows = db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
      WHERE u.status = 'active' AND u.disabled = 0 ORDER BY f.name COLLATE NOCASE, u.name COLLATE NOCASE`).all();
    const played = new Map(db.prepare(`SELECT user_id, COUNT(*) AS n, SUM(is_winner) AS w FROM match_players GROUP BY user_id`).all()
      .map((r) => [r.user_id, r]));
    // Who I shared a finished game with in the last 30 days (any family), for the "Played with" tab.
    const recent = new Map(db.prepare(`SELECT mp2.user_id AS id, MAX(m.ended_at) AS at, m.game_id AS game_id FROM match_players mp1
      JOIN matches m ON m.id = mp1.match_id JOIN match_players mp2 ON mp2.match_id = m.id AND mp2.user_id != mp1.user_id
      WHERE mp1.user_id = ? AND m.ended_at > ? GROUP BY mp2.user_id`).all(req.user.id, Date.now() - 30 * 864e5).map((r) => [r.id, r]));
    const f = live.friends;
    res.json({
      players: rows.map((u) => {
        const r = recent.get(u.id);
        return {
          ...auth.publicUser(u), familyName: u.family_name,
          played: played.get(u.id)?.n || 0, wins: played.get(u.id)?.w || 0,
          overall: overallOf(u.id),
          // How they relate to me (family / relative with its tag / friend / none + request state),
          // and where they are now (their own privacy settings apply).
          ...(f ? f.relationOf(req.user, u) : {}),
          presence: f ? f.publicPresence(u.id) : null,
          playedWith: r ? { at: r.at, gameId: r.game_id, game: games.get(r.game_id)?.manifest.name || r.game_id } : null,
        };
      }),
    });
  });

  // Every table people sit at right now (?game=<id> for one game): the library's "Tables open now",
  // each game card's lobby row and the game page's Lobby panel.
  api.get('/lobbies', auth.requireUser, (req, res) => {
    const gameId = req.query.game ? String(req.query.game) : null;
    const list = live.friends ? live.friends.lobbies(req.user, gameId) : [];
    // Each seat carries that player's badge in the game (null when it has no ladder).
    const badges = new Map();
    const badge = (g, id) => {
      if (!ranks.usesRanks(g.manifest)) return null;
      if (!badges.has(g)) badges.set(g, ranks.ranksOn(db, g.manifest.id));
      return badges.get(g).get(id) || ranks.unranked();
    };
    res.json({ tables: list.filter((t) => { const g = games.get(t.gameId); return g && visible(req.user, g); })
      .map((t) => ({ ...t, seats: t.seats.map((s) => ({ ...s, rank: badge(games.get(t.gameId), s.id) })) })) });
  });

  // Rank seasons (docs/RANKS.md): the one running now, and a player's best badges from the ones that ended.
  const seasonInfo = () => { const n = ranks.currentSeason(db) ?? ranks.seasonAt(); return { number: n, endsOn: ranks.seasonEnds(n) }; };
  const pastSeasons = (userId) => ranks.pastSeasons(db, userId)
    .map((s) => ({ ...s, games: s.games.map((x) => ({ ...x, game: games.get(x.gameId)?.manifest.name || x.gameId })) }));
  api.get('/ranks/season', auth.requireUser, (req, res) => {
    const season = seasonInfo();
    res.json({ ...season, last: pastSeasons(req.user.id).find((s) => s.season === season.number - 1) || null });
  });

  api.get('/players/:id', auth.requireUser, (req, res) => {
    const u = db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id WHERE u.id = ?`).get(Number(req.params.id));
    if (!u || u.status !== 'active') return bad(res, 'No such player.', 404);
    const cards = [];
    let played = 0; let wins = 0;
    for (const g of games.values()) {
      if (isCasinoGame(g.manifest)) continue; // the casino has chips, not ranks (casino card below)
      const s = stats.playerSummaries(db, g.manifest, null, { userId: u.id })[0];
      if (!s) continue;
      played += s.played; wins += s.wins;
      if (g.manifest.playable || s.played) cards.push(stats.profileCard(g.manifest, s));
    }
    cards.sort((a, b) => b.played - a.played || a.game.localeCompare(b.game));
    // Where this player stands among everyone on the site in the overall rank.
    const overall = overallOf(u.id);
    const everyone = overall ? ranks.overallBoard(db, null, 100000) : [];
    const position = overall ? everyone.findIndex((r) => r.playerId === String(u.id)) + 1 : null;
    res.json({ player: { ...auth.publicUser(u), familyName: u.family_name }, played, wins, winRate: played ? Math.round((wins / played) * 100) : null,
      overall, overallPosition: position || null, overallOf: everyone.length || null,
      sameFamily: u.family_id === req.user.family_id, games: cards,
      season: seasonInfo(), pastSeasons: pastSeasons(u.id),
      // Paper Moon Casino bank, when both of you can see the casino and they have played.
      casino: casinoAllowed(req.user) && casinoAllowed(u) ? (db.prepare('SELECT chips, streak FROM casino_wallets WHERE user_id = ?').get(u.id) || null) : null,
      recent: stats.recentMatches(db, null, games, 8, { userId: u.id }) });
  });

  // Families on the overall ladder: the average of their best players who have a rank.
  function overallFamilies() {
    const byFamily = new Map();
    for (const r of ranks.overallBoard(db, null, Infinity)) {
      if (!byFamily.has(r.familyId)) byFamily.set(r.familyId, { family: { id: r.familyId, name: r.familyName }, players: [] });
      byFamily.get(r.familyId).players.push(r);
    }
    return [...byFamily.values()].map((f) => {
      const placed = f.players.filter((p) => p.rank.placed);
      const top = (placed.length ? placed : f.players).slice(0, skill.TOP_N);
      const score = placed.length ? Math.round(top.reduce((a, p) => a + p.rank.total, 0) / top.length) : null;
      return { family: f.family, score, rank: score == null ? ranks.unranked() : ranks.badgeFor(score),
        top: top.map((p) => ({ id: Number(p.playerId), name: p.displayName, color: p.color, score: p.rank.total, rank: p.rank })),
        players: f.players.length, wins: f.players.reduce((a, p) => a + p.wins, 0) };
    }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.wins - a.wins).map((r, i) => ({ position: i + 1, ...r }));
  }

  // How every family ranks: overall (OpenSkill across all games) and in each game.
  api.get('/rankings/families', auth.requireUser, (req, res) => {
    const perGame = [];
    for (const g of games.values()) {
      if (isCasinoGame(g.manifest)) continue;
      const rows = stats.familyBoard(db, g.manifest);
      if (rows.length) perGame.push({ gameId: g.manifest.id, game: g.manifest.name, scoreLabel: g.manifest.ranking.label, rows });
    }
    perGame.sort((a, b) => a.game.localeCompare(b.game));
    const families = db.prepare(`SELECT f.id, f.name, COUNT(u.id) AS members FROM families f
      LEFT JOIN users u ON u.family_id = f.id AND u.status = 'active' AND u.disabled = 0 GROUP BY f.id ORDER BY f.name COLLATE NOCASE`).all();
    res.json({ myFamilyId: req.user.family_id, topN: skill.TOP_N, overall: overallFamilies(), games: perGame, families });
  });

  // Open an external game (its own server and site) as the signed-in player. The token goes in the
  // URL fragment, which browsers never send to servers or put in logs. See docs/LAUNCHER_SYNC.md.
  api.post('/games/:id/launch', auth.requireUser, (req, res) => {
    const g = games.get(req.params.id);
    if (!g || g.manifest.kind !== 'external' || !visible(req.user, g)) return bad(res, 'No such game.', 404);
    if (!g.manifest.playable) return bad(res, 'That game is not set up yet.', 409);
    // ?watch: open a friend's table from a spectator seat (Watch button, docs/COUCH.md). Everyone at
    // the table must allow it (their watch setting); the game then joins as a spectator.
    const watch = typeof req.body?.watch === 'string' ? req.body.watch.slice(0, 80) : '';
    if (watch && !(g.manifest.watch && live.friends?.canWatchTable(req.user, g.manifest.id, watch))) {
      return bad(res, "You can't watch that table. It may have ended, or the players only let family watch.", 403);
    }
    const token = tokens.issue(req.user, g.manifest.id);
    db.prepare('INSERT INTO game_launches (user_id, game_id, at) VALUES (?, ?, ?)').run(req.user.id, g.manifest.id, Date.now());
    res.json({ url: `${g.manifest.external.url}/#lt=${encodeURIComponent(token)}${watch ? `&watch=${encodeURIComponent(watch)}` : ''}`, expiresIn: tokens.ttlSeconds });
  });

  // Audio & video settings shared by every game (public/av.js; games read them through the sync API
  // and from the launcher, see docs/LAUNCHER_SYNC.md "Audio & video"). Which mic, speakers and camera
  // to use is NOT here: device ids differ per computer, so the browser keeps those.
  const SHARED_KEYS = {
    micVolume: 'volume', speakerVolume: 'volume', gameVolume: 'volume',
    noiseSuppression: 'boolean', echoCancellation: 'boolean', autoGainControl: 'boolean',
    pushToTalk: 'boolean', joinMuted: 'boolean', joinCamera: 'boolean', pttKey: 'key',
    turnSounds: 'boolean', turnVolume: 'volume', turnNames: 'boolean', turnVibrate: 'boolean', turnBlink: 'boolean',
    turnPack: ['chime', 'marimba', 'arcade', 'knock'], turnOthers: ['off', 'tick', 'name'], turnNudge: [0, 15, 30, 60],
  };
  const sharedSettings = (userId) => {
    const row = db.prepare(`SELECT data FROM user_settings WHERE user_id = ? AND scope = 'shared'`).get(userId);
    return { ...SHARED_DEFAULTS, ...(row ? JSON.parse(row.data) : {}) };
  };
  api.get('/me/settings', auth.requireUser, (req, res) => res.json({ shared: sharedSettings(req.user.id) }));
  api.put('/me/settings', auth.requireUser, (req, res) => {
    const next = sharedSettings(req.user.id);
    for (const [k, kind] of Object.entries(SHARED_KEYS)) {
      const v = req.body?.shared?.[k];
      if (v === undefined) continue;
      if (kind === 'volume') next[k] = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
      else if (Array.isArray(kind)) { if (kind.includes(v)) next[k] = v; }
      else if (kind === 'key') { if (typeof v === 'string' && /^[A-Za-z0-9]{1,24}$/.test(v)) next[k] = v; }
      else next[k] = !!v;
    }
    db.prepare(`INSERT INTO user_settings (user_id, scope, data, updated_at) VALUES (?, 'shared', ?, ?)
      ON CONFLICT (user_id, scope) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(req.user.id, JSON.stringify(next), Date.now());
    res.json({ shared: next });
  });

  // Paper Moon Casino chip bank, for the casino's page in the launcher: your bank and the chip boards.
  api.get('/casino', auth.requireUser, (req, res) => {
    if (!casinoAllowed(req.user)) return bad(res, 'A parent needs to switch the casino on for you.', 403);
    const fam = family(req.user.family_id);
    res.json({
      me: casino.summary(req.user.id),
      history: casino.history(req.user.id, 10),
      family: { name: fam.name, chips: casino.leaderboard({ board: 'chips', familyId: fam.id, limit: 20 }), win: casino.leaderboard({ board: 'win', familyId: fam.id, limit: 20 }) },
      site: { chips: casino.leaderboard({ board: 'chips', limit: 20 }), win: casino.leaderboard({ board: 'win', limit: 20 }) },
      loans: casino.loanBoard(50),
    });
  });

  api.get('/recent', auth.requireUser, (req, res) => {
    res.json({ matches: stats.recentMatches(db, req.user.family_id, games, 10) });
  });

  api.use((req, res) => bad(res, 'Not found.', 404));
  return api;
}

module.exports = { createApi, COLORS };

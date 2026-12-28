'use strict';
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { Server } = require('socket.io');
const { openDb } = require('./db');
const { loadGames } = require('./games');
const { createApi } = require('./api');
const { createRoomManager } = require('./rooms');
const auth = require('./auth');
const { createTokens } = require('./tokens');
const { createSyncApi } = require('./sync');
const { createFriends } = require('./friends');
const { createAdmin } = require('./admin');
const { createLoadMonitor, defaultDataDir } = require('./load');
const { createHub } = require('./hub');
const { createCasino } = require('./casino');
const { createUpdates } = require('./updates');
const { createRelatives } = require('./relatives');
const { createParty } = require('./party');
const { createProgress } = require('./progress');
const { createCouch } = require('./couch');
const { createFeed } = require('./feed');
const { createTournaments } = require('./tournaments');
const { createCars } = require('./cars');
const { createInPerson } = require('./in-person');
const ranks = require('./ranks');
const { setLookSource } = require('./avatar');
const { COLORS } = require('./api');

const ROOT = path.join(__dirname, '..');

function createApp({
  dbFile = process.env.DATABASE_FILE || path.join(ROOT, 'data', 'launcher.db'),
  // Bundled plug-ins, then games synced from their own repos (npm run games:sync).
  gamesDir = process.env.GAMES_DIR ? process.env.GAMES_DIR.split(path.delimiter) : [path.join(ROOT, 'games'), path.join(ROOT, '.games')],
  secureCookies = process.env.SECURE_COOKIES === '1',
  // Unlocks the admin panel. Unset: each admin unlocks it with their own password.
  adminPassword = process.env.ADMIN_PASSWORD || '',
  // Shared with the updater container (docs/AUTO_UPDATE.md). Empty: auto-update is off.
  updaterSecret = process.env.UPDATER_SECRET || '',
  // Party voice uses the games' LiveKit server: LIVEKIT_API_KEY / LIVEKIT_API_SECRET, VOICE_ADDRESS or LIVEKIT_URL.
  partyVoice = undefined,
  // Car screens (docs/CAR_GAMES.md): folders of car builds to serve as well as the ones fetched from car-games.json,
  // and whether to fetch them (off for in-memory test databases).
  carBuildDirs = null,
  carRefresh = undefined,
  log = console,
} = {}) {
  const db = openDb(dbFile);
  const games = loadGames(gamesDir, { log });
  ranks.seed(db, games);
  ranks.rollSeason(db);
  const seasonTimer = setInterval(() => {
    try { if (ranks.rollSeason(db)) log.log?.('[ranks] a new season started'); } catch (e) { log.error('[ranks] could not start the season', e); }
  }, 60e3);
  seasonTimer.unref();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(auth.middleware(db));

  app.get('/healthz', (_req, res) => res.json({ ok: true, games: games.size }));
  const tokens = createTokens(db);
  const casino = createCasino({ db });
  // Player levels and rewards: XP from every finished game, Moon Points, Prize Counter (docs/PROGRESS.md).
  const progress = createProgress({ db, games, casino, log });
  setLookSource(progress.lookFor);
  // Family feed and tournaments (docs/TOURNAMENTS.md). Both hear about every finished game through progress.
  let friendsRef = null;
  const feed = createFeed({ db, games, log });
  const tournaments = createTournaments({ db, games, progress, feed, friends: () => friendsRef, log });
  progress.onMatch((match, reply) => tournaments.onMatch(match, reply));
  progress.onMatch((match, reply) => feed.onMatch(match, reply));
  // The sync API external games call (player tokens, settings, stats, results). See docs/LAUNCHER_SYNC.md.
  // Couch play (TVs, guest passes, the What's next? vote): docs/COUCH.md. Made once sockets exist, below.
  let couch = null;
  app.use('/api/v1', createSyncApi({ db, games, tokens, casino, progress, feed, log, getIo: () => io, tvPlayer: (sub) => couch?.tvPlayer(sub) || null,
    cupMatch: (gameId, matchId) => tournaments.forGame(gameId, matchId) }));
  // Auto-update: the updater container asks who is playing and reports updates here
  // (internal network only, UPDATER_SECRET). See docs/AUTO_UPDATE.md.
  let io = null;
  let roomManager = null;
  const updates = createUpdates({ db, games, getIo: () => io, getRooms: () => roomManager?.rooms, secret: updaterSecret });
  app.use('/api/internal', updates.internal);
  // Admin panel API; wired up below once sockets and rooms exist.
  let adminApi = null;
  app.use('/api/admin', (req, res, next) => adminApi(req, res, next));
  // Family Hub sign-in for the kids' computers (docs/FAMILY_HUB.md).
  const hub = createHub({ db, games, tokens, secureCookies, log, getRooms: () => roomManager?.rooms });
  app.use('/api/hub', hub.router);
  app.get('/hub-login', hub.loginPage);
  // Car screens: offline games on the family's car player, results sent back later (docs/CAR_GAMES.md).
  const cars = createCars({ db, games, progress, log, dataDir: defaultDataDir(dbFile), buildDirs: carBuildDirs,
    refresh: carRefresh ?? (dbFile !== ':memory:' && process.env.CAR_GAMES_REFRESH !== '0') });
  app.use('/api', cars.router);
  // Games played in real life, logged by hand: ranked (one other player confirms) or casual (docs/IN_PERSON.md).
  const inPerson = createInPerson({ db, games, progress, feed, getIo: () => io, log });
  app.use('/api', inPerson.router);
  // Relatives (linked families) and the live bits the REST API reads (friends, rooms), filled in below.
  const live = { friends: null };
  app.use('/api', createRelatives({ db, colors: COLORS, secureCookies, onChange: (ids) => live.friends?.familiesChanged(ids) }));
  app.use('/api', progress.router);
  app.use('/api', (req, res, next) => (couch ? couch.router(req, res, next) : next()));
  app.use('/api', feed.router);
  app.use('/api', tournaments.router);
  app.use('/api', createApi({ db, games, tokens, casino, secureCookies, live, updates }));

  // Each playable game's client folder is served at /games/<id>/<client folder>/.
  // Only the client folder is public: a game's server code never is.
  for (const g of games.values()) {
    if (!g.manifest.playable || g.manifest.kind !== 'plugin') continue;
    const clientDir = path.dirname(g.manifest.client);
    app.use(`/games/${g.manifest.id}/${clientDir}`, express.static(path.join(g.folder, clientDir)));
  }
  // Each game's art (icon, cover) from its assets/ folder, at /game-assets/<id>/.
  for (const g of games.values()) {
    app.use(`/game-assets/${g.manifest.id}`, express.static(path.join(g.folder, 'assets'), { maxAge: '1d', fallthrough: false }));
  }
  app.use('/sdk', express.static(path.join(ROOT, 'public', 'sdk')));
  // The LiveKit web client for party voice (public/party.js loads it when someone joins a party).
  app.get('/vendor/livekit-client.mjs', (_req, res) => res.type('text/javascript').sendFile(path.join(ROOT, 'node_modules', 'livekit-client', 'dist', 'livekit-client.esm.mjs'), { maxAge: '7d' }));
  // Rank badge pictures. Games on their own address draw them on a canvas, which needs the open CORS header.
  app.use('/ranks', express.static(path.join(ROOT, 'public', 'ranks'), {
    maxAge: '7d', fallthrough: false, setHeaders: (res) => res.setHeader('Access-Control-Allow-Origin', '*'),
  }));
  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  // The admin panel is its own page (it checks admin access through /api/admin).
  app.get(/^\/admin(?:\/.*)?$/, (_req, res) => res.sendFile(path.join(ROOT, 'public', 'admin.html')));
  // The TV page: a TV's browser opens /tv once, pairs, and then shows whatever table the family puts on it.
  app.get('/tv', (_req, res) => res.sendFile(path.join(ROOT, 'public', 'tv.html')));
  // /play/<id>/ belongs to a game's own container (Caddy sends it there). If a request
  // reaches the launcher instead, that game isn't running or Caddy hasn't loaded its
  // route yet. Answer with a plain page, never the launcher shell: the launcher shows
  // it inside its game frame, and a second launcher menu there is confusing.
  app.get(/^\/play(?:\/|$)/, (req, res) => res.status(503).type('html').send(gameDownPage(games, req.path)));
  // Single-page app: every other page loads the shell.
  app.get(/^\/(?!api\/|games\/|game-assets\/|socket\.io\/|hub-login$|play(?:\/|$)|admin(?:\/|$)).*/, (_req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

  const server = http.createServer(app);
  io = new Server(server);
  progress.setIo(io);
  tournaments.setIo(io);
  let friends = null;
  roomManager = createRoomManager({ io, db, games, log, progress, onUsers: (ids) => friends?.touch(ids), getFriends: () => friends });
  let party = null;
  friends = createFriends({ io, db, games, rooms: roomManager.rooms, log, onPresence: (ids) => party?.presenceChanged(ids), onTable: (e) => couch?.onTable(e) });
  couch = createCouch({ db, games, tokens, io, friends, secureCookies, log });
  live.friends = friends;
  friendsRef = friends;
  // Party voice: a call that stays on across pages and games (docs/PARTY.md).
  party = createParty({ io, db, games, rooms: roomManager.rooms, friends, voice: partyVoice, log });
  const load = createLoadMonitor({ dataDir: defaultDataDir(dbFile), games, io, rooms: roomManager.rooms });
  adminApi = createAdmin({ db, games, io, rooms: roomManager.rooms, friends, load, updates, casino, secureCookies, adminPassword });
  server.on('close', () => { clearInterval(seasonTimer); load.stop(); tournaments.stop(); cars.stop(); inPerson.stop(); });
  return { app, server, io, db, games, tokens, roomManager, friends, party, load, hub, updates, progress, casino, couch, feed, tournaments, cars, inPerson };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server, games } = createApp();
  server.listen(port, () => {
    console.log(`Family game launcher running at http://localhost:${port} (${games.size} game plug-in${games.size === 1 ? '' : 's'} loaded)`);
  });
}

module.exports = { createApp };

function gameDownPage(games, urlPath) {
  const id = (/^\/play\/([^/]+)/.exec(urlPath) || [])[1] || '';
  const g = games.get(id);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const name = g ? g.manifest.name : 'This game';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)} isn't running</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1F2340;color:#fff;font:16px/1.5 system-ui,sans-serif}
main{max-width:520px;padding:24px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{margin:0 0 8px;color:#c9cbe0}code{background:#00000040;padding:2px 6px;border-radius:4px}</style>
</head><body><main><h1>${esc(name)} isn't running on this server yet</h1>
<p>Try again in a minute. If it keeps happening, ask whoever runs the server to run <code>./scripts/setup.sh --update</code> in the launcher folder.</p></main></body></html>`;
}

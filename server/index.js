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

const ROOT = path.join(__dirname, '..');

function createApp({
  dbFile = process.env.DATABASE_FILE || path.join(ROOT, 'data', 'launcher.db'),
  // Bundled plug-ins, then games synced from their own repos (npm run games:sync).
  gamesDir = process.env.GAMES_DIR ? process.env.GAMES_DIR.split(path.delimiter) : [path.join(ROOT, 'games'), path.join(ROOT, '.games')],
  secureCookies = process.env.SECURE_COOKIES === '1',
  log = console,
} = {}) {
  const db = openDb(dbFile);
  const games = loadGames(gamesDir, { log });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(auth.middleware(db));

  app.get('/healthz', (_req, res) => res.json({ ok: true, games: games.size }));
  const tokens = createTokens(db);
  // The sync API external games call (player tokens, settings, stats, results). See docs/LAUNCHER_SYNC.md.
  app.use('/api/v1', createSyncApi({ db, games, tokens, log }));
  app.use('/api', createApi({ db, games, tokens, secureCookies }));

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
  app.use(express.static(path.join(ROOT, 'public'), { index: false }));
  // Single-page app: every other page loads the shell.
  app.get(/^\/(?!api\/|games\/|game-assets\/|socket\.io\/).*/, (_req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

  const server = http.createServer(app);
  const io = new Server(server);
  const roomManager = createRoomManager({ io, db, games, log });
  return { app, server, io, db, games, tokens, roomManager };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server, games } = createApp();
  server.listen(port, () => {
    console.log(`Family game launcher running at http://localhost:${port} (${games.size} game plug-in${games.size === 1 ? '' : 's'} loaded)`);
  });
}

module.exports = { createApp };

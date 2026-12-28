#!/usr/bin/env node
'use strict';
// Fetches the car builds listed in car-games.json into <data>/car-games/ now, instead of waiting for the
// launcher's own refresh (on start and every 6 hours). See docs/CAR_GAMES.md.
//
//   npm run cars:sync
//   CAR_GAMES_CONFIG=my-car-games.json npm run cars:sync   # a local folder works as "repo" while building one
const path = require('node:path');
const { refreshAll } = require('../server/car-builds');

const dataDir = path.dirname(process.env.DATABASE_FILE || path.join(__dirname, '..', 'data', 'launcher.db'));
refreshAll(path.join(dataDir, 'car-games')).then((done) => {
  for (const d of done) console.log(`✓ ${d}`);
  console.log(`${done.length} car builds in ${path.join(dataDir, 'car-games')}. Restart the launcher (or wait for its next refresh) to serve them.`);
});

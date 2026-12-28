'use strict';
// Adds a game that runs in its own container on this server.
//
//   npm run new-game -- <id> [--name "Game Name"] [--port 3000] [--repo <git url>] [--ref main] [--dockerfile Dockerfile] [--plays-like "the classic Uno"]
//
// Creates games/<id>/ with manifest.json (library entry), compose.yml (the container)
// and route.caddy (https://<site>/play/<id>/ goes to it), adds the compose file to
// docker-compose.yml. scripts/setup.sh on the server does the rest. See docs/HOSTING.md.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const id = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));

if (!id || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) {
  console.error('Usage: npm run new-game -- <id> [--name "Game Name"] [--port 3000] [--repo <git url>] [--ref main] [--dockerfile Dockerfile] [--plays-like "the classic Uno"]');
  console.error('The id is lower-case letters, digits and dashes, e.g. "card-castle".');
  process.exit(1);
}
const name = flag('name', id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' '));
const port = Number(flag('port', 3000));
// Git address of the game's repo (and optional branch); scripts/setup.sh clones it into game-src/<id>.
const repo = flag('repo', `https://github.com/Clasic-Board-Games/${name.replace(/\s+/g, '-')}.git`);
const ref = flag('ref', 'main');
// Finishes "Plays like ..." on the sign-in page and the game page (for example "the classic Uno").
const playsLike = flag('plays-like', '');
const dockerfile = flag('dockerfile', 'Dockerfile');
const ENV = id.toUpperCase().replace(/-/g, '_');
const dir = path.join(ROOT, 'games', id);

if (fs.existsSync(dir)) {
  console.error(`games/${id} already exists.`);
  process.exit(1);
}
fs.mkdirSync(dir, { recursive: true });

fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
  id, name, version: '0.1.0', status: 'beta',
  tagline: 'One line for the library.',
  playsLike,
  searchNames: [],
  description: 'A paragraph for the game page.',
  category: 'Board game',
  shelf: 'board',
  tags: [],
  players: { min: 2, max: 6 },
  durationMinutes: 30,
  cover: { colors: ['#1D4ED8', '#B91C1C', '#15803D'] },
  external: { url: `/play/${id}` },
  stats: [],
  ranking: { type: 'openskill', label: 'Rating', ladders: [{ key: 'standard', label: 'Standard' }], primaryLadder: 'standard' },
  leaderboard: { columns: ['score', 'played', 'wins', 'winRate'], sortBy: 'score' },
}, null, 2) + '\n');

fs.writeFileSync(path.join(dir, 'compose.yml'), `# ${name}'s container. Included from the launcher's docker-compose.yml, with paths
# relative to the launcher folder. scripts/setup.sh checks the code out into game-src/${id}.
# source: ${repo} ${ref}
# Only starts when COMPOSE_PROFILES in .env includes "${id}".
services:
  ${id}:
    profiles: [${id}]
    build:
      context: \${${ENV}_SRC:-./game-src/${id}}
      dockerfile: ${dockerfile}
      # args:
      #   VITE_BASE: /play/${id}/   # if the game's page build needs to know its path
    image: ${id}:local
    restart: unless-stopped
    depends_on:
      - launcher
    environment:
      PORT: ${port}
      DATA_DIR: /data
      LAUNCHER_API_URL: http://launcher:3000/api
      LAUNCHER_JWKS_URL: http://launcher:3000/api/v1/jwks.json
      LAUNCHER_ISSUER: \${LAUNCHER_ISSUER:-family-game-launcher}
      LAUNCHER_AUDIENCE: ${id}
      LAUNCHER_RESULT_SECRET: \${GAME_RESULT_SECRET_${ENV}:-}   # empty = the launcher refuses its results
      # Uncomment if the game uses voice:
      # LIVEKIT_URL: wss://\${VOICE_ADDRESS:-voice.hardynetworks.net}
      # LIVEKIT_API_KEY: \${LIVEKIT_API_KEY:-family}
      # LIVEKIT_API_SECRET: \${LIVEKIT_API_SECRET:-}
    volumes:
      - ${id}-data:/data
    expose:
      - "${port}"

volumes:
  ${id}-data:
`);

fs.writeFileSync(path.join(dir, 'route.caddy'), `# ${name}: https://<site>/play/${id}/ goes to its container, prefix stripped.
redir /play/${id} /play/${id}/ 308
handle_path /play/${id}/* {
\treverse_proxy ${id}:${port}
}
`);

const composeFile = path.join(ROOT, 'docker-compose.yml');
const compose = fs.readFileSync(composeFile, 'utf8');
const marker = '\nservices:\n';
const entry = `  - path: games/${id}/compose.yml\n    project_directory: .\n`;
if (!compose.includes(`games/${id}/compose.yml`) && compose.includes(marker)) {
  fs.writeFileSync(composeFile, compose.replace(marker, `${entry}${marker}`));
}

console.log(`Made games/${id}/ (manifest.json, compose.yml, route.caddy) and added it to docker-compose.yml.

Next:
  1. Edit games/${id}/manifest.json (name, playsLike, searchNames, shelf, tags, players, stats, ladders) and commit the folder.${playsLike ? '' : `
     Set "playsLike" to the classic it plays like (e.g. "the classic Uno") so the sign-in page can say so.`}
  2. On the server: git pull && ./scripts/setup.sh
     (clones ${repo} into game-src/${id}, makes its secret, turns it on in .env, starts it)
  The game will be at https://<site>/play/${id}/ and in the launcher's library.`);

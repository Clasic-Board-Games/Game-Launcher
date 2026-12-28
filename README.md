# Family Game Launcher

One website for the family's games. It handles everything around the games
(accounts, family invites, player profiles, a lobby with room codes, full-screen
play, and stats and leaderboards), so each game only has to handle its rules.

Every game is a **plug-in** in `games/<id>/`. The plug-in's `manifest.json`
declares its own stats, its own ranking system and its own leaderboard columns.
There is no shared rating across games: Dice Dash ranks by an Elo-style "Dash
rating" with titles, Tic-Tac-Toe ranks by XP and levels, and Skyline Syndicate
and Low Tide each rank by OpenSkill on their own Classic, Quick and Marathon ladders. On top of that,
every ranked game with two or more people feeds one family-wide **Family rank**.

Kids can be signed in by the family's **Family Hub** (the 🎲 Family Games tile on their computers): **[docs/FAMILY_HUB.md](docs/FAMILY_HUB.md)**.

Building a new family game? Start with **[docs/BUILDING_GAMES.md](docs/BUILDING_GAMES.md)**, the builder's guide. Small in-launcher games: **[docs/GAME_PLUGINS.md](docs/GAME_PLUGINS.md)**. A game
that runs on its own server (like Skyline Syndicate) connects as an **external
game** instead: see **[docs/LAUNCHER_SYNC.md](docs/LAUNCHER_SYNC.md)**.

## Adding a game from its own repo

Each game can live in its own repository. List it in [`games.json`](games.json)
with the tag or branch to use, then run `npm run games:sync` (the Docker build
does this automatically):

```json
{ "games": [ { "repo": "Clasic-Board-Games/Acquire", "ref": "v0.1.0", "path": "." } ] }
```

The repo needs a `manifest.json`, a `server.js` and a `client/` folder. The full
contract is in [docs/GAME_PLUGINS.md](docs/GAME_PLUGINS.md#each-game-in-its-own-repository-recommended).

## What's in it

| Area | What it does |
| --- | --- |
| Family accounts | The first person creates the family and is its parent account. Roles: parent (manages the family), player, kid, guest. |
| Invites and sign-up | Parents make one-time invite links (7 days). Anyone with the family code can sign up at `/join`, then a parent approves them. |
| Kid accounts | No email: kids sign in with the family code, tap their picture and enter a 4-digit PIN. Parents add kids directly or approve kid sign-ups, and can reset PINs. |
| Library | Every plug-in in `games/` shows up, with status Live, Family beta or Coming soon. |
| Lobby | Host a room, share the 6-letter room code or link, invite family members (they get a pop-up with a Join button), pick the game's options, ranked or not. |
| Full-screen play | The game's own page opens full screen inside the launcher, with a thin bar for whose turn it is, End game (host) and Back to launcher. You can leave and come back to a running game. |
| Admin panel | `/admin` for site admins: who's online and what they're playing, every family and player (add, edit, move, switch off), game usage, and live server load. See [docs/ADMIN.md](docs/ADMIN.md). |
| Auto-update | Merging to `main` in the launcher or any game repo puts it live by itself: built beside the running version, applied once nobody is mid-game, checked, rolled back if it doesn't answer. New games set themselves up. See [docs/AUTO_UPDATE.md](docs/AUTO_UPDATE.md). |
| In-person games | Log who played and who won when you play the real thing, ranked (one other player confirms, then the same rank as online moves) or casual, with undo. See [docs/IN_PERSON.md](docs/IN_PERSON.md). |
| Car screens | Kids play Kingdom Keys, Sugar Trail, Pipstorm, Last Card, Warcrown, Tessera, Low Tide and Rebound Rush offline on the family's car touch screen (BackseatCinema), passing the screen around; results come back when the car is online (XP, badges, history, no ranks). Pair a car on the Family page. See [docs/CAR_GAMES.md](docs/CAR_GAMES.md). |
| Results and stats | When a game ends it reports a result. The launcher stores it, updates that game's ranking, and shows results, leaderboards, family totals and per-player profiles. |

chain names in the UI. The same goes for Low Tide: it is an original card game, so
don't use Magilano's "Skyjo" name or art in the UI.
Example plug-ins to copy from are in `examples/` and aren't shown in the library:

* **Dice Dash** (`examples/dice-dash`): a push-your-luck dice game for 1–6 players. This is the reference plug-in.
* **Tic-Tac-Toe** (`examples/tic-tac-toe`): 2 players, shows the XP-and-levels ranking style.

To try the launcher with the examples: `GAMES_DIR=examples npm start`. Dice Dash works with one player, so you can test on your own.

## Run it locally

Needs **Node.js 22.13 or newer** (it uses Node's built-in SQLite, so there is nothing native to compile).

```bash
npm install
npm start            # http://localhost:3000
npm run dev          # same, restarts when you edit server files
npm test             # unit and end-to-end tests
npm run games:sync   # fetch games listed in games.json into .games/
npm run new-game -- <id>   # add a game that runs in its own container (docs/HOSTING.md)
```

Open http://localhost:3000, fill in **Set up your family**, and you're the parent (it only shows on a fresh install). To try
multiplayer on one computer, open a second browser or a private window, make an
invite link on the Family page, sign up as the second person, and join the room
code.

Settings (environment variables):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DATABASE_FILE` | `data/launcher.db` | Where the SQLite database is stored |
| `GAMES_DIR` | `games` and `.games` | Folders with game plug-ins (separate several with `:`) |
| `GITHUB_TOKEN` | none | Only for `games:sync` with private game repos |
| `SECURE_COOKIES` | off | Set to `1` when the site is served over HTTPS |
| `GAME_URL_<ID>` | the manifest's `/play/<id>` | Override an external game's address (a path or a full URL) |
| `GAME_RESULT_SECRET_<ID>` | none | Secret the external game's server signs results with |
| `LAUNCHER_ISSUER` | `family-game-launcher` | `iss` in player tokens for external games |
| `GAME_ORIGINS` | none | Extra browser origins allowed to call `/api/v1` (comma separated) |

## Deploy it

**Own server with Docker (recommended):** `./scripts/setup.sh` makes `.env` and its
secrets, checks out the games and runs `docker compose up -d --build`, which starts the
launcher, one container per game, shared voice (LiveKit) and Caddy for HTTPS on
games.hardynetworks.net. How games are hosted and added: **[docs/HOSTING.md](docs/HOSTING.md)**.
Step by step: **[docs/DEPLOY.md](docs/DEPLOY.md)**.

Other options:

It's one Node process with one SQLite file, so any host that runs a Docker
container with a **persistent disk** works. Live rooms are kept in memory, so run
**one instance** (no horizontal scaling) and expect games in progress to end if
the server restarts. Finished results are always saved.

With Docker anywhere:

```bash
docker build -t family-games .
docker run -p 3000:3000 -v family-games-data:/app/data -e SECURE_COOKIES=1 family-games
```

Docker isn't required: on a host without it, run `npm ci && npm run games:sync && npm start`
with `DATABASE_FILE` pointing at a persistent disk.

Hosted options that fit (pick one):

* **Render**: New Web Service from this repo, runtime Docker, add a Disk mounted at `/app/data`, set `SECURE_COOKIES=1`.
* **Railway**: deploy from the repo (it finds the Dockerfile), add a Volume at `/app/data`, set `SECURE_COOKIES=1`.
* **Fly.io**: `fly launch`, then `fly volumes create data` and mount it at `/app/data` in `fly.toml`, set `SECURE_COOKIES=1`.

Web sockets must be allowed (all three allow them by default). Health check: `GET /healthz`.

Back up by copying the database file (`/app/data/launcher.db`).

## Project layout

```
server/
  index.js     web server, static files, wiring
  api.js       REST API: accounts, family, invites, games, stats
  rooms.js     real-time lobby and game rooms (Socket.IO)
  games.js     loads and validates game plug-ins
  stats.js     stores results; rankings, leaderboards, profiles
  skill.js     OpenSkill ratings (external games' ladders and the family rank)
  sync.js      /api/v1 sync API for external games (tokens, settings, results)
  tokens.js    signs player tokens (ES256) and publishes /api/v1/jwks.json
  hub.js       Family Hub sign-in for the kids' computers (docs/FAMILY_HUB.md)
  in-person.js games played in real life, logged by hand (docs/IN_PERSON.md)
  cars.js      car screens: pairing, car game downloads, offline results (docs/CAR_GAMES.md)
  car-builds.js  fetches each game's car/ build (car-games.json)
  auth.js      passwords, PINs, sessions
  db.js        SQLite schema
public/        the launcher's web pages (plain JavaScript, no build step)
  sdk/launcher-sdk.js   the script game pages include to talk to the launcher
games/         game plug-ins dropped in directly (empty by default)
examples/      example plug-ins to copy (not loaded)
games.json     games that live in their own repos
scripts/sync-games.js   fetches those into .games/
docs/GAME_PLUGINS.md    how to write a game plug-in
docs/FRIENDS.md         friends: who's online, invites, watching
docs/PARTY.md           party voice: a call that stays on across pages and games
docs/IN_PERSON.md       games played in real life: logging, confirming, undo
docs/PROGRESS.md        player levels, XP, quests, badges, Locker and Prize Counter
docs/TOURNAMENTS.md     tournaments (online cups, cups at the table, TV mode) and the family feed
docs/AUTO_UPDATE.md     the updater: follows main, waits for empty tables, rolls back
updater/       the updater container (core.js has the update steps)
test/          node:test suites
```

## Naming

Visible names stay original. The first game uses the working title "Skyline
Syndicate" with original chain names; don't use Hasbro's "Acquire" name, art or
chain names in the UI. The same goes for Low Tide: it is an original card game, so
don't use Magilano's "Skyjo" name or art in the UI.

## Logo

The Family Games crest (a hex badge holding a fan of cards and a rolled die) is built by
`scripts/brand/build.py` into `public/brand/` and `public/favicon.svg`; `public/app.js` inlines the same mark.

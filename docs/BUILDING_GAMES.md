# Building a game for the launcher

How to build a new family game that plugs into this launcher: repo layout, server, launcher contract, voice and video, layouts, art, tests, the launcher PR and going live. Also published as a shareable doc: https://claude.ai/artifact/BLb7W9pWZDqCznMjKdaoER (December 2026).

## How a game plugs into the launcher

Every game is its own repo with its own Colyseus game server and web client, running in its own Docker container behind the launcher at `https://games.hardynetworks.net/play/<id>/`. The launcher owns accounts, friends, invites, audio and video settings, ratings, stats, leaderboards and deploys. The game owns its rules, lobby, tables, bots and voice rooms.

Copy one of the three newest games rather than starting from scratch. They share the same layout, the same shared client files and the same server shape:

| Game | Repo | Game id | Plays like |
| --- | --- | --- | --- |
| New Frontier | [settlers-of-catan](https://github.com/Clasic-Board-Games/settlers-of-catan) | `new-frontier` | Catan |
| Homestead Harvest | [the-farming-game](https://github.com/Clasic-Board-Games/The-Farming-game) | `homestead-harvest` | The Farming Game |
| Bushel & Bell | [pit](https://github.com/Clasic-Board-Games/Pit) | `bushel-bell` | Pit |

What happens when someone plays:

1. The player signs in to the launcher and presses Play. The launcher signs a 1-hour player token (ES256 JWT: `sub` = player id, `name`, `aud` = game id, `iss`, `fam` = family id).
2. The launcher opens `/play/<id>/#lt=<token>` in a frame (plus `&join=<table id>` when the player accepted an invite).
3. The game page reads the token, joins the game server's lobby room, and calls the launcher's `/api/v1/...` for settings, stats and leaderboards.
4. The game page tells the launcher which table the player sits at, over `postMessage`. The launcher shows it as presence, lobbies and invites.
5. Voice and cameras run through the shared LiveKit server, using tokens the game server hands out.
6. When a match ends, the game server posts a signed result to the launcher, which rates it with OpenSkill and replies with the rating changes.
7. Merging to `main` puts the new version live on the server by itself (the auto-updater).

The launcher also supports small "plug-in" games that run inside the launcher (`docs/GAME_PLUGINS.md`), but every real family game so far is an external game. This guide covers external games only.

Launcher reference docs, all in the [game-launcher repo](https://github.com/Clasic-Board-Games/Game-Launcher/tree/main/docs): `LAUNCHER_SYNC.md` (the contract), `HOSTING.md` (containers and routes), `AUTO_UPDATE.md`, `FRIENDS.md`, `GAME_PLUGINS.md` (manifest fields).

## Repo layout

Each game is one repo in the Clasic-Board-Games org, an npm workspaces monorepo with four packages. Name the packages `@<short>/rules`, `@<short>/server`, `@<short>/client` and `@<short>/launcher-mock` (New Frontier uses `@frontier/...`).

```
<game-repo>/
  package.json            workspaces + build / test / typecheck / dev scripts
  tsconfig.base.json
  .github/workflows/ci.yml
  README.md               what the game is, original-names table, how to run, test, deploy, bots
  docs/launcher-sync.md   this game's copy of the launcher contract (ladders, stats, settings keys)
  deploy/
    Dockerfile            ONE image: game server + built client, port 2567, /data volume, /health check
    docker-compose.livekit.yml, livekit.yaml   optional local voice server
  packages/
    rules/                pure TypeScript rules engine, no I/O (+ test/)
    server/               Colyseus 0.16 server (+ test/, dev.env)
    client/               Vite + plain TypeScript web client (public/ holds icons, manifest.webmanifest, sw.js)
    launcher-mock/        small stand-in launcher for local play (:4000)
  tools/art/              generators for table markup and launcher art, plus the mockup source
```

Root `package.json` scripts every game has:

| Script | Does |
| --- | --- |
| `npm run dev` | Builds rules, then runs the mock launcher (:4000), game server (:2567) and client (:5173) together |
| `npm run build` | Builds rules, server, launcher-mock, client in that order |
| `npm test` | Rules tests, then server tests |
| `npm run typecheck` | Type-checks every package |

Node 20 or newer locally; the Dockerfile and CI use Node 22.

### The main branch is required

The server and the auto-updater only ever follow `main`. Each game's `games/<id>/compose.yml` in the launcher has a `# source: <git url> main` line, and that branch is what gets checked out, built and watched, whatever GitHub's default branch is.

- A new repo starts with a one-commit `main` (a README is enough), then the game arrives by pull request into `main`.
- Target every game PR at `main`.
- Keep the repo public. The updater has no GitHub credentials, so it can't follow a private repo.

## Rules engine and game server

The rules live in `packages/rules` as one pure TypeScript module with no network, timers or DOM. The server is the referee; the client only draws what the server sends and sends actions.

### packages/rules

- Game data (board, cards, decks, constants), setup, every legal action, scoring and the end condition.
- A turn director that plays each step with timing, so the client can animate it.
- `view(state, seat)`: what one player may see. Hands, hidden cards and other secret information never leave the server for other seats.
- Bots at three or four named levels (for example Rookie, Builder, Tycoon). Bots only know what a seated player would know.
- Modes (`modes.ts`): which goals or variants exist, which one is ranked, and which ladder it goes on.
- A seeded random number generator, so games and tests replay exactly.

### packages/server (Colyseus 0.16)

| File | Job |
| --- | --- |
| `index.ts`, `app.ts` | Express + Colyseus on one port. Serves the built client at `/` (no-cache on `index.html`, `sw.js`, `manifest.webmanifest`), `GET /health`, `POST /api/voice-token`. Defines a `lobby` room and a `table` room with `enableRealtimeListing()` |
| `config.ts` | Reads every setting from env (see the table below) |
| `auth.ts` | Verifies the player token against `LAUNCHER_JWKS_URL` (or `LAUNCHER_JWT_SECRET`), checks `aud` and `iss`. `DEV_AUTH=1` accepts `dev:<name>` tokens for local play only |
| `rooms/<Game>Lobby.ts` | Live table list, who's online, lobby chat |
| `rooms/TableRoom.ts` | One table: seats, host, bots, start, actions, chat, reconnects, autopilot, kick, end of game |
| `results.ts`, `outbox.ts` | Builds the match result and delivers it signed (next sections) |
| `voice.ts`, `registry.ts` | LiveKit tokens; only seated players get a table voice token |

What every table room does:

- Checks the player token in `onAuth`. A player who comes back (new tab or after a drop) takes their seat back.
- Holds a dropped seat for a reconnect window with `allowReconnection`, then hands it to a bot on autopilot and marks the seat `leftEarly`.
- Lets the host add or remove bots, start with empty seats filled by bots, and kick.
- Sets `maxClients` to the table size. Tables live in memory, so run exactly one copy of the container.
- No spectators unless the game design calls for them.

Server environment (set by the launcher's `compose.yml`):

| Variable | Value on the games server |
| --- | --- |
| `PORT` | `2567` |
| `DATA_DIR` | `/data` (outbox, failed results, `reports.jsonl`) |
| `CLIENT_DIR` | `/app/client` (set in the Dockerfile) |
| `CLIENT_ORIGINS` | `https://games.hardynetworks.net` |
| `LAUNCHER_API_URL` | `http://launcher:3000/api` |
| `LAUNCHER_JWKS_URL` | `http://launcher:3000/api/v1/jwks.json` |
| `LAUNCHER_ISSUER` | `family-game-launcher` |
| `LAUNCHER_AUDIENCE` | the game id |
| `LAUNCHER_RESULT_SECRET` | `GAME_RESULT_SECRET_<ID>` from the launcher's `.env` |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | the shared voice server |
| `GAME_ID` | defaults to the game id |

### Client served under a path

The client is built with `VITE_BASE=/play/<id>/` and Caddy strips that prefix before it reaches the container. So use relative asset links, and build the WebSocket address from the page's own origin plus the base path (see `packages/client/src/config.ts`). The launcher API is same-origin `/api` in a build and `http://localhost:4000` in dev.

## The launcher manifest

The launcher learns about a game from `games/<id>/manifest.json` in the game-launcher repo, not from the game repo. Each game has its own stats and its own ranking: the launcher shows whatever the manifest defines and never applies one shared rating across games. Use `games/new-frontier/manifest.json` as the model.

| Field | Required | What it is |
| --- | --- | --- |
| `id` | yes | Folder name and game id. Lower-case letters, digits, dashes. Never change it later: results belong to the id |
| `name`, `version`, `status` | yes | `status` is `beta` for every family game today |
| `tagline` | yes | One line for the library |
| `playsLike` | yes | Finishes "Plays like ..." on the sign-in page and game page, in plain words, up to 90 characters (`"Catan"`, `"the classic Uno"`). A test enforces it |
| `searchNames` | yes | Other names people might type in the library search, up to 12 of 40 characters: the classic's nicknames and other spellings (`["Cluedo", "Clue"]`, `["Connect 4"]`). A test enforces it |
| `showcase` | no | `false` keeps a family-only game off the public sign-in page; signed-in players still see it. Only for a game Cade has approved as family only (Spellwake, which uses real Magic cards). Default `true` |
| `description` | yes | A paragraph for the game page |
| `category`, `players {min,max}`, `durationMinutes`, `ages` | yes (`ages` optional) | Library filters and game page facts |
| `shelf` | yes | The library type tab: `board`, `card`, `dice-tile`, `two-player`, `party`, `kids` or `casino`. A test enforces it |
| `tags` | yes | Library filters: `co-op`, `kid-friendly`, or an empty list `[]` |
| `cover` | yes | `image` (`assets/cover.jpg`), `position` (CSS crop, cards are about 2:1), `colors` (3 stripes shown while loading) |
| `banner` | yes | `assets/banner-wide.jpg`, across the top of the game page |
| `icon` | yes | `assets/icon.svg` (keep `icon-512.png` beside it) |
| `external.url` | yes | `/play/<id>`. `GAME_URL_<ID>` overrides it |
| `stats` | yes | Every stat you show: `key`, `label`, `aggregate` (`sum`, `max`, `min`, `avg`, `last`, `count`), optional `format` (`number`, `money`, `percent`, `duration`) |
| `ranking` | yes | See below |
| `leaderboard` | yes | `columns` from `rank`, `score`, `played`, `wins`, `winRate`, `lastPlayed`, `stat:<key>`; `sortBy`; optional `boards`: extra tabs, each `{ key, label, sortBy, columns? }` (Hyperscale uses one for its Best run board) |
| `profileStats` | recommended | Up to 4 entries shown on a player's profile card for this game |
| `familyTotals` | recommended | Totals across the family on the game page: `stat`, `aggregate`, `label` |

### Ranking and ladders

External games use `"type": "openskill"`. The launcher rates each ladder separately as `"<game>:<ladder>"`, plus one site-wide `overall` rank across all games.

```json
"ranking": {
  "type": "openskill",
  "label": "Frontier rating",
  "description": "Only the official 10-point game is ranked ...",
  "ladders": [ { "key": "classic", "label": "Frontier ladder" }, { "key": "big", "label": "Big Island ladder" } ],
  "primaryLadder": "classic",
  "tiers": [ { "min": 0, "name": "Settler", "color": "#E6EEF7", "textColor": "#24344F" },
             { "min": 1000, "name": "Builder", "color": "#D7F2FB", "textColor": "#0F5C86" } ]
}
```

- Ratings show as `1200 + 40 × (mu − 3σ)`, so new players start near 1200. Tier steps every 200 (below 1000, 1000, 1200 ... 1800 or 2000) have worked well.
- Players see the launcher's own ranks, Iron 4 up to Challenger, one per game ([RANKS.md](RANKS.md)). Copy `rank-badge.ts` from any ranked game (the file is the same everywhere) and put `rankTag(id)` beside each person's name in the waiting room, at the table and in the results. `"badges": false` in `ranking` turns ranks off for a game.
- `tiers` name the rating on one ladder and stay in the manifest. Give them original, on-theme names (Settler to Tycoon, Hired Hand to Cattle Baron, Runner to Corner King).
- Only the official rules are ranked. House rules, short games and quick deals are casual.
- Pick ladders by what makes ratings comparable: player count (Frontier 3-4 vs Big Island 5-6) or format (Duel vs Free-for-all).

### Stats

- Every stat `key` in the manifest must be a key the game server sends in each seat's `stats` object. The launcher refuses a manifest that names an undeclared stat in `leaderboard`, `profileStats` or `familyTotals`.
- The launcher stores every numeric key the game sends, so the game may send more than the manifest shows.
- Never rename a stat key once live: its totals start again from zero.
- Send a `won` stat (1 or 0) and the headline numbers of your game (best score, biggest play, things built).

## Match results and the result secret

The game server, never the browser, sends each finished match to the launcher, signed with the game's own secret. The launcher stores it, rates it and replies with the rating changes for the end screen.

### The secret

- Name: `GAME_RESULT_SECRET_<ID>`, the id upper-cased with dashes as underscores (`GAME_RESULT_SECRET_NEW_FRONTIER`).
- `scripts/setup.sh` on the server fills it with a random value. The launcher reads it from `.env`, and the game's `compose.yml` passes the same value in as `LAUNCHER_RESULT_SECRET`.
- Empty secret = the launcher refuses the game's results. Add the empty line to `.env.example` in the launcher PR.

### The request

```
POST {LAUNCHER_API_URL}/v1/matches
Content-Type: application/json
Idempotency-Key: <matchId>
X-Game-Id: <game id>
X-Game-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

The signing helper (`packages/server/src/outbox.ts`):

```ts
export function signBody(body: string, secret: string, t = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}
```

The launcher rejects a timestamp more than 5 minutes off. Caddy blocks `/api/v1/matches` and `/api/v1/reports` from the internet; results travel over the internal Docker network (`http://launcher:3000/api`).

### The body (schema 1)

| Field | Meaning |
| --- | --- |
| `schema` | `1` |
| `matchId` | A fresh UUID per match. A repeated id gets the first reply back and never counts twice |
| `game` | Game id |
| `ranked`, `ladder` | `ranked: true` only for the official rules at a ranked table; `ladder` is a manifest ladder key, or `null` when casual |
| `tableName`, `rules`, `seed`, `rounds` | Table name, the rules used, the RNG seed, rounds played |
| `startedAt`, `endedAt`, `endReason` | ISO times and one human sentence ("Ana reached 10 points.") |
| `seats[]` | One entry per seat, below |

Each seat: `seat`, `playerId` (the token's `sub` string, or `null` for a bot), `displayName`, `bot`, `botLevel`, `place` (1 = winner, ties share), `finalCash` (the game's main score), `timedOutTurns`, `leftEarly`, `stats` (numbers only, matching the manifest keys).

What the launcher does with it: every human seat gets a win (place 1) or loss. Ratings move only when `ranked` is true and at least two people played; bots never count; `leftEarly` players rate last. Bot-only tables aren't recorded. Ranked wins also earn casino chips.

Reply: `201 { matchId, ratings: [ { playerId, ladder, before, after, overallBefore, overallAfter } ] }`. Show these on the results screen.

### Delivery (the outbox)

- Write the result to disk under `/data` before any network call.
- Retry on network errors, `5xx`, `408`, `425` and `429` with back-off (5 s doubling, capped at 1 hour) for up to 7 days. Results survive restarts and updates.
- `200`, `201` and `409` all mean delivered. Any other `4xx` moves the result to `data/failed/` for a person to look at.
- Player reports go to `POST /v1/reports`, signed the same way, and into `data/reports.jsonl`.

## Sign-in and the launcher bridge

Three client files connect the game to the launcher. Copy `auth.ts`, `launcher.ts` and `launcher-bridge.ts` from New Frontier; `launcher-bridge.ts` must stay byte-for-byte the same in every game repo.

### auth.ts: the player token

- Read the token from `#lt=<token>` in the address, keep it in `sessionStorage`, and strip it from the address bar.
- The token's `sub` is the player id the game uses everywhere (seats, results, voice identity). `name` is the display name.
- About 5 minutes before it expires, call `POST /api/v1/games/<id>/token` with the current token as Bearer to get a new one. If that fails, show "Your sign-in expired. Open the game from your launcher again."
- With no token, show a sign-in box. Only a dev build (`VITE_DEV_LOGIN=1`, the default under `npm run dev`) offers a name-only sign-in through the mock launcher. The Dockerfile builds with `VITE_DEV_LOGIN=0`.

### launcher.ts: settings, stats, leaderboards

All calls go to the same-origin `/api` with `Authorization: Bearer <token>`:

| Call | Use |
| --- | --- |
| `GET /v1/me` | `{ id, displayName, color, role, avatar }` |
| `GET` / `PUT /v1/me/settings?game=<id>` | `{ shared, game }`. Keep game-only settings (layout, saved presets, colour help) under `game`. PUT merges; unknown keys are kept |
| `GET /v1/me/stats?game=<id>` | Ladders, overall, casual record, last 25 matches, for the in-game profile |
| `GET /v1/leaderboards/<id>/<ladder>` | One ladder; `?scope=family` for the caller's family |
| `GET /v1/leaderboards/all/overall` | The site-wide overall rank |

If settings can't load, keep playing with defaults in memory.

### launcher-bridge.ts: tables, invites, avatars

The bridge talks to the launcher page that frames the game, over `postMessage` with `{ fgl: 1, ... }` messages. Outside the launcher it does nothing.

| Message | Direction | Meaning |
| --- | --- | --- |
| `hello` | game to launcher | Sent once at start |
| `table` | game to launcher | `{ id, name, status: 'waiting' \| 'playing', openSeats }` for the table you sit at, or `null` |
| `invite` | game to launcher | Open the launcher's Friends drawer to invite people |
| `lobby` | launcher to game | `tableId`, `members` (launcher avatars) and `invites` (status `sent`, `later`, `joined`, `declined`) |

What the game must do with it:

1. Call `bridge.setTable(...)` on every table render and `bridge.setTable(null)` on leaving. The launcher turns this into presence ("In a New Frontier lobby, 1 seat open" with a Join button), the Lobbies panel and library "Tables open now", and the auto-updater uses it to know a game is in use.
2. After the lobby room connects, call `bridge.takeJoin()`. If it returns a table id (from `#join=<table id>`), join that table straight away. Use the Colyseus `roomId` as the table id.
3. In the waiting room, show every seated player with `bridge.avatarImg(id, name)`, then `bridge.invitedHtml(tableId, seatedIds)` for invited friends (Invited, On the way, Can't make it), then open seats.
4. Put `bridge.inviteButtonHtml('Invite friends')` in the waiting room. It only appears inside the launcher.
5. Re-render the waiting room on `bridge.onChange(...)`.

Use launcher avatars and the player's launcher colour wherever a player appears (seats, scoreboard, chat), so people look the same in every game.

## Voice and cameras

Every game has voice, and most have a camera at each seat. All of it runs through the one shared LiveKit server (`voice.hardynetworks.net`), and the launcher owns every audio and video setting. Games never keep their own copies.

### Shared files (copy, don't edit)

| File | What it does |
| --- | --- |
| `launcher-av.ts` | Reads the launcher's settings: `av.get()`, `av.onChange(fn)`, `av.open()` (opens the launcher's Audio & video pop-up), `av.useAccount(shared)` at boot, `av.showSummary(el)` for the profile screen, `av.keyLabel()` for the push-to-talk key |
| `launcher-turn.ts` | Your-turn sounds: call `turnAlerts.report({ key, isMe, name })` from your render whenever a turn is in play (`key` changes every turn), `report(null)` otherwise. The launcher plays the chime from the player's Turn alerts settings (LAUNCHER_SYNC.md, "Turn alerts") |
| `voice.ts` | One LiveKit room at a time: `voice.join(key, { mic, cam })`, `voice.leave()`, `setMic`, `setCamera`, `setMuted`, `setBlocked`, `isTalking`. Applies device ids, volumes, noise suppression, echo cancellation, auto gain and push-to-talk live, even mid-call |
| `av-dock.ts` | Optional floating, draggable MIC and CAM dock (with a camera strip when `strip: true`) for games that don't draw their own seat cameras. Used by the older games (Warcrown, Tessera, Last Card and others); copy it from one of those repos |

`launcher-av.ts` and `voice.ts` are identical in New Frontier, Homestead Harvest and Bushel & Bell. Fix a bug in one and copy the file to every repo.

Where settings come from: `localStorage` `fgl-av` at start (every game runs on the same site, so storage is shared), the browser's `storage` event and a `{ fgl: 1, type: 'av', settings }` message for live changes, and `GET /api/v1/me/settings` as a fallback. Device ids are kept per browser; volumes and options per account.

### Keep adaptiveStream off

Create the LiveKit `Room` with `adaptiveStream: false` (and `dynacast: true`). Camera cards are painted onto the table or kept in a hidden 2 px box, and adaptiveStream pauses any video it thinks is not visible: remote cameras then freeze on their first frame. This bug has shipped before (Low Tide); the comment in `voice.ts` explains it.

### Voice rooms

- The client asks its own game server for a token: `POST /api/voice-token` with `{ room: "lobby" }` or `{ room: "table:<roomId>" }`.
- The server signs a LiveKit token with the player id as identity, for room `<id>-lobby` or `<id>-table-<roomId>`. Only seated players get a table token.
- Lobby voice is push-to-talk; table voice is open mic by default. Join a table's voice when seated, honouring the launcher's `joinMuted` and `joinCamera`.
- Without LiveKit (local dev), the game must still run, with Mic and Camera shown as off.

### What players see

- Labelled **Mic** and **Camera** buttons in the top bar with clear on, off and "not connected" states (dashed red with a reason; tap to retry).
- An Audio & video gear button that calls `av.open()`.
- A camera card at each seat (the newest games put them in the seat corners of the table), showing initials until video arrives. Mark the card's video slot `data-keep` so redraws never replace the `<video>`.
- A talking glow on whoever speaks, and per-player mute and block from their seat menu.

## Full-screen and phone layouts

The game runs in a frame that fills the launcher's play page. The launcher provides the Full screen button, the phone's "Tap to play full screen" cover and the landscape lock (`"phone": "portrait"` in the manifest locks it upright instead, and `"any"` lets the player turn the phone; see `phone-menu` in [LAUNCHER_SYNC.md](LAUNCHER_SYNC.md) for a game with its own phone bar), so the game must look right at any frame size from a sideways phone to a large monitor.

What the launcher gives the frame: `allow="fullscreen; microphone; camera; autoplay; clipboard-write; display-capture; screen-wake-lock"`. Never send `X-Frame-Options: DENY`, and any `frame-ancestors` must include the launcher's site.

### Fixed design stages

The newest games draw the table on fixed-size stages and scale the whole stage to fit the screen:

| Layout | Stage size | When |
| --- | --- | --- |
| Desktop | 1440 × 900 | Computers and tablets |
| Phone | 844 × 390 | Phones, played sideways |

- `device.ts` detects phone, tablet or computer and touch or mouse; the player can override it with the `layout` setting (`auto`, `phone`, `tablet`, `desktop`), saved under the game's launcher settings.
- Body classes (`lay-phone`, `lay-tablet`, `lay-desktop`, `touch`) pick the CSS.
- `fit()` scales the stage by `min(innerWidth / W, innerHeight / H)` and centres it, on load and on every resize.
- Scale flat 2D stages with CSS `zoom`, not `transform: scale`, or text blurs. New Frontier's tilted 3D table uses a transform because it sits inside `preserve-3d`; that is the only exception.
- Text on a CSS-3D tilted plane blurs. Put names, numbers and labels in upright HTML above the plane (white heavy text with a dark stroke reads best on busy art).

### Phones

- In a game, play is landscape only. An upright phone gets a "turn your phone sideways" screen while a game is on. Menus, lobby and profile also work upright.
- Tap targets at least 38 px on the phone stage. Real `<button>` elements everywhere.
- Zoom (−, +, Fit) in the top bar and drag to pan on boards. Dragging must never eat taps on board spaces: set `pointer-events: none` on view layers and `pointer-events: all` on the clickable shapes.
- Fit the whole board at the default zoom on a phone; zoom is for close-ups.
- Respect safe areas (`viewport-fit=cover`).

### Screens every game has

1. Sign-in fallback (only when opened outside the launcher).
2. Lobby: quick match, live table list with Join and Rules, online list, chat, lobby voice.
3. Create table: table name, players, goal or mode, ranked or casual, house rules, bot level. Saved presets in game settings.
4. Waiting room: seats with launcher avatars, invited friends, Invite friends, add or remove bots, Start.
5. The table: top bar (logo, whose turn, round, Mic, Camera, Audio & video gear, help, menu), board, seat cards with cameras, action panel, chat.
6. Results: places, scores, the rating changes from the launcher's reply, Play again.
7. Ranks (ladder leaderboards and overall) and the player's profile (stats, recent games, A/V summary).
8. How to play, written in the game's own words.

Also ship a web app manifest, icons and a small service worker in `packages/client/public` so the game can be installed.

## Art, names and branding

Everything players see must be original: the game's name, logo, board, pieces, card names and card wording. Game mechanics can follow a classic closely; names and art never can. The only place a classic's name appears is the plain-words `playsLike` line, which the sign-in page shows with a disclaimer.

### Rules for originality

- Never use another company's game name, logo, art, trade dress, card text or character names. No Hasbro, Mattel, Catan or similar branding anywhere in the game, repo art or launcher art.
- Rename every themed term and keep a table in the README mapping your names to the classic terms (New Frontier: Timber, Concrete, Power, Food, Steel for lumber, brick, wool, grain, ore; The Blackout for the robber).
- Write all card and rule wording yourself.
- Repo names may describe the classic (`settlers-of-catan`), but player-facing names never do.

### Launcher art (in `games/<id>/assets/` of game-launcher)

| File | Size | Used for |
| --- | --- | --- |
| `cover.jpg` | 1600 × 900 (16:9) | Library card, featured hero, game page. Keep the subject centred: cards crop to about 2:1 |
| `banner-wide.jpg` | 2400 × 700 (24:7) | Across the top of the game page and on the sign-in showcase |
| `icon-512.png` | 512 × 512 | Square icon |
| `icon.svg` | square SVG | The manifest's `icon` |

Keep each JPEG under about 250 KB.

### In the game repo

- The logo as SVG, used in the top bar, sign-in screen and results.
- `packages/client/public`: `favicon.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `hero.jpg`, `manifest.webmanifest`.
- The art generators in `tools/art` (Python and SVG), so art can be regenerated. The newest games generate the table markup from the design mockup (`tools/art/live.py` writes `packages/client/src/tpl.ts`; `dc.ts` renders it and patches the DOM in place).

### Look and feel

- One clear theme per game (modern skyline, rustic farm, brass trading floor), carried through logo, board, cards, rank names and bot names.
- 3D and animated where it helps: a tilted table, tumbling dice, cards that flip and fly.
- Readable first: large numbers, high contrast, colour plus shape or text for anything that matters (offer a colour-help setting).

## CI and tests

Every game repo runs one GitHub Actions job named `test` on pushes to `main` and on every pull request. A PR merges only when it is green.

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm run build
      - run: npm test
```

Commit `package-lock.json` so `npm ci` works.

### Rules tests (`packages/rules/test`, Vitest)

- Setup is legal for every player count (board mix, deck counts, deal sizes).
- Each rule with edge cases: scoring, end condition, ties, special phases.
- Hidden information never leaks: `view()` for one seat never contains another seat's hand or secret cards.
- Many full bot-only games (New Frontier runs 160) finish, with totals that balance (nothing created or lost from the bank).
- Autopilot takes over a dropped seat and the game still ends.
- Games played by two people through the action API.

### Server tests (`packages/server/test`, Vitest + `colyseus.js`)

- Start the real server on a random port with `DEV_AUTH=1`, `botDelayMs: 0` and a temporary `DATA_DIR`.
- A fake launcher (a plain `http` server) records what arrives.
- Play one ranked game between people to the end and check the result reached the fake launcher with a valid `X-Game-Signature`, the right ladder, places and stats.
- Play one casual game against bots with the most seats.
- Make the autoplay in tests take the actions that move a game forward (buying cards, trading); otherwise a game may never reach the goal and the test times out.
- Never key tests on the length of a capped log.

### Before you open the PR

- `npm run build && npm test && npm run typecheck` pass locally.
- Play a full game in two browser windows through `npm run dev`, and once in a phone-sized window turned sideways.
- Build the image once: `docker build -f deploy/Dockerfile --build-arg VITE_BASE=/play/<id>/ -t <id> .`, then run it and check `GET /health` answers.

The game-launcher repo has no CI. Run `npm test` there yourself before opening the launcher PR.

## Car screens (optional)

A turn-based game can also have a **car build**: a small offline version for families' car touch screens, where
kids pass the screen around and the result comes back here when the car is online (XP, badges and history, never
ranks). It is a `car/` folder in the game repo that bundles the game's own rules package with the car kit, plus a
line in the launcher's `car-games.json`. See [CAR_GAMES.md](CAR_GAMES.md); any of the existing `car/` folders
(Pipstorm, Tessera, Low Tide...) is a good one to copy.

## The launcher PR and going live

A game ships as two pull requests, both into `main`: the game repo PR, then a game-launcher PR that adds it to the library. Merge the game PR first, so the launcher's checkout of `main` already has the game.

### Step 1: generate the launcher folder

In a game-launcher checkout:

```bash
npm run new-game -- new-frontier --name "New Frontier" --port 2567 \
  --repo https://github.com/Clasic-Board-Games/settlers-of-catan.git --ref main \
  --dockerfile deploy/Dockerfile --plays-like "Catan"
```

This writes `games/<id>/manifest.json`, `compose.yml` and `route.caddy`, and adds the compose file to `docker-compose.yml`'s `include:` list.

### Step 2: finish the files

| File | What to do |
| --- | --- |
| `games/<id>/manifest.json` | Fill in every field (see The launcher manifest): players, stats, ladders, tiers, leaderboard, profile stats, family totals, cover, banner, icon |
| `games/<id>/compose.yml` | Copy New Frontier's: `build.args.VITE_BASE: /play/<id>/`, the `LAUNCHER_*` and `LIVEKIT_*` env, a `<id>-data:/data` volume, `expose: 2567`, `profiles: [<id>]`. Keep the `# source: <repo>.git main` line exact: setup.sh and the updater read it |
| `games/<id>/route.caddy` | `redir /play/<id> /play/<id>/ 308` and `handle_path /play/<id>/* { reverse_proxy <id>:2567 }` |
| `games/<id>/assets/` | `cover.jpg`, `banner-wide.jpg`, `icon-512.png`, `icon.svg` |
| `.env.example` | Add the profile to the `COMPOSE_PROFILES` comment list, an empty `GAME_RESULT_SECRET_<ID>=` and a commented `# <ID>_SRC=./game-src/<id>` |
| `games/README.md` | Add the game to the list and the count |
| `test/plugins.test.js` | Add the id to the expected list of library games |

Then run `npm test` and open the PR. New Frontier's is [Game-Launcher PR 62](https://github.com/Clasic-Board-Games/Game-Launcher/pull/62), a good model to copy.

### Step 3: what happens on the server

With auto-update on (the default), merging the launcher PR is enough. The updater container:

1. Polls `main` of the launcher and every game's `# source:` repo every 2 minutes (`git ls-remote`, no credentials).
2. On a launcher change, runs `scripts/setup.sh --no-start`, which for a new game makes its result secret, adds its id to `COMPOSE_PROFILES` and checks its code out into `game-src/<id>`.
3. Builds the new image beside the running one, so a failed build changes nothing on the site.
4. Waits until that game's tables are empty (up to 2 hours, then 4 AM Denver time). Players mid-game see "A new version is ready. It installs after this game ends."
5. Restarts only that container, then checks it answers within 60 seconds. If not, it rolls back to the previous image and skips that commit.
6. Shows a **New** badge on the game for a week (later updates get **Updated** for three days, with "What's new" from the merged commit titles).

Status, pause switches and roll back are on `/admin/updates`.

By hand, on the server, in the launcher folder:

```bash
git pull && ./scripts/setup.sh --update     # everything, including a new game
git -C game-src/<id> pull && docker compose up -d --build <id>   # just one game
docker compose logs -f <id>                 # that game's logs
```

A new route file is picked up when Caddy reloads; after a changed `Caddyfile`, run `docker compose restart caddy`.

### Releasing updates later

Merge a PR to the game's `main`. That's the whole release. Tables in progress finish first, and results waiting in the outbox survive the restart.

## Known gotchas

Most of these have broken a real game before; the rest are launcher rules that fail quietly.

| Gotcha | Do this instead |
| --- | --- |
| A camera tile used the class `.live`, which the shared stylesheet defines as the lobby's 8 px red dot, so the tile collapsed (Orbitfall) | Never use `.live` for anything but that dot. Name camera tiles something else (`onair`) |
| LiveKit `adaptiveStream: true` froze remote cameras on their first frame (Low Tide) | Keep `adaptiveStream: false` in `voice.ts` |
| A stage scaled with `transform: scale` made text blurry (casino tables) | Scale flat stages with CSS `zoom` |
| Text drawn on the tilted 3D plane was unreadable (Orbitfall) | Upright HTML labels: white heavy text with a dark `-webkit-text-stroke` and `paint-order: stroke fill` |
| Drag-to-pan swallowed taps, so players couldn't place pieces (Orbitfall) | `pointer-events: none` on view layers, `pointer-events: all` on clickable shapes |
| `[hidden]` elements still showed because other rules set `display` (casino) | `[hidden] { display: none !important; }` |
| A double tap joined two rooms, and their views interleaved (casino) | Debounce join buttons, guard with a join sequence number, ignore views from a room you've left |
| A generic class like `.card` or `.ring` meant two things (casino) | Prefix game classes; check the stylesheet before reusing a name |
| The server checks out `main`, even when GitHub's default branch is something else | Target game PRs at `main`; seed `main` with a README commit in a new repo |
| The updater couldn't follow a private repo | Keep game repos public |
| Game code outside the launcher folder (`../Acquire`) broke Docker builds and the updater | Let `setup.sh` check games out under `game-src/<id>` |
| A changed `Caddyfile` wasn't seen until restart (single-file bind mount) | `docker compose restart caddy` after Caddyfile changes |
| A server test timed out because bots never reached the goal (New Frontier) | Test autoplay must take actions that move the game forward |
| A test keyed on `log.length` broke when the view capped the log at 40 lines (Homestead Harvest) | Never key tests on a capped list's length |
| A result seat whose id the launcher doesn't know is kept in the match summary but never recorded | `playerId` is the token's `sub` string; bots send `null` |
| A squash-merged branch was reused and the push was refused | Start a new branch for each PR after a squash merge |
| The cloud build environment has no Docker daemon or LiveKit | The first real image build and live camera test happen on the server; say so in the PR |

## Final checklist

### Game repo

- [ ] Public repo in Clasic-Board-Games with a `main` branch; every PR targets `main`
- [ ] `packages/rules`, `server`, `client`, `launcher-mock`; `npm run dev`, `build`, `test`, `typecheck` work
- [ ] Rules engine is pure, seeded and hides secret information in `view()`
- [ ] Bots at three or four named levels; host can add, remove and fill seats with bots
- [ ] Reconnect window, then autopilot with `leftEarly`; one container, tables in memory
- [ ] `/health`, `/api/voice-token`, client served at `/` with relative links under `VITE_BASE`
- [ ] Player token checked against JWKS with `aud` = game id; token refresh before expiry
- [ ] Signed results through a disk outbox to `/v1/matches`, schema 1, `ranked` + `ladder` correct
- [ ] Stats keys match the launcher manifest
- [ ] `launcher-bridge.ts`, `launcher-av.ts`, `voice.ts` copied unchanged; `adaptiveStream: false`
- [ ] Turn-based? `launcher-turn.ts` copied unchanged and `turnAlerts.report()` called on every turn
- [ ] `bridge.setTable` on every table render, `takeJoin()` after the lobby connects, avatars and invites in the waiting room, Invite friends button
- [ ] Mic, Camera and Audio & video gear buttons; seat camera cards or the A/V dock
- [ ] Desktop 1440 × 900 and sideways phone 844 × 390 layouts, zoom and pan, rotate prompt on upright phones
- [ ] Original name, logo, art, card names and wording; README table of your names vs classic terms
- [ ] `docs/launcher-sync.md`, README, `deploy/Dockerfile` (port 2567, `/data`, healthcheck)
- [ ] CI job `test` green

### Launcher PR

- [ ] `npm run new-game` run, `games/<id>/manifest.json` filled in with `playsLike`, `searchNames`, `shelf`, `tags`, stats, ranking, ladders, tiers, leaderboard
- [ ] `compose.yml` with the exact `# source: <repo>.git main` line and `VITE_BASE: /play/<id>/`
- [ ] `route.caddy`, art in `assets/` (cover 1600 × 900, banner 2400 × 700, icon 512 and SVG)
- [ ] `.env.example`, `games/README.md`, `test/plugins.test.js` updated; `npm test` passes
- [ ] Merged after the game PR

### After merge

- [ ] `/admin/updates` shows the game built and live (or run `git pull && ./scripts/setup.sh --update`)
- [ ] Play one ranked game with two people on the real site: invite, join, voice, cameras, result and rating change all work

# Hosting games on the launcher's server

Everything runs on one Docker server, from this folder's `docker-compose.yml`:

```
                         games.hardynetworks.net (HTTPS, Caddy)
                ┌───────────────────────┼───────────────────────────┐
   /play/skyline-syndicate/*        /api/v1/matches, /reports      everything else
                │                   (blocked from the internet)       │
                ▼                                                     ▼
   ┌──────────────────────┐   results, reports, keys   ┌──────────────────────┐
   │ skyline-syndicate    │ ─────────────────────────▶ │ launcher             │
   │ (game server + page) │   http://launcher:3000     │ accounts, ranks, DB  │
   └──────────────────────┘     (internal network)     └──────────────────────┘
                │ voice tokens
                ▼
   voice.hardynetworks.net ──▶ livekit (host network, UDP 50000-60000)
```

* **Caddy** handles HTTPS for every site and sends `/play/<game id>/` to that game's
  container, with the prefix stripped, so each game serves its own pages at `/`.
* **One container per game.** Each game is a folder in `games/<id>/` with three files:
  `manifest.json` (library entry), `compose.yml` (its container) and `route.caddy`
  (its address). Plug-in games that run inside the launcher need no container
  (see [GAME_PLUGINS.md](GAME_PLUGINS.md)).
* **Games talk to the launcher over the internal Docker network.** Player tokens are
  checked against `http://launcher:3000/api/v1/jwks.json`, and results go to
  `http://launcher:3000/api/v1/matches`. Caddy refuses those two result addresses from
  the internet, and each result is still signed with the game's secret.
* **The game page is on the same site as the launcher**, so it calls `/api/v1/...`
  directly. No cross-site access needs to be opened.
* **LiveKit** (voice and video) is shared by every game. It needs its own DNS name
  because its connection doesn't work under a path, and runs on the host network
  for its UDP media ports.
* **Game code is built on the server** from a checkout of each game's repo, next to
  this folder.

## Folder layout on the server

```
/srv/games/
  Game-Launcher/      this repo: docker-compose.yml, Caddyfile, .env
  Acquire/            Skyline Syndicate's repo (built into the skyline-syndicate container)
  <Other-Game>/       one checkout per game
```

## First setup

1. **DNS:** `A` records for `games` and `voice` (hardynetworks.net) pointing at the server.
2. **Firewall:** TCP 80 and 443, UDP 443, and for voice TCP 7881 and UDP 50000-60000.
   Keep TCP 7880 closed (Caddy reaches LiveKit on the server itself).
3. **Code:**
   ```bash
   mkdir -p /srv/games && cd /srv/games
   git clone https://github.com/Clasic-Board-Games/Game-Launcher.git
   git clone https://github.com/Clasic-Board-Games/Acquire.git
   cd Game-Launcher && cp .env.example .env
   ```
4. **Secrets in `.env`:** fill `LIVEKIT_API_SECRET` and `GAME_RESULT_SECRET_SKYLINE_SYNDICATE`
   (`openssl rand -hex 32` for each). That one file feeds every container.
   Then turn the optional parts on: `COMPOSE_PROFILES=voice,skyline-syndicate`.
   Voice and each game container only start when their name is in `COMPOSE_PROFILES`,
   so with it empty you still get a working launcher and Caddy (handy for a first
   deploy, or before a game's checkout and secret exist).
5. **Start:** `docker compose up -d --build`, then open https://games.hardynetworks.net.

## Updating

| What | Command (in `Game-Launcher/`) |
| --- | --- |
| Everything | `git pull && git -C ../Acquire pull && docker compose up -d --build` |
| Just one game | `git -C ../Acquire pull && docker compose up -d --build skyline-syndicate` |
| Logs for one game | `docker compose logs -f skyline-syndicate` |

A game's results wait on its own volume until the launcher confirms them, so
restarting either side never loses a result. Tables in progress end when a game's
container restarts, so update when nobody is mid-game.

## Adding another game

```bash
npm run new-game -- card-castle --name "Card Castle" --port 3000 --repo ../Card-Castle
```

That makes `games/card-castle/` (manifest, compose service, route), adds it to
`docker-compose.yml`, and prints the secret line for `.env`. Then:

1. Add the printed `GAME_RESULT_SECRET_CARD_CASTLE=...` line to `.env`, and add
   `card-castle` to `COMPOSE_PROFILES` there (for example `COMPOSE_PROFILES=voice,skyline-syndicate,card-castle`).
2. `git clone` the game's repo to `../Card-Castle`.
3. Edit `games/card-castle/manifest.json` (players, stats, ladders).
4. Commit the new folder, then on the server: `git pull && docker compose up -d --build`.

The game then shows in the library and opens at `https://games.hardynetworks.net/play/card-castle/`.

**What the game's repo must provide:**

* A `Dockerfile` whose container serves both the game's web page and its server on one
  port, at `/`. Pages must use relative links (it's served under `/play/<id>/`), and
  any WebSocket address should come from the page's own address.
* The launcher contract in [LAUNCHER_SYNC.md](LAUNCHER_SYNC.md): read the `#lt=` token, call
  `/api/v1/...` on the same site, verify tokens with `LAUNCHER_JWKS_URL`, and post signed
  results to `LAUNCHER_API_URL` + `/v1/matches`.
* Anything it must keep (results not yet sent) under `/data`.

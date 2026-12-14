# Hosting games on the launcher's server

Everything runs on one Docker server, from this folder's `docker-compose.yml`:

```
                         games.hardynetworks.net (HTTPS, Caddy)
                ┌───────────────────────┼───────────────────────────┐
   /play/skyline-syndicate/*        /api/v1/matches, /reports      everything else
   /play/low-tide/*
                │                   (blocked from the internet)       │
                ▼                                                     ▼
   ┌──────────────────────┐   results, reports, keys   ┌──────────────────────┐
   │ skyline-syndicate    │ ─────────────────────────▶ │ launcher             │
   │ (game server + page) │   http://launcher:3000     │ accounts, ranks, DB  │
   └──────────────────────┘     (internal network)     └──────────────────────┘
                │ voice tokens
                ▼
   voice.hardynetworks.net ──▶ livekit (TCP 7881 + UDP 7882 for media)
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
  because its connection doesn't work under a path. Caddy reaches it on the Docker
  network; media goes straight to it on TCP 7881 and UDP 7882.
* **Game code is built on the server** from a checkout of each game's repo, under
  `game-src/` inside this folder. `scripts/setup.sh` makes and updates the checkouts.

## Folder layout on the server

The launcher can be cloned anywhere (for example `~/Game-Launcher`). Game code is
checked out **inside** it, under `game-src/` (ignored by git), so Docker's builder
never needs access outside the folder:

```
Game-Launcher/
  docker-compose.yml, Caddyfile, .env
  games/skyline-syndicate/      manifest.json, compose.yml (has a "# source:" line), route.caddy
  game-src/skyline-syndicate/   checkout of the Acquire repo (made by scripts/setup.sh)
  games/low-tide/               the same three files for Low Tide
  game-src/low-tide/            checkout of the skyjo repo
```

## First setup

1. **DNS:** `A` records for `games` and `voice` (hardynetworks.net) pointing at the
   server's public IP. Both addresses in `.env` must be names, not IPs: HTTPS
   certificates and the browser's secure voice connection need a name.
2. **Firewall:** TCP 80 and 443, UDP 443, and for voice TCP 7881 and UDP 7882. Docker
   opens these on the server itself; if your VPS provider has its own firewall in its
   control panel, open them there too.
3. **Code and start:**
   ```bash
   git clone https://github.com/Clasic-Board-Games/Game-Launcher.git
   cd Game-Launcher
   ./scripts/setup.sh
   ```
   The script makes `.env` (adding any setting it's missing), fills in every secret
   with a random value, turns on voice and every game in `COMPOSE_PROFILES`, checks out
   each game into `game-src/`, checks DNS, and runs `docker compose up -d --build`.
   Run it again any time; it only fills in what's missing.
4. Open https://games.hardynetworks.net and make the family's parent account.

`COMPOSE_PROFILES` in `.env` decides which optional parts run (`voice`, and each game
id). Remove one to run without it; the launcher and Caddy always run.

## Updating

**Normally nothing to do:** the updater follows `main` of the launcher and every game and
puts merges live by itself, waiting for tables to finish and rolling back if a new
version doesn't answer. Status and buttons on `/admin/updates`. See
[AUTO_UPDATE.md](AUTO_UPDATE.md).

By hand:

| What | Command (in `Game-Launcher/`) |
| --- | --- |
| Everything | `./scripts/setup.sh --update` (pulls the launcher and every game, then rebuilds) |
| Just one game | `git -C game-src/skyline-syndicate pull && docker compose up -d --build skyline-syndicate` |
| Logs for one game | `docker compose logs -f skyline-syndicate` |

**"additional privileges requested: pass --allow=fs.read=.."**: newer Docker Compose
builds with Bake, which refuses to read a build folder outside the launcher folder.
It happens when a game's code is outside (for example the old `../Acquire`). Fix: run
`./scripts/setup.sh` so the code is under `game-src/` (then delete the old checkout), or
run `COMPOSE_BAKE=false docker compose up -d --build`.

A game's results wait on its own volume until the launcher confirms them, so
restarting either side never loses a result. Tables in progress end when a game's
container restarts, so update when nobody is mid-game.

## Adding another game

On your computer, in the launcher repo:

```bash
npm run new-game -- card-castle --name "Card Castle" --port 3000 \
  --repo https://github.com/Clasic-Board-Games/Card-Castle.git --ref main
```

That makes `games/card-castle/` (manifest, compose service with a `# source:` line,
route) and adds it to `docker-compose.yml`. Edit the manifest (players, stats,
ladders) and commit. Then on the server:

```bash
git pull && ./scripts/setup.sh
```

(With auto-update on, merging that commit to `main` is enough: the updater runs those
steps itself. See [AUTO_UPDATE.md](AUTO_UPDATE.md).)

The script checks out the game into `game-src/card-castle`, makes its result secret,
adds it to `COMPOSE_PROFILES` and starts it. The game then shows in the library and
opens at `https://games.hardynetworks.net/play/card-castle/`.

(No Node.js on your computer? Run the generator with Docker:
`docker run --rm -v "$PWD":/w -w /w node:22-alpine node scripts/new-game.js card-castle`.)

**What the game's repo must provide:**

* A `Dockerfile` whose container serves both the game's web page and its server on one
  port, at `/`. Pages must use relative links (it's served under `/play/<id>/`), and
  any WebSocket address should come from the page's own address.
* The launcher contract in [LAUNCHER_SYNC.md](LAUNCHER_SYNC.md): read the `#lt=` token, call
  `/api/v1/...` on the same site, verify tokens with `LAUNCHER_JWKS_URL`, and post signed
  results to `LAUNCHER_API_URL` + `/v1/matches`.
* Anything it must keep (results not yet sent) under `/data`.

## Voice troubleshooting

"could not establish signal connection: Failed to fetch" means the browser couldn't
reach `https://VOICE_ADDRESS`. Check, on the server:

```bash
grep -E '^(VOICE_ADDRESS|COMPOSE_PROFILES)=' .env   # a name like voice.hardynetworks.net, and "voice" in the profiles
getent hosts voice.hardynetworks.net                 # must print this server's public IP
docker compose ps livekit                            # must be running
curl -s https://voice.hardynetworks.net/; echo       # must print OK
docker compose logs --tail=50 caddy livekit          # certificate or connection errors
```

* No DNS record: add an `A` record for `voice` pointing at the server, wait a few
  minutes, then `docker compose restart caddy` so it fetches the certificate.
* livekit not running: add `voice` to `COMPOSE_PROFILES` and run `./scripts/setup.sh`.
* Connects but nobody hears anyone: open TCP 7881 and UDP 7882 in the VPS provider's firewall.


# External games: launcher sync

Most games here are plug-ins that run inside the launcher (see [GAME_PLUGINS.md](GAME_PLUGINS.md)).
An **external game** runs on its own server and website, with its own lobby, and uses the
launcher only for accounts, settings, ranks and results. Skyline Syndicate (the
[Acquire repo](https://github.com/Clasic-Board-Games/Acquire)) is the first one.

The contract both sides follow is the game's
[`docs/launcher-sync.md`](https://github.com/Clasic-Board-Games/Acquire/blob/build/real-game/docs/launcher-sync.md).
This page says how the launcher implements it and how to connect the two.

## How it fits together

1. A player signs in to the launcher and presses **Play**. The launcher signs a player token
   (ES256 JWT, 1 hour: `sub` = player id, `name`, `aud` = game id, `iss`, `fam` = family id) and
   opens `<game url>/#lt=<token>`.
2. The game checks the token against the launcher's public keys at `/api/v1/jwks.json`, and its
   page calls the launcher (Bearer token) for settings, stats and leaderboards.
3. When a match ends, the game server posts a signed result to `/api/v1/matches`. The launcher
   rates it with OpenSkill and replies with the rating changes. A repeated `matchId` gets the
   first reply back and is never counted twice.

## Endpoints (all under `/api/v1`)

| Call | Who calls it | What it does |
| --- | --- | --- |
| `GET /jwks.json` | game server | Public keys for player tokens |
| `POST /games/:game/token` | game page, Bearer | New token before the old one expires |
| `GET /me` | game page, Bearer | `{ id, displayName, color, role }` |
| `GET` / `PUT /me/settings?game=` | game page, Bearer | `{ shared, game }`; PUT merges, unknown keys are kept. A token only reaches its own game's settings |
| `GET /me/stats?game=` | game page, Bearer | Ladders, overall, casual record, last 25 matches |
| `GET /leaderboards/:game/:ladder` | game page, Bearer | Family leaderboard for one ladder |
| `GET /leaderboards/all/overall` | game page, Bearer | Family-wide rank across all games |
| `POST /matches` | game server, signed | Match result (schema 1) |
| `POST /reports` | game server, signed | A player report; stored in the `reports` table |

The launcher's own page also has `POST /api/games/:id/launch` (signed-in cookie) which returns the
URL with the token, and `GET`/`PUT /api/me/settings` for the shared voice settings on **Your profile**.

**Ratings.** OpenSkill (Plackett-Luce), shown as `1200 + 40 × (mu − 3σ)`. Each external game ranks
on its own ladders (`"<game>:<ladder>"`) plus one family-wide `overall` rank. Ratings move only for
ranked matches with at least two people; bots never count; anyone who left early is rated last.
Casual matches add a win or loss to the casual record. Ranked matches of plug-in games (Dice Dash,
Tic-Tac-Toe) also move the `overall` rank, so it really is one rank for the whole family. The
launcher's own leaderboard and profile cards show the game's `primaryLadder`.

**Player ids.** `sub` is the launcher's user id as a string (`"12"`). Results must send that same
string as `playerId`. A result seat with an id the launcher doesn't know is kept in the match
summary but not recorded.

## Adding an external game

`games/<id>/manifest.json` with an `external` block and (usually) `openskill` ranking. No
`server.js` or `client/`:

```jsonc
{
  "id": "skyline-syndicate", "name": "Skyline Syndicate", "status": "beta",
  "external": { "url": "" },            // or set GAME_URL_SKYLINE_SYNDICATE
  "ranking": { "type": "openskill", "label": "Classic rating",
    "ladders": [ { "key": "classic", "label": "Classic" }, { "key": "quick", "label": "Quick" } ],
    "primaryLadder": "classic" },
  "stats": [ { "key": "finalCash", "label": "Best final cash", "aggregate": "max", "format": "money" } ]
}
```

The game is listed but not playable until its URL is set.

## Connecting Skyline Syndicate

On the **launcher** (`.env`, picked up by `docker-compose.yml`):

| Variable | Value |
| --- | --- |
| `GAME_URL_SKYLINE_SYNDICATE` | Where the game's web client is served, e.g. `https://skyline.hardynetworks.net` |
| `GAME_RESULT_SECRET_SKYLINE_SYNDICATE` | A long random string (`openssl rand -hex 32`); the same value goes on the game server |
| `LAUNCHER_ISSUER` | Optional. Default `family-game-launcher` |
| `GAME_ORIGINS` | Optional. Extra origins allowed to call the API (comma separated), e.g. `http://localhost:5173` for local testing |

On the **game server** (Fly secrets or its `.env`):

| Variable | Value |
| --- | --- |
| `LAUNCHER_API_URL` | `https://games.hardynetworks.net/api` |
| `LAUNCHER_JWKS_URL` | `https://games.hardynetworks.net/api/v1/jwks.json` |
| `LAUNCHER_ISSUER` | `family-game-launcher` (or what you set above) |
| `LAUNCHER_AUDIENCE` | `skyline-syndicate` |
| `LAUNCHER_RESULT_SECRET` | Same value as `GAME_RESULT_SECRET_SKYLINE_SYNDICATE` |
| `LAUNCHER_JWT_SECRET` | Leave empty (the launcher uses JWKS, not a shared secret) |

The game's **web client** needs `VITE_LAUNCHER_API=https://games.hardynetworks.net/api` (see its
`packages/client/.env.example`).

The signing key is created on first start and kept in the database (`signing_keys`), so back up
the database file as usual. If it is lost, players just reopen the game from the launcher.

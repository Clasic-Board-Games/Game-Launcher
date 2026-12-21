# Car screens (offline car games)

Families can play some games on their car's touch screen with no internet: the car media player
([BackseatCinema](https://github.com/ReelForge-stream/BackseatCinema)) runs small "car builds" of the games, the
kids pass the screen around, and finished games come back here when the car is online. Car games count for
history, casual wins and losses, XP, quests and badges. They never change ranks and never pay casino chips,
because nobody online can check them.

BackseatCinema's own side (the Games tab, saving, the turn cover and the car SDK a car build uses) is in its
`docs/CAR_GAMES.md`.

## For parents

**Family → Car screens → Add a car** shows a 6-character code (10 minutes, one use) and this site's address. In the
car: Grown-ups → *Car games* → *Connect to the game site*, type both. The car shows up in the list with when it
was last online; *Disconnect* stops its token working. A family can have up to 10 cars.

## Where car builds come from: `car-games.json`

```json
{ "games": [ { "id": "pipstorm", "repo": "Clasic-Board-Games/yahtzee", "ref": "main", "path": "car" } ] }
```

- `id` is the launcher game id (it must also be in `games.json` or `games/`, or the car isn't offered it).
- `repo` is `owner/name` on GitHub (or a local folder, or a git URL), `ref` the branch, `path` the folder.
  Set `"enabled": false` to stop offering one.
- The launcher fetches every entry on start (after 5 seconds) and every 6 hours into `<data>/car-games/`, so a
  game's merge to main reaches cars without rebuilding the launcher. `npm run cars:sync` does it by hand.
  `CAR_GAMES_REFRESH=0` turns the timer off. For private repos set `GITHUB_TOKEN`.
- A build's version is the first 16 hex characters of a sha256 over its files, so cars download it again only when
  something changed. Dotfiles are skipped; at most 300 files of 20 MB each.

### Making a car build

A folder (`car/` in the game repo) with `car.json`, `index.html` and what it loads. It uses the game's own rules
package, bundled into one `game.js`, and the car SDK at `/ui/car-sdk.js`. The Colyseus games share a small kit
(`car/src/kit.ts`: save after every move, robots, the turn cover, the result) and build with `npm run build:car`
(esbuild); CI runs `npm run typecheck:car` and checks the committed `car/game.js` is current. `car/README.md` in
any of them is the short version.

Car builds today: Kingdom Keys, Sugar Trail, Pipstorm, Last Card, Warcrown, Tessera, Low Tide and Rebound Rush.

## API

Parent, signed in:

| | |
|---|---|
| `GET /api/cars` | this family's cars and the car games |
| `POST /api/cars/code` | `{ code, expiresAt, address }` |
| `DELETE /api/cars/:id` | disconnect a car |

The car, with `Authorization: Bearer <token>` from pairing:

| | |
|---|---|
| `POST /api/car/pair` | `{ code, name }` → `{ token, carId, family }`. No token yet; 10 tries per address per 10 minutes. |
| `GET /api/car/catalog` | `{ family, players: [{ id, name, color, role, hubUserId }], games: [{ id, name, version, files: [{ path, size, sha256 }], ... }] }` |
| `GET /api/car/files/:game/:version/<path>` | one file of a build (404 once the version is gone: sync again) |
| `POST /api/car/results` | one finished game (below). Idempotent per car and `matchId`: sending it again returns the first reply. |

Result body:

```json
{ "schema": 1, "matchId": "k3j9...", "game": "pipstorm", "startedAt": "2026-12-18T15:02:11Z", "endedAt": "2026-12-18T15:24:40Z",
  "endReason": "Milo scored 241", "rounds": 13,
  "seats": [ { "name": "Milo", "playerId": 12, "kid": "<family hub id>", "place": 1, "stats": { "finalScore": 241 } },
             { "name": "Robo", "bot": true, "botLevel": "normal", "place": 2 } ] }
```

Players are matched within the car's family by `playerId`, then Family Hub id, then name. The match is stored
unranked (`options.car = true`, summary text "In the car · …"), each player's stats get `car: 1`, and XP is
recorded with ref `car:<carId>:<matchId>`. The reply lists who was recorded and any XP gained.

Tables: `cars` (token stored as a sha256), `car_pair_codes`, `car_results`.

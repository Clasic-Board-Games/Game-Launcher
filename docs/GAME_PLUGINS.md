# How a game plugs into the launcher

A game is a folder in `games/` with three parts:

```
games/my-game/
  manifest.json     what the game is, its options, stats, ranking and leaderboard
  server.js         the rules (runs on the server, holds the real game state)
  client/
    index.html      what players see (runs full screen inside the launcher)
    ...             any other files the page needs (js, css, images)
  assets/           optional: icon and cover art named in the manifest,
                    served at /game-assets/my-game/
```

Restart the server and the game appears in the library. Nothing in the launcher
changes. A game can also live in its own repository: see
[Each game in its own repository](#each-game-in-its-own-repository-recommended). [`examples/dice-dash`](../examples/dice-dash) is the reference example to copy.

The launcher does the rest: accounts, invites, the lobby and room codes, seating,
turn-by-turn networking, reconnecting, full-screen mode, storing results,
rankings, leaderboards and profiles. The game never touches the database,
sockets or accounts.

```
 player's browser                     server
┌───────────────────────────┐        ┌──────────────────────────────────────┐
│ launcher page             │ socket │ launcher (rooms.js)                  │
│  ┌──────────────────────┐ │◀──────▶│  holds room + game state             │
│  │ your client page     │ │        │  calls your server.js:               │
│  │ (frame, full screen) │ │        │    setup / move / view / result      │
│  │ Launcher.connect()   │ │        │  stores result ──▶ stats + rankings  │
│  └──────────────────────┘ │        └──────────────────────────────────────┘
└───────────────────────────┘
```

## 1. `manifest.json`

```jsonc
{
  "id": "my-game",                 // must match the folder name; lower-case, digits, dashes
  "name": "My Game",               // shown in the library
  "version": "0.1.0",
  "status": "beta",                // "live", "beta" (shown as Family beta) or "coming-soon" (listed, not playable)
  "tagline": "One line for the library hero.",
  "playsLike": "the classic Uno",  // finishes "Plays like ..." on the sign-in page and game page; plain words, never another company's logo or art
  "searchNames": ["Uno"],          // other names people might type in the library search (nicknames, other spellings), up to 12
  "showcase": true,                // optional; false keeps a family-only game off the public sign-in page
  "description": "A paragraph for the game page.",
  "category": "Card game",
  "shelf": "card",                 // library type tab: board, card, dice-tile, two-player, party, kids or casino
  "tags": ["kid-friendly"],        // library filters: "co-op", "kid-friendly" (or an empty list)
  "players": { "min": 2, "max": 6 },
  "durationMinutes": 30,
  "ages": "8+",
  "icon": "assets/icon.svg",       // optional square icon (512 px or SVG), shown next to the name
  "banner": "assets/banner.jpg",   // optional wide art (24:7, about 2400 x 700) across the top of the game page
  "cover": {                       // the library card, the featured hero and the game page banner
    "image": "assets/cover.jpg",   // optional 16:9 art, about 1600 x 900; keep the subject in the middle
    "position": "center 38%",      // optional CSS background-position for the crop (cards are about 2:1)
    "colors": ["#1D4ED8", "#B91C1C", "#15803D"]   // stripes shown while the image loads, or when there is none
  },
  // Optional. A game played in fixed teams: see "Team games" in LAUNCHER_SYNC.md.
  // "teams": { "size": 2 },
  // Optional. "portrait" for a game held upright on a phone, "any" for one that plays upright and sideways; the rest turn sideways in full screen.
  // "phone": "portrait",

  "server": "server.js",           // default
  "client": "client/index.html",   // default; the whole client/ folder is served

  // Room settings the host can change in the lobby. Passed to setup() as options.
  "options": [
    { "key": "target", "label": "Play to", "type": "select", "default": 50,
      "choices": [ { "value": 30, "label": "30 points" }, { "value": 50, "label": "50 points" } ] },
    { "key": "hideHands", "label": "Hide hands from spectators", "type": "boolean", "default": true }
  ],

  // Every stat your result() reports per player, and how the launcher totals it across games.
  "stats": [
    { "key": "points",   "label": "Points scored", "aggregate": "sum" },
    { "key": "bestTurn", "label": "Best turn",     "aggregate": "max" },
    { "key": "cash",     "label": "Best cash",     "aggregate": "max", "format": "money" }
  ],

  // How this game ranks players. Each game has its own pool; there is no shared rating.
  "ranking": { "type": "elo", "label": "My rating", "start": 1000, "k": 32,
    "description": "Shown on profiles under the game name",
    "tiers": [ { "min": 0, "name": "Rookie", "color": "#F5DCCB", "textColor": "#7C2D12" },
               { "min": 1100, "name": "Pro",  "color": "#DBEAFE", "textColor": "#1E3A8A" } ] },

  // Columns on the game's family leaderboard, in order.
  "leaderboard": { "columns": ["rank", "score", "played", "wins", "winRate", "stat:bestTurn"], "sortBy": "score" },

  // Stats shown on each player's profile card for this game.
  "profileStats": ["stat:points", "stat:bestTurn"],

  // Totals across the whole family on the game page.
  "familyTotals": [ { "stat": "points", "aggregate": "sum", "label": "Points by everyone" } ]
}
```

**Stat aggregates:** `sum`, `max`, `min`, `avg`, `last`, `count` (how many games the value was truthy).
**Stat formats:** `number` (default), `money`, `percent`, `duration` (seconds).

**Ranking types:**

| `type` | Score comes from | Good for |
| --- | --- | --- |
| `elo` | The launcher updates an Elo-style rating from finishing places (`start`, `k`). Works for 2+ players. | Competitive games |
| `stat` | The total of one stat (`"stat": "xp"`), using that stat's aggregate. Never goes down. | XP and levels, collecting stars |
| `openskill` | OpenSkill on one or more `ladders`, used by external games ([LAUNCHER_SYNC.md](LAUNCHER_SYNC.md)). | Games with their own server |
| `reported` | Your `result()` sends `rankDelta` for each player, added to their score (`start` is the first score). | A game with its own scoring formula |

Players see one launcher-wide set of ranks (Iron 4 to Challenger, [RANKS.md](RANKS.md)); `"badges": false` turns it off for a game.
Display: `tiers` turns a score into a title (highest `min` the score reaches);
`levelEvery: 100` shows "Level N". Use either, both, or neither (then the
number is shown).

**Leaderboard columns:** `rank` (title/level badge), `score`, `played`, `wins`,
`winRate`, `lastPlayed`, or `stat:<key>` for any stat you declared. `sortBy` is
`score` (default), `wins` or `stat:<key>`. The server refuses to load a
manifest that names a stat it doesn't declare, so typos show up straight away
in the server log.

Only ranked rooms change scores. Unranked rooms still count toward played,
wins and stats.

## 2. `server.js`: the rules

A CommonJS module that exports four functions (plus an optional `turn`). They
are plain functions over a JSON-serialisable state object.

```js
// players: [{ id, name, color, seat }] in seat order. options: the lobby settings.
// random: use this instead of Math.random (makes tests repeatable).
function setup({ players, options, random }) { return state; }

// What one player is allowed to see. playerId is null for a spectator.
// Hide secret things here (hands, the draw pile, other players' cash).
function view(state, playerId) { return { ... }; }

// Apply one move from a player. Throw new Error('Friendly reason') to reject it;
// the player's page gets the message. You may change `state` in place and return it.
// The launcher passes a copy, so a move that throws halfway changes nothing.
function move(state, playerId, move, { random }) { return state; }

// null while the game is running. When it's over, the match result:
function result(state) {
  return {
    summary: { text: 'Mom won by 12 points.' },   // optional, shown in history
    players: [
      { id: 7, place: 1, stats: { points: 50, bestTurn: 18 } },
      { id: 3, place: 2, stats: { points: 38, bestTurn: 22 }, rankDelta: -4 },  // rankDelta only for "reported" ranking
    ],
  };
}

// Optional: whose turn it is, so the launcher's top bar can say "Your turn".
function turn(state) { return state.order[state.current]; }

module.exports = { setup, view, move, result, turn };
```

Rules for `result()`:

* Every seated player should appear once. `place` starts at 1. Ties share a place.
  Everyone with the best place counts as a winner.
* `stats` keys should match the manifest's `stats`. Anything else is stored but not shown.

State lives in memory on the server while the game runs, so a player who
refreshes or loses connection comes straight back into the game.

## 3. `client/index.html`: what players see

Your page runs in a full-screen frame. Include the SDK and connect:

```html
<script src="/sdk/launcher-sdk.js"></script>
<script>
  const game = Launcher.connect({
    onState(view, ctx) {
      // view: what your server's view() returned for this player
      // ctx:  { you, spectator, room, options, ranked, players: [{id, name, color}], turn, over, result, seq }
      draw(view, ctx);
    },
    onError(message) { showError(message); },   // a move was rejected
  });

  rollButton.onclick = () => game.move({ type: 'roll' });   // returns a Promise
</script>
```

* Draw everything from `view` and `ctx`. Don't keep your own copy of the rules
  in the browser; the server is the referee.
* `onState` runs after every move by anyone. Just redraw.
* The launcher's top bar already shows the game name, room code, whose turn it
  is, Back to launcher and the results screen, so your page doesn't need them.
* Use the player's `color` from `ctx.players` for their pieces so they match the
  launcher.
* Keep it usable on a phone and with a keyboard (real `<button>`s).
* For quick design work you can open the page directly
  (`/games/my-game/client/index.html`) and pass `devState: { view, ctx }` to
  `connect()` to draw sample data.

## 4. Test it

* Unit-test `server.js` with `node:test` like `test/plugins.test.js` does: call
  `setup`, a few `move`s, then check `result`. Pass a fake `random` for repeatable dice.
* `npm test` also checks every bundled manifest loads.
* Then run `npm start`, host your game and play it in two browser windows.

## Each game in its own repository (recommended)

Every game can live in its own repo in the Clasic-Board-Games organisation.
The launcher pulls them in when it builds, from a list in
[`games.json`](../games.json):

```json
{
  "games": [
    { "repo": "Clasic-Board-Games/Acquire", "ref": "v0.3.0", "path": "." },
    { "repo": "Clasic-Board-Games/Some-Card-Game", "ref": "main", "path": "plugin" }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `repo` | `owner/name` on GitHub, a full git URL, or a local folder (handy while you build a game) |
| `ref` | A tag (best: the family plays a known version), a branch like `main`, or a commit |
| `path` | Folder inside the repo that holds `manifest.json`. `.` means the repo root |
| `enabled` | `false` keeps the entry but skips it |

Then:

```bash
npm run games:sync        # fetches each game into .games/<id>/
npm start                 # loads games/ and .games/
```

`npm run games:sync -- --only Clasic-Board-Games/Acquire` syncs just one. The
Docker build runs the sync for you, so a deploy always has the games named in
`games.json`. For private repos set `GITHUB_TOKEN` (locally) or pass it as a
build secret (`docker build --secret id=github_token,env=GITHUB_TOKEN .`).

A synced game replaces one in `games/` with the same `id`.

Games that run on their own server (Skyline Syndicate, from the Acquire repo)
are not synced: they connect as external games, see [LAUNCHER_SYNC.md](LAUNCHER_SYNC.md).

### What a game repo needs

```
Some-Game/                 (repo root, or the folder named by "path")
  manifest.json            id, name, players, options, stats, ranking, leaderboard
  server.js                the rules: setup, view, move, result (+ turn)
  client/
    index.html             the board; includes /sdk/launcher-sdk.js
    game.js, style.css...  anything else the page needs
  assets/                  optional: icon and cover art named in the manifest
  package.json             optional: npm dependencies for server.js (installed on sync)
  test/                    optional, recommended: tests for the rules
```

Everything else in the repo (art sources, notes, a standalone dev build) is
ignored by the launcher. To work on a game against a running launcher, point an
entry's `repo` at your local checkout (`"repo": "../Some-Game"`) and re-run
`npm run games:sync` after changes, or copy the folder straight into `games/`
while you iterate.

### Releasing a new version of a game

1. Tag the game repo (for example `v0.4.0`).
2. Change that game's `ref` in this repo's `games.json` and commit.
3. Redeploy. Results and stats are kept: they belong to the game's `id`, not its version.

Keep stat `key`s stable between versions. Renaming a stat starts its totals from zero.

## Checklist for a new game

- [ ] `manifest.json` with `id` = folder name, players, options, stats, ranking, leaderboard
- [ ] `server.js` exports `setup`, `view`, `move`, `result` (and `turn`)
- [ ] `view()` hides secret information for each player
- [ ] `result()` reports every seated player with a `place` and the declared stats
- [ ] `client/index.html` uses `Launcher.connect()` and `game.move()`
- [ ] Tests for the rules
- [ ] Original name and art (no trademarked names)
- [ ] `shelf` and `tags` set, so the game lands on the right library tab and filters (see "Library shelf and tags")
- [ ] `playsLike` names the classic it's modeled on, in plain words (the sign-in page lists every game with it)
- [ ] `inPerson` says how the real-life version is scored, or `false` if there isn't one ([IN_PERSON.md](IN_PERSON.md))
- [ ] `status` set to `beta` when the family can try it

## Library shelf and tags

The library (home page) sorts games into type tabs and lets players filter by how many are playing, how long they have, and what the game is good for. It reads these manifest fields:

| Field | What it does |
| --- | --- |
| `shelf` | The one type tab the game sits on: `board`, `card`, `dice-tile`, `two-player`, `party` (party, mystery and co-op table games), `kids` or `casino`. Without it the launcher guesses from `category` and `players`, but every bundled game sets it (a test checks) |
| `tags` | Extra filters: `co-op` (everyone wins or loses together) and `kid-friendly` (young kids can play it without help). An empty list is fine. Games tagged `kid-friendly` also show on the Kids tab |
| `players`, `durationMinutes` | The Playing and Time filters |
| `tv` | The TV mode filter and the Great on the TV shelf |
| `playsLike`, `searchNames` | Search matches the game's name, the game it plays like and every search name, ignoring case, spaces and punctuation, with 4 matching four ("Uno" finds Last Card, "Cluedo" and "connect 4" work too). Every bundled game sets `searchNames` (a test checks) |

Shelves like Keep playing, Your favorites, Family favorites this month and the family pick of the week come from play history, not the manifest (`GET /api/library`, server/library.js).

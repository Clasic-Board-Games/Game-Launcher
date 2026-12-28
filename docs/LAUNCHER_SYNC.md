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
   opens `<game url>/#lt=<token>` in a frame below the launcher's header, so the
   launcher's menu stays on screen (the page is at `/game/<id>/play`). The game must
   allow being framed by the launcher's site (no `X-Frame-Options: DENY`, and any
   `frame-ancestors` must include the launcher). The frame allows microphone, camera,
   autoplay, clipboard and full screen.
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
| `GET /me` | game page, Bearer | `{ id, displayName, color, role, avatar, level, title, pinnedBadges, look, cosmetics, emotes }` (see [Levels and cosmetics](#levels-and-cosmetics)) |
| `GET` / `PUT /me/settings?game=` | game page, Bearer | `{ shared, game }`; PUT merges, unknown keys are kept. A token only reaches its own game's settings |
| `GET /me/stats?game=` | game page, Bearer | Ladders, overall, casual record, last 25 matches |
| `GET /leaderboards/:game/:ladder` | game page, Bearer | Leaderboard for one ladder: everyone on the site, rows carry `familyName`. `?scope=family` for the caller's family only |
| `GET /leaderboards/all/overall` | game page, Bearer | Overall rank across all games (same `scope` option) |
| `GET /ranks?ids=1,2,3` | game page, Bearer | Rank badges for the people at the table ([RANKS.md](RANKS.md)) |
| `POST /matches` | game server, signed | Match result (schema 1) |
| `POST /cup-match` | game server, signed | Who plays a team cup match, and its bracket ([Team games](#team-games-and-team-cups)) |
| `POST /reports` | game server, signed | A player report; stored in the `reports` table |

The launcher's own page also has `POST /api/games/:id/launch` (signed-in cookie) which returns the
URL with the token, and `GET`/`PUT /api/me/settings` for the shared voice settings on **Your profile**.

**Ratings.** OpenSkill (Plackett-Luce), shown as `1200 + 40 × (mu − 3σ)`. Each external game ranks
on its own ladders (`"<game>:<ladder>"`) plus one family-wide `overall` rank. Ratings move only for
ranked matches with at least two people; bots never count; anyone who left early is rated last.
Casual matches add a win or loss to the casual record. Ranked matches of plug-in games (Dice Dash,
Tic-Tac-Toe) also move the `overall` rank, so it really is one rank for the whole family. The
launcher's own leaderboard and profile cards show the player's badge, Iron 4 to Challenger ([RANKS.md](RANKS.md)).

**Stats.** Each seat's `finalCash`, `timedOutTurns` and every numeric key in its optional `stats` object
(Skyline sends `chainsFounded`, `mergersStarted`, `bonusesEarned`) are stored with the match. The game's
`manifest.json` decides which of them the launcher shows and how they are totalled. Players from different families can share a
table and a ranked result. A match is recorded when at least one site player played; bot-only tables are not recorded, and ratings only move for ranked tables with
two or more people.

**Player ids.** `sub` is the launcher's user id as a string (`"12"`). Results must send that same
string as `playerId`. A result seat with an id the launcher doesn't know is kept in the match
summary but not recorded.

## Who's at the table (invites and avatars)

When you invite a friend to an external game, they land at **your table** in the game's own lobby,
and everyone at the table sees them with their launcher avatar: first as *Invited*, then *On the way*,
then seated. This runs over `postMessage` between the game frame and the launcher page; the game
doesn't call any new endpoint. Each game repo has the same `packages/client/src/launcher-bridge.ts`.

| Message | From | What it means |
| --- | --- | --- |
| `{ fgl: 1, type: 'hello' }` | game | The game page started |
| `{ fgl: 1, type: 'table', table }` | game | `table = { id, name, status: 'waiting' \| 'playing' \| 'over', openSeats, host?, mode?, ladder? }` the player sits at, or `null`. Send `'over'` when a game ends and the player is still at the table, and `host: true` for the table's host. A game with several modes sends the one that's up as `mode` (its name) and `ladder` (its ladder key, if ranked): the TV's lobby shows both, with everyone's rank |
| `{ fgl: 1, type: 'invite' }` | game | Open the launcher's Friends drawer (the game's **Invite friends** button) |
| `{ fgl: 1, type: 'kicked', playerId }` | game | The host removed someone from the table. If they were a guest, their pass ends ([COUCH.md](COUCH.md)) |
| `{ fgl: 1, type: 'phone-menu', on }` | game | On phones: the game shows its own bar and menu, so the launcher puts its floating buttons (☰, friends, audio & video) away. `on: false` brings them back |
| `{ fgl: 1, type: 'phone-menu', ok }` | launcher | The answer. Without one (an older launcher), the game keeps clear of the corners |
| `{ fgl: 1, type: 'open', what }` | game | From the game's own menu: open the launcher's `'friends'` list or its `'menu'` (the top bar). Only while `phone-menu` is on |
| `{ fgl: 1, type: 'lobby', tableId, members, invites }` | launcher | The family's avatars, and who's invited to this table |

`members` and `invites` entries have `id` (the token's `sub`), `name`, `color`, `initial` and `avatar`
(a `data:image/svg+xml` picture of the launcher avatar). Invites also have `status`
(`sent`, `later`, `joined`, `declined`) and `invitedBy`. `GET /api/v1/me` returns `avatar` too.

The launcher passes the table on as presence (`presence:update` with `table`), so friends see
"In a Warcrown lobby · 1 seat open" with a **Join** button, and an invite to that game carries the
table id. Accepting opens `/game/<id>/play?join=<table>`, which opens the game at
`<game url>/#lt=<token>&join=<table>`; the game joins that table as soon as its lobby connects.
Once the invited friend sits down, their invite turns `seated` and drops off the list.

## Couch play: TV, watching and saved seats

See [COUCH.md](COUCH.md). Two more hash values can arrive with `#lt=<token>`:

- `&watch=<table>`: join that table as a **spectator** (never a seat, never anyone's hand). A friend's
  **Watch** button opens this, and so does a paired TV. Games opt in with `"watch": true` in the manifest.
- `&tv=1`: this is a TV across the room. Show the shared board big (add a `tv-mode` class to `<body>`),
  hide controls, and leave hands on the phones. Games opt in with `"tv": true`. The TV's token has
  `sub` = `tv-<n>` and no account; `GET /api/v1/me` answers for it with `role: 'tv'`.

A dropped player's seat waits **5 minutes** (Cade, 2026-12-17) before a bot covers it.

## Team games and team cups

For a game played in fixed teams, like Chalkline (2v2 pool). Its manifest has `"teams": { "size": 2 }`.

- **Results.** Every seat in a ranked result needs `team` (0, 1, ...), and partners share a `place`. Partners are
  rated as a team and get the same rank points ([RANKS.md](RANKS.md)). It only counts as ranked when people played on
  at least two teams.
- **Cups.** People sign up alone and the launcher draws the teams ([TOURNAMENTS.md](TOURNAMENTS.md)). **Play now** opens
  the game with `&cup=<match id>` after `#lt=<token>`. Keep one table for each match id: the first person there opens
  it, and everyone else in the match lands at the same one. Put `"cupMatch": "<match id>"` in the result.
- **Who plays.** The game server asks, signed like a result:

```
POST /api/v1/cup-match   { "matchId": "42" }
200 { "cup": { "id": "7", "name": "Friday Cup", "status": "running" }, "matchId": "42", "roundName": "Semifinals",
      "rounds": ["Semifinals", "Final"],
      "matches": [ { "id": "42", "round": 0, "pos": 0, "a": { "name": "Ana & Teo", "players": [ { "id": "12", "name": "Ana" }, ... ] },
                     "b": null, "winner": null, "score": "" } ] }
404 { "error": "..." }   // not a team cup match of this game
```

  `round` is an index into `rounds`, `winner` is `"a"`, `"b"` or null, and a match with nobody on one side has
  `bye: true`. A team with fewer players than its size gets computer partners.

## Audio & video (one settings page for every game)

Players set their microphone, speakers, camera, volumes and voice options once, on the launcher's
**Audio & video** page (`/settings/audio-video`, linked from Your profile). During play the same
settings open as a pop-up from the gear button in the top bar, or the gear bubble in full screen.
Games don't keep their own copies; they read these and apply changes live, even mid-call.

| Setting | Where it's kept | Notes |
| --- | --- | --- |
| `micId`, `speakerId`, `camId` | this browser only (`localStorage` `fgl-av-device`) | Device ids differ per computer. `''` = system default. Old per-game picks (`ss-device`, `ih-device`, …) are taken over once. |
| `speakerVolume`, `gameVolume`, `micVolume` (0–100) | account (`user_settings` scope `shared`) | `speakerVolume` = voice chat, `gameVolume` = the game's own sounds. |
| `noiseSuppression`, `echoCancellation`, `autoGainControl` | account | Passed to the browser's mic capture. |
| `pushToTalk`, `pttKey` | account | `pttKey` is a `KeyboardEvent.code` (`Space`, `KeyV`, …). |
| `joinMuted`, `joinCamera` | account | Join a table's voice muted; turn the camera on when joining (games with cameras). |

How a game gets them (all games run on this site under `/play/<id>/`, so they share storage):

- At start: `localStorage` `fgl-av` holds the combined settings (the launcher writes it).
- Live: the browser's `storage` event, plus `{ fgl: 1, type: 'av', settings }` posted to the game frame
  when the game says `hello` and after every change.
- The game opens the pop-up with `{ fgl: 1, type: 'av-open' }` (outside the launcher it opens the page in a new tab).
- Fallback: `GET /api/v1/me/settings` → `shared` has the account settings (no device ids).

Game side: `packages/client/src/launcher-av.ts` (same file in every game repo) with `av.get()`,
`av.onChange()`, `av.open()` and `av.showSummary()`. The shared `voice.ts` reads it for LiveKit's
capture options, switches devices with `switchActiveDevice` and restarts the mic track when an option
changes, and handles the push-to-talk key. Keep `adaptiveStream: false` there (camera cards are painted
onto the 3D canvas, so LiveKit would pause them). Launcher side: `public/av.js`.

## Party voice (launcher-level calls)

Players can be in a launcher **party** (docs/PARTY.md): a voice call on the launcher page that keeps
going across pages and games. While a party is on, the party has the player's mic and the game's own
voice only listens. Messages between the launcher and the game frame (all `{ fgl: 1, ... }`):

| Direction | Message | Meaning |
| --- | --- | --- |
| launcher → game | `{ type: 'party', party: { active, name, tableVoice } }` | Sent on `hello` and on every change. `active` only while the call is really connected. |
| game → launcher | `{ type: 'party-voice', inTable }` | The game joined (`true`) or left (`false`) its own voice room. Leaving hands the mic back to the party. |
| game → launcher | `{ type: 'party-table-voice', on }` | The player tapped the game's mic: talk at this table instead (the launcher pauses the party mic and answers with `tableVoice: true`). |
| game → launcher | `{ type: 'party-ptt', down }` | The talk key or a hold-to-talk button while the party has the mic (key presses inside the frame never reach the launcher). |

Game side: `launcher-av.ts` (`av.party()`, `av.partyHasMic`, `av.onParty()`, `av.useTableVoice()`) and
`voice.ts` (keeps the mic off while `av.partyHasMic`; its `setMic(true)` from a MIC button asks for table
voice). The shared `av-dock.ts` shows **MIC: PARTY**. Same files in every game repo.

## Turn alerts (your-turn sounds)

Every turn-based game tells the launcher whose turn it is, and the **launcher** plays the sound, so
one set of settings works in every game. The settings sit with the others on the Audio & video page
(section "Turn alerts") and are saved in the account (`user_settings` scope `shared`):

| Setting | Default | Meaning |
| --- | --- | --- |
| `turnSounds` | `true` | Off mutes every turn alert. |
| `turnVolume` (0–100) | `70` | Multiplied by `gameVolume`. |
| `turnPack` | `'chime'` | Your-turn sound: `chime` (Bell chime), `marimba`, `arcade`, `knock`. |
| `turnOthers` | `'off'` | Someone else's turn: `off` (silent), `tick` (soft note), `name` (reads "Grandpa's turn"). |
| `turnNames` | `false` | Also say "Your turn" out loud. |
| `turnVibrate` | `true` | Short double buzz on your turn (phones that allow it; not iPhone). |
| `turnBlink` | `true` | While the tab is hidden, blink its title, plus a notification if the player allowed them. |
| `turnNudge` | `15` | Seconds before the chime plays again, softer, if it is still your turn (`0`, `15`, `30`, `60`). |

The game sends `{ fgl: 1, type: 'turn', turn: { key, isMe, name, names } }` when a new turn starts, and
`turn: null` when nobody is taking a turn (lobby, game over). `key` must change for every new turn
(seat plus a turn counter), so a player going twice in a row hears the chime again. `names: true` makes a
kids' game read names out loud even when the player hasn't switched that on (Sugar Trail does).
Game side: `packages/client/src/launcher-turn.ts` (same file in every game repo), `turnAlerts.report()`
called from the table's render; repeats are ignored. Launcher side: `public/turn-alerts.js`.

## Levels and cosmetics

Every finished game earns site-wide XP (details in [PROGRESS.md](PROGRESS.md)). Games don't have to do anything
for that: the launcher reads the result you already send to `POST /matches`. Send `leftEarly: true` on a seat for
someone who left (they get no XP) and keep `startedAt`/`endedAt` honest (XP counts minutes played, up to 30).
The `POST /matches` reply now has an `xp` list (`playerId`, `gained`, `level`, `levelsReached`, `breakdown`) if you
want to show it; the launcher shows its own XP toast and level-up either way. Casino rounds sent to
`POST /casino/settle` earn 5 XP each (300 a day at most, never by bet size).

`GET /me` also tells a game what the player picked in the Locker:

```json
{
  "level": 12, "title": "Rookie", "pinnedBadges": ["first-win"],
  "look": { "avatar": "fox", "frame": "bronze", "frameColor": null },
  "avatar": "data:image/svg+xml;...",
  "cosmetics": {
    "table-theme": { "id": "table-theme:space", "name": "Space Station", "art": { "t": "theme", "c": ["#0B1024", "#1E293B", "#64748B", "#22D3EE"] } },
    "card-back": { "id": "card-back:moon", "name": "Moonlit", "art": { "t": "cardback", "p": "moon" } },
    "dice": { ... }, "pawn": { ... },
    "casino-felt": { ... }, "casino-chips": { ... }, "casino-dice": { ... }, "casino-back": { ... },
    "game": { "id": "game-kingfall:marble", "name": "Marble", "art": { "t": "chess", "a": ["#F8FAFC", "#334155", "#E5E7EB", "#64748B"] } }
  },
  "emotes": [{ "icon": "smile", "text": "Nice!" }]
}
```

- `GET /looks?ids=1,2,3` (player token, up to 20 ids) returns the same fields for other players, keyed by id, so a
  game can draw everyone's card backs, dice and pieces. A shared client helper, `cosmetics.ts`, is in every game repo.
- `avatar` is now the animated avatar (with frame) when the player picked one. It's still a data URL for `<img>`.
- `cosmetics.game` is this game's own item (see `GAME_ITEMS` in `server/rewards-catalog.js`), present only for
  games that have one. The table theme and casino felt are the host's / first seat's pick; the rest are each
  player's own. Colours are in `art`, so a game can tint its pieces without new art files.
- Draw what you support and ignore the rest. Unknown or missing items mean "use your normal look".
- Emotes are preset lines only (no free typing), so they are safe for kid accounts.

## Adding an external game

`games/<id>/manifest.json` with an `external` block and (usually) `openskill` ranking. No
`server.js` or `client/`:

```jsonc
{
  "id": "skyline-syndicate", "name": "Skyline Syndicate", "status": "beta",
  "external": { "url": "/play/skyline-syndicate" },   // GAME_URL_SKYLINE_SYNDICATE overrides
  "ranking": { "type": "openskill", "label": "Classic rating",
    "ladders": [ { "key": "classic", "label": "Classic" }, { "key": "quick", "label": "Quick" } ],
    "primaryLadder": "classic" },
  "stats": [ { "key": "finalCash", "label": "Best final cash", "aggregate": "max", "format": "money" } ]
}
```

`external.url` is normally a path on this site (`/play/<id>`), routed to the game's
container by Caddy. `npm run new-game -- <id>` writes this manifest for you ([HOSTING.md](HOSTING.md)).

## Connecting Skyline Syndicate

On the games server everything is wired by `docker-compose.yml` and
`games/skyline-syndicate/compose.yml`; the only things to fill in are the secrets in
`.env`. See [HOSTING.md](HOSTING.md). For reference, the game's container gets:

| Variable | Value |
| --- | --- |
| `LAUNCHER_API_URL` | `http://launcher:3000/api` (internal network) |
| `LAUNCHER_JWKS_URL` | `http://launcher:3000/api/v1/jwks.json` |
| `LAUNCHER_ISSUER` | `family-game-launcher` |
| `LAUNCHER_AUDIENCE` | `skyline-syndicate` |
| `LAUNCHER_RESULT_SECRET` | `GAME_RESULT_SECRET_SKYLINE_SYNDICATE` from `.env` (the launcher reads the same line) |
| `LAUNCHER_JWT_SECRET` | not set (the launcher uses JWKS) |

The game's page is served at `/play/skyline-syndicate/` and calls the launcher at `/api`
on the same site.

**Hosting a game somewhere else** still works: set `GAME_URL_<ID>` to its full address
(the launcher then allows cross-site calls from that address, plus any in `GAME_ORIGINS`)
and point the game's `LAUNCHER_*` addresses at `https://games.hardynetworks.net/api`.
Note that Caddy blocks `/api/v1/matches` from the internet in this setup, so a game on
another server needs that block removed from the `Caddyfile`.

The signing key is created on first start and kept in the database (`signing_keys`), so back up
the database file as usual. If it is lost, players just reopen the game from the launcher.

## Casino chip bank

Paper Moon Casino (`games/paper-moon`, code in Clasic-Board-Games/Casino) is one external game with five tables.
Its manifest has a `casino` block, which tells the launcher:

* **Kid accounts need a parent's switch.** A kid sees nothing of the casino (no tile, no game page, no launch,
  no player token) until a parent turns on **Casino** next to them on the Family page (`PATCH /api/members/:id
  { casinoEnabled }`, stored in `users.casino_enabled`).
* **Chips instead of ranks.** The casino's game page shows your chip bank, how to earn chips, the chip boards for
  your family and everyone (chips now, biggest table win this week) and your recent bank entries (`GET /api/casino`).
  Profiles show a player's chips. The casino posts no match results.
* **The launcher owns every wallet** (`server/casino.js`, tables `casino_wallets`, `casino_ledger`,
  `casino_settlements`). Play money only: chips are never sold, bought or cashed out.

| Rule | Chips |
| --- | --- |
| First time in the casino | 10,000 |
| Daily streak bonus (first casino visit each day) | days 1 to 7: 100, 150, 200, 300, 400, 500, 1,000; day 7 repeats while the streak lasts; a missed day restarts at day 1 |
| Daily top-up, once a day, when under 5,000 | back up to 5,000 |
| Rescue grant, once a day, at zero | +1,000 |
| Winning any other game | +250 ranked win, +50 win against bots (added to the `/v1/matches` reply as `chipBonuses`) |

Days roll over at midnight in `CASINO_TIME_ZONE` (default `America/Denver`). A bank never goes below zero.

The casino's game server calls these, all `POST` and signed exactly like match results (`X-Game-Id: paper-moon`,
`X-Game-Signature`, secret `GAME_RESULT_SECRET_PAPER_MOON`). Only a game whose manifest has `casino` may call them.

```
POST /v1/casino/wallets      { playerIds: ["12", ...], checkin?: true }
  → { wallets: { "12": { allowed: true, chips, streak, checkedInToday, nextStreakBonus, streakTable,
                         canTopUp, topUpTo, toppedUpToday, canRescue, rescue, rescuedToday,
                         checkin: { bonus, day } | null } } }        (a kid without the switch: { allowed: false })
POST /v1/casino/claim        { playerId, kind: "topup" | "rescue" }      → 200 { ok, added, wallet } | 409 { ok: false, error, wallet }
POST /v1/casino/settle       { ref, entries: [ { playerId, delta, note? } ] }
  → 201 { ref, balances: { "12": 11000 } }    (same ref again → 200 with the first reply; nothing moves twice)
POST /v1/casino/leaderboard  { playerId, board: "chips" | "win", scope: "family" | "site" } → { rows: [ { playerId, displayName, familyName, value } ] }
POST /v1/casino/history      { playerId }   → { entries: [ { delta, balance, reason, note, at } ], loans: [ { kind, amount, owedAfter, note, at } ] }   (last 25 each)
POST /v1/casino/loan         { playerId, action: "borrow" | "repay", amount }  → 200 { ok, ..., wallet } | 409 { ok: false, error, wallet }
POST /v1/casino/loans        {}   → { rows: [ { playerId, displayName, familyName, owed, borrowed, paid, since } ] }   (the public loan board)
```

**Paper Moon Bank (loans).** A player may borrow up to 100,000 chips at a time (borrowed and still unpaid,
`ceil(owed / 1.05)`); 5% is added once (borrow 20,000, owe 21,000). Pay back by hand with `loan` `repay`, and
`settle` takes 10% of every winning entry (`delta > 0`) toward the loan until it is cleared: the wallet gets the
whole win as a `table` entry, then a `repay` entry for the 10%. The `settle` reply adds `loans` (what each player
still owes) and `repaid` (what this round paid). Every wallet summary has `loan: { owed, borrowed, paid, since,
room, limit, rate, autoRepay, min }`, and chip board rows have `owes`. Top-up and rescue work as usual while
someone owes. The loan board is public to every casino player. Admins can add chips to any wallet from the admin
panel's Casino chips page (reason required, kept in `casino_grants`); grants are silent and write no `casino_ledger` line.

The casino server keeps one in-memory view of each seated player's bank for all its tables, takes bets against
it, and settles each finished round with one `settle` call (ref = table id + round number), retrying from its
outbox until the launcher confirms.

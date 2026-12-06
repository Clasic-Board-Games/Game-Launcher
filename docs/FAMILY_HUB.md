# Family Hub sign-in (the kids' 🎲 Family Games tile)

A family's **Family Hub** (their family organizer) can sign its kids in to the launcher. The kid
opens 🎲 Family Games on their Windows computer, and Family Hub opens the launcher in its own
window, already signed in. They don't need the family code or a PIN. Code: `server/hub.js`, tests: `test/hub.test.js`.

## Connect (once, by a parent)

On the launcher's **Family** page, a parent enters the hub's address under **Sign in with Family Hub**
and taps **Connect**. The launcher reads the hub's public keys from
`<hub>/api/windows/games/jwks.json` and shows the key's fingerprint. Family Hub shows the same
fingerprint in Settings → Kids computers. **Disconnect** stops new sign-ins. Players stay linked, so
connecting again picks up where it left off.

## Passes

The hub signs short ES256 JWTs with its own key:

| claim | value |
| --- | --- |
| `iss` | the hub's address (exactly as connected, e.g. `https://hardy.thefamilyhub.online`) |
| `aud` | `family-game-launcher` (the launcher's `LAUNCHER_ISSUER`) |
| `scope` | `login` (one kid) or `manage` (the hub itself) |
| `sub` | login: the hub's user id for the kid |
| `name`, `color`, `role` | login: the kid's name, colour (`#rrggbb`) and hub role |
| `iat`, `exp` | at most 180 seconds apart |
| `jti` | login: unique; a login pass works once |

The launcher refuses a pass for a parent (`role` `parent`/`admin`), or one that would sign in a launcher
parent, a switched-off or a pending account.

## Kid sign-in

* `GET /hub-login#t=<pass>&next=/game/low-tide/play`: the page the Games window opens. The pass stays in
  the URL fragment, which is never sent to a server or logged. The page posts it and goes to `next`.
* `POST /api/hub/login { token }` sets the normal session cookie.

A hub kid is linked to one launcher player (`hub_players`). **The first time a kid isn't linked yet,
a new kid player is made** with the hub's name (made unique in the family) and the nearest launcher colour.
Players the hub made keep following the hub's name and colour. Players linked to an existing launcher
account keep their own.

## The hub's calls (`Authorization: Bearer <manage pass>`)

| Call | Does |
| --- | --- |
| `GET /api/hub/manage/status` | `{ ok, family, fingerprint, games }`: the hub's "Check" button |
| `GET /api/hub/manage/players` | the family's players `{ id, name, color, role, linkable, hubUserId }` |
| `PUT /api/hub/manage/links/:hubUserId` | `{ userId: <id> }` link to an existing player, `{ userId: "new", name, color }` make one, `{ userId: null }` unlink |
| `GET /api/hub/manage/catalog` | the library for the Games tile: each game's `name`, `tagline`, `category`, `players`, `durationMinutes`, `icon`, `banner`, `cover` (art paths under `/game-assets/`, open without sign-in), `play` path; and `rooms` waiting for players (`host`, `gameName`, `seats`, `join`) |

## Parent side (Family page)

`GET /api/hub/link`, `POST /api/hub/link { hubUrl }`, `DELETE /api/hub/link`, all for parents only. A hub
can be connected to one family. The address must be `https://` (`http://localhost` is allowed for testing).

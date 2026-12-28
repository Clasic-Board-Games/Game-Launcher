# Admin panel

`/admin` on the game site (for example https://games.hardynetworks.net/admin). The top
bar shows an **Admin** link to admins.

## Who can open it

* The first parent account ever made (whoever set the site up) is admin automatically.
* Add more from **Players → click someone → Site admin**, or list emails in
  `ADMIN_EMAILS` in `.env` (comma-separated) and restart the launcher.
* Admins need an email and password; kid (PIN) accounts can't be admins.

## Password

The panel is locked until you enter a password, even when you're signed in as an admin.

* With `ADMIN_PASSWORD` set in `.env`, that password unlocks it (the same one for every admin).
  Your account password doesn't.
* With it empty, each admin unlocks it with their own account password.
* An unlock lasts 4 hours on that device and sign-in. **Lock panel** in the sidebar locks it
  at once, and signing out locks it too. The unlock cookie only goes to `/api/admin` and only
  works together with the sign-in it was made in.
* 5 wrong passwords lock that admin out of further tries for 10 minutes.
* Changing `ADMIN_PASSWORD` needs a launcher restart (`./scripts/setup.sh --update` does it).

## Pages

| Page | What it shows |
| --- | --- |
| Overview | Online now, players, games played, families; games finished / opened and active players per day for 14 days; most played games; recent games; a server load summary. |
| Live now | Everyone connected right now, their family, what they're doing (on the site, in a lobby, playing which game), how many devices, and every open launcher room. Refreshes every 5 s. |
| Players | Every account in every family. Search and filter (online, waiting for approval, switched off, admins). Click someone to rename, change colour, move to another family, change account type, set a new password or PIN, approve, make admin, switch off, sign out everywhere, or delete. **+ Add a player** makes an account straight into any family (no approval). Tick two or more people and press **Make friends**, or press someone's friend count to add and remove friends one at a time. |
| Families | Every family with its code, members, who's online and games played. **+ New family**, add a player, make an invite link, rename, make a new family code, delete (only empty families with no games). **Link** / **Link families** links families as relatives; **Link now** answers a request a parent hasn't. |
| Games | Each game's server status, people on it now, plays this week, times opened this week (external games), all-time plays, players in 30 days, average length, last played. |
| Casino chips | Paper Moon Casino play chips: chips in wallets, what's owed to the bank (loans), admin grants this week, free chips in the last 24 h. Every wallet with its loan. **+ Add chips** (or Add chips on a row) adds chips to a wallet with a required reason; chips go to the wallet, not a loan. Grants are silent: no chip history line, toast or announcement for anyone, the player included. The audit log lists every grant (who, how many, why, which admin, wallet before → after) and can't be edited. Kids need the parent's casino switch first. |
| Updates | Auto-update from `main` ([AUTO_UPDATE.md](AUTO_UPDATE.md)): the launcher and every game with the commit running and the one on `main`, what it's doing (building, waiting for players, rolled back), its log and last updates. **Update now**, **Swap now** (stop waiting for players), **Roll back**, **Pause** one game or everything, **Check now**. Refreshes every 5 s. |
| Server load | CPU, memory, load average and live connections with one-hour graphs, disk on the database volume, the launcher's own CPU, memory and response lag, and an up/down check for each game container. Refreshes every 5 s. |

## What the numbers mean

* **Server load** reads `/proc`, which isn't per-container, so CPU, memory and load are the
  whole host's, with every game container included. The launcher's own memory comes from
  its process and cgroup. Graphs hold the last hour in memory (they restart with the launcher).
* **Game servers** are checked by fetching `http://<game id>:2567/` over the Docker network
  every ~15 s while the panel is open (override with `GAME_HEALTH_URL_<ID>`). Per-container
  CPU and memory aren't shown: that needs the Docker socket, which the launcher doesn't get.
  Run `docker stats` on the server for those.
* **Plays** are finished games each game reports. **Opened** counts every time someone
  launches an external game from the library (recorded from this version on).
* **Active players** counts each person once per day they open the site (from this version on).

## Linking families and making friends

Admins can do both with nobody approving it (`server/admin-links.js`, `public/admin-links.js`):

* **Link families**: pick a family, tick one or more others and how they're related. Everyone in
  both is friends at once, and so is anyone who joins later. It's the same link a parent's invite
  makes (docs/FRIENDS.md), and it answers any request waiting between them. **Change** edits the
  words, leaves kids out, or unlinks. Unlinking keeps friends made by hand or one by one.
* **Make friends**: everyone ticked becomes friends with everyone else ticked. Waiting requests
  between them are accepted. Guests can only be friends with their own family.
* **Telling people**: they get a short notice the next time they're on the site. Untick "Tell..."
  to skip it. Removing a friend or a link never sends one.
* **Recent admin changes** lists the last 20 on both pages. **Undo** puts the newest one back
  exactly as it was, then the one before it, and so on.

Tables: `admin_changes` (the log, with what each undo needs) and `friend_notices`. Both are made
automatically.

## Families and friends

Each family has its own family code, family leaderboard and invites.
Moving someone to another family signs them out; their old results stay with the old
family's leaderboards. The sign-in page still can't make a second family; only admins can.

## Switched-off accounts

A switched-off account can't sign in (email or PIN) and is signed out everywhere at once.
Switch it back on any time. Delete is only for accounts that never finished a game, so
results always keep their players.

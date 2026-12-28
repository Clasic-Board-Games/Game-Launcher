# Friends

Everyone in your family is your friend automatically. People join a family with an invite
link or the family code (a parent approves kids). A site admin can make more families from
the admin panel (docs/ADMIN.md). All families share the same games, tables and leaderboards.

**Friends from other families.** Any parent, player or kid account can send a friend
request to a player in another family (kids too, no parent approval: Cade's call,
2026-12-06). Once the other person accepts, each shows up in the other's friends list with
live presence (online, playing what) and they can invite each other to games. Either can
remove the friendship. Guest accounts are friends with their own family only. Anyone can
still sit at any table if they have its room code.

Quick ways to add someone (every one sends a request; the other person accepts with one tap):

- **At your table**: the Friends drawer (and the in-game bubble) lists everyone from another
  family sitting at your table right now, in any game, including the casino and games with
  their own server, with **+ Add friend**. Launcher rooms also show it on the seat cards.
- **Played with recently**: the drawer (top 3) and the Friends page list other-family players
  you finished a game with in the last 30 days, with the game and when.
- **+ Add friend** next to other-family players on results, leaderboards, ladders, casino chip
  boards, recent games, the Players page and profiles.
- **Search as you type** on the Friends page (player or family name, 2+ letters).
- **Friend link**: "Copy my friend link" on the Friends page gives `/players/<you>?add=1`;
  whoever opens it sees your profile with an Add friend button.
- **Accepting**: the request pop-up has **Accept** right on it, and waiting requests sit at the
  top of the Friends drawer with Accept / ✕.

Front end: `addFriendSlot(player)` in `public/friends.js` drops a button anywhere; every slot
re-renders when requests change.

Socket events: `friends:search { q }`, `friends:suggest` (-> `{ table, recent }`, the two
lists above), `friends:request { userId }` (accepts if they already asked you), `friends:accept { userId }`, `friends:remove { userId }`; the server sends
`friends:request` to the person asked and `friends:changed` to both when the list changes.
Stored in the `friendships` table (one row per pair, `pending` or `accepted`).

## Families on one site

- **Players page** (`/players`) lists everyone on the site, grouped by family. Every profile
  (`/players/:id`) is visible to everyone: ranks per game, overall rank and position, recent games.
- **Game page** leaderboards have three tabs: Everyone, your family, and Families.
- **Family rankings** (`/rankings`): families ranked overall and in each game. A family's score
  is the average of its best 3 players (fewer if fewer have played), so bigger families don't
  win on headcount. Wins and games played are shown alongside.
- Tables can mix families. Every player's stats and ranks count wherever they played; the match
  is filed under the host's family (external games: the first seated player's).

## What players see

- **Friends button** in the top bar, with how many friends are online. It opens a
  drawer over any page, including a running game.
- **Friends card** on the library page and a **Friends page** (`/friends`, linked
  from the drawer) with privacy settings.
- Each friend shows as Playing, Watching, In a lobby, Online, Away (5 minutes idle)
  or Offline (with when they were last seen).
- **Join** appears for a friend in a lobby with an open seat. **Watch** appears for
  a friend playing a game that runs inside the launcher (plug-in games); you join
  the room as a spectator. Games with their own server (Skyline Syndicate, Low
  Tide, Iron Horizon, Tantrum) show what the friend is playing but can't be watched yet.
- **Invites to games with their own server go to your table.** If you're sitting at a table
  in that game, the friend joins it directly, and everyone at the table sees them with their
  avatar as Invited, On the way, then seated. The game's waiting room has an **Invite friends**
  button that opens this drawer. A friend at a table with open seats shows **Join**.
  How it works: "Who's at the table" in [LAUNCHER_SYNC.md](LAUNCHER_SYNC.md).
- **Invite** lets you pick a game. For plug-in games the launcher opens a room and
  invites into it; for games with their own server the friend is sent to that
  game's lobby. Invites last 5 minutes.
- An invite pops up wherever the friend is. If they're in a game they get
  **Join after this game**, and the invite comes back when they leave the game.
- In full screen, and on phones while the top bar is hidden, a small friends
  bubble in the top-right corner stands in for the button.

## Privacy

Each player can turn off "Show me as online" (appear offline; nobody can invite
them), "Show which game I'm playing", and "Let friends invite me to games".
Stored in `user_settings` with scope `friends`.

## How it works

`server/friends.js` runs over the launcher's existing Socket.IO connection.
Presence is worked out from each player's open tabs: the page they're on, whether
they've gone idle, and the room they're in. Invites live in memory (they only last
minutes). Last-seen times are stored in the `last_seen` table. Events are listed
at the top of `server/friends.js`; the front end is `public/friends.js`.

## Relatives (linked families)

Parents can invite cousins, grandparents, aunts and uncles from **Family >
Relatives**. The invite has a tag ("Cousins", "Grandparents", ...) and a choice
to include kids. The link lasts 14 days and can be used two ways:

- **Start our family**: the relative creates a brand-new family and parent
  account straight from the link (no admin needed; ordinary public sign-up still
  can't make a family).
- **We already play here**: a parent of an existing family signs in and links.

Linked families stay linked. Everyone in both families is friends automatically,
including people added to either family later (kids too, unless the invite left
them out; guests never). Each side has its own tag, and the reverse is filled in
for you (Grandparents ↔ Grandkids, Aunts & uncles ↔ Nieces & nephews). Unlinking
removes the automatic friendships but keeps any friendships people made by hand.

A site admin can also link families, or make any players friends, with nobody approving it
(docs/ADMIN.md).

Tables: `family_links` (one row per pair, `family_a < family_b`) and
`relative_invites`. Code: `server/relatives.js`, `public/people.js`.

## Players page and lobbies

`/players` has tabs Online, In a lobby, Played with, Relatives, Friends and
Everyone, with friend requests on top, search, and Join / Invite / Add friend on
every card. `GET /api/players` returns `relation` (me, family, relative, friend,
none), `relationTag`, `presence` and `playedWith`.

`GET /api/lobbies?game=<id>` lists open tables (launcher rooms and tables in
games with their own server) with host, seats and who's invited. The library
shows "Tables open now" plus an "In the lobby" row on each game card, and each
game page has a Lobby panel. Both refresh every 10 seconds.

The host picks who can join each table: **Open** (default, anyone can join) or
**Friends only** (the host's friends and invited players). Friends-only tables
are hidden from everyone else.

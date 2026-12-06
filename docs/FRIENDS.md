# Friends

Everyone in your family is your friend. People join a family with an invite link or
the family code (a parent approves kids), so there are no friend requests to manage.
A site admin can make more families from the admin panel (docs/ADMIN.md); each one is
its own group, so people only see and invite friends in their own family.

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

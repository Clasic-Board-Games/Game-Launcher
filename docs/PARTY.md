# Party voice

A **party** is a voice call that belongs to the launcher, not to a game. Someone starts a party,
invites friends and family, and the call keeps going while everyone moves around the site and
switches games. Games keep their own table voice; while you're in a party, the party has your mic.

## How players use it

- **Start a party** with the **Party** button in the top bar: name it, choose who can join and tick
  the people to invite (friends, family and relatives who are online).
- **Invites** pop up on any page, and inside a game too: *Join party*, *Join muted* or *Not now*.
  Joining never takes anyone out of a game. Invites last 5 minutes.
- The **party pill** in the top bar shows how many people are in it, who is talking and your mic.
  Tap it for the **party panel**: members (green ring = talking, where each person is, muted and
  deafened icons), *Invite*, *Mute*, *Deafen*, *Audio* (the launcher's Audio & video settings) and *Leave*.
  On phones a small party bar sits at the bottom; while a game is full screen it floats at the top.
- **Who can join** (Cade, 2026-12-16): invite only by default. The leader can switch the party to
  *Friends can join*, so the leader's friends can join without an invite.
- **Leader**: whoever started it (crown). If they leave, the person who has been in longest takes
  over. A party ends when the last person leaves. Up to 8 people. Guest accounts can join but not start one.
- **Bring party to a game** (leader): pick a game, the leader goes first and opens a table, and
  everyone else gets a card: *Join table*, or *Go after this game* if they're in the middle of another
  game, or *Skip this one*. The card counts down 60 seconds ("seat saved") and sends them straight to
  the leader's table once it's open (launcher rooms by code, external games by `?join=<table>`).
  Holding the seat empty is up to each game's own lobby: games don't reserve seats for the party yet.
- **Voice only** (Cade, 2026-12-16): no cameras in the party. Cameras stay in the games.

## Party voice and table voice

Cade's pick (2026-12-16): at a game table, **party voice stays on and the game's own mic is off**.
The game shows **MIC: PARTY** on its mic button. Players still hear the table's voice (people at the
table who aren't in the party). Tapping the game's mic button switches you to **table voice** for
that game: the party mic pauses (you still hear the party) and the game's mic opens. Leaving the
table, or *Back to party voice* in the panel, hands the mic back to the party. Push-to-talk keeps
working: a talk key pressed inside a game talks in the party while the party has the mic.

## How it works

- **Why the call survives**: the launcher is a one-page app (pages change with `history.pushState`)
  and every game runs in an `<iframe>` under its header. The LiveKit room lives on the launcher page,
  so nothing tears it down when you change pages or games.
- **Where it drops**: a full reload (refresh, phone browser closing the tab). The server keeps your
  place for 45 seconds and the launcher rejoins on load, with your mute choice remembered for that tab.
  Browsers only play sound after a tap, so after a reload the panel may show *Tap to hear your party*.
  The Admin page is its own page, so while you're in a party its link opens in a new tab.
  A second launcher tab takes the call over (LiveKit allows one connection per person); the first tab
  shows *Use it here*.
- **Server**: `server/party.js`, in memory like rooms and invites (one launcher instance). Socket.IO
  events are listed at the top of that file. Members' locations come from the friends presence
  (`friends.js`, respecting each player's privacy settings).
- **Voice**: the LiveKit server the games already use (`voice/compose.yml`). Each party is its own room,
  `party-<id>`. The launcher signs join tokens itself (HS256 JWT, microphone only) with
  `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` from `.env`, and connects to `LIVEKIT_URL` or
  `wss://VOICE_ADDRESS`. These are the same settings the games use, already in `.env`, so nothing new
  to set. Without them the party still works as a group, and the panel says voice isn't set up.
- **Client**: `public/party.js` loads the LiveKit web client from `/vendor/livekit-client.mjs`
  (served from the `livekit-client` npm package) only when someone joins a party. Mic, speakers,
  noise suppression, push-to-talk, *Join muted* and voice volume come from the Audio & video settings
  (`public/av.js`) and apply live.
- **Games**: `docs/LAUNCHER_SYNC.md`, "Party voice". The shared `launcher-av.ts` and `voice.ts` in each
  game repo handle it; games that don't load those files are unaffected (their voice just runs
  alongside the party).

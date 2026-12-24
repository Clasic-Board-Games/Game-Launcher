# Couch play

Play together in one room the way party-game boxes do: the board on the TV, hands on phones,
friends who walk in can join with a QR code, and a quick vote picks the next game. Built from the
couch-play mockup (decisions by Cade, 2026-12-17). Server: `server/couch.js`. Launcher screens:
`public/couch.js`. TV page: `public/tv.html` + `public/tv.js`.

## TV mode

1. Open **`/tv`** in the TV's browser. It shows a 4-letter code and a QR code.
2. A **parent** scans it (or opens `/tv/pair` and types the code), names the TV and picks whether
   kids may put their tables on it. Done once: the TV keeps its own cookie (`fgl_tv`, 10 years).
3. Anyone in the family sits at a table, taps **TV** in the play bar and picks the TV.

**No browser on the TV?** Plug a laptop into it (HDMI) and press **Use this computer as the TV** on the
Family page or in the TV picker. A signed-in parent skips the code: the browser pairs itself. It opens
`/tv?here=1`, which asks for one click (browsers only allow full screen and sound after a click), then
goes full screen, hides the pointer and keeps the screen awake while the page is open. A laptop that
isn't signed in can use the link on the sign-in page and pair with the code as usual.

**Party games find the TV.** When someone in the family hosts a table in a `walkIn` game (Living Room
Live), a TV with nothing on it picks the table up by itself and shows the join QR. **Stop** in the TV
picker takes it off, and that table doesn't come back on its own. Other games still need the **TV** button.

The TV shows a waiting room (who's seated, open seats, the join QR and three quick rules), then the
game itself from a spectator seat (`#watch=<table>&tv=1`), so it never sees a hand. When the game
ends it shows the "What's next?" vote. A TV has no account: it can't see profiles, chat or the
casino bank. Parents rename or remove TVs on the Family page.

Games opt in with `"tv": true` in their manifest. First wave (Cade's pick): Living Room Live,
Last Card, Low Tide, Warcrown and Bushel & Bell. Board games come later.

## Scan to join (guest passes)

**Share table** in the play bar shows a 5-letter code and QR (`/j/<code>`). Family members who scan it
sit straight down. Someone without an account types a first name and picks a colour; **the table
host or any parent of the host's family** taps **Let in**. The guest gets a pass that:

- ends at the next 3 AM (at least an hour away), when the account is switched off;
- never counts on ladders or rankings and earns no XP;
- can't share tables, use TVs or open the casino.

### Party games: walk right in

A game with `"walkIn": true` in its manifest (Living Room Live) is made for a room full of people:

- **The host picks how people get in**, per table, in **Share table**. It starts on **Walk right in**: scan,
  type a first name, sit down. **Ask me first** works like the paragraph above. A kid's table starts on
  Ask me first, and only a parent can switch it.
- **Everyone joins before the game starts.** While a game is on the TV shows no code, scans get a "A game is
  on" page that opens up by itself when it ends, and nobody can be let in. The server checks this too. Someone who was at the table and dropped can
  scan to get back to their saved seat.
- **Lock the room** in Share table stops new scans. Removing a guest in the game (the ✕ on their seat) also
  ends their pass, and that phone can't use the code again.
- Phones that scanned open the game with `#quiet=1`: mic and camera stay off, since they're likely next to the TV. Living Room
  Live asks "Where are you playing from?": in the room (no mic or camera) or somewhere else.
- A code hands out at most 60 passes, only works while someone is at the table, and an address that tries 30
  wrong codes in 10 minutes has to wait.

## What's next?

When a table's game ends (the game reports table status `over`), everyone at it gets a 30-second
vote: two games that fit the group (not played tonight first, no casino with kids or guests) and
"<game> again". The host has the final say (ties go to the host's vote). If a new game wins, the host
lands on it and everyone who voted gets an invite as soon as the host sits down.

## How to play

Each manifest can carry `howToPlay`: `{ goal?, steps: [{ title, text }] (1-8), tip?, video? }`.
It shows on the game page (open until you've played once), behind **How to play** while playing,
and as three quick rules on the TV. `video` is optional (an asset or https URL); no game ships one yet.

## Watching from another home

Friends see **Watch** on a friend's table in games with `"watch": true`. Who can watch is each
player's choice on the Friends page: Friends and family (default), Family only, or Nobody. Everyone
at the table has to allow the watcher, and kids' tables can only be watched by their own family.
Watchers send one of six fixed reactions (Love, Cheer, Fire, Ha, Wow, GG; no typing), which float up
on the players' screens. Watchers join party voice only if the host adds them to the party.

Hidden information stays hidden because watchers get a spectator seat. There is no extra delay.

## Saved seats

If a player drops, their seat waits **5 minutes** before a bot covers it (each game's server).
Reopening the game puts them back in the same seat.

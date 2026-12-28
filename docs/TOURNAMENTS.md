# Tournaments and the family feed

## Cups (`/cups`)

Parents, players and admins can create a cup; kids can sign up but not create one.
Two kinds:

- **Online** (`mode: online`): pick a launcher game (not a casino table). Each match is
  played at a normal table in that game. When a game ends, the launcher's match record
  (`progress.onMatch`) tells the cup who won, so nobody types results. Each match has a
  window (`matchHours`, 1 h to 2 days). When it closes: whoever showed up (pressed
  Play now) goes through; if neither did, the higher seed does. The organizer can add
  time or settle a match.
- **At the table** (`mode: table`): any game played in person. Players check in at
  `/e/<CODE>` (QR on the cup page, event desk and TV). Guests without an account get a
  one-night pass (name + code, organizer approves, ends with the event, no prizes).
  Only checked-in players play; the rest become alternates. The organizer names the
  tables; free tables get the next match with a timer (`matchMinutes`). Both players
  tap who won; matching answers finish the match, different answers go to the
  organizer ("Settle it"), and a single answer stands after 3 minutes. The organizer
  can report for players without phones, add 5 minutes, pause all timers and swap
  in an alternate. `/cups/<id>/tv` is a full-screen bracket for a TV.

Formats (`server/bracket.js`): single elimination (byes for the top seeds), double
elimination (grand final with a reset), round robin (draws allowed) and score race
(same number of rounds for everyone; online it counts each player's first finished game
per round using the game's first `max` stat whose label mentions score or points).
Seeding: by the game's rank, random, or manual.

**Team cups.** An online cup for a team game (`"teams"` in its manifest, like Chalkline) works the same way with
teams. People sign up one by one, never as a pair (Cade, 2026-12-24). When it starts, the teams are drawn by rank,
highest with lowest, so they come out even, and seeded by their average rank. A player left over gets a computer
partner. A team is one `cup_entries` row (`team_id` = its own id, `members` = the names) and its players' rows point
at it with status `team`. **Play now** takes everyone in the match to the same table, and the game says which cup
match a result is for. Everyone on a team gets the trophy and the prize, so the prize pool counts each prize once per
player. It needs at least 3 people. No score race.

## Prizes

Gold/Silver/Bronze Cup trophies, Moon Points (defaults 1,000 / 500 / 250, plus 100 for
everyone who played and 150 XP) and the Cup Champion title. Entry is free. Points come
from a monthly family event budget (default 5,000, admins change it on `/cups`); a cup
reserves its full prize pool when created and releases what it didn't pay when it
ends or is cancelled.

## Family feed (`/feed`)

Good news only: cup wins, cups opening, every 5th level, gold badges, family high
scores, win streaks (3, 5, 10, 15, 20) and first wins. Never losses or chip counts.
Six fixed reactions (Love, Cheer, Fire, Ha, Wow, GG), no typing. The player or a
parent can hide a post. Parents can switch off a kid's posts or reactions. Families
linked as relatives see each other's posts.

## Data

Tables are created on start: `cups`, `cup_entries`, `cup_matches`, `cup_scores`,
`cup_seen`, `cup_trophies`, `cup_budget`, `feed_posts`, `feed_reactions`, `feed_prefs`.
No new environment variables. A 15-second timer in the server handles start times,
match windows and timers (single instance, like rooms).

## Open brackets (brackets for anything)

Parents and admins can make a bracket for anything (cornhole, a chili cook-off, a spelling bee), not only launcher games. Start from **Cups → Open brackets → New open bracket** (`/cups/new?kind=open`).

- **No size limit.** Paste names one per line, or `Team name: Ray, Mia` for teams. Family members can be added with their picture. Nobody else needs an account. A 3,000-entry bracket starts in under a second.
- **Formats:** single elimination, double elimination, round robin, Swiss (a set number of rounds paired by record, with no rematches), groups then knockout (groups of 4 by default, top 2 go through), heats and a final (6 per heat by default, top 2 go through), and a leaderboard.
- **How a match is won:** tap who won, scores (optionally "first to N"), best of sets, or a family vote (signed-in family members vote until the deadline; a tie goes to the higher seed).
- **Who enters results:** either player (both must agree), a scorekeeper link (`/k/TOKEN`, no account, optionally limited to some courts), a co-organizer, or the organizer. When a player's result and a scorekeeper's result disagree, it goes to the organizer under "Needs you" on the event desk. In person, a single report stands after 3 minutes.
- **Courts:** optional. Each free court gets the next match and its timer. On the event desk the organizer can send a waiting match to a specific court.
- **Always public:** every open bracket has a view-only page at `/b/CODE` with a QR code (live courts, the bracket, everyone). Watchers can follow names and get a browser ping when their match is called. Sign-ups from the public page are optional and wait for the organizer.
- **No rewards:** open brackets give no trophies, Moon Points or XP and use none of the family prize budget. There is just the champion screen.
- **Big brackets:** the viewer folds early rounds, has round chips, search, zoom and a mini-map. Print and CSV export are on the bracket page.

Code: `server/bracket.js` (Swiss pairing, groups, heats), `server/tournaments.js` (`mode = 'open'`), `public/open.js` (pages), tests in `test/open-brackets.test.js`.

## Bowling brackets

An open bracket where the match is won on pins plus handicap (`winMode: 'bowl'`). Start from the **Bowling** tile on Cups.

- **Bowlers:** add them one at a time (name, average, handicap), tap family members, or paste/import `Name, average, handicap`. One bowler per entry, no teams.
- **Handicap:** left empty, it is worked out as 90% of (220 - average), rounded down and never below 0. The organizer can change the percent and base until the start, and type a handicap for anyone at any time. Finished games keep the handicap they were bowled with.
- **Scoring:** people type the pins knocked down (0 to 300). The handicap is added and the higher total wins. A tie asks who won the roll-off; in round robin, Swiss and groups it is a draw.
- **Everyone bowls** (`format: 'score'`, the default on the Bowling tile): everyone is in round one on one score sheet, with no byes, and the scores decide. By default everyone is paired up in a bracket (`bowlKeep: 'pairs'`): the higher score moves on, an odd bowler makes a group of 3, and a tie asks who won the roll-off. With a losers bracket (`losers: true`, the default on the page) a first loss drops you there and a second puts you out; both sides bowl in the same rounds, and the last bowler on each side meets in one final game. Without pairs, either everyone stays in and the totals add up (`bowlKeep: 'all'`; a tie for first is settled by adding a round), or the top half moves on after each round (`'half'`; anyone tied at the line goes through). Late bowlers can be added while round one is open. A handicap change counts right away in rounds that aren't closed.
- **Other formats:** one bowler against another, in every open format except heats. Seeding can be random, as typed, or by average.

Code: `parseBowlers`, `handicapOf`, `setBowler` and the `bowl` branch of `resultFrom` in `server/tournaments.js`; `bowlForm` in `public/open.js`. Columns: `cups.hcp_base/hcp_pct`, `cup_entries.avg/hcp`, `cup_matches.a_pins/b_pins` (`a_score/b_score` hold the totals).

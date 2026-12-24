# Player levels and rewards

One site-wide level per player, earned just by playing. Each game keeps its own ranks; this sits on top.
Code: `server/progress.js` (engine, `/api/progress/*`), `server/rewards-catalog.js` (every number and item),
`public/rewards.js` (pages), `public/avatars.js` (animated avatars, also used by `server/avatar.js`),
`public/reward-art.js` (item pictures). Tests: `test/progress.test.js`.

No real money, no random prizes, nothing to buy. Moon Points only come from playing.

## XP

| What | XP |
| --- | --- |
| Finished game | 50 (a game under a minute: 10) |
| Time played | 2 a minute, up to 30 minutes |
| First game of the day | 100 |
| With family or a linked family | 20 |
| Someone at the table is new to the game (teacher) | 30 |
| Winning | 25 + 5 per person beaten, at most 40 |
| Casino round | 5, at most 300 a day, never by bet size |
| Left before the end | 0 |

Seasonal events (Winter Fest Dec 15 to Jan 4, Spooky Week Oct 25 to 31, Summer Cup Jul 1 to 14) double game XP
on weekends. Days, weeks and events use `CASINO_TIME_ZONE` / `TZ` (default America/Denver).

XP comes from `server/rooms.js` (built-in games) and the sync API `POST /matches` (external games) and
`POST /casino/settle`. Every call has a ref, so a retried result never pays twice.

## Levels and Moon Points

- Level n needs `300 + 75 × (n − 1)` XP up to level 50, then 4,000 XP a level. There is no top level.
- Every level pays 250 Moon Points, every 5th level 500.
- Level badge: amber, gold from 50, diamond from 100. New avatars up to 50, then a new frame colour every 10 levels.

## Quests, streaks, family goal

- 3 daily quests and 2 weekly quests per player (picked per player per day/week). One free swap a day.
  Finishing both weekly quests gives the next "Quest set" cosmetic.
- Streak: play any game each day. One free skip day per week. 3 days +100 XP, 7 days On a Roll badge,
  14 days +500 Moon Points, 30 days Sparkle frame. A broken streak drops back to the last milestone.
- Family goal: games this week with 2+ of the family (target 8 per member, 10 to 40). Everyone in the family
  gets 2,000 Moon Points, the Hearth Bear avatar and the next "Family goal" cosmetic.

## Ranked tiers

Reaching a new rank tier pays its frame and Moon Points once per player: see [RANKS.md](RANKS.md).

## Badges and titles

13 badges with bronze/silver/gold tiers (wins, games tried, family games, card games, dice games, streak,
teaching, relatives, late games, games, level, quests, casino rounds) plus one per seasonal event.
Players pin up to 3 on their profile. Titles unlock by level, by silver/gold badges, by events or at the
Prize Counter.

## Locker and Prize Counter

- `/locker`: avatars, frames, titles; game-table looks (table theme, card back, dice, pawn); casino looks
  (felt, chips, shooter dice, card back); 4 looks for every game; emote packs.
- `/prizes`: spend Moon Points on cosmetics marked with a price, or on Paper Moon chips (250 points =
  5,000 chips, 1,000 = 25,000). Chips never turn back into points. Avatars and frames are never sold.
- Parents can switch the Prize Counter off per kid on the Family page (they still earn points).
  Kids only see chip bundles when their casino switch is on.

## How games show it

- Avatars: the launcher draws the animated avatar everywhere. Games that show `avatar` from the sync API get it too.
- Cosmetics: `GET /api/v1/me` lists what the player has on (see [LAUNCHER_SYNC.md](LAUNCHER_SYNC.md#levels-and-cosmetics)).
  Each game draws its pieces as it adds support; until then it keeps its normal look.

## API (`/api/progress`, signed in)

`GET catalog`, `GET me`, `GET looks` (everyone's avatar/frame/level), `GET players/:id`, `GET family`;
`POST equip {item}`, `POST pin {badges}`, `POST buy {item}`, `POST swap {quest}`;
`PATCH kids/:id {prizeCounter}` (parents). Socket events: `progress:update` (to the player),
`progress:announce` (to table mates when someone levels up).

Tables are created on start (`player_progress`, `xp_log`, `points_log`, `owned_items`, `user_badges`,
`quest_progress`, `family_goals`, `progress_flags`). No new settings.

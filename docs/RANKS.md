# Ranks and badges

Every ranked game shares one ladder: **Iron, Bronze, Silver, Gold, Platinum, Emerald, Diamond**, each
with levels 4 to 1, then **Master, Grandmaster** and **Challenger**. That is 31 ranks, each with its own
animated 3D badge. Players have one badge per game (all of its ranked modes count together) and one
overall badge across every game. Code: `server/ranks.js` (rules), `public/ranks.js` (launcher pages and
the after-game moment), `public/ranks/` (pictures).

## Rules

- **Points.** 100 points per level, carrying over. A ladder position is one number: Iron 4 starts at 0,
  Gold 4 at 1200, Master at 2800.
- **What counts.** Ranked games with two or more people. Bots, guests and casual games never count.
- **Only last place loses.** With even players: 2 players +22 / −15; 3 players +25 / +8 / −15; 4 players
  +25 / +13 / +3 / −15; bigger tables follow the same curve. Ties share. People who left early are last. Up to 10 points more or less for how strong the others are.
- **Team games** (`"teams"` in the manifest, like Chalkline). Your rank is your own, whoever you partner with. A 2v2
  counts as two sides: both partners get +22 or both get −15, moved up to 10 by the gap between the two teams' average
  ranks. Leaving early is a loss even if your team goes on to win. People have to be on both teams.
- **Losing** can cost a level, never a tier.
- **New players** get a badge after 3 ranked games, Gold 4 at most.
- **Grandmaster and Challenger are seats.** The best 3 Masters on a ladder are Challenger, the next 5
  are Grandmaster.
- **Before the ladder.** At start, players with 3 or more ranked games are placed from their old rating.
  This only adds people who aren't on the ladder yet. The old numbers stay in `ratings` and `skill_ratings`.

## Seasons

A season lasts 3 months: January, April, July and October, on the site's time zone (`CASINO_TIME_ZONE`,
then `TZ`, then America/Denver). Season 1 is everything up to March 31, 2027.

When a season ends, every ladder position drops one tier at the same level (Gold 2 to Silver 2). Iron stays
at Iron, and Master or better starts at Diamond 1. This is the one time a tier can be lost. The best badge a
player had on each ladder they played that season is kept in `rank_seasons` and shown on their profile, and a
note tells them once per device. `rollSeason` does this at start and every minute, and catches up if the
server was off. `GET /api/ranks/season` says which season is on.

## Rewards, feed and sound

- The first time a player reaches a tier in any game (or overall), they get its avatar frame and Moon Points: Iron
  100, Bronze 250, Silver 500, Gold 750, Platinum 1,000, Emerald 1,250, Diamond 1,500, Master 2,000, Grandmaster
  2,500, Challenger 3,000. Lower tiers are paid with it, and nothing is paid twice, new season or not. Players
  who were ranked before rewards existed get theirs after their next ranked game.
- A new tier in a game goes in the family feed, once per game and season. Placement, levels and drops don't.
- A new level plays a short chime and a new tier a fanfare, at the game volume.

OpenSkill still runs underneath: it places new players and rates each mode on a game's own ladder pages.
Games ranked by a stat (Sugar Trail, Paper Moon Casino) have no badges, and a co-op game turns them off
with `"badges": false` in its manifest's `ranking` (Hyperscale, Storm Harbor, Volt Acres).

## In the games

`GET /api/v1/ranks?ids=1,2,3` (player token, up to 50 ids) answers for the token's game:

```json
{ "enabled": true, "ranks": { "12": {
  "placed": true, "tier": "gold", "level": 2, "label": "Gold 2", "points": 64, "total": 1464, "color": "#F5B83D", "textColor": "#1F2340",
  "icon": "/ranks/m-gold-2.webp", "badge": "/ranks/b-gold-2.webp", "still": "/ranks/s-gold-2.webp", "overall": { } } } }
```

`placed: false` comes with `placement: { played, of }` and no pictures. `level` is null from Master up.
Picture paths are on the launcher's site: `icon` is the small one for beside a name, `badge` the big one,
`still` doesn't move.

Each game repo has the same `packages/client/src/rank-badge.ts`. It defines `<fgl-rank pid="12">`: put it
beside a name and it fills itself in, and tapping it shows the big badge.

`POST /matches` replies with `rank: { before, after, delta, change }` on each entry of `ratings`. `delta` is
null during placement games; `change` is `placed`, `tier-up`, `level-up`, `level-down` or null.

## After a game

When a result arrives the launcher sends `rank:update` to each player who was rated, and the launcher page
around the game shows it: a full-screen rank-up for a new level or tier, otherwise a small card with the
points. Games need no code for this. The page also posts `{ fgl: 1, type: 'ranks' }` to the game so the
badges beside names refresh.

## Games played in person

A ranked game logged by hand moves the same ladders once another player confirms it, and can be undone
(`ranks.undoMatch`, `skill.undoMatch`). See [IN_PERSON.md](IN_PERSON.md).

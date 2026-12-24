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
- **Even players:** 2 players +22 / −15; 3 players +25 / +2 / −15; 4 players +25 / +8 / −6 / −15; bigger
  tables follow the same curve. Ties share. Up to 10 points more or less for how strong the others are.
- **Losing** can cost a level, never a tier.
- **New players** get a badge after 3 ranked games, Gold 4 at most.
- **Grandmaster and Challenger are seats.** The best 3 Masters on a ladder are Challenger, the next 5
  are Grandmaster.
- **Before the ladder.** At start, players with 3 or more ranked games are placed from their old rating.
  This only adds people who aren't on the ladder yet. The old numbers stay in `ratings` and `skill_ratings`.

There are no seasons yet.

OpenSkill still runs underneath: it places new players and rates each mode on a game's own ladder pages.
Games ranked by a stat (Sugar Trail, Paper Moon Casino) have no badges, and a co-op game turns them off
with `"badges": false` in its manifest's `ranking` (Hyperscale, Storm Harbor).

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

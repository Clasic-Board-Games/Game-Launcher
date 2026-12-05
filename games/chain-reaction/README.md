# Chain Reaction (coming soon)

This folder reserves the library slot for Chain Reaction, the working title of
the hotel-chain tile game being built in
[Clasic-Board-Games/Acquire](https://github.com/Clasic-Board-Games/Acquire). When that repo has a manifest with `"id": "chain-reaction"`, enable its entry in `games.json` and it replaces this placeholder.

`manifest.json` already declares the game's stats, its Tycoon score ranking and
its leaderboard columns, so the launcher shows the game in the library and
on player profiles today. To make it playable:

1. In the Acquire repo, add `manifest.json` (start from this one, keep
   `"id": "chain-reaction"`, set `"status": "beta"`), `server.js` (rules) and
   `client/index.html` (the board), following
   [docs/GAME_PLUGINS.md](../../docs/GAME_PLUGINS.md).
2. Set `"enabled": true` (and a tag in `"ref"`) for its entry in `games.json`.
3. Make sure `result()` reports the stats named in the manifest:
   `finalCash`, `mergerBonuses`, `chainsFounded`, `biggestChain`.

Keep visible names original (no Hasbro "Acquire" name, art or chain names).

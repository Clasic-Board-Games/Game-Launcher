# Chain Reaction (starting manifest)

A starting manifest for Chain Reaction, the working title of the hotel-chain
tile game being built in
[Clasic-Board-Games/Acquire](https://github.com/Clasic-Board-Games/Acquire). Copy `manifest.json` into that repo as a starting point.

`manifest.json` already declares the game's stats, its Tycoon score ranking and
its leaderboard columns. To get it into the launcher:

1. In the Acquire repo, add `manifest.json` (start from this one, keep
   `"id": "chain-reaction"`, set `"status": "beta"`), `server.js` (rules) and
   `client/index.html` (the board), following
   [docs/GAME_PLUGINS.md](../../docs/GAME_PLUGINS.md).
2. Set `"enabled": true` (and a tag in `"ref"`) for its entry in `games.json`.
3. Make sure `result()` reports the stats named in the manifest:
   `finalCash`, `mergerBonuses`, `chainsFounded`, `biggestChain`.

Keep visible names original (no Hasbro "Acquire" name, art or chain names).

# games/

Game plug-ins placed here show up in the launcher's library. It's empty on
purpose: the family's games live in their own repositories, are listed in
[`../games.json`](../games.json) and get fetched into `.games/` by
`npm run games:sync` (the Docker build does this).

You can still drop a plug-in folder straight in here while you build a game.
Working examples are in [`../examples/`](../examples). Try them with
`GAMES_DIR=examples npm start`. How a game plugs in:
[`../docs/GAME_PLUGINS.md`](../docs/GAME_PLUGINS.md).

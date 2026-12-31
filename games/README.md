# games/

Games placed here show up in the launcher's library. There are thirty-three,
`skyline-syndicate/`, `low-tide/`, `tantrum/`, `iron-horizon/`, `kingfall/`, `tessera/`, `warcrown/`, `broadside/`, `pipstorm/`, `last-card/`, `sugar-trail/`, `rebound-rush/`, `orbitfall/`, `paper-moon/` (Paper Moon Casino), `homestead-harvest/`, `bushel-bell/`, `living-room-live/`, `new-frontier/`, `spellwake/` (family only: kept off the public sign-in page), `fourfall/`, `face-finder/`, `tile-runs/`, `gem-guild/`, `who-took-the-pie/`, `storm-harbor/` (co-op, never ranked), `hyperscale/` (co-op, family only, two boards), `chalkline/` (2v2 pool: the first team game), `thunderputt/` (mini golf), `volt-acres/` (co-op farm that keeps growing while nobody plays, never ranked), `apex-riot/` (kart racing), `daub-club/` (bingo night, never ranked), `rainbow-rippers/` and `clatterstorm/` (co-op tower defense, never ranked), all external games (each has its own server; see
[`../docs/LAUNCHER_SYNC.md`](../docs/LAUNCHER_SYNC.md)). Plug-in games live in their own repositories, are listed in
[`../games.json`](../games.json) and get fetched into `.games/` by
`npm run games:sync` (the Docker build does this).

You can still drop a plug-in folder straight in here while you build a game.
Working examples are in [`../examples/`](../examples). Try them with
`GAMES_DIR=examples npm start`. How a game plugs in:
[`../docs/GAME_PLUGINS.md`](../docs/GAME_PLUGINS.md).

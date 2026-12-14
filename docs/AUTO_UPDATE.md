# Auto-update from main

Merge a pull request to `main` in the launcher or any game repo, and the server puts it
live by itself, usually within a few minutes. No server commands.

It's done by the **updater**, one more container in `docker-compose.yml` (compose
profile `updater`). Status, logs and buttons are on the admin panel's **Updates** page
(`/admin/updates`).

## What happens after a merge

1. **Notice.** Every 2 minutes the updater asks GitHub for the newest commit on `main` of
   the launcher and of every game in `games/*/compose.yml` (its `# source:` line). This is
   a plain `git ls-remote`: no API key, no webhook.
2. **Build beside the live one.** It pulls the new code into the server's checkout and
   builds a new image. The running container keeps serving the whole time, so a failed
   build changes nothing on the site (the checkout goes back to the running version).
   Builds run one at a time so players don't feel it.
3. **Wait for empty tables.** It asks the launcher who is playing that game. While
   anyone is mid-game, it waits, and those players see a note: *"A new version of …
   is ready. It installs after this game ends."* If tables stay busy for 2 hours
   (`UPDATER_MAX_WAIT_MINUTES`), it applies at the quiet hour, 4 AM
   (`UPDATER_QUIET_HOUR`, in `UPDATER_TIMEZONE`). **Swap now** on the Updates page skips the wait.
4. **Swap.** It restarts only that one container. Anyone opening the game during the few
   seconds it takes gets an "Updating, back in a few seconds" page that reloads itself.
5. **Check.** The game must answer at its address within 60 seconds.
6. **Roll back if not.** If it doesn't answer, the previous image and code go back up by
   themselves, the Updates page shows it in red, and that commit isn't tried again. The
   next commit on `main` (a fix) is.

Each game keeps its last 3 images, so **Roll back** on the Updates page takes seconds.
After a manual roll back, that game stays on the old version until `main` changes again.

### Launcher changes

A change to the launcher's own `main` goes the same way, plus:

* `scripts/setup.sh --no-start` runs first, so new settings and secrets are filled in.
* **A new game** (a new `games/<id>/` folder, made with `npm run new-game`) gets its
  result secret, its `COMPOSE_PROFILES` entry and its checkout in `game-src/<id>`, is
  built, and starts right after the launcher. It shows in the library with a **New** badge.
* It waits until no launcher room (plug-in games) is in progress, since restarting the
  launcher ends those. External games keep running through a launcher restart.
* The database is backed up first, inside the launcher's data volume at
  `/app/data/backups/` (the last 5 are kept).
* A changed `Caddyfile` restarts Caddy; changed game routes reload it; changed
  `voice/` restarts LiveKit; a changed `games/<id>/compose.yml` restarts that game
  (after its tables finish); a changed `updater/` restarts the updater.

### What players see

* The in-game note above while an update waits for their table.
* **New** on a game's card for a week after it first goes live, and **Updated** for three
  days after an update, with "What's new" from the titles of the merged commits.
* The short "updating" page if they open a game during its restart.

## Turning it on

It's on after the next `./scripts/setup.sh` (or `--update`): the script fills in
`UPDATER_SECRET`, `LAUNCHER_DIR` (this folder's full path), `UPDATER_UID`/`UPDATER_GID`
(the folder's owner) and `DOCKER_GID`, and adds `updater` to `COMPOSE_PROFILES`.

```bash
cd ~/Game-Launcher/Game-Launcher
git pull
./scripts/setup.sh
```

Then open `/admin/updates`.

**Off for good:** set `AUTO_UPDATE=off` in `.env`, remove `updater` from
`COMPOSE_PROFILES`, then `docker compose stop updater`. **Off for a while:** the switch at
the top of the Updates page pauses everything (or **Pause this game** for one).

## Settings (`.env`)

| Setting | Default | |
| --- | --- | --- |
| `AUTO_UPDATE` | `on` | `off` = setup.sh never adds the updater |
| `UPDATER_POLL_SECONDS` | `120` | how often to ask GitHub |
| `UPDATER_MAX_WAIT_MINUTES` | `120` | how long to wait for players before falling back to the quiet hour |
| `UPDATER_QUIET_HOUR` | `4` | hour (0–23) when a long-waiting update applies anyway |
| `UPDATER_TIMEZONE` | `America/Denver` | time zone for the quiet hour |
| `UPDATER_LAUNCHER_BRANCH` | `main` | the launcher branch to follow (games follow their `# source:` branch) |

`docker compose up -d updater` after changing them.

## How it's built (and why it's safe)

* `updater/` is a small Node program with git and the docker CLI. It's the only
  container with the Docker socket. It has no public port and no Caddy route; the
  launcher talks to it on the internal network (`http://updater:8080`) with
  `UPDATER_SECRET`, and only from the admin panel, which needs an admin who has unlocked it.
* It sees the launcher folder at the same path as the host does, so `docker compose`
  inside it means exactly what it means on the server. It runs as the folder's owner, so
  `git pull` by hand still works afterwards.
* The launcher answers it at `/api/internal/activity` (who is playing what) and
  `/api/internal/updates` (notices and "New"/"Updated"). Caddy refuses `/api/internal/*`
  from the internet, and both need the secret.
* Only `main` is ever followed. Branches and open pull requests never reach the server.
* State, logs and history are in the `updater-data` volume.

## Troubleshooting

* **Updates page says the updater isn't running:** `docker compose ps updater` and
  `docker compose logs --tail=50 updater`. Run `./scripts/setup.sh` if `UPDATER_SECRET`
  or `LAUNCHER_DIR` is empty.
* **"has local changes, so it can't follow main":** someone edited files in that checkout on
  the server. `git -C game-src/<id> stash` (or `git stash` in the launcher folder for the
  launcher), then **Update now**.
* **"checked out outside the launcher folder":** an old `<ID>_SRC=../Something` line in
  `.env`. Delete it and run `./scripts/setup.sh` so the code moves to `game-src/<id>`.
* **Permission denied on the Docker socket:** `DOCKER_GID` in `.env` must be the group of
  `/var/run/docker.sock` (`stat -c %g /var/run/docker.sock`); then `docker compose up -d updater`.
* **Doing it by hand still works:** `./scripts/setup.sh --update` updates everything at once,
  as before. It stops the updater first (its last step starts it again) and takes
  `.update.lock`, so two runs never recreate the same container at once. An update the
  updater was in the middle of is then already done, and it notices. Use setup.sh rather
  than a bare `docker compose up -d --build`, which doesn't pause the updater.
* **"The container name /…_game-launcher-launcher-1 is already in use":** two compose runs
  recreated the same container at once and left the old copy under a temporary name.
  setup.sh and the updater both remove such leftovers and retry now. By hand:
  `docker ps -a --filter name=_game-launcher- ` to find it, `docker rm -f <id>`, then
  `docker compose up -d`.

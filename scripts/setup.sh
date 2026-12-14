#!/usr/bin/env bash
# Sets up (or updates) the games server. Safe to run again any time.
#
#   ./scripts/setup.sh            make .env, secrets and game checkouts, then start everything
#   ./scripts/setup.sh --update   also pull the latest launcher and game code first
#   ./scripts/setup.sh --no-start do everything except docker compose up
#
# What it does:
#   1. Creates .env from .env.example, and adds any setting .env is missing.
#   2. Fills in empty secrets (LiveKit, and one result secret per game) with random values.
#   3. Turns on voice (if COMPOSE_PROFILES is empty) and every game in COMPOSE_PROFILES.
#   4. Checks out each game's code into game-src/<id> (from the "# source:" line in games/<id>/compose.yml).
#   5. Checks that the addresses in .env point at this server.
#   6. Runs docker compose up -d --build.
set -euo pipefail
cd "$(dirname "$0")/.."

UPDATE=0; START=1
for a in "$@"; do
  case "$a" in
    --update) UPDATE=1 ;;
    --no-start) START=0 ;;
    *) echo "Unknown option: $a"; exit 1 ;;
  esac
done

say() { printf '\033[1m%s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "This needs '$1'. Install it first."; exit 1; }; }
need docker; need git; need openssl

# Containers named "<12 hex>_<project>-<service>-1": the old copy docker compose keeps
# while it recreates a service. One that outlives its compose run blocks the next one.
remove_leftovers() {
  local ids
  ids=$(docker compose ps -a --format '{{.ID}} {{.Name}}' 2>/dev/null | awk '$2 ~ /^[0-9a-f]{12}_/ {print $1}')
  [ -z "$ids" ] && return 0
  echo "  removing leftover container(s) from an interrupted update: $ids"
  # shellcheck disable=SC2086
  docker rm -f $ids >/dev/null
}

# Read and write KEY=value lines in .env.
get() { grep -E "^$1=" .env | tail -n1 | cut -d= -f2- || true; }
has() { grep -qE "^$1=" .env; }
put() {
  if has "$1"; then
    local tmp; tmp=$(mktemp)
    awk -v k="$1" -v v="$2" 'BEGIN{FS=OFS="="} $1==k{print k"="v; next} {print}' .env > "$tmp" && cat "$tmp" > .env && rm -f "$tmp"
  else
    printf '%s=%s\n' "$1" "$2" >> .env
  fi
}

# Only one update at a time. Two docker compose runs recreating the same container at
# once leave a renamed copy behind ("container name ... is already in use"), so:
#  - a run by hand first stops the auto-updater (the final docker compose up starts it
#    again with everything current), and
#  - every run takes .update.lock, so a second setup.sh waits for the first.
# The updater runs this script with UPDATER_RUNNING_SETUP=1 and must not stop itself.
if [ -z "${UPDATER_RUNNING_SETUP:-}" ] && [ -f .env ] \
   && [ -n "$(docker compose ps -q updater 2>/dev/null)" ]; then
  say "Pausing auto-update while this runs"
  docker compose stop updater >/dev/null 2>&1 || true
  [ "$START" = 1 ] || echo "  (--no-start: start it again afterwards with: docker compose up -d updater)"
fi
# A run by hand stamps the lock file's time: the updater then knows this run already
# finished anything it was in the middle of.
[ -n "${UPDATER_RUNNING_SETUP:-}" ] || touch .update.lock
if command -v flock >/dev/null; then
  exec 9>>.update.lock
  if ! flock -n 9; then
    echo "  another update is running; waiting for it (up to 30 minutes)..."
    flock -w 1800 9 || { echo "  gave up waiting for .update.lock. Is another setup.sh stuck?"; exit 1; }
  fi
fi

if [ "$UPDATE" = 1 ]; then
  say "Updating the launcher code"
  git pull --ff-only
fi

# 1. .env
if [ ! -f .env ]; then
  cp .env.example .env
  say "Made .env from .env.example"
fi
while IFS= read -r line; do
  key=${line%%=*}
  if ! has "$key"; then
    printf '%s\n' "$line" >> .env
    echo "  added missing setting: $line"
  fi
done < <(grep -E '^[A-Z_]+=' .env.example)

# Both addresses must be DNS names: HTTPS certificates and secure voice need a name.
site=$(get SITE_ADDRESS)
voice=$(get VOICE_ADDRESS)
if [ -z "$voice" ] || [[ "$voice" =~ ^[0-9.:]+$ ]]; then
  fixed="voice.${site#*.}"
  echo "  VOICE_ADDRESS was '${voice}', which can't get a certificate. Changed it to $fixed (needs a DNS A record)."
  put VOICE_ADDRESS "$fixed"
fi
if [[ "$site" =~ ^[0-9.:]+$ ]]; then
  echo "  SITE_ADDRESS is an IP address ($site). Set it to the site's name (like games.hardynetworks.net) in .env and run this again."
  exit 1
fi

# Every game that runs in its own container.
GAMES=()
for f in games/*/compose.yml; do
  [ -f "$f" ] && GAMES+=("$(basename "$(dirname "$f")")")
done

# 2. Secrets
if [ -z "$(get LIVEKIT_API_KEY)" ]; then put LIVEKIT_API_KEY family; fi
if [ -z "$(get LIVEKIT_API_SECRET)" ]; then put LIVEKIT_API_SECRET "$(openssl rand -hex 32)"; echo "  made LIVEKIT_API_SECRET"; fi
for id in "${GAMES[@]}"; do
  var="GAME_RESULT_SECRET_$(echo "$id" | tr 'a-z-' 'A-Z_')"
  if [ -z "$(get "$var")" ]; then put "$var" "$(openssl rand -hex 32)"; echo "  made $var"; fi
done

# Auto-update (docs/AUTO_UPDATE.md): the updater needs this folder's full path, the
# user that owns it, the docker group, and a secret shared with the launcher.
if [ -z "$(get UPDATER_SECRET)" ]; then put UPDATER_SECRET "$(openssl rand -hex 32)"; echo "  made UPDATER_SECRET"; fi
if [ "$(get LAUNCHER_DIR)" != "$(pwd)" ]; then put LAUNCHER_DIR "$(pwd)"; echo "  LAUNCHER_DIR=$(pwd)"; fi
if [ -z "$(get UPDATER_UID)" ]; then put UPDATER_UID "$(stat -c %u .)"; put UPDATER_GID "$(stat -c %g .)"; fi
if [ -z "$(get DOCKER_GID)" ] && [ -S /var/run/docker.sock ]; then put DOCKER_GID "$(stat -c %g /var/run/docker.sock)"; fi

# 3. Profiles
if [ -z "$(get COMPOSE_PROFILES)" ]; then
  profiles="voice"
  for id in "${GAMES[@]}"; do profiles="$profiles,$id"; done
  put COMPOSE_PROFILES "$profiles"
  echo "  turned on: $profiles"
else
  for id in "${GAMES[@]}"; do
    case ",$(get COMPOSE_PROFILES)," in
      *",$id,"*) ;;
      *) put COMPOSE_PROFILES "$(get COMPOSE_PROFILES),$id"; echo "  turned on: $id" ;;
    esac
  done
fi

case "$(get AUTO_UPDATE)" in
  off|OFF|0|no|false) ;;
  *)
    case ",$(get COMPOSE_PROFILES)," in
      *",updater,"*) ;;
      *) p=$(get COMPOSE_PROFILES); put COMPOSE_PROFILES "${p:+$p,}updater"; echo "  turned on: updater (auto-update from main; AUTO_UPDATE=off in .env to stop)" ;;
    esac ;;
esac

# 4. Game code
for id in "${GAMES[@]}"; do
  var="$(echo "$id" | tr 'a-z-' 'A-Z_')_SRC"
  src=$(get "$var"); src=${src:-./game-src/$id}
  read -r _ _ url ref < <(grep -m1 -E '^# source: ' "games/$id/compose.yml" || echo "# source: ") || true
  ref=${ref:-main}
  if [ ! -d "$src/.git" ]; then
    if [ -z "${url:-}" ]; then echo "  $id: no '# source:' line in games/$id/compose.yml and no checkout at $src. Skipping."; continue; fi
    say "Checking out $id ($url, $ref) into $src"
    git clone --branch "$ref" "$url" "$src"
  elif [ "$UPDATE" = 1 ]; then
    say "Updating $id in $src"
    git -C "$src" pull --ff-only
  fi
  case "$src" in
    ../*|/*) echo "  note: $src is outside this folder. If the build stops with 'additional privileges requested', run with COMPOSE_BAKE=false (or move the checkout under game-src/)." ;;
  esac
done

# 5. Addresses
myip=$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)
for key in SITE_ADDRESS VOICE_ADDRESS; do
  host=$(get "$key")
  if [ -z "$host" ]; then echo "  warning: $key is empty in .env"; continue; fi
  if [[ "$host" =~ ^[0-9.]+$ ]]; then echo "  warning: $key is an IP address. It must be a DNS name (like voice.example.net) so HTTPS works."; continue; fi
  ip=$(getent hosts "$host" | awk '{print $1; exit}' || true)
  if [ -z "$ip" ]; then echo "  warning: $host ($key) has no DNS record yet. Add an A record pointing at ${myip:-this server}."
  elif [ -n "$myip" ] && [ "$ip" != "$myip" ]; then echo "  warning: $host points at $ip, but this server is $myip."
  else echo "  $key $host -> $ip"; fi
done

# 6. Start
if [ "$START" = 1 ]; then
  say "Starting everything"
  remove_leftovers
  if ! docker compose up -d --build --remove-orphans; then
    # A container left half-renamed by an interrupted recreate: clear it and try once more.
    remove_leftovers && docker compose up -d --remove-orphans
  fi
  # Caddy only reads the game routes (games/*/route.caddy) when it loads its config,
  # and compose doesn't restart it when a game is added, so reload it every time.
  docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile \
    || docker compose restart caddy
  docker compose ps
  case ",$(get COMPOSE_PROFILES)," in
    *",voice,"*)
      voice=$(get VOICE_ADDRESS)
      sleep 5
      if [ "$(curl -fsS --max-time 15 "https://$voice/" 2>/dev/null || true)" = "OK" ]; then
        echo "  voice: https://$voice answers"
      else
        echo "  warning: https://$voice doesn't answer yet. Check its DNS record, then: docker compose logs --tail=50 caddy livekit"
        echo "  (a new certificate can take a minute: try curl https://$voice/ again shortly; it should print OK)"
      fi ;;
  esac
fi
say "Done. Settings are in .env (keep it private and backed up)."

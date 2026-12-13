# Deploying at games.hardynetworks.net (Docker + Caddy, automatic HTTPS)

> Games that run in their own containers (Skyline Syndicate), voice, and adding new
> games are covered in **[HOSTING.md](HOSTING.md)**. It also has the folder layout
> and `.env` secrets those need.

`docker-compose.yml` runs two containers:

* **launcher**: the app (Node), with its SQLite database on the `launcher-data` volume.
* **caddy**: the web server in front of it. It answers on ports 80 and 443, gets a free
  Let's Encrypt certificate for your domain on first start, renews it automatically,
  redirects http to https and passes WebSockets (live games) through. Certificates are
  kept on the `caddy-data` volume.

## What you need

* A Linux server or VPS that stays on (1 CPU and 1 GB RAM is plenty), with a public IP.
  A home server works too if your router forwards ports 80 and 443 to it.
* Docker with the Compose plugin: `curl -fsSL https://get.docker.com | sh`
* Access to DNS for hardynetworks.net.

## Steps

1. **DNS:** add an `A` record: name `games`, value = the server's public IP
   (and an `AAAA` record if the server has IPv6). If you use Cloudflare, set it to
   "DNS only" (grey cloud) for the first start so Caddy can get its certificate.
   Check it with `ping games.hardynetworks.net`.
2. **Firewall:** open TCP 80 and 443 (and UDP 443 for HTTP/3) on the server and any
   cloud firewall. Caddy needs port 80 reachable to prove it owns the domain.
   For example with ufw: `sudo ufw allow 80,443/tcp && sudo ufw allow 443/udp`
3. **Get the code:**
   ```bash
   git clone https://github.com/Clasic-Board-Games/Game-Launcher.git
   cd Game-Launcher
   cp .env.example .env      # the domain is already games.hardynetworks.net
   ```
4. **Start it:**
   ```bash
   docker compose up -d --build
   docker compose logs -f caddy     # watch for "certificate obtained successfully", then Ctrl+C
   ```
5. Open **https://games.hardynetworks.net**, fill in **Set up your family** to make the parent account (this form only appears while the site has no family yet).

## Everyday commands

| Task | Command |
| --- | --- |
| Update to the latest code | Automatic after every merge to `main` ([AUTO_UPDATE.md](AUTO_UPDATE.md)); by hand: `./scripts/setup.sh --update` |
| See logs | `docker compose logs -f launcher` |
| Restart | `docker compose restart` |
| Stop | `docker compose down` (data and certificates are kept) |
| Back up the database | `docker compose cp launcher:/app/data/launcher.db ./launcher-backup.db` |

Rebuilding is what pulls new game versions: the image build runs `games:sync`
for every enabled entry in `games.json`. For private game repos, build with
`GITHUB_TOKEN=... docker compose build --secret id=github_token,env=GITHUB_TOKEN`
(or keep the game repos public).

Games in progress end when the launcher restarts (finished results are always
saved), so update when nobody is mid-game.

## Troubleshooting

* **Certificate errors / Caddy keeps retrying:** DNS doesn't point at this server yet,
  or port 80/443 is blocked. Check `docker compose logs caddy`.
* **Testing on a machine without a domain:** set `SITE_ADDRESS=localhost` in `.env`;
  Caddy then uses its own local certificate (your browser will warn once).
* **Something else already uses port 80/443** (another web server): stop it, or add
  this site to that server instead and point it at the launcher on port 3000.

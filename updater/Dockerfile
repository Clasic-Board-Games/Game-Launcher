# The Updater (docs/AUTO_UPDATE.md). Node plus the tools scripts/setup.sh and docker
# compose need. It works on the launcher folder mounted at the same path as on the host,
# so every relative path in docker-compose.yml means the same thing in here.
FROM node:22-alpine
RUN apk add --no-cache git bash openssl curl musl-utils docker-cli docker-cli-compose docker-cli-buildx
WORKDIR /updater
COPY package.json core.js run.js index.js ./
# State, git and docker settings. Runs as the host user who owns the launcher folder
# (UPDATER_UID in .env), so files it pulls stay editable by that user.
RUN mkdir -p /data/home && chmod -R 1777 /data
ENV DATA_DIR=/data HOME=/data/home PORT=8080
EXPOSE 8080
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "/updater/index.js"]

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache git
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY games ./games
COPY scripts ./scripts
COPY games.json car-games.json ./
# Fetch the games that live in their own repos (games.json) into .games/.
# For private game repos: docker build --secret id=github_token,env=GITHUB_TOKEN .
RUN --mount=type=secret,id=github_token,required=false \
    GITHUB_TOKEN="$(cat /run/secrets/github_token 2>/dev/null || true)" GAMES_SYNC_STRICT=1 \
    node --disable-warning=ExperimentalWarning scripts/sync-games.js
# The SQLite database lives here: mount a persistent volume at /app/data.
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
ENV PORT=3000 DATABASE_FILE=/app/data/launcher.db
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]

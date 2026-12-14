'use strict';
// The Updater's process: the update loop plus a small HTTP API on the internal Docker
// network (no public port, no Caddy route). Only the launcher calls it, with
// UPDATER_SECRET; the admin panel shows its status and buttons. See docs/AUTO_UPDATE.md.
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { createUpdater } = require('./core');
const { makeRun } = require('./run');

const dir = process.env.LAUNCHER_DIR || process.cwd();
const secret = process.env.UPDATER_SECRET || '';
const port = Number(process.env.PORT) || 8080;
const run = makeRun(dir);

const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const updater = createUpdater({
  dir,
  run,
  secret,
  launcherUrl: process.env.LAUNCHER_URL || 'http://launcher:3000',
  stateFile: path.join(process.env.DATA_DIR || '/data', 'state.json'),
  backupDir: '/app/data/backups',
  options: {
    pollMs: num(process.env.UPDATER_POLL_SECONDS, 120) * 1000,
    maxWaitMs: num(process.env.UPDATER_MAX_WAIT_MINUTES, 120) * 60_000,
    quietHour: num(process.env.UPDATER_QUIET_HOUR, 4),
    timeZone: process.env.UPDATER_TIMEZONE || 'America/Denver',
  },
});

const same = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

const server = http.createServer(async (req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.url === '/healthz') return send(200, { ok: true });
  if (!secret || !same(req.headers['x-updater-secret'] || '', secret)) return send(401, { error: 'Wrong or missing UPDATER_SECRET.' });
  try {
    if (req.method === 'GET' && req.url === '/status') return send(200, await updater.status());
    if (req.method === 'POST' && req.url === '/action') {
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 10_000) return send(413, { error: 'Too big' }); }
      const b = JSON.parse(raw || '{}');
      const r = await updater.action(String(b.action || ''), b.target ? String(b.target) : null);
      delete r.done;
      return send(200, r);
    }
    send(404, { error: 'Not found' });
  } catch (e) { send(400, { error: e.message }); }
});

if (!secret) console.warn('[updater] UPDATER_SECRET is empty: the admin panel cannot reach the updater. Run ./scripts/setup.sh.');
server.listen(port, () => {
  console.log(`[updater] watching ${dir}, API on :${port}`);
  updater.startLoop();
});

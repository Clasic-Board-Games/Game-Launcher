'use strict';
// Car builds of the games: the small offline versions that run on a family's car screen (docs/CAR_GAMES.md).
//
// car-games.json lists where each one lives: { id, repo, ref, path }. Each build is a plain folder with
// car.json, index.html and whatever else the page loads. The launcher fetches them into the data folder
// (on start and every few hours, so a game's merge reaches cars without rebuilding the launcher) and serves
// them to paired cars. A build's version is a hash of its files, so a car downloads it again only when it changed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const GAME_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const FILE_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const MAX_FILES = 300;
const MAX_FILE = 20 * 1024 * 1024;

function readConfig(file = process.env.CAR_GAMES_CONFIG || path.join(ROOT, 'car-games.json')) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (c.games || []).filter((g) => g && GAME_ID.test(g.id) && g.repo && g.enabled !== false);
  } catch {
    return [];
  }
}

const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 120000, ...opts }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(String(stdout).trim())));
});

function source(repo) {
  const local = path.resolve(ROOT, repo);
  if (!/^(https?:|git@|file:)/.test(repo) && fs.existsSync(local)) return { local };
  if (/^(https?:|git@|file:)/.test(repo)) return { url: repo };
  const token = process.env.GITHUB_TOKEN;
  return { url: token ? `https://x-access-token:${token}@github.com/${repo}.git` : `https://github.com/${repo}.git` };
}

/** Fetch one entry's car folder into <out>/<id>/. */
async function fetchOne(entry, out) {
  const src = source(entry.repo);
  let dir; let commit = 'local'; let tmp = null;
  if (src.local) dir = src.local;
  else {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'car-game-'));
    await run('git', ['init', '-q', tmp]);
    await run('git', ['-C', tmp, 'remote', 'add', 'origin', src.url]);
    await run('git', ['-C', tmp, 'fetch', '-q', '--depth', '1', 'origin', entry.ref || 'main']);
    await run('git', ['-C', tmp, 'checkout', '-q', 'FETCH_HEAD']);
    commit = await run('git', ['-C', tmp, 'rev-parse', '--short', 'HEAD']);
    dir = tmp;
  }
  try {
    const from = path.join(dir, entry.path || 'car');
    const car = JSON.parse(fs.readFileSync(path.join(from, 'car.json'), 'utf8'));
    if (car.id !== entry.id) throw new Error(`car.json says "${car.id}", car-games.json says "${entry.id}"`);
    if (!fs.existsSync(path.join(from, 'index.html'))) throw new Error('no index.html');
    const dest = path.join(out, entry.id);
    const next = `${dest}.next`;
    fs.rmSync(next, { recursive: true, force: true });
    fs.cpSync(from, next, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p) });
    fs.writeFileSync(path.join(next, '.source.json'), JSON.stringify({ repo: entry.repo.replace(/x-access-token:[^@]+@/, ''), ref: entry.ref || 'main', commit, at: new Date().toISOString() }));
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(next, dest);
    return commit;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Fetch every car build. Failures are logged and keep the last good copy. */
async function refreshAll(out, { log = console, entries = readConfig() } = {}) {
  fs.mkdirSync(out, { recursive: true });
  const done = [];
  for (const e of entries) {
    try {
      done.push(`${e.id}@${await fetchOne(e, out)}`);
    } catch (err) {
      const msg = String((err.stderr && String(err.stderr).trim()) || err.message).replace(/x-access-token:[^@]+@/g, '');
      log.warn(`[cars] couldn't fetch the car build of ${e.id} from ${e.repo}: ${msg.split('\n')[0]}`);
    }
  }
  return done;
}

function listFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full, r);
      else if (ent.isFile() && FILE_PATH.test(r)) {
        const size = fs.statSync(full).size;
        if (size > MAX_FILE) continue;
        out.push({ path: r, size, sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') });
      }
      if (out.length > MAX_FILES) throw new Error(`more than ${MAX_FILES} files`);
    }
  };
  walk(dir, '');
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, n);

/** Read every build in the folders: Map id -> { id, name, version, files, folder, ... }. */
function loadBuilds(dirs, { log = console } = {}) {
  const builds = new Map();
  for (const root of dirs) {
    if (!fs.existsSync(root)) continue;
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory() || !GAME_ID.test(ent.name)) continue;
      const folder = path.join(root, ent.name);
      try {
        const car = JSON.parse(fs.readFileSync(path.join(folder, 'car.json'), 'utf8'));
        if (car.id !== ent.name) throw new Error('car.json id doesn’t match its folder');
        const files = listFiles(folder);
        if (!files.some((f) => f.path === 'index.html')) throw new Error('no index.html');
        const version = crypto.createHash('sha256').update(files.map((f) => `${f.path}:${f.sha256}`).join('\n')).digest('hex').slice(0, 16);
        builds.set(car.id, {
          id: car.id, name: clean(car.name, 40) || car.id, blurb: clean(car.blurb, 120), version, folder, files,
          color: /^#[0-9a-fA-F]{6}$/.test(car.color) ? car.color : '#4cc2ff',
          icon: FILE_PATH.test(car.icon || '') && files.some((f) => f.path === car.icon) ? car.icon : null,
          minPlayers: Math.max(1, Math.min(6, Number(car.minPlayers) || 2)), maxPlayers: Math.max(1, Math.min(6, Number(car.maxPlayers) || 4)),
          bots: car.bots !== false, minutes: Math.max(0, Math.min(240, Number(car.minutes) || 0)),
        });
      } catch (e) {
        log.warn(`[cars] skipping the car build in ${folder}: ${e.message}`);
      }
    }
  }
  return builds;
}

module.exports = { readConfig, refreshAll, loadBuilds, listFiles, FILE_PATH, GAME_ID };

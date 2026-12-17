'use strict';
// The Updater: keeps the server on the latest `main` of the launcher and every game repo.
//
// Every few minutes it asks GitHub (git ls-remote, no API key) for the newest commit on
// main of the launcher and of each game that runs in its own container
// (games/<id>/compose.yml, "# source:" line). When one moved it:
//
//   1. pulls the new code into the server's checkout,
//   2. builds the new image while the old container keeps serving (a failed build
//      changes nothing on the site),
//   3. waits until nobody is playing that game (the launcher says who is where), up to
//      MAX_WAIT, then applies at the quiet hour,
//   4. restarts that one container and checks it answers,
//   5. if it doesn't, puts the previous image and code back (automatic rollback).
//
// A launcher update also runs scripts/setup.sh --no-start first, so a new games/<id>/
// folder gets its secret, its COMPOSE_PROFILES entry and its checkout, then starts.
// The launcher's database is backed up before the launcher restarts.
//
// Status, logs and the buttons (check, update now, swap now, roll back, pause) are in
// the launcher's admin panel, which talks to this over the internal network.
// See docs/AUTO_UPDATE.md.
const fs = require('node:fs');
const path = require('node:path');

const MIN = 60_000;
const DEFAULTS = {
  pollMs: 2 * MIN,
  waitPollMs: 15_000,
  maxWaitMs: 120 * MIN,
  quietHour: 4,
  timeZone: process.env.UPDATER_TIMEZONE || process.env.TZ || 'America/Denver',
  healthTimeoutMs: 60_000,
  healthEveryMs: 2_000,
  keepImages: 3,
  keepBackups: 5,
  buildTimeoutMs: 45 * MIN,
};

const short = (sha) => (sha ? String(sha).slice(0, 7) : null);

function readEnvFile(file) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** What docker-compose needs to know about one game, read from games/<id>/. */
function readGame(dir, id, env) {
  const folder = path.join(dir, 'games', id);
  let compose = '';
  try { compose = fs.readFileSync(path.join(folder, 'compose.yml'), 'utf8'); } catch { return null; }
  const source = /^# source:\s+(\S+)(?:\s+(\S+))?/m.exec(compose);
  const service = (/^services:\s*\n\s{2}([A-Za-z0-9_.-]+):/m.exec(compose) || [])[1] || id;
  const image = (/^\s{4}image:\s*(\S+)/m.exec(compose) || [])[1] || null;
  let route = '';
  try { route = fs.readFileSync(path.join(folder, 'route.caddy'), 'utf8'); } catch { /* no route */ }
  const port = Number((/reverse_proxy\s+[A-Za-z0-9_.-]+:(\d+)/.exec(route) || [])[1]) || 2567;
  let name = id;
  try { name = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).name || id; } catch { /* keep id */ }
  const srcVar = `${id.toUpperCase().replace(/-/g, '_')}_SRC`;
  const src = path.resolve(dir, env[srcVar] || `./game-src/${id}`);
  const profiles = String(env.COMPOSE_PROFILES || '').split(',').map((s) => s.trim());
  return {
    id, kind: 'game', name, service, image, port, src,
    repo: source ? source[1] : null, ref: source?.[2] || 'main',
    healthUrl: `http://${service}:${port}/`,
    enabled: profiles.includes(id),
    // The updater only sees this folder, so code checked out elsewhere can't be followed.
    outside: path.relative(dir, src).startsWith('..'),
  };
}

function createUpdater({
  dir,                      // the launcher checkout (the same path as on the host)
  run,                      // (cmd, args, { cwd, timeoutMs }) -> Promise<{ code, out }>
  fetchImpl = globalThis.fetch,
  launcherUrl = 'http://launcher:3000',
  secret = '',
  stateFile = null,
  backupDir = null,         // where launcher.db backups go (inside the launcher container)
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console,
  options = {},
} = {}) {
  const o = { ...DEFAULTS, ...options };
  const state = loadState();
  let timer = null;
  let checking = null;
  let lock = Promise.resolve();
  // A job cut short (the updater was stopped or restarted mid-update, for example by a
  // setup.sh run by hand): its checkout may be ahead of its container, so redo it.
  // Not needed when setup.sh ran by hand after it was cut short: that rebuilt and
  // restarted everything (it stamps .update.lock).
  let manualRunAt = 0;
  try { manualRunAt = fs.statSync(path.join(dir, '.update.lock')).mtimeMs; } catch { /* never ran */ }
  for (const s of Object.values(state.targets)) {
    if (['building', 'waiting', 'swapping', 'installing'].includes(s.status)) {
      const redo = !(manualRunAt > (s.changedAt || 0));
      Object.assign(s, { status: 'ok', step: null, playing: null, message: redo ? 'Interrupted. Running it again.' : 'Interrupted, then updated by hand.', interrupted: redo });
    }
  }
  const jobs = new Map();     // target id -> running job promise
  const wake = new Map();     // target id -> function that ends a wait early ("swap now")

  function loadState() {
    const blank = { paused: false, lastCheck: null, lastError: null, targets: {} };
    if (!stateFile) return blank;
    try { return { ...blank, ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; } catch { return blank; }
  }
  function save() {
    if (!stateFile) return;
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state, null, 1));
      fs.renameSync(stateFile + '.tmp', stateFile);
    } catch (e) { log.error?.('[updater] could not save state:', e.message); }
  }
  function ts(id) {
    if (!state.targets[id]) state.targets[id] = { status: 'ok', step: null, message: '', log: [], history: [], paused: false, skipSha: null };
    return state.targets[id];
  }
  function note(id, line) {
    const t = ts(id);
    const stamp = new Date(now()).toISOString().slice(11, 19);
    for (const l of String(line).split('\n').filter(Boolean)) t.log.push(`${stamp} ${l}`);
    if (t.log.length > 80) t.log.splice(0, t.log.length - 80);
    log.log?.(`[updater] ${id}: ${line}`);
    save();
  }
  function set(id, fields) { Object.assign(ts(id), fields, { changedAt: now() }); save(); }

  // ---- commands --------------------------------------------------------
  async function sh(id, cmd, args, { cwd = dir, timeoutMs = 10 * MIN, quiet = false, env } = {}) {
    let r = await run(cmd, args, { cwd, timeoutMs, ...(env ? { env } : {}) });
    // docker compose keeps the old container under "<id>_<name>" while it recreates a
    // service. If that run was cut short (or another compose run raced it), the next
    // recreate fails with "is already in use by container". Clear the leftover, retry once.
    if (r.code !== 0 && cmd === 'docker' && args[0] === 'compose' && args.includes('up') && /is already in use by container/.test(r.out)) {
      const removed = await removeLeftovers(id);
      if (removed) r = await run(cmd, args, { cwd, timeoutMs });
    }
    if (r.code !== 0 && !quiet) note(id, `${cmd} ${args.slice(0, 4).join(' ')} failed:\n${tail(r.out, 1500)}`);
    return r;
  }
  async function removeLeftovers(id) {
    const ps = await run('docker', ['compose', 'ps', '-a', '--format', '{{.ID}} {{.Name}}'], { cwd: dir, timeoutMs: MIN });
    const ids = ps.code === 0 ? ps.out.split('\n').map((l) => l.trim().split(/\s+/)).filter(([, n]) => /^[0-9a-f]{12}_/.test(n || '')).map(([i]) => i) : [];
    if (!ids.length) return false;
    note(id, `Removing leftover container(s) from an interrupted recreate: ${ids.join(' ')}`);
    await run('docker', ['rm', '-f', ...ids], { cwd: dir, timeoutMs: MIN });
    return true;
  }
  // setup.sh stops the updater when someone runs it by hand; this tells it the updater is the caller.
  const SETUP_ENV = { UPDATER_RUNNING_SETUP: '1' };

  async function must(id, cmd, args, opts) {
    const r = await sh(id, cmd, args, opts);
    if (r.code !== 0) throw Object.assign(new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed`), { out: r.out });
    return r.out.trim();
  }
  const git = (id, cwd, ...args) => sh(id, 'git', ['-C', cwd, ...args], { quiet: true });
  const compose = (id, args, opts) => must(id, 'docker', ['compose', ...args], opts);

  // ---- what to watch ---------------------------------------------------
  async function targets() {
    const env = readEnvFile(path.join(dir, '.env'));
    const list = [{
      id: 'launcher', kind: 'launcher', name: 'Launcher', service: 'launcher', src: dir,
      image: 'family-game-launcher', ref: env.UPDATER_LAUNCHER_BRANCH || 'main', enabled: true,
      repo: (await git('launcher', dir, 'remote', 'get-url', 'origin')).out.trim() || null,
      healthUrl: `${launcherUrl}/healthz`,
    }];
    let ids = [];
    try { ids = fs.readdirSync(path.join(dir, 'games')).filter((d) => fs.existsSync(path.join(dir, 'games', d, 'compose.yml'))).sort(); } catch { /* none */ }
    for (const id of ids) { const g = readGame(dir, id, env); if (g) list.push(g); }
    return list;
  }

  async function headOf(t) {
    if (!fs.existsSync(path.join(t.src, '.git'))) return null;
    const r = await git(t.id, t.src, 'rev-parse', 'HEAD');
    return r.code === 0 ? r.out.trim() : null;
  }
  async function remoteHead(t) {
    const r = await git(t.id, t.src, 'ls-remote', 'origin', `refs/heads/${t.ref}`);
    if (r.code !== 0) return { error: tail(r.out, 300) || 'git ls-remote failed' };
    const sha = r.out.trim().split(/\s+/)[0];
    return sha ? { sha } : { error: `No branch "${t.ref}" on the remote` };
  }

  // ---- players: is anyone at this game's tables? -------------------------
  async function activity() {
    try {
      const res = await fetchImpl(`${launcherUrl}/api/internal/activity`, { headers: { 'x-updater-secret': secret }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  }
  async function tell(body) {
    try {
      await fetchImpl(`${launcherUrl}/api/internal/updates`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-updater-secret': secret },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
    } catch { /* the launcher may be restarting: notices are best effort */ }
  }
  /** Players in a game right now (launcher: tables in progress in any plug-in game). */
  function busyCount(a, t) {
    if (!a) return null;
    if (t.kind === 'launcher') return a.pluginPlaying || 0;
    return a.games?.[t.id]?.playing || 0;
  }
  function hourIn(ms) {
    const h = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: o.timeZone }).format(new Date(ms));
    return Number(h) % 24;
  }

  /** Resolves when the target can restart: nobody playing, "swap now", or the quiet hour after MAX_WAIT. */
  async function waitForEmptyTables(t) {
    const start = now();
    let forced = false;
    wake.set(t.id, () => { forced = true; });
    try {
      for (;;) {
        if (forced) { note(t.id, 'Swap now pressed: not waiting for tables'); return 'forced'; }
        const a = await activity();
        const busy = busyCount(a, t);
        if (busy === 0) return 'idle';
        const waited = now() - start;
        if (waited >= o.maxWaitMs && hourIn(now()) === o.quietHour) { note(t.id, `Quiet hour: applying with ${busy ?? '?'} still playing`); return 'quiet-hour'; }
        const msg = busy == null
          ? 'Ready. Waiting to hear from the launcher who is playing.'
          : `Ready. Waiting for ${busy} player${busy === 1 ? '' : 's'} to finish${waited >= o.maxWaitMs ? `, or ${o.quietHour}:00` : ''}.`;
        if (ts(t.id).message !== msg) set(t.id, { message: msg, playing: busy });
        if (t.kind === 'game') await tell({ waiting: { gameId: t.id, name: t.name } });
        await sleep(o.waitPollMs);
      }
    } finally { wake.delete(t.id); }
  }

  async function healthy(url) {
    const end = now() + o.healthTimeoutMs;
    let last = 'no answer';
    while (now() < end) {
      try {
        const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(4000) });
        if (res.status < 500) return { ok: true };
        last = `HTTP ${res.status}`;
      } catch (e) { last = e.name === 'TimeoutError' ? 'timed out' : 'not reachable'; }
      await sleep(o.healthEveryMs);
    }
    return { ok: false, why: last };
  }

  // ---- images: keep the previous ones for rollback ---------------------
  const repoOf = (image) => image.replace(/:[^/:]+$/, '');
  async function saveImage(t, sha) {
    if (!t.image || !sha) return null;
    const tag = `${repoOf(t.image)}:rollback-${short(sha)}`;
    const r = await sh(t.id, 'docker', ['tag', t.image, tag], { quiet: true });
    return r.code === 0 ? tag : null;
  }
  async function pruneImages(t) {
    if (!t.image) return;
    const r = await sh(t.id, 'docker', ['image', 'ls', repoOf(t.image), '--format', '{{.Tag}}'], { quiet: true });
    if (r.code !== 0) return;
    // docker lists newest first.
    const old = r.out.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('rollback-')).slice(o.keepImages);
    for (const tag of old) await sh(t.id, 'docker', ['rmi', `${repoOf(t.image)}:${tag}`], { quiet: true });
  }

  // ---- code ------------------------------------------------------------
  async function fetchMain(t) {
    await must(t.id, 'git', ['-C', t.src, 'fetch', '-q', 'origin', `+refs/heads/${t.ref}:refs/remotes/origin/${t.ref}`]);
    return must(t.id, 'git', ['-C', t.src, 'rev-parse', `refs/remotes/origin/${t.ref}`]);
  }
  async function moveTo(t, sha) {
    const branch = (await git(t.id, t.src, 'rev-parse', '--abbrev-ref', 'HEAD')).out.trim();
    if (branch !== t.ref) {
      note(t.id, `Checkout was on "${branch}", switching to ${t.ref}`);
      await must(t.id, 'git', ['-C', t.src, 'checkout', '-q', '-B', t.ref, sha]);
      await git(t.id, t.src, 'branch', '-q', `--set-upstream-to=origin/${t.ref}`);
      return;
    }
    if ((await git(t.id, t.src, 'merge', '-q', '--ff-only', sha)).code === 0) return;
    const dirty = (await git(t.id, t.src, 'status', '--porcelain', '--untracked-files=no')).out.trim();
    if (dirty) throw new Error(`The checkout in ${path.relative(dir, t.src) || '.'} has local changes, so it can't follow main. Undo them on the server (git -C ${path.relative(dir, t.src) || '.'} stash) and press Update now.`);
    note(t.id, `main was rewritten: resetting to ${short(sha)}`);
    await must(t.id, 'git', ['-C', t.src, 'reset', '-q', '--hard', sha]);
  }
  async function subjects(t, from, to) {
    if (!from) return [];
    const r = await git(t.id, t.src, 'log', '--no-merges', '--format=%s', '-n', '12', `${from}..${to}`);
    return r.code === 0 ? r.out.split('\n').map((s) => s.trim()).filter(Boolean) : [];
  }
  async function changedFiles(t, from, to) {
    const r = await git(t.id, t.src, 'diff', '--name-only', from, to);
    return r.code === 0 ? r.out.split('\n').map((s) => s.trim()).filter(Boolean) : [];
  }

  function withLock(fn) {
    const next = lock.then(fn, fn);
    lock = next.catch(() => {});
    return next;
  }

  function finish(t, fields, entry) {
    const s = ts(t.id);
    if (entry) { s.history.unshift({ at: now(), ...entry }); s.history = s.history.slice(0, 12); }
    set(t.id, { step: null, playing: null, ...fields });
  }

  // ---- a game ----------------------------------------------------------
  async function updateGame(t, { force = false } = {}) {
    const s = ts(t.id);
    const fresh = !fs.existsSync(path.join(t.src, '.git'));
    if (fresh) return installGame(t);
    let from = null; let to = null; let tag = null; let built = false;
    try {
      set(t.id, { status: 'building', step: 'fetch', message: 'Getting the new code', error: null });
      from = await headOf(t);
      to = await fetchMain(t);
      if (to === from && !force) { finish(t, { status: 'ok', running: from, main: to, message: 'Up to date' }); return; }
      const what = await subjects(t, from, to);
      note(t.id, `main ${short(from)} → ${short(to)}${what.length ? `: ${what[0]}` : ''}`);
      await withLock(async () => {
        set(t.id, { step: 'build', message: `Building ${short(to)} (the current version keeps running)` });
        tag = await saveImage(t, from);
        await moveTo(t, to);
        const started = now();
        await compose(t.id, ['build', t.service], { timeoutMs: o.buildTimeoutMs });
        built = true;
        note(t.id, `Built in ${Math.round((now() - started) / 1000)} s`);
      });
      set(t.id, { status: 'waiting', step: 'wait', readyAt: now(), message: 'Ready. Waiting for tables to finish.' });
      await waitForEmptyTables(t);
      await withLock(async () => {
        set(t.id, { status: 'swapping', step: 'swap', message: 'Restarting with the new version' });
        await compose(t.id, ['up', '-d', '--no-deps', '--no-build', t.service]);
        set(t.id, { step: 'health', message: `Checking ${t.healthUrl}` });
        const h = await healthy(t.healthUrl);
        if (h.ok) {
          note(t.id, `Live on ${short(to)}`);
          finish(t, { status: 'ok', running: to, main: to, skipSha: null, message: 'Up to date', readyAt: null }, { from, to, result: 'updated', subjects: what });
          await tell({ updated: { gameId: t.id, from, to, subjects: what, first: false } });
          await pruneImages(t);
          return;
        }
        note(t.id, `Health check failed (${h.why}). Rolling back to ${short(from)}`);
        await rollbackTo(t, from, tag);
        finish(t, { status: 'failed', skipSha: to, main: to, error: `The new version (${short(to)}) didn't answer at /play/${t.id}/ (${h.why}), so ${short(from)} was put back.`, message: 'Rolled back' },
          { from, to, result: 'rolled back', subjects: what });
      });
    } catch (e) {
      note(t.id, e.message);
      // A failed build never touched the running container: put the code back to match it.
      if (!built && from && to && from !== to) await git(t.id, t.src, 'reset', '-q', '--hard', from);
      finish(t, { status: 'error', skipSha: to, main: to, running: from, error: e.message, message: 'Update failed. The current version is still running.' },
        to && to !== from ? { from, to, result: 'failed', subjects: [] } : null);
    }
  }

  async function rollbackTo(t, sha, tag) {
    if (tag) await sh(t.id, 'docker', ['tag', tag, t.image]);
    if (sha) await git(t.id, t.src, 'reset', '-q', '--hard', sha);
    await sh(t.id, 'docker', ['compose', 'up', '-d', '--no-deps', '--no-build', t.service]);
    const again = await healthy(t.healthUrl);
    note(t.id, again.ok ? `Back on ${short(sha)} and answering` : `Back on ${short(sha)}, but it isn't answering either (${again.why})`);
  }

  /** A game that has a games/<id>/ folder but no checkout yet: what setup.sh does, then start it. */
  async function installGame(t) {
    try {
      await withLock(async () => {
        set(t.id, { status: 'installing', step: 'setup', message: 'New game: secret, profile and checkout', error: null });
        note(t.id, `New game: ${t.name}`);
        await must(t.id, 'bash', ['scripts/setup.sh', '--no-start'], { timeoutMs: 15 * MIN, env: SETUP_ENV });
        const g = (await targets()).find((x) => x.id === t.id) || t;
        set(t.id, { step: 'build', message: 'Building' });
        await compose(t.id, ['up', '-d', '--build', g.service], { timeoutMs: o.buildTimeoutMs });
        await reloadCaddy(t.id);
        set(t.id, { step: 'health', message: `Checking ${g.healthUrl}` });
        const h = await healthy(g.healthUrl);
        const sha = await headOf(g);
        const what = await subjects(g, null, sha);
        if (!h.ok) {
          finish(g, { status: 'failed', running: sha, main: sha, error: `It started but doesn't answer at /play/${t.id}/ yet (${h.why}). Check its logs: docker compose logs ${g.service}` }, { from: null, to: sha, result: 'installed, not answering', subjects: what });
          return;
        }
        note(t.id, `Installed and live on ${short(sha)}`);
        finish(g, { status: 'ok', running: sha, main: sha, message: 'Up to date' }, { from: null, to: sha, result: 'installed', subjects: what });
        await tell({ updated: { gameId: t.id, from: null, to: sha, subjects: what, first: true } });
      });
    } catch (e) {
      note(t.id, e.message);
      finish(t, { status: 'error', error: `Setting up the new game failed: ${e.message}`, message: 'Install failed' });
    }
  }

  async function reloadCaddy(id) {
    const r = await sh(id, 'docker', ['compose', 'exec', '-T', 'caddy', 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'], { quiet: true });
    if (r.code !== 0) await sh(id, 'docker', ['compose', 'restart', 'caddy']);
  }

  async function backupDb(id) {
    if (!backupDir) return;
    const file = `${backupDir}/before-update-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.db`;
    const script = `const {DatabaseSync}=require('node:sqlite');const fs=require('node:fs');fs.mkdirSync(${JSON.stringify(backupDir)},{recursive:true});`
      + `const db=new DatabaseSync(process.env.DATABASE_FILE||'/app/data/launcher.db');db.exec("VACUUM INTO '${file}'");`
      + `const old=fs.readdirSync(${JSON.stringify(backupDir)}).filter(f=>f.startsWith('before-update-')).sort().reverse().slice(${o.keepBackups});`
      + `for(const f of old)fs.rmSync(${JSON.stringify(backupDir)}+'/'+f);`;
    const r = await sh(id, 'docker', ['compose', 'exec', '-T', 'launcher', 'node', '--disable-warning=ExperimentalWarning', '-e', script], { quiet: true });
    note(id, r.code === 0 ? `Backed up the database to ${file}` : `Database backup failed, carrying on:\n${tail(r.out, 400)}`);
  }

  // ---- the launcher ----------------------------------------------------
  async function updateLauncher(t, { force = false } = {}) {
    let from = null; let to = null; let tag = null; let built = false; let files = [];
    try {
      set(t.id, { status: 'building', step: 'fetch', message: 'Getting the new code', error: null });
      from = await headOf(t);
      to = await fetchMain(t);
      if (to === from && !force) { finish(t, { status: 'ok', running: from, main: to, message: 'Up to date' }); return; }
      const what = await subjects(t, from, to);
      files = from ? await changedFiles(t, from, to) : [];
      note(t.id, `main ${short(from)} → ${short(to)}${what.length ? `: ${what[0]}` : ''}`);
      const touched = (re) => files.some((f) => re.test(f));
      let newGames = [];
      let gamesToRecreate = [];
      await withLock(async () => {
        const before = new Map((await targets()).filter((x) => x.kind === 'game').map((g) => [g.id, g]));
        set(t.id, { step: 'build', message: `Building ${short(to)} (the current version keeps running)` });
        tag = await saveImage(t, from);
        await moveTo(t, to);
        // New settings, secrets, profiles and game checkouts, like setup.sh on a fresh server.
        const setup = await sh(t.id, 'bash', ['scripts/setup.sh', '--no-start'], { timeoutMs: 15 * MIN, env: SETUP_ENV });
        note(t.id, setup.code === 0 ? 'setup.sh --no-start done' : 'setup.sh reported a problem (see above), carrying on');
        const after = (await targets()).filter((x) => x.kind === 'game' && x.enabled);
        newGames = after.filter((g) => !before.has(g.id) || !before.get(g.id).enabled);
        gamesToRecreate = after.filter((g) => before.has(g.id) && before.get(g.id).enabled && files.some((f) => f.startsWith(`games/${g.id}/compose.yml`)));
        await compose(t.id, ['build', 'launcher'], { timeoutMs: o.buildTimeoutMs });
        for (const g of newGames) {
          note(t.id, `New game: ${g.name}. Building it`);
          set(g.id, { status: 'installing', step: 'build', message: 'New game: building', error: null });
          await compose(t.id, ['build', g.service], { timeoutMs: o.buildTimeoutMs });
        }
        if (touched(/^updater\//)) await compose(t.id, ['build', 'updater'], { timeoutMs: o.buildTimeoutMs });
        built = true;
      });
      set(t.id, { status: 'waiting', step: 'wait', readyAt: now(), message: 'Ready. Waiting for tables to finish.' });
      await waitForEmptyTables(t);
      await withLock(async () => {
        set(t.id, { status: 'swapping', step: 'swap', message: 'Restarting the launcher' });
        await backupDb(t.id);
        await compose(t.id, ['up', '-d', '--no-deps', '--no-build', 'launcher']);
        set(t.id, { step: 'health', message: `Checking ${t.healthUrl}` });
        const h = await healthy(t.healthUrl);
        if (!h.ok) {
          note(t.id, `Health check failed (${h.why}). Rolling back to ${short(from)}`);
          await rollbackTo(t, from, tag);
          for (const g of newGames) finish(g, { status: 'waiting-launcher', message: 'Waits for the launcher update that adds it' });
          finish(t, { status: 'failed', skipSha: to, main: to, error: `The new launcher (${short(to)}) didn't answer (${h.why}), so ${short(from)} was put back.`, message: 'Rolled back' },
            { from, to, result: 'rolled back', subjects: what });
          return;
        }
        // Everything else the change touched.
        for (const g of newGames) {
          await compose(g.id, ['up', '-d', '--no-deps', '--no-build', g.service]);
          const gh = await healthy(g.healthUrl);
          const sha = await headOf(g);
          finish(g, gh.ok ? { status: 'ok', running: sha, main: sha, message: 'Up to date' } : { status: 'failed', running: sha, main: sha, error: `Started but doesn't answer at /play/${g.id}/ yet (${gh.why}).` },
            { from: null, to: sha, result: gh.ok ? 'installed' : 'installed, not answering', subjects: await subjects(g, null, sha) });
          if (gh.ok) await tell({ updated: { gameId: g.id, from: null, to: sha, subjects: [], first: true } });
        }
        if (touched(/^voice\//) && readEnvFile(path.join(dir, '.env')).COMPOSE_PROFILES?.split(',').includes('voice')) {
          await sh(t.id, 'docker', ['compose', 'up', '-d', '--no-deps', '--no-build', '--force-recreate', 'livekit']);
        }
        // A changed Caddyfile is a new file on disk, which the running Caddy's mount
        // doesn't see: restart it. New or changed routes only need a reload.
        if (touched(/^Caddyfile$/)) await sh(t.id, 'docker', ['compose', 'up', '-d', '--no-deps', '--force-recreate', 'caddy']);
        else if (newGames.length || touched(/^games\/[^/]+\/route\.caddy$/)) await reloadCaddy(t.id);
        note(t.id, `Live on ${short(to)}`);
        finish(t, { status: 'ok', running: to, main: to, skipSha: null, message: 'Up to date', readyAt: null }, { from, to, result: 'updated', subjects: what });
        await pruneImages(t);
      });
      // A game whose container settings changed restarts on its own schedule (after its tables finish).
      for (const g of gamesToRecreate) if (!jobs.has(g.id)) start(g, () => updateGame(g, { force: true }));
      if (touched(/^updater\//) || touched(/^docker-compose\.yml$/)) await restartSelf(t.id);
    } catch (e) {
      note(t.id, e.message);
      if (!built && from && to && from !== to) await git(t.id, t.src, 'reset', '-q', '--hard', from);
      finish(t, { status: 'error', skipSha: to, main: to, running: from, error: e.message, message: 'Update failed. The current version is still running.' },
        to && to !== from ? { from, to, result: 'failed', subjects: [] } : null);
    }
  }

  /** The updater can't recreate its own container from inside it, so a one-off helper does. */
  async function restartSelf(id) {
    note(id, 'Restarting the updater with its new version');
    await sh(id, 'docker', ['compose', 'run', '-d', '--rm', '--no-deps', '--entrypoint', 'sh', 'updater', '-c',
      'sleep 5; docker compose up -d --no-deps --no-build updater']);
  }

  // ---- manual rollback (admin "Roll back") -------------------------------
  async function rollback(t) {
    const last = ts(t.id).history.find((h) => h.result === 'updated' && h.from);
    if (!last) throw new Error('No earlier version to go back to.');
    const tag = `${repoOf(t.image)}:rollback-${short(last.from)}`;
    await withLock(async () => {
      set(t.id, { status: 'swapping', step: 'swap', message: `Rolling back to ${short(last.from)}` });
      const has = await sh(t.id, 'docker', ['image', 'inspect', tag], { quiet: true });
      if (has.code !== 0) { finish(t, { status: 'ok', message: 'Up to date' }); throw new Error(`The saved image ${tag} is gone, so there is nothing to roll back to.`); }
      if (t.kind === 'launcher') await backupDb(t.id);
      await rollbackTo(t, last.from, tag);
      // Stay on the old version until main moves again (or Update now).
      finish(t, { status: 'held', running: last.from, skipSha: ts(t.id).main || last.to, message: `Rolled back by an admin. Stays on ${short(last.from)} until main changes again.` },
        { from: last.to, to: last.from, result: 'rolled back by admin', subjects: [] });
    });
  }

  // ---- the loop --------------------------------------------------------
  function start(t, fn) {
    const p = Promise.resolve().then(fn).catch((e) => note(t.id, e.message || String(e))).finally(() => jobs.delete(t.id));
    jobs.set(t.id, p);
    return p;
  }

  async function check({ force = false } = {}) {
    if (checking) return checking;
    checking = (async () => {
      const list = await targets();
      for (const t of list) {
        const s = ts(t.id);
        s.name = t.name; s.kind = t.kind; s.repo = t.repo; s.ref = t.ref; s.enabled = t.enabled;
        if (!t.enabled) { if (!jobs.has(t.id)) set(t.id, { status: 'off', message: `Not in COMPOSE_PROFILES. Add "${t.id}" to turn it on.` }); continue; }
        if (jobs.has(t.id)) continue;
        if (!t.repo) { set(t.id, { status: 'error', error: `games/${t.id}/compose.yml has no "# source:" line, so there is nothing to watch.` }); continue; }
        if (t.outside) { set(t.id, { status: 'error', error: `Its code is checked out outside the launcher folder (${t.src}), where the updater can't reach it. Remove the ${t.id.toUpperCase().replace(/-/g, '_')}_SRC line from .env and run ./scripts/setup.sh so it moves to game-src/${t.id}.` }); continue; }
        const head = await headOf(t);
        if (!head) {
          // A new game. The launcher update that added it installs it; this covers one added by hand.
          if (!state.paused && !s.paused && !jobs.has('launcher')) start(t, () => installGame(t));
          else set(t.id, { status: 'new', message: 'New game, not installed yet' });
          continue;
        }
        if (s.interrupted && !state.paused && !s.paused && !(t.kind === 'game' && jobs.has('launcher'))) {
          s.interrupted = false;
          note(t.id, 'The last update was interrupted: running it again');
          start(t, () => (t.kind === 'launcher' ? updateLauncher(t, { force: true }) : updateGame(t, { force: true })));
          continue;
        }
        const remote = await remoteHead(t);
        if (remote.error) { set(t.id, { running: head, checkError: remote.error }); continue; }
        const behind = remote.sha !== head;
        set(t.id, { running: head, main: remote.sha, checkError: null });
        if (!behind) {
          if (s.status !== 'ok') set(t.id, { status: 'ok', message: 'Up to date', error: null, skipSha: null });
          continue;
        }
        if (s.skipSha === remote.sha && !force) continue; // failed or rolled back: wait for a new commit
        if (state.paused || s.paused) { set(t.id, { status: 'paused', message: 'Update waiting (paused)' }); continue; }
        // The launcher first: its update may add games and change settings games rely on.
        if (t.kind === 'game' && jobs.has('launcher')) continue;
        start(t, () => (t.kind === 'launcher' ? updateLauncher(t) : updateGame(t)));
      }
      state.lastCheck = now();
      save();
    })().catch((e) => { state.lastError = e.message; log.error?.('[updater] check failed:', e); }).finally(() => { checking = null; });
    return checking;
  }

  async function action(name, id) {
    const list = await targets();
    const t = id ? list.find((x) => x.id === id) : null;
    if (id && !t) throw new Error(`Unknown: ${id}`);
    switch (name) {
      case 'check': check({ force: false }); return { ok: true };
      case 'pause': if (t) set(t.id, { paused: true }); else { state.paused = true; save(); } return { ok: true };
      case 'resume':
        if (t) set(t.id, { paused: false, ...(ts(t.id).status === 'paused' ? { status: 'ok' } : {}) }); else { state.paused = false; save(); }
        check(); return { ok: true };
      case 'update': {
        if (!t) throw new Error('Which one?');
        if (jobs.has(t.id)) {
          if (wake.has(t.id)) { wake.get(t.id)(); return { ok: true, note: 'Swapping now' }; }
          throw new Error('It is already updating.');
        }
        set(t.id, { skipSha: null });
        start(t, () => (t.kind === 'launcher' ? updateLauncher(t, { force: true }) : updateGame(t, { force: true })));
        return { ok: true };
      }
      case 'swap-now': {
        if (!t || !wake.has(t.id)) throw new Error('Nothing is waiting to swap.');
        wake.get(t.id)();
        return { ok: true };
      }
      case 'rollback': {
        if (!t) throw new Error('Which one?');
        if (jobs.has(t.id)) throw new Error('Wait for the current update to finish first.');
        const p = start(t, () => rollback(t));
        return { ok: true, done: p };
      }
      default: throw new Error(`Unknown action: ${name}`);
    }
  }

  async function status() {
    const list = await targets();
    const out = list.map((t) => {
      const s = ts(t.id);
      return {
        id: t.id, kind: t.kind, name: t.name, repo: t.repo, ref: t.ref, enabled: t.enabled,
        running: s.running || null, main: s.main || null, behind: !!(s.running && s.main && s.running !== s.main),
        status: s.status, step: s.step, message: s.message, error: s.error || null, checkError: s.checkError || null,
        paused: !!s.paused, busy: jobs.has(t.id), waiting: wake.has(t.id), readyAt: s.readyAt || null, playing: s.playing ?? null,
        changedAt: s.changedAt || null, log: s.log.slice(-40), history: s.history,
      };
    });
    return {
      paused: !!state.paused, lastCheck: state.lastCheck, lastError: state.lastError, pollSeconds: Math.round(o.pollMs / 1000),
      quietHour: o.quietHour, timeZone: o.timeZone, maxWaitMinutes: Math.round(o.maxWaitMs / MIN), targets: out,
    };
  }

  function startLoop() {
    const tick = () => { check(); };
    tick();
    timer = setInterval(tick, o.pollMs);
    return () => clearInterval(timer);
  }

  return { check, action, status, startLoop, targets, idle: () => Promise.all([...jobs.values()]), _state: state };
}

function tail(s, n) { s = String(s || '').trim(); return s.length > n ? '…' + s.slice(-n) : s; }

module.exports = { createUpdater, readEnvFile, readGame };

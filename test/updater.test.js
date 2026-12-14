'use strict';
// Auto-update (updater/): real git repos in a temp folder, a fake docker and a fake launcher.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createUpdater } = require('../updater/core');
const { makeRun } = require('../updater/run');

const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
Object.assign(process.env, GIT_ENV);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const quiet = { log() {}, error() {} };

function gameFiles(root, id) {
  write(path.join(root, 'games', id, 'compose.yml'), `# ${id}\n# source: REMOTE_${id} main\nservices:\n  ${id}:\n    profiles: [${id}]\n    image: ${id}:local\n`);
  write(path.join(root, 'games', id, 'route.caddy'), `handle_path /play/${id}/* {\n\treverse_proxy ${id}:2567\n}\n`);
  write(path.join(root, 'games', id, 'manifest.json'), JSON.stringify({ id, name: id === 'demo' ? 'Demo Game' : 'New Game' }));
}

/** A launcher checkout with one game (demo) and the remotes they follow. */
function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-'));
  const remotes = path.join(tmp, 'remotes');
  const mkRemote = (name, files) => {
    const bare = path.join(remotes, `${name}.git`);
    git(tmp, 'init', '-q', '--bare', '-b', 'main', bare);
    const work = path.join(tmp, `work-${name}`);
    git(tmp, 'clone', '-q', bare, work);
    git(work, 'checkout', '-q', '-b', 'main');
    files(work);
    git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'first');
    git(work, 'push', '-q', 'origin', 'main');
    return { bare, work };
  };
  const demo = mkRemote('demo', (w) => write(path.join(w, 'index.html'), 'v1'));
  const fresh = mkRemote('fresh', (w) => write(path.join(w, 'index.html'), 'fresh'));
  const launcher = mkRemote('launcher', (w) => {
    gameFiles(w, 'demo');
    fs.writeFileSync(path.join(w, 'games', 'demo', 'compose.yml'), fs.readFileSync(path.join(w, 'games', 'demo', 'compose.yml'), 'utf8').replace('REMOTE_demo', demo.bare));
    write(path.join(w, '.gitignore'), '.env\ngame-src/\n');
    // Stand-in for scripts/setup.sh --no-start: turn on and check out every game.
    write(path.join(w, 'scripts', 'setup.sh'), `#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
echo setup >> setup-ran.txt
for f in games/*/compose.yml; do
  id=$(basename "$(dirname "$f")")
  grep -q "COMPOSE_PROFILES=.*$id" .env || sed -i "s/^COMPOSE_PROFILES=\\(.*\\)/COMPOSE_PROFILES=\\1,$id/" .env
  read -r _ _ url ref < <(grep -m1 '^# source: ' "$f")
  [ -d "game-src/$id/.git" ] || git clone -q --branch "$ref" "$url" "game-src/$id"
done
`);
  });
  const dir = path.join(tmp, 'launcher');
  git(tmp, 'clone', '-q', launcher.bare, dir);
  write(path.join(dir, '.env'), 'COMPOSE_PROFILES=voice,demo\n');
  git(dir, 'clone', '-q', '--branch', 'main', demo.bare, path.join(dir, 'game-src', 'demo'));
  return { tmp, dir, demo, fresh, launcher };
}

function push(work, file, text, msg) {
  write(path.join(work, file), text);
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', msg);
  git(work, 'push', '-q', 'origin', 'main');
  return git(work, 'rev-parse', 'HEAD');
}

/** docker is fake (records calls); git and bash are real. */
function harness(env, { buildFails = false, health = () => 200, playing = () => 0, conflictOnce = false, stateFile = null } = {}) {
  const real = makeRun(env.dir);
  const docker = [];
  const told = [];
  const run = async (cmd, args, opts) => {
    if (cmd === 'docker') {
      docker.push(args.join(' '));
      if (buildFails && args[0] === 'compose' && args[1] === 'build') return { code: 1, out: 'npm ERR! build broke' };
      if (conflictOnce && args[0] === 'compose' && args[1] === 'up') { conflictOnce = false; return { code: 1, out: 'Error response from daemon: Conflict. The container name "/880f1a038b93_game-launcher-demo-1" is already in use by container "bdc3"' }; }
      if (args[0] === 'compose' && args[1] === 'ps') return { code: 0, out: 'bdc3c25f54f5 880f1a038b93_game-launcher-demo-1\naaaa game-launcher-caddy-1\n' };
      return { code: 0, out: args[0] === 'image' && args[1] === 'ls' ? 'rollback-5\nrollback-4\nrollback-3\nrollback-2\nlocal' : '' };
    }
    return real(cmd, args, opts);
  };
  let polls = 0;
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/api/internal/activity')) { polls += 1; return Response.json({ pluginPlaying: 0, games: { demo: { playing: playing(polls) } } }); }
    if (url.endsWith('/api/internal/updates')) { told.push(JSON.parse(init.body)); return Response.json({ ok: true }); }
    return new Response('', { status: health(url) });
  };
  const u = createUpdater({
    dir: env.dir, run, fetchImpl, secret: 's', log: quiet, stateFile, backupDir: '/app/data/backups', sleep: () => new Promise((r) => setImmediate(r)),
    options: { waitPollMs: 0, healthTimeoutMs: 30, healthEveryMs: 0 },
  });
  return { u, docker, told, polls: () => polls };
}

const statusOf = async (u, id) => (await u.status()).targets.find((t) => t.id === id);

test('updater: a new commit on a game is built, waits for players, goes live', async () => {
  const env = setup();
  const before = git(path.join(env.dir, 'game-src', 'demo'), 'rev-parse', 'HEAD');
  const after = push(env.demo.work, 'index.html', 'v2', 'Bigger cards on phones (#4)');
  // Two players are mid-game for the first three checks.
  const h = harness(env, { playing: (n) => (n <= 3 ? 2 : 0) });
  await h.u.check();
  await h.u.idle();
  const t = await statusOf(h.u, 'demo');
  assert.equal(t.status, 'ok');
  assert.equal(t.running, after);
  assert.equal(git(path.join(env.dir, 'game-src', 'demo'), 'rev-parse', 'HEAD'), after);
  assert.deepEqual(t.history[0].subjects, ['Bigger cards on phones (#4)']);
  assert.equal(t.history[0].from, before);
  // Old image saved for rollback, built before the swap, only that one service.
  const i = (s) => h.docker.findIndex((c) => c.startsWith(s));
  assert.ok(i(`tag demo:local demo:rollback-${before.slice(0, 7)}`) >= 0);
  assert.ok(i('compose build demo') > i('tag demo:local'));
  assert.ok(i('compose up -d --no-deps --no-build demo') > i('compose build demo'));
  // It waited: players were told, and it only swapped once they were done.
  assert.ok(h.polls() >= 4);
  assert.ok(h.told.some((b) => b.waiting?.gameId === 'demo'));
  assert.ok(h.told.some((b) => b.updated?.gameId === 'demo' && b.updated.to === after));
  // Old rollback images beyond the last 3 are removed.
  assert.ok(h.docker.includes('rmi demo:rollback-2'));
  // Nothing new: nothing happens.
  const n = h.docker.length;
  await h.u.check(); await h.u.idle();
  assert.equal(h.docker.length, n);
  // The launcher was up to date the whole time.
  assert.equal((await statusOf(h.u, 'launcher')).status, 'ok');
  // An admin rolls it back: the saved image and the old code come back, and it stays there.
  await h.u.action('rollback', 'demo');
  await h.u.idle();
  const back = await statusOf(h.u, 'demo');
  assert.equal(back.status, 'held');
  assert.equal(back.running, before);
  assert.equal(git(path.join(env.dir, 'game-src', 'demo'), 'rev-parse', 'HEAD'), before);
  assert.ok(h.docker.includes(`tag demo:rollback-${before.slice(0, 7)} demo:local`));
  const m = h.docker.length;
  await h.u.check(); await h.u.idle();
  assert.equal(h.docker.length, m);
  assert.equal((await statusOf(h.u, 'demo')).status, 'held');
});

test('updater: a version that does not answer is rolled back and not retried', async () => {
  const env = setup();
  const src = path.join(env.dir, 'game-src', 'demo');
  const before = git(src, 'rev-parse', 'HEAD');
  const bad = push(env.demo.work, 'index.html', 'broken', 'Break it');
  let broken = true;
  const h = harness(env, { health: () => (broken ? 502 : 200) });
  // The rollback image answers again.
  const real = h.docker.push.bind(h.docker);
  h.docker.push = (c) => { if (c.startsWith('tag demo:rollback-')) broken = false; return real(c); };
  await h.u.check(); await h.u.idle();
  const t = await statusOf(h.u, 'demo');
  assert.equal(t.status, 'failed');
  assert.equal(t.running, before);
  assert.equal(git(src, 'rev-parse', 'HEAD'), before);
  assert.ok(h.docker.includes(`tag demo:rollback-${before.slice(0, 7)} demo:local`));
  assert.match(t.error, /didn't answer/);
  assert.equal(t.history[0].result, 'rolled back');
  // Same broken commit: left alone.
  const n = h.docker.length;
  await h.u.check(); await h.u.idle();
  assert.equal(h.docker.length, n);
  assert.equal((await statusOf(h.u, 'demo')).status, 'failed');
  // A fix on main is picked up.
  broken = false;
  const fixed = push(env.demo.work, 'index.html', 'v3', 'Fix it');
  await h.u.check(); await h.u.idle();
  assert.equal((await statusOf(h.u, 'demo')).running, fixed);
  assert.notEqual(fixed, bad);
});

test('updater: a failed build leaves the running version alone', async () => {
  const env = setup();
  const src = path.join(env.dir, 'game-src', 'demo');
  const before = git(src, 'rev-parse', 'HEAD');
  push(env.demo.work, 'index.html', 'v2', 'Change');
  const h = harness(env, { buildFails: true });
  await h.u.check(); await h.u.idle();
  const t = await statusOf(h.u, 'demo');
  assert.equal(t.status, 'error');
  assert.equal(git(src, 'rev-parse', 'HEAD'), before);
  assert.ok(!h.docker.some((c) => c.startsWith('compose up')));
  assert.ok(t.log.join('\n').includes('npm ERR! build broke'));
});

test('updater: pause holds updates; swap now skips the wait', async () => {
  const env = setup();
  const after = push(env.demo.work, 'index.html', 'v2', 'Change');
  const h = harness(env, { playing: () => 3 });
  await h.u.action('pause');
  await h.u.check(); await h.u.idle();
  assert.equal((await statusOf(h.u, 'demo')).status, 'paused');
  assert.ok(!h.docker.some((c) => c.includes('build')));
  await h.u.action('resume');
  // Players never leave; wait until it is waiting, then press Swap now.
  await h.u.check();
  for (let i = 0; i < 200 && !(await statusOf(h.u, 'demo')).waiting; i++) await new Promise((r) => setImmediate(r));
  assert.equal((await statusOf(h.u, 'demo')).status, 'waiting');
  await h.u.action('swap-now', 'demo');
  await h.u.idle();
  assert.equal((await statusOf(h.u, 'demo')).running, after);
});

test('updater: a launcher change that adds a game sets it up and starts it', async () => {
  const env = setup();
  const w = env.launcher.work;
  gameFiles(w, 'fresh');
  fs.writeFileSync(path.join(w, 'games', 'fresh', 'compose.yml'), fs.readFileSync(path.join(w, 'games', 'fresh', 'compose.yml'), 'utf8').replace('REMOTE_fresh', env.fresh.bare));
  const to = push(w, 'Caddyfile', 'site {}', 'Add Fresh game');
  const h = harness(env);
  await h.u.check(); await h.u.idle();
  const l = await statusOf(h.u, 'launcher');
  assert.equal(l.status, 'ok', l.error);
  assert.equal(l.running, to);
  assert.ok(fs.existsSync(path.join(env.dir, 'setup-ran.txt')));
  assert.ok(fs.existsSync(path.join(env.dir, 'game-src', 'fresh', '.git')));
  const i = (s) => h.docker.indexOf(s);
  assert.ok(i('compose build launcher') >= 0);
  assert.ok(i('compose build fresh') >= 0);
  assert.ok(i('compose up -d --no-deps --no-build launcher') > i('compose build fresh'));
  assert.ok(i('compose up -d --no-deps --no-build fresh') > i('compose up -d --no-deps --no-build launcher'));
  // The Caddyfile changed, so Caddy restarts (a reload would not see the new file).
  assert.ok(i('compose up -d --no-deps --force-recreate caddy') >= 0);
  // The database is backed up just before the launcher restarts.
  const backup = h.docker.findIndex((c) => c.startsWith('compose exec -T launcher node'));
  assert.ok(backup >= 0 && backup < i('compose up -d --no-deps --no-build launcher'));
  const f = await statusOf(h.u, 'fresh');
  assert.equal(f.status, 'ok');
  assert.equal(f.history[0].result, 'installed');
  assert.ok(h.told.some((b) => b.updated?.gameId === 'fresh' && b.updated.first));
});

test('updater: clears a container left half-renamed by another compose run, and redoes an interrupted update', async () => {
  const env = setup();
  const after = push(env.demo.work, 'index.html', 'v2', 'Change');
  const h = harness(env, { conflictOnce: true });
  await h.u.check(); await h.u.idle();
  assert.ok(h.docker.includes('rm -f bdc3c25f54f5'));
  assert.equal((await statusOf(h.u, 'demo')).running, after);
  assert.equal(h.docker.filter((c) => c === 'compose up -d --no-deps --no-build demo').length, 2);

  // The updater was stopped mid-build: on restart it runs that update again...
  const stateFile = path.join(env.tmp, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ targets: { demo: { status: 'building', step: 'build', log: [], history: [], changedAt: Date.now() + 1000 } } }));
  const again = harness(env, { stateFile });
  await again.u.check(); await again.u.idle();
  assert.ok(again.docker.includes('compose build demo'));
  assert.equal((await statusOf(again.u, 'demo')).status, 'ok');
  // ...unless setup.sh ran by hand afterwards (it stamps .update.lock).
  fs.writeFileSync(stateFile, JSON.stringify({ targets: { demo: { status: 'building', step: 'build', log: [], history: [], changedAt: Date.now() - 60000 } } }));
  fs.writeFileSync(path.join(env.dir, '.update.lock'), '');
  const hand = harness(env, { stateFile });
  await hand.u.check(); await hand.u.idle();
  assert.ok(!hand.docker.some((c) => c.includes('build')));
});

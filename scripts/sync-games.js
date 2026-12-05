#!/usr/bin/env node
'use strict';
// Fetches game plug-ins that live in their own repositories into .games/<id>/.
//
//   npm run games:sync                 # every enabled entry in games.json
//   npm run games:sync -- --only Clasic-Board-Games/Acquire
//
// Each entry in games.json: { repo: "owner/name", ref: "main" | "v1.2.0" | <commit>, path: ".", enabled: true }
// `repo` can also be a full git URL or a local folder (handy while developing a game).
// Private repos: set GITHUB_TOKEN and it is used for github.com clones.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { normalizeManifest } = require('../server/games');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.games');
const config = JSON.parse(fs.readFileSync(path.resolve(ROOT, process.env.GAMES_CONFIG || 'games.json'), 'utf8'));
const onlyIdx = process.argv.indexOf('--only');
const only = onlyIdx > 0 ? process.argv[onlyIdx + 1] : null;

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString().trim();

function source(repo) {
  if (fs.existsSync(repo)) return { local: path.resolve(ROOT, repo) };
  if (/^(https?:|git@|file:)/.test(repo)) return { url: repo };
  const token = process.env.GITHUB_TOKEN;
  return { url: token ? `https://x-access-token:${token}@github.com/${repo}.git` : `https://github.com/${repo}.git` };
}

function fetchRepo(entry) {
  const src = source(entry.repo);
  if (src.local) return { dir: src.local, commit: 'local', cleanup: () => {} };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'game-'));
  run('git', ['init', '-q', tmp]);
  run('git', ['-C', tmp, 'remote', 'add', 'origin', src.url]);
  run('git', ['-C', tmp, 'fetch', '-q', '--depth', '1', 'origin', entry.ref || 'main']);
  run('git', ['-C', tmp, 'checkout', '-q', 'FETCH_HEAD']);
  const commit = run('git', ['-C', tmp, 'rev-parse', '--short', 'HEAD']);
  return { dir: tmp, commit, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

function syncOne(entry) {
  const { dir, commit, cleanup } = fetchRepo(entry);
  try {
    const pluginDir = path.join(dir, entry.path || '.');
    const manifestPath = path.join(pluginDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) throw new Error(`no manifest.json in ${entry.path || '.'}`);
    const manifest = normalizeManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    const dest = path.join(OUT, manifest.id);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(pluginDir, dest, { recursive: true, filter: (p) => !/[\\/](\.git|node_modules)([\\/]|$)/.test(p) });
    // A game may have its own npm dependencies for its server code.
    if (fs.existsSync(path.join(dest, 'package.json'))) {
      run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: dest });
    }
    fs.writeFileSync(path.join(dest, '.source.json'), JSON.stringify({ repo: entry.repo, ref: entry.ref, commit, syncedAt: new Date().toISOString() }, null, 2));
    return `${manifest.id} ${manifest.version} from ${entry.repo}@${entry.ref || 'main'} (${commit})`;
  } finally {
    cleanup();
  }
}

fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
for (const entry of config.games || []) {
  if (only ? entry.repo !== only : entry.enabled === false) continue;
  try {
    console.log(`✓ ${syncOne(entry)}`);
  } catch (e) {
    failed++;
    const msg = (e.stderr && e.stderr.toString().trim()) || e.message;
    console.error(`✗ ${entry.repo}: ${msg.replace(/x-access-token:[^@]+@/g, '')}`);
  }
}
if (failed && process.env.GAMES_SYNC_STRICT === '1') process.exit(1);

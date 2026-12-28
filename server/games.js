'use strict';
// Loads game plug-ins from the games/ folder. Each plug-in is a folder with a
// manifest.json, and (when playable) a server module and a client page.
// See docs/GAME_PLUGINS.md for the full contract.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STATUSES = ['live', 'beta', 'coming-soon'];
const AGGREGATES = ['sum', 'max', 'min', 'avg', 'last', 'count'];
const RANKING_TYPES = ['elo', 'reported', 'stat', 'openskill'];
const BUILTIN_COLUMNS = ['rank', 'score', 'played', 'wins', 'winRate', 'lastPlayed'];
// Library shelves (the type tabs) and the tags the library filters use.
const SHELVES = ['board', 'card', 'dice-tile', 'two-player', 'party', 'kids', 'casino'];
const TAGS = ['co-op', 'kid-friendly'];

/** A shelf for a manifest that doesn't name one, from its category and player count. */
function guessShelf(m) {
  const c = String(m.category || '').toLowerCase();
  if (m.casino || /casino/.test(c)) return 'casino';
  if (/kid/.test(c)) return 'kids';
  if (/party|mystery|co-?op/.test(c)) return 'party';
  if (/card/.test(c)) return 'card';
  if (/dice|tile/.test(c)) return 'dice-tile';
  if (m.players?.max === 2) return 'two-player';
  return 'board';
}

function fail(id, msg) {
  throw new Error(`Game plug-in "${id}": ${msg}`);
}

const ASSET_PATH = /^assets\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:svg|png|jpe?g|webp|avif|gif)$/;
const ASSET_URL = /^https:\/\/[^\s"'()<>\\]+$/;

/** Turn a manifest image path into the URL the browser loads. With the game's
 *  folder, the URL carries a hash of the file (?v=...), so replaced art shows up
 *  at once instead of after the browser's one-day cache runs out. */
function assetUrl(id, value, field, folder) {
  const v = String(value);
  if (ASSET_URL.test(v)) return v;
  if (!ASSET_PATH.test(v)) fail(id, `${field} must be a file in the game's assets/ folder (like assets/cover.jpg) or an https address`);
  const url = `/game-assets/${id}/${v.slice('assets/'.length)}`;
  if (!folder) return url;
  try {
    const hash = crypto.createHash('sha1').update(fs.readFileSync(path.join(folder, v))).digest('hex').slice(0, 10);
    return `${url}?v=${hash}`;
  } catch {
    return url;
  }
}

const IN_PERSON_SCORES = ['high', 'low', 'order', 'winner', 'teams', 'together'];
/** The in-person rules with defaults filled in. Games that say nothing are scored by highest score. */
function inPersonRules(m, bad) {
  if (m.inPerson === false || m.casino) return false;
  const p = m.inPerson ?? {};
  if (typeof p !== 'object' || Array.isArray(p)) bad('inPerson must be false or an object');
  const score = p.score || (m.teams ? 'teams' : (m.tags || []).includes('co-op') ? 'together' : 'high');
  if (!IN_PERSON_SCORES.includes(score)) bad(`inPerson.score must be one of ${IN_PERSON_SCORES.join(', ')}`);
  const players = { min: Math.max(2, m.players.min), max: Math.max(2, m.players.max), ...(p.players || {}) };
  if (score === 'winner') players.min = players.max = 2;
  if (!(Number.isInteger(players.min) && Number.isInteger(players.max) && players.min >= 1 && players.max >= players.min && players.max <= 20)) bad('inPerson.players needs a min and a max');
  for (const k of ['ranked', 'casualBecause']) if (p[k] != null && (typeof p[k] !== 'string' || p[k].length > 120)) bad(`inPerson.${k} must be text of 120 characters or fewer`);
  return { score, unit: p.unit === 'dollars' ? 'dollars' : 'points', rounds: p.rounds === true, endsAt: Number(p.endsAt) > 0 ? Number(p.endsAt) : null,
    draws: p.draws === true, players, ladder: p.ladder || null, ranked: p.ranked || null, casualBecause: p.casualBecause || null };
}

/** Validate a manifest and fill in defaults. Throws on a broken manifest. */
function normalizeManifest(raw, folderName, folder) {
  const m = { ...raw };
  const id = m.id || folderName;
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) fail(id, 'id must be lower-case letters, digits and dashes');
  if (folderName && id !== folderName) fail(id, `id must match its folder name (${folderName})`);
  m.id = id;
  if (!m.name) fail(id, 'name is required');
  m.status = m.status || 'live';
  if (!STATUSES.includes(m.status)) fail(id, `status must be one of ${STATUSES.join(', ')}`);
  m.version = m.version || '0.0.0';
  m.players = { min: 1, max: 6, ...(m.players || {}) };
  m.options = Array.isArray(m.options) ? m.options : [];
  for (const o of m.options) {
    if (!o.key || !o.label) fail(id, 'every option needs key and label');
    o.type = o.type || 'select';
    if (o.type === 'select' && !Array.isArray(o.choices)) fail(id, `option ${o.key} needs choices`);
  }
  m.cover = { colors: ['#1D4ED8', '#B91C1C', '#15803D'], ...(m.cover || {}) };
  // Optional art. Paths are inside the game's assets/ folder (served at
  // /game-assets/<id>/...) or full https addresses.
  if (m.cover.image != null) m.cover.image = assetUrl(id, m.cover.image, 'cover.image', folder);
  if (m.cover.position != null && !/^[a-z0-9.% -]{1,40}$/i.test(m.cover.position)) fail(id, 'cover.position must be a CSS background-position like "center 30%"');
  if (m.icon != null) m.icon = assetUrl(id, m.icon, 'icon', folder);
  if (m.banner != null) m.banner = assetUrl(id, m.banner, 'banner', folder);
  // The classic game this one plays like, finishing the sentence "Plays like ..."
  // (for example "the classic Uno"). Shown on the sign-in page and the game page.
  // Plain words only: never another company's logo or art.
  if (m.playsLike != null) {
    m.playsLike = String(m.playsLike).replace(/\s+/g, ' ').trim().replace(/^plays like\s+/i, '');
    if (!m.playsLike) delete m.playsLike;
    else if (m.playsLike.length > 90) fail(id, 'playsLike must be 90 characters or fewer');
  }

  // Other names people might type to find the game in the library search (public/game-search.js):
  // the classic's other spellings or nicknames, like "Cluedo" or "Connect 4". Plain words only.
  if (m.searchNames != null) {
    if (!Array.isArray(m.searchNames) || m.searchNames.length > 12 || m.searchNames.some((n) => typeof n !== 'string' || !n.trim() || n.length > 40)) fail(id, 'searchNames must list up to 12 names of 40 characters or fewer');
    m.searchNames = [...new Set(m.searchNames.map((n) => n.replace(/\s+/g, ' ').trim()))];
  } else m.searchNames = [];

  // "showcase": false keeps a family-only game off the public sign-in page (for a
  // game that can't be shown to visitors, like one that uses another company's cards).
  // Signed-in players still see it in the library as usual.
  if (m.showcase != null && typeof m.showcase !== 'boolean') fail(id, 'showcase must be true or false');
  m.showcase = m.showcase !== false;

  // Where the game sits in the library (docs/GAME_PLUGINS.md "Library shelf and tags"): one
  // shelf (the type tabs) and optional tags the filters use. A game without a shelf gets one
  // guessed from its category, so older plug-ins still land somewhere sensible.
  if (m.shelf != null && !SHELVES.includes(m.shelf)) fail(id, `shelf must be one of ${SHELVES.join(', ')}`);
  m.shelf = m.shelf || guessShelf(m);
  if (m.tags != null && (!Array.isArray(m.tags) || m.tags.some((t) => !TAGS.includes(t)))) fail(id, `tags can only hold ${TAGS.join(', ')}`);
  m.tags = [...new Set(m.tags || [])];

  // Couch play (docs/COUCH.md). "tv": true means the game can show a table on a paired TV
  // (spectator seat with #tv=1). "watch": true lets friends watch a table from another home
  // (spectator seat with #watch=<table>). "howToPlay" is the rules card on the game page,
  // the How to play button while playing, and the quick rules on the TV.
  // "walkIn": true is for party games: people who scan the code come straight in unless the host
  // picks "Ask me first", and nobody can scan in while a game is on.
  for (const k of ['tv', 'watch', 'walkIn']) {
    if (m[k] != null && typeof m[k] !== 'boolean') fail(id, `${k} must be true or false`);
    m[k] = m[k] === true;
  }
  // "teams": { "size": 2 } is for games played in fixed teams (docs/GAME_PLUGINS.md "Team games"): the game
  // sends each seat's team with a result, both partners' ranks move together, and cups draw the teams by rank.
  if (m.teams != null) {
    const size = Number(m.teams.size);
    if (!Number.isInteger(size) || size < 2 || size > 4) fail(id, 'teams.size must be 2, 3 or 4');
    m.teams = { size };
  }
  // "inPerson": how the real-life version is scored when someone logs it (docs/IN_PERSON.md). false leaves the game out.
  m.inPerson = inPersonRules(m, (msg) => fail(id, msg));
  // "phone": "portrait" is for games held upright on a phone, "any" for games that play both ways. The rest turn sideways in full screen.
  if (m.phone != null && !['portrait', 'landscape', 'any'].includes(m.phone)) fail(id, 'phone must be portrait, landscape or any');
  if (m.howToPlay != null) {
    const h = m.howToPlay;
    const str = (v, max, field) => {
      if (v == null) return undefined;
      if (typeof v !== 'string' || !v.trim() || v.length > max) fail(id, `howToPlay.${field} must be text of ${max} characters or fewer`);
      return v.trim();
    };
    if (typeof h !== 'object' || !Array.isArray(h.steps) || !h.steps.length || h.steps.length > 8) fail(id, 'howToPlay.steps must list 1 to 8 steps');
    m.howToPlay = {
      goal: str(h.goal, 160, 'goal'),
      steps: h.steps.map((st, i) => ({ title: str(st?.title, 40, `steps[${i}].title`) || fail(id, `howToPlay.steps[${i}].title is missing`), text: str(st?.text, 220, `steps[${i}].text`) || fail(id, `howToPlay.steps[${i}].text is missing`) })),
      tip: str(h.tip, 160, 'tip'),
      video: h.video != null ? assetUrl(id, h.video, 'howToPlay.video', folder) : undefined,
    };
  }

  m.stats = Array.isArray(m.stats) ? m.stats : [];
  const statKeys = new Set();
  for (const s of m.stats) {
    if (!s.key || !s.label) fail(id, 'every stat needs key and label');
    s.aggregate = s.aggregate || 'sum';
    if (!AGGREGATES.includes(s.aggregate)) fail(id, `stat ${s.key}: aggregate must be one of ${AGGREGATES.join(', ')}`);
    s.format = s.format || 'number';
    statKeys.add(s.key);
  }

  const r = { type: 'elo', label: 'Rating', start: 1000, k: 32, ...(m.ranking || {}) };
  if (!RANKING_TYPES.includes(r.type)) fail(id, `ranking.type must be one of ${RANKING_TYPES.join(', ')}`);
  if (r.type === 'stat') {
    if (!statKeys.has(r.stat)) fail(id, 'ranking.stat must name one of the stats');
    r.start = 0;
  }
  if (r.type === 'openskill') {
    // Rated by OpenSkill on separate ladders (for example classic, quick, marathon).
    // The launcher's own leaderboard and profile cards show the primary ladder.
    r.ladders = Array.isArray(r.ladders) && r.ladders.length ? r.ladders : [{ key: 'default', label: r.label }];
    for (const l of r.ladders) if (!/^[a-z0-9-]{1,30}$/.test(l.key || '')) fail(id, 'every ranking ladder needs a key (lower-case letters, digits, dashes)');
    r.primaryLadder = r.primaryLadder || r.ladders[0].key;
    if (!r.ladders.some((l) => l.key === r.primaryLadder)) fail(id, 'ranking.primaryLadder must be one of the ladders');
    r.start = 1200;
  }
  if (m.inPerson?.ladder && !(r.ladders || []).some((l) => l.key === m.inPerson.ladder)) fail(id, 'inPerson.ladder must be one of the ladders');
  if (r.badges !== undefined && typeof r.badges !== 'boolean') fail(id, 'ranking.badges must be true or false');
  r.tiers = Array.isArray(r.tiers) ? [...r.tiers].sort((a, b) => a.min - b.min) : [];
  if (r.levelEvery != null && !(r.levelEvery > 0)) fail(id, 'ranking.levelEvery must be a positive number');
  m.ranking = r;

  const lb = { columns: ['rank', 'score', 'played', 'wins'], ...(m.leaderboard || {}) };
  const builtinCol = (c) => BUILTIN_COLUMNS.includes(c) || (String(c).startsWith('stat:') && statKeys.has(c.slice(5)));
  for (const c of lb.columns) {
    if (builtinCol(c)) continue;
    fail(id, `leaderboard column "${c}" is not a built-in column or "stat:<key>" of a declared stat`);
  }
  // Optional extra boards (tabs next to Everyone/Family), each sorted its own way: [{ key, label, sortBy, columns? }].
  if (lb.boards !== undefined) {
    if (!Array.isArray(lb.boards)) fail(id, 'leaderboard.boards must be an array');
    for (const b of lb.boards) {
      if (!b || !/^[a-z0-9-]+$/i.test(b.key || '') || !b.label) fail(id, 'each leaderboard board needs a key and a label');
      for (const c of b.columns || []) if (!builtinCol(c)) fail(id, `leaderboard board "${b.key}" column "${c}" is not a built-in column or "stat:<key>" of a declared stat`);
      if (b.sortBy && b.sortBy.startsWith('stat:') && !statKeys.has(b.sortBy.slice(5))) fail(id, `leaderboard board "${b.key}" sorts by an undeclared stat`);
    }
  }
  m.leaderboard = lb;
  m.profileStats = (m.profileStats || m.stats.slice(0, 3).map((s) => `stat:${s.key}`))
    .filter((c) => BUILTIN_COLUMNS.includes(c) || statKeys.has(String(c).replace(/^stat:/, '')));
  m.familyTotals = Array.isArray(m.familyTotals) ? m.familyTotals : [];
  for (const t of m.familyTotals) {
    if (!statKeys.has(t.stat)) fail(id, `familyTotals: unknown stat ${t.stat}`);
    t.aggregate = t.aggregate || 'sum';
  }

  if (m.external) {
    // A game that runs on its own server and site. The launcher signs players in
    // and opens it with a player token; see docs/LAUNCHER_SYNC.md.
    const envName = `GAME_URL_${id.toUpperCase().replace(/-/g, '_')}`;
    // Usually a path on this same site (for example /play/skyline-syndicate), which the web
    // server in front of the launcher sends to the game's container. A full address also works.
    const url = String(process.env[envName] || m.external.url || '').replace(/\/+$/, '');
    const samesite = /^\/[a-z0-9][a-z0-9/_-]*$/i.test(url);
    if (url && !samesite && !/^https?:\/\/[^/]+/.test(url)) fail(id, `external.url (or ${envName}) must be a path like /play/${id} or an http(s) address`);
    m.external = { ...m.external, url: url || null, origin: url && !samesite ? new URL(url).origin : null, urlEnv: envName };
    m.kind = 'external';
    m.playable = m.status !== 'coming-soon' && !!url;
    return m;
  }
  m.kind = 'plugin';
  m.playable = m.status !== 'coming-soon';
  if (m.playable) {
    m.server = m.server || 'server.js';
    m.client = m.client || 'client/index.html';
  }
  return m;
}

function checkServerModule(id, mod) {
  for (const fn of ['setup', 'view', 'move', 'result']) {
    if (typeof mod[fn] !== 'function') fail(id, `server module must export ${fn}()`);
  }
}

/**
 * Load every plug-in under one or more folders. Later folders win when two
 * plug-ins share an id, so a game synced from its own repo (.games/) replaces
 * a bundled placeholder. Broken plug-ins are skipped with a warning, not fatal.
 */
function loadGames(dirs, { log = console } = {}) {
  const games = new Map();
  for (const dir of [].concat(dirs)) if (dir) loadInto(games, path.resolve(dir), log);
  return games;
}

function loadInto(games, dir, log) {
  if (!dir || !fs.existsSync(dir)) return games;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const folder = path.join(dir, entry.name);
    const manifestPath = path.join(folder, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = normalizeManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')), entry.name, folder);
      let server = null;
      if (manifest.playable && manifest.kind === 'plugin') {
        const serverPath = path.join(folder, manifest.server);
        server = require(serverPath);
        checkServerModule(manifest.id, server);
        if (!fs.existsSync(path.join(folder, manifest.client))) fail(manifest.id, `client page ${manifest.client} not found`);
      }
      games.set(manifest.id, { manifest, server, folder });
    } catch (e) {
      log.warn(`[games] skipped ${entry.name}: ${e.message}`);
    }
  }
  return games;
}

/** The manifest fields the browser needs. */
function publicManifest(m) {
  const { server, ...rest } = m;
  return { ...rest, clientUrl: m.playable && m.kind === 'plugin' ? `/games/${m.id}/${m.client}` : null };
}

/** What the sign-in page shows about a game: name, art and what it plays like.
 *  Safe for visitors who aren't signed in (no URLs to the game, no stats). */
function showcaseEntry(m) {
  return {
    id: m.id, name: m.name, tagline: m.tagline || '', playsLike: m.playsLike || null, status: m.status,
    icon: m.icon || null, banner: m.banner || null, cover: { image: m.cover.image || null, position: m.cover.position || null, colors: m.cover.colors },
  };
}

module.exports = { loadGames, normalizeManifest, publicManifest, showcaseEntry, BUILTIN_COLUMNS, AGGREGATES, SHELVES, TAGS };

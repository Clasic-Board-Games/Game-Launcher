// The game library (home page): family pick of the week, search, filters, type tabs, shelves
// and "Pick for us". Shelf and tags come from each game's manifest (docs/GAME_PLUGINS.md
// "Library shelf and tags"); favorites, recent games, family plays and the pick from GET /api/library.
import { mountLobbies, paintLobbies } from './people.js';

let C = null; // { S, api, esc, av, show, toast, go, cover, gameIcon, updateBadge, whatsNew, hostRoom, relDate, refreshFriends }
export function initLibrary(ctx) { C = ctx; }

const SHELVES = [['all', 'All games'], ['board', 'Board'], ['card', 'Card'], ['dice-tile', 'Dice & tile'], ['two-player', 'Two-player'], ['party', 'Party & mystery'], ['kids', 'Kids'], ['casino', 'Casino']];
const PLAYERS = [['Any', 0], ['1', 1], ['2', 2], ['3', 3], ['4', 4], ['5', 5], ['6', 6], ['8+', 8]];
const TIMES = [['Any length', 'any'], ['15 min or less', '15'], ['30 min or less', '30'], ['Long game, 45 min+', 'long']];
const TAGS = [['TV mode', 'tv'], ['Co-op', 'co-op'], ['Kid friendly', 'kid-friendly'], ['New games', 'new']];
const SORTS = [['fit', 'Best fit'], ['az', 'A to Z'], ['played', 'Most played'], ['short', 'Shortest first']];

// Filters stay set while you move around the site and come back.
const F = { q: '', players: 0, time: 'any', tags: new Set(), shelf: 'all', sort: 'fit' };
let L = { games: [], favorites: new Set(), recent: [], plays: {}, pick: null, canPick: false, picked: null };

const esc = (v) => C.esc(v);
const svg = {
  star: '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>',
  people: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M16 4.8a3.4 3.4 0 010 6.4M18.5 14.8c1.6.8 2.6 2.5 3 5.2"/></svg>',
  clock: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  search: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#565B7A" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  shuffle: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>',
};

const isNew = (g) => g.recentUpdate?.kind === 'new';
const hasTag = (g, t) => (t === 'tv' ? g.tv : t === 'new' ? isNew(g) : (g.tags || []).includes(t));
const inShelf = (g, s) => s === 'all' || (s === 'kids' ? g.shelf === 'kids' || hasTag(g, 'kid-friendly') : g.shelf === s);
const playersText = (g) => (g.players.min === g.players.max ? `${g.players.min} players` : `${g.players.min} to ${g.players.max} players`);
const byId = (id) => L.games.find((g) => g.id === id);
const filtering = () => !!(F.q.trim() || F.players || F.time !== 'any' || F.tags.size || F.shelf !== 'all');

function fits(g) {
  const q = F.q.trim().toLowerCase();
  if (q && !`${g.name} ${g.playsLike || ''} ${g.category || ''} ${g.tagline || ''}`.toLowerCase().includes(q)) return false;
  const p = g.players || { min: 1, max: 99 };
  if (F.players && !(p.min <= F.players && p.max >= F.players)) return false;
  const mins = g.durationMinutes || 30;
  if (F.time === '15' && mins > 15) return false;
  if (F.time === '30' && mins > 30) return false;
  if (F.time === 'long' && mins < 45) return false;
  for (const t of F.tags) if (!hasTag(g, t)) return false;
  return inShelf(g, F.shelf);
}

function sorted(list) {
  const plays = (g) => L.plays[g.id] || 0;
  const by = {
    az: (a, b) => a.name.localeCompare(b.name),
    played: (a, b) => plays(b) - plays(a) || a.name.localeCompare(b.name),
    short: (a, b) => (a.durationMinutes || 30) - (b.durationMinutes || 30) || a.name.localeCompare(b.name),
    fit: (a, b) => (plays(b) + (L.favorites.has(b.id) ? 20 : 0)) - (plays(a) + (L.favorites.has(a.id) ? 20 : 0)) || a.name.localeCompare(b.name),
  };
  return list.slice().sort(by[F.sort] || by.fit);
}

function card(g, { note = '', lobby = false } = {}) {
  const fav = L.favorites.has(g.id);
  const tags = [isNew(g) && 'New', g.tv && 'TV mode', hasTag(g, 'co-op') && 'Co-op', hasTag(g, 'kid-friendly') && 'Kid friendly'].filter(Boolean);
  return `<article class="game-card lib-card">
    <div class="game-cover" style="background:${C.cover(g)};${g.playable ? '' : 'filter:saturate(.55)'}">${g.status === 'coming-soon' ? '<span class="badge" style="background:#fff;color:#565B7A">Coming soon</span>' : ''}${C.updateBadge(g)}
      <button type="button" class="lib-star${fav ? ' on' : ''}" data-act="libFav" data-game="${esc(g.id)}" aria-pressed="${fav}" aria-label="${fav ? 'Remove' : 'Add'} ${esc(g.name)} ${fav ? 'from' : 'to'} your favorites">${svg.star}</button></div>
    <div class="game-body">
      <h3 class="game-title">${C.gameIcon(g, 28)}${esc(g.name)}</h3>
      ${g.playsLike ? `<span class="small muted" style="font-weight:700">Plays like ${esc(g.playsLike)}</span>` : ''}
      <span class="lib-meta"><span>${svg.people}${esc(playersText(g))}</span>${g.durationMinutes ? `<span>${svg.clock}${esc(g.durationMinutes)} min</span>` : ''}</span>
      ${tags.length ? `<span class="lib-tags">${tags.map((t) => `<span>${t}</span>`).join('')}</span>` : ''}
      ${note ? `<span class="lib-note">${esc(note)}</span>` : ''}${lobby ? C.whatsNew(g) : ''}
      ${lobby && g.playable && !g.casino ? `<div data-lobby-for="${esc(g.id)}"></div>` : ''}
      <div class="row" style="margin-top:auto;gap:8px;padding-top:4px">${g.playable ? `<button class="btn sm primary" data-act="host" data-game="${esc(g.id)}">Play</button>` : ''}<a class="btn sm soft" href="/game/${esc(g.id)}">${g.playable ? 'Stats' : 'Details'}</a></div>
    </div></article>`;
}

const shelf = (title, sub, games, { notes = {}, empty = '' } = {}) => (games.length || empty ? `<section class="lib-shelf">
  <div class="lib-head"><h2>${esc(title)}</h2>${sub ? `<span class="muted">${esc(sub)}</span>` : ''}</div>
  ${games.length ? `<div class="lib-row">${games.map((g) => `<div class="lib-cell">${card(g, { note: notes[g.id] })}</div>`).join('')}</div>` : `<div class="lib-empty">${empty}</div>`}
</section>` : '');

function recentNote(at) {
  const d = Math.floor((Date.now() - at) / 864e5);
  return d <= 0 ? 'You played today' : d === 1 ? 'You played yesterday' : d < 7 ? `You played ${new Date(at).toLocaleDateString(undefined, { weekday: 'long' })}` : `You played ${C.relDate(at)}`;
}

function shelvesHtml() {
  const all = L.games;
  const recent = L.recent.map((r) => [byId(r.gameId), r.at]).filter(([g]) => g);
  const favs = all.filter((g) => L.favorites.has(g.id));
  const played = all.filter((g) => L.plays[g.id]).sort((a, b) => L.plays[b.id] - L.plays[a.id]).slice(0, 10);
  const counts = (s) => all.filter((g) => inShelf(g, s)).length;
  const tileFor = (s) => all.filter((g) => inShelf(g, s)).sort((a, b) => (L.plays[b.id] || 0) - (L.plays[a.id] || 0))[0];
  return [
    shelf('Keep playing', 'Your last few games', recent.map(([g]) => g), { notes: Object.fromEntries(recent.map(([g, at]) => [g.id, recentNote(at)])) }),
    shelf('Your favorites', favs.length ? 'Starred by you' : '', favs, { empty: 'Tap the star on any game and it lands here, just for you.' }),
    shelf('New on the shelf', 'Added this week', all.filter(isNew)),
    shelf('Family favorites this month', 'Most played by your family', played, { notes: Object.fromEntries(played.map((g) => [g.id, `Played ${L.plays[g.id]} time${L.plays[g.id] === 1 ? '' : 's'} this month`])) }),
    shelf('Quick games', '15 minutes or less', all.filter((g) => g.durationMinutes && g.durationMinutes <= 15)),
    shelf('Great on the TV', 'Big screen board, phones in hand', all.filter((g) => g.tv)),
    `<section class="lib-shelf"><div class="lib-head"><h2>Browse by type</h2></div>
      <div class="lib-types">${SHELVES.slice(1).filter(([s]) => counts(s)).map(([s, label]) => { const g = tileFor(s); return `<button type="button" class="lib-type" data-act="libShelf" data-shelf="${s}">
        <span class="lib-type-art" style="background:${C.cover(g)}" aria-hidden="true"></span><span class="lib-type-text"><b>${esc(label)}</b><span>${counts(s)} game${counts(s) === 1 ? '' : 's'}</span></span></button>`; }).join('')}</div></section>`,
    `<section class="lib-shelf"><div class="lib-head"><h2>All games</h2><span class="muted">${all.length} in the library, A to Z</span></div>
      <div class="grid-games">${all.slice().sort((a, b) => a.name.localeCompare(b.name)).map((g) => card(g, { lobby: true })).join('')}</div></section>`,
  ].join('');
}

function resultsHtml() {
  const res = sorted(L.games.filter(fits));
  const bits = [];
  if (F.players) bits.push(F.players >= 8 ? '8 or more players' : `${F.players} player${F.players === 1 ? '' : 's'}`);
  if (F.time !== 'any') bits.push({ 15: '15 minutes or less', 30: '30 minutes or less', long: 'long games' }[F.time]);
  if (F.shelf !== 'all') bits.push(SHELVES.find((s) => s[0] === F.shelf)[1].toLowerCase());
  for (const t of F.tags) bits.push(TAGS.find((x) => x[1] === t)[0].toLowerCase());
  if (F.q.trim()) bits.push(`"${F.q.trim()}"`);
  return `<section class="lib-shelf">
    <div class="lib-results-head"><h2>${res.length} game${res.length === 1 ? ' fits' : 's fit'}${bits.length ? `: ${esc(bits.join(', '))}` : ''}</h2>
      <label class="lib-sort">Sort <select data-change="libSort">${SORTS.map(([v, l]) => `<option value="${v}"${F.sort === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <button type="button" class="btn sm soft" data-act="libClear">Clear filters</button></div>
    ${res.length ? `<div class="grid-games">${res.map((g) => card(g, { lobby: true })).join('')}</div>`
      : '<div class="card"><h3 style="font-size:20px">No game fits all of that</h3><p class="muted" style="margin:6px 0 0">Try one less filter. Most games add bots to fill empty seats.</p></div>'}
  </section>`;
}

function pickedHtml() {
  const g = L.picked && byId(L.picked);
  if (!g) return '';
  const pool = filtering() ? L.games.filter(fits).length : L.games.length;
  return `<section class="lib-picked" aria-live="polite">
    <span class="lib-picked-art" style="background:${C.cover(g)}" aria-hidden="true"></span>
    <div style="flex:1 1 240px;display:flex;flex-direction:column;gap:4px"><span class="lib-kicker" style="color:#0A4F49">Tonight's pick</span><h2 style="font-size:28px">${esc(g.name)}</h2>
      <span class="small">${g.playsLike ? `Plays like ${esc(g.playsLike)} · ` : ''}${esc(playersText(g))}${g.durationMinutes ? ` · about ${g.durationMinutes} minutes` : ''}. Picked from ${filtering() ? `the ${pool} games that fit your filters` : 'the whole library'}.</span></div>
    <div class="row" style="gap:10px">${g.playable ? `<button class="btn primary" data-act="host" data-game="${esc(g.id)}">Play ${esc(g.name)}</button>` : ''}<button type="button" class="btn outline" data-act="libRandom">Pick again</button></div>
  </section>`;
}

function chipsHtml() {
  const chip = (on, label, act, val) => `<button type="button" class="lib-chip${on ? ' on' : ''}" data-act="${act}" data-val="${esc(val)}" aria-pressed="${on}">${esc(label)}</button>`;
  return `<div class="lib-filter"><span>Playing</span>${PLAYERS.map(([l, n]) => chip(F.players === n, l, 'libPlayers', n)).join('')}</div>
    <div class="lib-filter"><span>Time</span>${TIMES.map(([l, v]) => chip(F.time === v, l, 'libTime', v)).join('')}</div>
    <div class="lib-filter"><span>Good for</span>${TAGS.map(([l, t]) => chip(F.tags.has(t), l, 'libTag', t)).join('')}</div>`;
}

function tabsHtml() {
  return SHELVES.filter(([s]) => s === 'all' || L.games.some((g) => inShelf(g, s))).map(([s, label]) =>
    `<button type="button" role="tab" class="lib-tab" aria-selected="${F.shelf === s}" data-act="libShelf" data-shelf="${s}">${esc(label)} <span>${L.games.filter((g) => inShelf(g, s)).length}</span></button>`).join('');
}

function heroHtml() {
  const p = L.pick;
  const g = p && byId(p.gameId);
  if (!g) return '';
  const label = p.auto ? 'Featured this week' : 'Family pick of the week';
  const why = p.auto
    ? (p.reason === 'new' ? 'New in the library. A parent can pin a family pick for the week.' : p.reason === 'played' ? "Your family's most played game this month. A parent can pin a family pick for the week." : 'A parent can pin a family pick for the week.')
    : `Pinned by ${esc(p.by || 'a parent')}. It stays up until ${new Date(p.until).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}.`;
  return `<section class="hero lib-hero">
    <div class="hero-text">
      <span class="pill">${label}</span>
      <h1>${esc(g.name)}</h1>
      <p>${g.playsLike ? `Plays like ${esc(g.playsLike)} · ` : ''}${esc(playersText(g))}${g.durationMinutes ? ` · about ${g.durationMinutes} minutes` : ''}</p>
      <p class="small" style="font-size:15px">${why}</p>
      <div class="row" style="margin-top:6px">
        ${g.playable ? `<button class="btn amber" data-act="host" data-game="${esc(g.id)}">${g.kind === 'external' ? 'Play' : 'Host a game'}</button>` : ''}
        <a class="btn ghost-light" href="/game/${esc(g.id)}">Stats and leaderboard</a>
        ${L.canPick ? '<button type="button" class="btn ghost-light" data-act="libPickEdit">Change the family pick</button>' : ''}
      </div>
      ${L.canPick ? `<form class="lib-pick-form" data-submit="libPickSave" hidden>
        <label class="sr-only" for="libPickGame">Family pick of the week</label>
        <select id="libPickGame" name="gameId">${L.games.filter((x) => x.playable).sort((a, b) => a.name.localeCompare(b.name)).map((x) => `<option value="${esc(x.id)}"${x.id === g.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <button class="btn sm amber" type="submit">Pin for the week</button>
        ${p.auto ? '' : '<button type="button" class="btn sm ghost-light" data-act="libPickClear">Go back to automatic</button>'}
      </form>` : ''}
    </div>
    <div class="hero-art" style="background:${C.cover(g)}" aria-hidden="true"></div>
  </section>`;
}

function paint() {
  const body = document.getElementById('libBody');
  if (!body) return;
  document.getElementById('libChips').innerHTML = chipsHtml();
  document.getElementById('libTabs').innerHTML = tabsHtml();
  document.getElementById('libPicked').innerHTML = pickedHtml();
  body.innerHTML = filtering() ? resultsHtml() : shelvesHtml();
  paintLobbies();
}

const set = (fn) => { fn(); L.picked = null; paint(); };

export async function pageLibrary() {
  const { S, api, show } = C;
  const [{ games }, lib, { matches }, fam] = await Promise.all([api('GET', '/games'), api('GET', '/library'), api('GET', '/recent'), api('GET', '/family')]);
  S.games = games;
  L = { games, favorites: new Set(lib.favorites), recent: lib.recent, plays: lib.plays, pick: lib.pick, canPick: lib.canPick, picked: null };
  if (!games.some((g) => inShelf(g, F.shelf))) F.shelf = 'all';
  const winnerOf = (m) => m.players.find((p) => p.winner) || m.players[0];
  const live = games.filter((g) => g.playable).length;
  show(`
    ${heroHtml()}
    <div id="lobbyStrip"></div>
    ${games.length ? `<section class="card lib-find" aria-label="Find a game">
      <div class="row">
        <label class="lib-search">${svg.search}<span class="sr-only">Search games</span>
          <input type="search" id="libQ" data-input="libSearch" value="${esc(F.q)}" placeholder="Search by name, or a game it plays like (try Uno or dice)" autocomplete="off"></label>
        <button type="button" class="btn primary" data-act="libRandom">${svg.shuffle}Can't decide? Pick for us</button>
      </div>
      <div id="libChips" class="stack" style="gap:10px"></div>
    </section>
    <nav id="libTabs" class="lib-tabs" role="tablist" aria-label="Game types"></nav>
    <div id="libPicked"></div>
    <div id="libBody"></div>` : '<div class="section-head"><div><h2>Game library</h2></div></div><div class="card"><h3 style="font-size:20px">No games yet</h3><p class="muted" style="margin:6px 0 0">Games show up here once they are added to the launcher. New ones are on the way.</p></div>'}
    <div class="two-up" style="margin-top:36px">
      <div class="card">
        <h2 style="margin-bottom:10px">Recent family games</h2>
        ${matches.length ? matches.slice(0, 5).map((m) => { const w = winnerOf(m); return `<div class="list-row">${C.av(w)}
          <div style="flex:1"><div style="font-weight:800">${esc(w.name)} won ${esc(m.game)}</div><div class="tiny muted">${C.relDate(m.endedAt)} · ${m.players.length} player${m.players.length === 1 ? '' : 's'}${m.summary?.text ? ' · ' + esc(m.summary.text) : ''}</div></div></div>`; }).join('')
          : '<p class="muted">No games yet. Host one and the results show up here.</p>'}
      </div>
      <div class="card stack">
        <div class="row" style="justify-content:space-between"><h2>Friends</h2><span class="small" style="font-weight:800;color:#166534" id="friendsCardCount"></span></div>
        <div id="friendsCard" class="stack" style="gap:4px"></div>
        <a class="btn sm outline" href="/friends" style="align-self:flex-start">All friends</a>
      </div>
      <div class="card stack">
        <h2>Family</h2>
        <p class="muted" style="margin:0">${fam.members.length} member${fam.members.length === 1 ? '' : 's'}${fam.invites.length ? ` · ${fam.invites.length} invite${fam.invites.length === 1 ? '' : 's'} pending` : ''}${fam.pending.length ? ` · ${fam.pending.length} waiting for approval` : ''}</p>
        <div class="row" style="gap:8px">${fam.members.map((m) => `<a href="/players/${m.id}" title="${esc(m.name)}">${C.av(m)}</a>`).join('')}</div>
        <form class="join-box" data-submit="joinRoom" style="margin-top:6px">
          <label class="sr-only" for="joinCode">Room code</label>
          <input id="joinCode" name="code" placeholder="Room code" maxlength="8" required>
          <button class="btn sm dark" type="submit">Join a room</button>
        </form>
        <a class="btn sm outline" href="/family" style="align-self:flex-start">Invite family</a>
        <p class="tiny muted" style="margin:0">${live} game${live === 1 ? '' : 's'} ready to play. Every game gets stats, ranks and invites automatically.</p>
      </div>
    </div>`, {
    host: (el) => C.hostRoom(el.dataset.game),
    joinRoom: async (f) => C.go(`/room/${f.code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')}`),
    libSearch: (el) => { F.q = el.value; L.picked = null; paint(); },
    libPlayers: (el) => set(() => { F.players = Number(el.dataset.val); }),
    libTime: (el) => set(() => { F.time = el.dataset.val; }),
    libTag: (el) => set(() => { const t = el.dataset.val; if (F.tags.has(t)) F.tags.delete(t); else F.tags.add(t); }),
    libShelf: (el) => { set(() => { F.shelf = el.dataset.shelf; }); document.getElementById('libTabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    libSort: (el) => { F.sort = el.value; paint(); },
    libClear: () => set(() => { F.q = ''; F.players = 0; F.time = 'any'; F.tags.clear(); F.shelf = 'all'; const q = document.getElementById('libQ'); if (q) q.value = ''; }),
    libRandom: () => {
      const pool = (filtering() ? L.games.filter(fits) : L.games).filter((g) => g.playable);
      if (!pool.length) { C.toast('No game fits those filters. Try one less.'); return; }
      const others = pool.length > 1 ? pool.filter((g) => g.id !== L.picked) : pool;
      L.picked = others[Math.floor(Math.random() * others.length)].id;
      document.getElementById('libPicked').innerHTML = pickedHtml();
      document.getElementById('libPicked').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    },
    libFav: async (el) => {
      const id = el.dataset.game;
      const on = !L.favorites.has(id);
      try {
        L.favorites = new Set((await api('PUT', `/library/favorites/${encodeURIComponent(id)}`, { on })).favorites);
        paint();
      } catch (e) { C.toast(esc(e.message), { error: true }); }
    },
    libPickEdit: () => { const f = document.querySelector('.lib-pick-form'); if (f) { f.hidden = !f.hidden; if (!f.hidden) f.querySelector('select').focus(); } },
    libPickSave: async (f) => { L.pick = (await api('PUT', '/library/pick', { gameId: f.gameId })).pick; C.toast('Family pick pinned for the week.'); pageLibrary(); },
    libPickClear: async () => { try { L.pick = (await api('PUT', '/library/pick', { gameId: null })).pick; pageLibrary(); } catch (e) { C.toast(esc(e.message), { error: true }); } },
  });
  paint();
  C.refreshFriends();
  mountLobbies();
}

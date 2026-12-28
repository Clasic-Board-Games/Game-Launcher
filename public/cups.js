// Tournaments (docs/TOURNAMENTS.md): the Cups hub, creating a cup, the bracket page with "Your next match",
// the champion screen, and for cups played in person: check-in by code (guests too), the organizer's
// event desk with tables and timers, phones reporting who won, and the TV screen.
import { initOpen, renderOpenCup, renderOpenDesk, pageOpenNew, openTile, OPEN_TEMPLATES, OPEN_FORMAT } from './open.js';

let C = null; // { S, api, esc, av, go, toast, show, renderTop }
let pollTimer = null;
let clockTimer = null;
let watching = null;

export function initCups(ctx) {
  C = ctx;
  initOpen(ctx);
  if (!clockTimer) clockTimer = setInterval(tickClocks, 1000);
}

const FORMAT = { single: 'Single elimination', double: 'Double elimination', robin: 'Round robin', score: 'Score race' };
const FORMAT_HELP = {
  single: 'Lose once and you are out. Fast.',
  double: 'Lose twice to go out. Everyone plays at least 2 matches.',
  robin: 'Everyone plays everyone. Best record wins. Good for 3 to 6.',
  score: 'Everyone plays the same rounds; highest total wins. For dice and score games.',
};
const TIER_COLORS = { 3: ['#F59E0B', '#FEF3C7'], 2: ['#94A3B8', '#F1F5F9'], 1: ['#C2410C', '#FFEDD5'] };
const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
const esc = (v) => C.esc(v);

const ICON = {
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  map: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/>',
  dice: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.3" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
  gift: '<rect x="3" y="8" width="18" height="5" rx="1"/><path d="M5 13v8h14v-8M12 8v13M12 8c-2-4-6-4-6-1.5S9 8 12 8zM12 8c2-4 6-4 6-1.5S15 8 12 8z"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
};
export const icon = (name, size = 18, color = 'currentColor', sw = 2.2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">${ICON[name] || ''}</svg>`;

/** A cup trophy hexagon: tier 3 gold, 2 silver, 1 bronze. */
export function cupSvg(tier = 3, size = 48) {
  const [c, l] = TIER_COLORS[tier] || TIER_COLORS[3];
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true" style="flex:none;display:block"><path d="M50 4l40 23v46L50 96 10 73V27z" fill="${c}" stroke="#1F2340" stroke-width="4" stroke-linejoin="round"/><path d="M34 28h32v14a16 16 0 0 1-32 0z" fill="${l}" stroke="#1F2340" stroke-width="4" stroke-linejoin="round"/><path d="M34 32h-8v4a9 9 0 0 0 9 9M66 32h8v4a9 9 0 0 1-9 9" fill="none" stroke="#1F2340" stroke-width="4"/><path d="M50 58v10M40 72h20" stroke="#1F2340" stroke-width="5" stroke-linecap="round"/></svg>`;
}
const tierOf = (place) => (place === 1 ? 3 : place === 2 ? 2 : place === 3 ? 1 : 0);
const placeWord = (p) => (p === 1 ? 'Champion' : p === 2 ? 'Runner-up' : p === 3 ? 'Third' : '');

// ---- Time ----
let offset = 0; // server clock minus ours
const serverNow = () => Date.now() + offset;
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const whenShort = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '');
function span(ms) {
  ms = Math.max(0, ms);
  const m = Math.floor(ms / 60000);
  if (m >= 60 * 24) return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${m}m`;
}
const clock = (ms) => { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function timerText(m) {
  if (m.timerLeft != null) return clock(m.timerLeft);
  if (m.timerEnds) return clock(m.timerEnds - serverNow());
  return '';
}
const timerAttr = (m) => (m.timerLeft != null ? `data-left="${m.timerLeft}"` : m.timerEnds ? `data-ends="${m.timerEnds}"` : '');
function tickClocks() {
  for (const el of document.querySelectorAll('[data-ends]')) {
    const left = Number(el.dataset.ends) - serverNow();
    el.textContent = clock(left);
    el.classList.toggle('low', left < 5 * 60e3 && left > 0);
    el.classList.toggle('zero', left <= 0);
  }
  for (const el of document.querySelectorAll('[data-until]')) el.textContent = span(Number(el.dataset.until) - serverNow());
}

// ---- Live updates: socket rooms plus a slow poll as a safety net ----
function live(id, refresh, ms = 5000) {
  stopLive();
  watching = id;
  C.S.socket?.emit('cup:watch', { id });
  const path = location.pathname;
  pollTimer = setInterval(() => {
    if (location.pathname !== path) { stopLive(); return; }
    if (Date.now() < armedUntil) return;
    refresh();
  }, ms);
  C.S.cupRefresh = () => { if (location.pathname === path && Date.now() >= armedUntil) refresh(); };
}
function stopLive() {
  armedUntil = 0;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  if (watching) C.S.socket?.emit('cup:unwatch', { id: watching });
  watching = null;
  if (C?.S) C.S.cupRefresh = null;
  document.body.classList.remove('cup-tv');
}

export function attachCupsSocket(s) {
  s.on('cup:changed', ({ cupId }) => { if (Number(cupId) === watching) C.S.cupRefresh?.(); });
  s.on('cup:ready', (x) => {
    const onPage = location.pathname === `/cups/${x.cupId}`;
    if (onPage) C.S.cupRefresh?.();
    const text = x.mode !== 'online' ? `Your ${esc(x.cup)} match is ready${x.table ? ` at <b>${esc(x.table)}</b>` : ''}.` : `Your <b>${esc(x.cup)}</b> match is ready.`;
    C.toast(text, { ms: 12000, actions: onPage ? [] : [{ label: 'Open', run: () => C.go(`/cups/${x.cupId}`) }] });
  });
  s.on('cup:nudge', (x) => {
    C.toast(`<b>${esc(x.from)}</b> is at the table for your ${esc(x.cup)} match.`, { ms: 15000, actions: [{ label: 'Go', run: () => C.go(`/cups/${x.cupId}`) }] });
    C.S.cupRefresh?.();
  });
  s.on('cup:done', (x) => {
    C.toast(x.place === 1 ? `You won <b>${esc(x.name)}</b>!` : `<b>${esc(x.name)}</b> is over.`, { ms: 9000, actions: [{ label: 'See it', run: () => C.go(`/cups/${x.cupId}`) }] });
  });
}

// ---- Pieces ----
const person = (p, size = 28) => (!p ? '' : p.team ? `<span class="cup-team" style="--gap:${Math.round(size * -0.38)}px">${p.team.map((x) => C.av({ id: x.userId, name: x.name, color: x.color }, size)).join('')}</span>`
  : C.av({ id: p.userId, name: p.name, color: p.color }, size));
const chip = (text, cls = '', ic = '') => `<span class="cup-chip ${cls}">${ic ? icon(ic, 13, 'currentColor', 2.6) : ''}${text}</span>`;
function gameTile(c, size = 54) {
  if (c.mode === 'open') return openTile(c, size);
  const cols = c.gameColors || (c.mode === 'table' ? ['#0F766E', '#14B8A6', '#5EEAD4'] : ['#0E7490', '#38BDF8', '#E0F2FE']);
  if (c.gameIcon) return `<img src="${esc(c.gameIcon)}" alt="" width="${size}" height="${size}" class="cup-tile-img" style="width:${size}px;height:${size}px">`;
  return `<span class="cup-tile" style="width:${size}px;height:${size}px;background:${esc(cols[0])}">${icon(c.mode === 'table' ? 'users' : 'trophy', Math.round(size / 2), '#fff')}</span>`;
}
function avStack(list, size = 28) {
  return `<span class="cup-avs">${list.map((p) => `<span>${person(p, size)}</span>`).join('')}</span>`;
}
function prizeRows(p, format, team = 1) {
  const each = team > 1 ? ' each' : '';
  const rows = [[3, 'Champion', 'Gold Cup', p.first], [2, 'Runner-up', 'Silver Cup', p.second], [1, format === 'single' ? 'Semifinalists' : 'Third', 'Bronze Cup', p.third]];
  return rows.map(([t, a, b, pts]) => `<div class="cup-prize">${cupSvg(t, 34)}<div><b>${a}</b><div class="tiny muted">${b}</div></div><span class="cup-pts">${icon('moon', 14, '#B45309', 2.4)}+${fmtN(pts)}${each}</span></div>`).join('')
    + `<div class="cup-prize every">${icon('gift', 22, '#0F766E')}<div><b>Everyone who plays</b><div class="tiny muted">+${fmtN(p.everyone)} Moon Points and +${fmtN(p.xp)} XP</div></div></div>`;
}
function statusChip(c) {
  if (c.status === 'running') return chip('Live now', 'live', 'play');
  if (c.status === 'signup') return chip(c.mode === 'table' ? 'Check-in open' : 'Sign-ups open', 'open');
  if (c.status === 'done') return chip('Finished', '', 'check');
  return chip('Cancelled');
}
const modeChip = (c) => (c.mode === 'open' ? chip('Open bracket', 'openb', 'star') : c.mode === 'table' ? chip('At the table', 'table', 'users') : chip('Online cup', 'online', 'trophy'));

// ---- Hub ----
export async function pageCups() {
  stopLive();
  const tab = new URLSearchParams(location.search).get('tab') || 'all';
  const d = await C.api('GET', '/cups');
  const list = d.cups.filter((c) => (tab === 'open' ? c.mode === 'open' && c.status !== 'cancelled'
    : tab === 'online' ? c.mode === 'online' && c.status !== 'done' && c.status !== 'cancelled'
    : tab === 'table' ? c.mode === 'table' && c.status !== 'done' && c.status !== 'cancelled'
      : tab === 'past' ? c.status === 'done' || c.status === 'cancelled' : c.status !== 'cancelled' && c.status !== 'done'));
  const featured = tab === 'past' || tab === 'open' ? null : list.find((c) => c.status === 'signup' && c.mode === 'online') || list.find((c) => c.status === 'signup') || null;
  const rest = list.filter((c) => c !== featured);
  const tabs = [['all', 'All'], ['online', 'Online cups'], ['table', 'At the table'], ['open', 'Open brackets'], ['past', 'Past']]
    .map(([k, l]) => `<a href="/cups${k === 'all' ? '' : `?tab=${k}`}" class="${k === tab ? 'on' : ''}"${k === tab ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  const row = (c) => {
    if (c.mode === 'open') {
      const sub = [c.gameName !== c.name ? c.gameName : null, c.winMode === 'bowl' && c.format === 'score' ? 'Everyone bowls' : OPEN_FORMAT[c.format], `${fmtN(c.count)} in`, c.status === 'running' ? (c.round || 'Playing') : c.status === 'done' ? `Won by ${c.champion?.name || '—'}` : c.status === 'signup' ? 'Not started' : 'Cancelled'].filter(Boolean).map(esc).join(' · ');
      return `<div class="cup-row">${gameTile(c, 46)}<div class="cup-row-main"><div class="row" style="gap:8px"><b>${esc(c.name)}</b>${c.status === 'running' ? chip('Live now', 'live', 'play') : ''}${chip('Open bracket', 'openb', 'star')}</div><div class="small muted">${sub}</div></div><a class="btn sm soft" href="/cups/${c.id}">${c.status === 'done' ? 'Results' : 'Open'}</a></div>`;
    }
    const sub = [c.gameName, FORMAT[c.format], c.mode === 'table' ? (c.placeName || 'In person') : null,
      c.status === 'running' ? (c.round || 'Playing') : c.status === 'done' ? `Won by ${c.champion?.name || '—'}` : c.status === 'signup' ? `${c.count} of ${c.size} in` : 'Cancelled',
      c.status === 'signup' && c.startsAt ? `starts ${whenShort(c.startsAt)}` : null].filter(Boolean).map(esc).join(' · ');
    const act = c.status === 'running' && c.mode === 'online' ? `<a class="btn sm dark" href="/cups/${c.id}">${c.joined ? 'Open' : 'Watch'}</a>`
      : c.status === 'signup' && !c.joined ? `<a class="btn sm soft" href="/cups/${c.id}">Sign up</a>` : `<a class="btn sm soft" href="/cups/${c.id}">${c.status === 'done' ? 'Results' : 'Open'}</a>`;
    return `<div class="cup-row">${gameTile(c, 46)}<div class="cup-row-main"><div class="row" style="gap:8px"><b>${esc(c.name)}</b>${c.status === 'running' ? chip('Live now', 'live', 'play') : ''}${c.mode === 'table' ? chip('At the table', 'table', 'users') : ''}${c.relative ? chip('Relatives', '', 'heart') : ''}</div><div class="small muted">${sub}</div></div>${act}</div>`;
  };
  const feat = featured ? `<section class="cup-feature">
      <div class="cup-feature-art" style="--c:${esc((featured.gameColors || ['#0E7490'])[0])}">${gameTile(featured, 64)}<span>${modeChip(featured)}</span><h2>${esc(featured.name)}</h2><div class="small">${esc(featured.gameName)}${featured.startsAt ? ` · ${esc(when(featured.startsAt))}` : ''}</div></div>
      <div class="cup-feature-body">
        <div class="row" style="gap:6px">${chip(FORMAT[featured.format], '', 'map')}${chip(`${featured.size} players`, '', 'users')}${featured.mode === 'online' ? chip(featured.teamSize > 1 ? `Even teams of ${featured.teamSize}` : featured.seeding === 'rank' ? `Seeded by ${esc(featured.gameName)} rank` : featured.seeding === 'random' ? 'Random seeds' : 'Organizer seeds', '', 'star') : ''}${chip(featured.access === 'relatives' ? 'Family + relatives' : 'Family only', '', 'heart')}</div>
        <div class="cup-stats">
          <div><span class="label">${featured.startsAt ? 'STARTS IN' : 'STARTS'}</span><b>${featured.startsAt ? `<span data-until="${featured.startsAt}">${span(featured.startsAt - serverNow())}</span>` : 'When the organizer says go'}</b></div>
          <div><span class="label">SPOTS</span><b>${featured.count} of ${featured.size}</b><span class="cup-bar"><span style="width:${Math.round((100 * featured.count) / featured.size)}%"></span></span></div>
          <div><span class="label">${featured.mode === 'online' ? 'EACH MATCH' : 'PRIZE'}</span><b>${featured.mode === 'online' ? `Play within ${hoursText(featured.matchHours)}` : `Gold Cup + ${fmtN(featured.prizes.first)} points`}</b></div>
        </div>
        <div class="row">${avStack(featured.players.slice(0, 8))}<span class="small muted spacer">${featured.count ? `${esc(featured.players.slice(0, 3).map((p) => p.name).join(', '))}${featured.count > 3 ? ` and ${featured.count - 3} more` : ''} ${featured.count === 1 ? 'is' : 'are'} in` : 'Be the first in'}</span>
          <a class="btn sm soft" href="/cups/${featured.id}">Details</a>${featured.joined ? `<span class="cup-chip open">${icon('check', 13, 'currentColor', 3)}You're in</span>` : `<button class="btn sm primary" data-act="join" data-id="${featured.id}">${icon('check', 16, '#fff', 3)}Sign me up</button>`}</div>
      </div></section>` : '';
  const trophyCase = `<div class="card"><h2 style="font-size:19px">Your trophy case</h2>
      ${d.trophies.length ? `<div class="cup-trophies">${d.trophies.slice(0, 8).map((t) => `<a href="/cups/${t.cupId}" title="${esc(placeWord(t.place))}: ${esc(t.name)}">${cupSvg(t.tier, 54)}</a>`).join('')}</div>
        <p class="small muted" style="margin:8px 0 0">${esc(d.trophies.slice(0, 3).map((t) => `${placeWord(t.place)}: ${t.name}`).join('. '))}.</p>`
    : `<p class="small muted" style="margin:8px 0 0">Win a cup, or finish in the top 3, and its trophy shows here and on your seat at the table.</p>`}</div>`;
  const champs = d.champions.length ? `<div class="card"><h2 style="font-size:19px">Hall of champions</h2><div class="stack" style="gap:10px;margin-top:10px">${d.champions.map((c) => `<a class="cup-champ" href="/cups/${c.cupId}">${C.av({ id: c.winner.id, name: c.winner.name, color: c.winner.color }, 36)}<div><b>${esc(c.winner.name)}</b><div class="tiny muted">${esc(c.name)}</div></div>${cupSvg(3, 26)}</a>`).join('')}</div></div>` : '';
  const budget = `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:17px">Prize budget</h2><span class="small muted">${new Date().toLocaleString(undefined, { month: 'long' })}</span></div>
      <p class="small" style="margin:6px 0 8px">${icon('moon', 14, '#B45309')} <b>${fmtN(d.budget.left)}</b> of ${fmtN(d.budget.monthly)} Moon Points left for cup prizes this month. Nobody pays to enter.</p>
      ${d.admin ? `<form class="row" data-submit="budget" style="gap:8px"><label class="sr-only" for="cupBudget">Monthly prize budget</label><input id="cupBudget" class="cup-input" name="monthly" type="number" min="0" step="500" value="${d.budget.monthly}" style="width:120px"><button class="btn sm soft" type="submit">Save</button></form>` : '<p class="tiny muted" style="margin:0">An admin sets the budget.</p>'}</div>`;
  const templates = d.canCreate && (tab === 'all' || tab === 'open') ? `<div class="card"><div class="row" style="gap:10px;align-items:baseline"><h2 style="font-size:21px">Make a bracket for anything</h2><span class="small muted">Any number of players or teams. Pick a starting point:</span></div>
      <div class="ob-tpls">${OPEN_TEMPLATES.map((t) => `<a class="ob-tpl" href="/cups/new?kind=open&t=${t.key}">${openTile({ mode: 'open', icon: t.icon }, 40)}<b>${esc(t.label)}</b></a>`).join('')}</div></div>` : '';
  C.show(`<div class="section-head"><div class="row" style="gap:16px"><h1 style="font-size:36px">Tournaments</h1><nav class="cup-tabs" aria-label="Show">${tabs}</nav></div>
      ${d.canCreate ? `<div class="row" style="gap:8px"><a class="btn soft" href="/cups/new?kind=open">${icon('star', 18)}New open bracket</a><a class="btn amber" href="/cups/new">${icon('trophy', 18)}Create tournament</a></div>` : ''}</div>
    <div class="cup-hub"><div class="cup-hub-main">${feat}${templates}
      <div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:21px">${tab === 'past' ? 'Finished' : 'Coming up and live'}</h2><span class="small muted">Times are your time</span></div>
      ${rest.length ? rest.map(row).join('') : `<p class="muted" style="margin:14px 0 4px">${tab === 'past' ? 'No finished cups yet.' : d.canCreate ? 'Nothing planned yet. Start one with Create tournament.' : 'Nothing planned yet. Ask a grown-up to start a cup.'}</p>`}</div></div>
    <aside class="cup-hub-side">${trophyCase}${champs}${budget}
      <div class="card cup-tip">${icon('users', 22, '#0F766E')}<div class="small"><b>Playing in the same room?</b> Run a cup for any game you own: Checkers, Spades, Dominoes, a board game off the shelf. Phones keep the bracket and timers.</div></div></aside></div>`, {
    join: async (el) => { await C.api('POST', `/cups/${el.dataset.id}/join`, {}); C.toast("You're in!"); pageCups(); },
    budget: async (f) => { await C.api('POST', '/cups/budget', { monthly: Number(f.monthly) }); C.toast('Prize budget saved.'); pageCups(); },
  });
}
const hoursText = (h) => (h < 1 ? `${Math.round(h * 60)} minutes` : h === 1 ? '1 hour' : h < 24 ? `${h} hours` : h === 24 ? '1 day' : `${Math.round(h / 24)} days`);

// ---- Create ----
export async function pageCupNew() {
  stopLive();
  if (new URLSearchParams(location.search).get('kind') === 'open') return pageOpenNew();
  const [{ games }, d] = await Promise.all([C.api('GET', '/cups/games'), C.api('GET', '/cups')]);
  if (!d.canCreate) { C.show('<div class="card"><h2>Only grown-ups can start a cup</h2><p class="muted">Ask a parent or an admin to set one up.</p><a class="btn primary" href="/cups">Back to tournaments</a></div>'); return; }
  const opt = (name, value, title, sub, on, ic) => `<label class="cup-opt"><input type="radio" name="${name}" value="${value}"${on ? ' checked' : ''}><span><b>${ic ? icon(ic, 18) : ''}${title}</b><span class="tiny muted">${sub}</span></span></label>`;
  const sec = (n, t, inner, cls = '') => `<section class="cup-sec ${cls}"><h2><span class="cup-num">${n}</span>${t}</h2>${inner}</section>`;
  const fld = (label, inner) => `<label class="cup-field">${label}${inner}</label>`;
  const p = { first: 1000, second: 500, third: 250, everyone: 100, xp: 150 };
  C.show(`<div class="row" style="gap:10px;margin-bottom:18px"><a href="/cups" style="font-weight:800">Tournaments</a>${icon('chev', 16, '#565B7A')}<h1 style="font-size:32px">Create a tournament</h1><span class="spacer"></span><a class="btn sm soft" href="/cups/new?kind=open">${icon('star', 16)}Not a launcher game? Make an open bracket</a></div>
    <form data-submit="create" class="cup-create" id="cupForm">
      <div class="cup-create-main">
        ${sec(1, 'Where are you playing?', `<div class="cup-grid2">${opt('mode', 'online', 'Online, in the launcher', 'Pick a launcher game. Each match is played at a table in that game, and the game reports who won.', true, 'play')}${opt('mode', 'table', 'At the table, in person', 'Any game you own. Players check in on their phones and report results there.', false, 'users')}</div>`)}
        ${sec(2, 'Game and name', `<div class="cup-grid3">
          <span data-only="online">${fld('GAME', `<select name="gameId" class="cup-input">${games.map((g) => `<option value="${esc(g.id)}" data-score="${g.score ? 1 : 0}" data-team="${g.team || 1}">${esc(g.name)}</option>`).join('')}</select>`)}</span>
          <span data-only="table" hidden>${fld('GAME YOU ARE PLAYING', '<input class="cup-input" name="gameName" maxlength="60" placeholder="Checkers, Spades, Dominoes…">')}</span>
          ${fld('NAME', '<input class="cup-input" name="name" maxlength="60" placeholder="Weekend Cup">')}
          <span data-only="online">${fld('MATCHES', `<select name="bestOf" class="cup-input"><option value="1">Best of 1</option><option value="3">Best of 3</option></select>`)}</span>
          <span data-only="table" hidden>${fld('WHERE', '<input class="cup-input" name="placeName" maxlength="60" placeholder="Grandma’s house">')}</span>
        </div>`)}
        ${sec(3, 'Format', `<div class="cup-grid4">${Object.entries(FORMAT).map(([k, v], i) => opt('format', k, v, FORMAT_HELP[k], i === 0, k === 'score' ? 'dice' : k === 'robin' ? 'users' : 'map')).join('')}</div>
          <p class="tiny muted" data-score-note hidden style="margin:6px 0 0">This game doesn't report a score, so a score race isn't available for it online.</p>`)}
        ${sec(4, 'Players and seeding', `<div class="cup-grid4">
          ${fld('SPOTS', `<select name="size" class="cup-input">${[4, 6, 8, 12, 16, 24, 32].map((n) => `<option value="${n}"${n === 8 ? ' selected' : ''}>${n} players</option>`).join('')}</select>`)}
          ${fld('WHO CAN JOIN', '<select name="access" class="cup-input"><option value="relatives">Family + relatives</option><option value="family">Our family only</option></select>')}
          <span data-solo>${fld('SEEDING', '<select name="seeding" class="cup-input"><option value="rank">By the game’s rank</option><option value="random">Random</option><option value="manual">I’ll set them</option></select>')}</span>
          <span data-show="score" hidden>${fld('ROUNDS', `<select name="scoreRounds" class="cup-input">${[1, 2, 3, 4, 5].map((n) => `<option${n === 3 ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}</span>
        </div>
        <p class="cup-note" data-team-note hidden>This one is played in teams. Everyone signs up on their own, and when the cup starts the teams are drawn by rank, highest with lowest, so they come out even. With an odd number, one player gets a computer partner. Prizes go to everyone on the team.</p>`)}
        ${sec(5, 'Schedule', `<div data-only="online"><div class="cup-grid4">${[[1, 'All at once', 'Everyone online together. 1 hour a match.', 'bolt'], [4, 'Evening', 'Play each match within 4 hours.', 'clock'], [24, 'Weekend rounds', 'Each match within a day. Play when it suits you.', 'map'], [48, 'Slow', 'Each match within 2 days.', 'clock']].map(([h, t, s, ic]) => opt('matchHours', h, t, s, h === 24, ic)).join('')}</div>
            <div class="cup-grid3" style="margin-top:10px">${fld('STARTS', '<input class="cup-input" type="datetime-local" name="startsAt">')}${fld('FINAL', '<select name="finalBestOf" class="cup-input"><option value="1">Best of 1</option><option value="3">Best of 3</option></select>')}</div>
            <p class="cup-note">No start time: you start it yourself. When a match window closes, a player who never showed up loses that match. If neither showed, the higher seed goes through. You can always add time.</p></div>
          <div data-only="table" hidden><div class="cup-grid3">${fld('MATCH TIMER', `<select name="matchMinutes" class="cup-input">${[10, 15, 20, 30, 45, 60, 90].map((n) => `<option value="${n}"${n === 20 ? ' selected' : ''}>${n} minutes</option>`).join('')}</select>`)}
            <label class="cup-field" style="grid-column: span 2">TABLES (one per line or comma)<input class="cup-input" name="tables" value="Kitchen table, Coffee table" maxlength="400"></label></div>
            <p class="cup-note">Players check in with a code or the QR on the TV. Guests without an account get a one-night pass you approve. Both players tap who won; if they disagree you settle it.</p></div>`)}
      </div>
      <aside class="cup-create-side">
        <div class="card">${sec(6, 'Prizes', `<div class="cup-grid2 tight">${fld('1ST', `<input class="cup-input" type="number" min="0" max="10000" step="50" name="first" value="${p.first}">`)}${fld('2ND', `<input class="cup-input" type="number" min="0" max="10000" step="50" name="second" value="${p.second}">`)}${fld('3RD', `<input class="cup-input" type="number" min="0" max="10000" step="50" name="third" value="${p.third}">`)}${fld('EVERYONE', `<input class="cup-input" type="number" min="0" max="2000" step="25" name="everyone" value="${p.everyone}">`)}</div>
          <p class="small" style="margin:10px 0 0">Gold, Silver and Bronze Cup trophies, and the Cup Champion title for the winner. Everyone who plays also gets ${p.xp} XP.</p>
          <p class="tiny muted" style="margin:8px 0 0">Moon Points come from the family's event budget: <b>${fmtN(d.budget.left)}</b> left this month. <span id="cupPool"></span></p>`)}</div>
        <p class="form-error" role="alert"></p>
        <button class="btn primary" type="submit" style="width:100%">${icon('trophy', 18, '#fff')}Create and open sign-ups</button>
        <p class="tiny muted" style="text-align:center">Posts to the family feed when it opens and when it ends.</p>
      </aside>
    </form>`, {
    create: async (f) => {
      const startsAt = f.startsAt ? new Date(f.startsAt).getTime() : null;
      const body = { ...f, size: Number(f.size), matchHours: Number(f.matchHours), matchMinutes: Number(f.matchMinutes), scoreRounds: Number(f.scoreRounds), startsAt,
        prizes: { first: Number(f.first), second: Number(f.second), third: Number(f.third), everyone: Number(f.everyone) } };
      const r = await C.api('POST', '/cups', body);
      C.toast('Your tournament is open.');
      C.go(`/cups/${r.id}`);
    },
  });
  const form = document.getElementById('cupForm');
  const sync = () => {
    const mode = form.mode.value;
    const format = form.format.value;
    form.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== mode; el.querySelectorAll('input,select').forEach((i) => { i.disabled = el.hidden; }); });
    form.querySelectorAll('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== format; });
    const sel = form.gameId?.selectedOptions?.[0];
    const noScore = mode === 'online' && sel && sel.dataset.score !== '1';
    form.querySelector('[data-score-note]').hidden = !(noScore && format === 'score');
    const size = Number(form.size.value);
    const team = mode === 'online' ? Number(sel?.dataset.team) || 1 : 1;
    form.querySelector('[data-team-note]').hidden = team < 2;
    form.querySelector('[data-solo]').hidden = team > 1;
    const pool = (Number(form.first.value) + Number(form.second.value) + Number(form.third.value) * (format === 'single' ? 2 : 1)) * team + Number(form.everyone.value) * size;
    document.getElementById('cupPool').textContent = `These prizes need up to ${fmtN(pool)}.`;
  };
  form.addEventListener('input', sync);
  form.addEventListener('change', sync);
  sync();
}

// ---- Bracket drawing ----
const MW = 222; const MH = 78; const GAP = 22; const COL = 262;
function matchBox(v, m, x, y, opts) {
  const side = (s, won, mine, top, score) => {
    if (!s) return `<div class="cup-m-row tbd${top ? ' top' : ''}">${m.bracket === 'L' || m.bracket === 'GF' ? 'Waiting' : 'Winner of the match before'}</div>`;
    if (s.bye) return `<div class="cup-m-row tbd${top ? ' top' : ''}">Bye</div>`;
    return `<div class="cup-m-row${top ? ' top' : ''}${won ? ' won' : ''}${mine ? ' me' : ''}"><span class="seed">${s.seed ?? ''}</span>${person(s, 24)}<span class="nm">${esc(s.name)}</span><span class="sc">${score}</span>${won ? icon('check', 14, opts.dark ? '#22C55E' : '#166534', 3) : '<span style="width:14px"></span>'}</div>`;
  };
  const meId = opts.dark ? null : v.me?.entryId; // the TV is for everyone
  const mine = !opts.dark && m.mine;
  const aWon = m.status === 'done' && m.winner && m.a && m.winner === m.a.entryId;
  const bWon = m.status === 'done' && m.winner && m.b && m.winner === m.b.entryId;
  const score = (n, s) => (m.bestOf > 1 && (m.aWins || m.bWins) ? String(n) : m.status === 'done' && s && !s.bye && !m.draw && m.winner ? (m.winner === s.entryId ? 'W' : '') : '');
  let st = ''; let cls = '';
  if (m.status === 'done') st = m.note === 'Bye' ? '' : m.note === 'No-show' ? '<span class="cup-m-st warn">No-show</span>' : m.draw ? '<span class="cup-m-st">Draw</span>' : '<span class="cup-m-st">Done</span>';
  else if (m.status === 'dispute') { st = '<span class="cup-m-st bad">Settle it</span>'; cls = 'bad'; }
  else if (m.status === 'ready') {
    if (mine) { st = '<span class="cup-m-st me">Your match</span>'; cls = 'me'; }
    else if (v.mode === 'table' && m.table) { st = `<span class="cup-m-st" ${timerAttr(m)}>${timerText(m)}</span>`; cls = 'live'; }
    else if (v.mode === 'table') st = '<span class="cup-m-st">Up next</span>';
    else if (m.showed.length) { st = '<span class="cup-m-st live">At the table</span>'; cls = 'live'; }
    else st = `<span class="cup-m-st">Ready${m.deadline ? ` · <span data-until="${m.deadline}">${span(m.deadline - serverNow())}</span>` : ''}</span>`;
  } else if (m.bestOf > 1 && m === null) st = '';
  else if (m.roundName === 'Final' || m.bracket === 'GF') st = `<span class="cup-m-st">${m.bestOf > 1 ? `Best of ${m.bestOf}` : 'Final'}</span>`;
  const lab = v.mode === 'table' && m.table && m.status !== 'done' ? `<span class="cup-m-lab">${esc(m.table)}</span>` : '';
  return `<div class="cup-m ${cls}" style="left:${x}px;top:${y}px;width:${MW}px;height:${MH}px">${lab}${st}${side(m.a, aWon, m.a && m.a.entryId === meId, true, score(m.aWins, m.a))}${side(m.b, bWon, m.b && m.b.entryId === meId, false, score(m.bWins, m.b))}</div>`;
}
function elbow(x0, cy, x1, py) {
  const mid = Math.round((x1 - x0) / 2);
  const top = Math.min(cy, py); const h = Math.abs(py - cy);
  return `<div class="cup-ln" style="left:${x0}px;top:${top - 1}px;width:${mid}px;height:${h}px;${cy < py ? 'border-top' : 'border-bottom'}-width:2px;border-right-width:2px"></div><div class="cup-ln flat" style="left:${x0 + mid}px;top:${py - 1}px;width:${x1 - x0 - mid}px"></div>`;
}
function bracketHtml(v, opts = {}) {
  if (v.format === 'robin' || v.format === 'score') return standingsHtml(v, opts);
  const W = v.matches.filter((m) => m.bracket === 'W');
  const R = Math.max(1, ...W.map((m) => m.round));
  const pos = new Map();
  const top = 30;
  let out = ''; let lines = ''; let heads = '';
  for (let r = 1; r <= R; r++) {
    const ms = W.filter((m) => m.round === r);
    heads += `<div class="cup-head" style="left:${(r - 1) * COL}px">${esc(ms[0]?.roundName || '')}</div>`;
    for (const m of ms) {
      let y;
      if (r === 1) y = top + m.slot * (MH + GAP);
      else {
        const k1 = pos.get(`W${r - 1}-${m.slot * 2}`); const k2 = pos.get(`W${r - 1}-${m.slot * 2 + 1}`);
        y = k1 && k2 ? (k1.y + k2.y) / 2 : k1 ? k1.y : top;
      }
      pos.set(m.key, { x: (r - 1) * COL, y });
    }
  }
  for (const m of W) {
    const p = pos.get(m.key);
    if (m.round < R) {
      const parent = pos.get(`W${m.round + 1}-${m.slot >> 1}`);
      if (parent) lines += elbow(p.x + MW, p.y + MH / 2, parent.x, parent.y + MH / 2);
    }
    out += matchBox(v, m, p.x, p.y, opts);
  }
  let width = (R - 1) * COL + MW + 4; let height = top + Math.max(1, W.filter((m) => m.round === 1).length) * (MH + GAP);
  const GF = v.matches.filter((m) => m.bracket === 'GF');
  if (GF.length) {
    const wf = pos.get(`W${R}-0`);
    GF.forEach((m, i) => {
      const x = R * COL + i * COL; const y = wf.y;
      heads += `<div class="cup-head" style="left:${x}px">${esc(m.roundName)}</div>`;
      if (i === 0) lines += `<div class="cup-ln flat" style="left:${wf.x + MW}px;top:${wf.y + MH / 2 - 1}px;width:${x - wf.x - MW}px"></div>`;
      out += matchBox(v, m, x, y, opts);
    });
    width = R * COL + (GF.length - 1) * COL + MW + 4;
  }
  let lower = '';
  const L = v.matches.filter((m) => m.bracket === 'L');
  if (L.length) {
    const LR = Math.max(...L.map((m) => m.round));
    const maxCount = Math.max(...Array.from({ length: LR }, (_, i) => L.filter((m) => m.round === i + 1).length));
    const lh = top + maxCount * (MH + GAP);
    let lo = ''; let lhead = '';
    for (let r = 1; r <= LR; r++) {
      const ms = L.filter((m) => m.round === r);
      lhead += `<div class="cup-head" style="left:${(r - 1) * (MW + 34)}px">${esc(ms[0]?.roundName || '')}</div>`;
      ms.forEach((m) => { lo += matchBox(v, m, (r - 1) * (MW + 34), top + (m.slot + 0.5) * ((lh - top) / ms.length) - MH / 2, opts); });
    }
    lower = `<div class="cup-lower"><div class="cup-sub">Losers bracket: one more loss and you're out</div><div class="cup-bracket" style="width:${LR * (MW + 34)}px;height:${lh}px">${lhead}${lo}</div></div>`;
  }
  return `<div class="cup-scroll"><div class="cup-bracket${opts.dark ? ' dark' : ''}" style="width:${width}px;height:${height}px">${heads}${lines}${out}</div>${lower}</div>`;
}
function standingsHtml(v, opts = {}) {
  const st = v.standings || [];
  const score = v.format === 'score';
  const rounds = score ? Array.from({ length: v.scoreRounds }, (_, i) => i + 1) : [];
  const canType = (s) => v.status === 'running' && v.mode !== 'online' && (v.canManage || (v.me && v.me.entryId === s.entryId));
  const head = score ? `<tr><th>#</th><th>Player</th>${rounds.map((r) => `<th>Round ${r}</th>`).join('')}<th>Total</th></tr>`
    : '<tr><th>#</th><th>Player</th><th>Won</th><th>Lost</th><th>Draw</th><th>Points</th></tr>';
  const rows = st.map((s, i) => `<tr class="${v.me?.entryId === s.entryId ? 'me' : ''}"><td>${i + 1}</td><td><span class="row" style="gap:8px">${person(s.player, 26)}<b>${esc(s.player?.name)}</b>${v.status === 'done' && i < 3 ? cupSvg(3 - i, 22) : ''}</span></td>
    ${score ? rounds.map((r) => `<td>${canType(s) ? `<form data-submit="score" class="cup-score"><input type="hidden" name="entryId" value="${s.entryId}"><input type="hidden" name="round" value="${r}"><label class="sr-only" for="sc${s.entryId}-${r}">Round ${r} score for ${esc(s.player?.name)}</label><input id="sc${s.entryId}-${r}" class="cup-input" name="score" type="number" step="any" value="${s.rounds[r] ?? ''}"><button class="btn sm soft" type="submit">Save</button></form>` : esc(s.rounds[r] ?? '—')}</td>`).join('') + `<td><b>${fmtN(s.total)}</b></td>`
    : `<td>${s.wins}</td><td>${s.losses}</td><td>${s.draws}</td><td><b>${s.points}</b></td>`}</tr>`).join('');
  let ms = '';
  if (!score) {
    const byRound = new Map();
    for (const m of v.matches) { if (!byRound.has(m.round)) byRound.set(m.round, []); byRound.get(m.round).push(m); }
    ms = `<div class="cup-rr">${[...byRound].map(([r, list]) => `<div><div class="cup-sub">Round ${r}</div>${list.map((m) => `<div class="cup-rr-m ${m.mine ? 'me' : ''}">${person(m.a, 22)}<span class="${m.winner && m.a && m.winner === m.a.entryId ? 'won' : ''}">${esc(m.a?.name)}</span><span class="muted tiny">vs</span>${person(m.b, 22)}<span class="${m.winner && m.b && m.winner === m.b.entryId ? 'won' : ''}">${esc(m.b?.name)}</span><span class="spacer"></span>${m.status === 'done' ? (m.draw ? chip(m.note === 'Not played' ? 'Not played' : 'Draw') : chip('Done', '', 'check')) : m.status === 'dispute' ? chip('Settle it', 'bad') : m.table ? chip(esc(m.table), 'live') : m.status === 'ready' ? chip('Ready') : chip(m.notBefore ? `Opens ${whenShort(m.notBefore)}` : 'Later')}</div>`).join('')}</div>`).join('')}</div>`;
  }
  const scoreHelp = score ? `<p class="small muted" style="margin:10px 0 0">${v.mode === 'online' ? `Your first finished game of ${esc(v.gameName)} in each round counts (${esc(v.scoreStat || 'score')}). ${v.scoreRound ? `Round ${v.scoreRound} is on now.` : ''}` : 'Each player types their own score after each round. The organizer can fix any score.'}</p>` : '';
  return `<div class="cup-table-wrap"><table class="cup-table${opts.dark ? ' dark' : ''}"><thead>${head}</thead><tbody>${rows}</tbody></table></div>${scoreHelp}${ms}`;
}

// ---- One cup ----
export async function pageCup(id) {
  const load = () => C.api('GET', `/cups/${id}`);
  let v;
  try { v = await load(); } catch (e) {
    if (e.status === 401) { C.go('/'); return; }
    throw e;
  }
  offset = v.serverNow - Date.now();
  const draw = (x) => { v = x; offset = v.serverNow - Date.now(); renderCup(v); };
  draw(v);
  live(v.id, async () => { try { draw(await load()); } catch { /* keep the last view */ } }, v.status === 'running' ? 4000 : 15000);
}

function renderCup(v) {
  if (v.mode === 'open') return renderOpenCup(v);
  const guest = !C.S.me;
  document.body.classList.toggle('cup-guest', guest);
  const header = `<div class="cup-head-row">${gameTile(v, 54)}<div class="spacer" style="min-width:0"><div class="row" style="gap:10px"><h1 style="font-size:30px">${esc(v.name)}</h1>${modeChip(v)}${statusChip(v)}${v.paused ? chip('Paused', 'warn', 'pause') : ''}</div>
      <div class="small muted" style="font-weight:700">${[v.gameName, FORMAT[v.format], countText(v), v.placeName, v.organizer ? `organizer ${v.organizer.name}` : null].filter(Boolean).map(esc).join(' · ')}</div></div>
      <div class="row" style="gap:8px">${v.mode === 'table' && v.canManage && v.status !== 'done' ? `<a class="btn sm dark" href="/cups/${v.id}/desk">${icon('users', 16)}Event desk</a><a class="btn sm soft" href="/cups/${v.id}/tv">${icon('tv', 16)}TV mode</a>` : ''}${guest ? '' : '<a class="btn sm soft" href="/cups">All cups</a>'}</div></div>`;
  const body = v.status === 'signup' ? signupHtml(v) : v.status === 'cancelled' ? '<div class="card"><h2>This cup was cancelled</h2><p class="muted">Nothing was paid out, and its prize points went back to the family budget.</p></div>' : runningHtml(v);
  C.show(`${guest ? `<div class="cup-guest-top">${icon('trophy', 18, '#F5C46B')} Guest pass</div>` : ''}${header}${v.status === 'done' ? championHtml(v) : ''}${body}`, handlersFor(v));
}

/** "8 players", or "4 teams" once a team cup is drawn. */
const countText = (v) => { const n = v.entries.filter((e) => e.status === 'in').length; return `${n} ${v.teamSize > 1 && v.status !== 'signup' ? 'teams' : 'players'}`; };
function signupHtml(v) {
  const ins = v.entries.filter((e) => e.status === 'in');
  const alts = v.entries.filter((e) => e.status === 'alternate');
  const pend = v.entries.filter((e) => e.status === 'pending');
  const manual = v.canManage && v.seeding === 'manual';
  const list = ins.map((e, i) => `<div class="cup-entry">${manual ? `<span class="seed">${i + 1}</span>` : ''}${person(e, 34)}<b class="spacer">${esc(e.name)}${e.guest ? ' <span class="tiny muted">(guest)</span>' : ''}</b>
      ${v.mode === 'table' ? (e.checkedIn ? `<span class="cup-ok">${icon('check', 13, '#166534', 3)}Here</span>` : `<span class="tiny muted">Not checked in</span>${v.canManage ? `<button class="btn sm soft" data-act="here" data-id="${e.entryId}">Mark here</button>` : ''}`) : ''}
      ${manual ? `<button class="btn sm soft" data-act="up" data-id="${e.entryId}" aria-label="Move ${esc(e.name)} up"${i === 0 ? ' disabled' : ''}>Up</button>` : ''}
      ${v.canManage && e.entryId !== v.me?.entryId ? `<button class="btn sm link danger" data-act="remove" data-id="${e.entryId}">Remove</button>` : ''}</div>`).join('');
  const myBtn = v.me ? (v.mode === 'table' && !v.me.checkedIn && !v.me.guest ? `<button class="btn primary" data-act="checkin">${icon('check', 18, '#fff', 3)}I'm here</button>` : v.me.guest ? '' : `<button class="btn soft" data-act="leave">Leave</button>`)
    : v.canJoin ? `<button class="btn primary" data-act="join">${icon('check', 18, '#fff', 3)}${v.mode === 'table' ? 'Sign me up' : 'Sign me up'}</button>` : '';
  const startText = v.mode === 'table' ? `Start the cup (${ins.filter((e) => e.checkedIn).length} checked in)` : `Start now (${ins.length} in)`;
  const code = v.mode === 'table' && v.code ? `<div class="card cup-code"><img src="/api/cups/${v.id}/qr.svg" alt="QR code to check in" width="120" height="120"><div><div class="tiny muted" style="font-weight:800">SCAN OR ENTER THE CODE AT</div><div class="small"><b>${esc(location.host)}/e</b></div><div class="cup-code-big">${esc(v.code)}</div><div class="tiny muted">Guests without an account can join with a one-night pass you approve.</div></div></div>` : '';
  return `<div class="cup-cols"><div class="cup-main stack">
      <div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:21px">${v.mode === 'table' ? 'Who’s coming' : 'Signed up'} · ${ins.length} of ${v.size}</h2>${myBtn}</div>
        ${v.me?.guest && v.me.status === 'pending' ? `<p class="cup-wait">${icon('clock', 18, '#B45309')} Waiting for the organizer to let you in. Keep this page open.</p>` : ''}
        <div class="stack" style="gap:0;margin-top:10px">${list || '<p class="muted">Nobody yet.</p>'}</div>
        ${alts.length ? `<div class="cup-sub" style="margin-top:12px">Alternates</div>${alts.map((e) => `<div class="cup-entry">${person(e, 28)}<span class="spacer">${esc(e.name)}</span></div>`).join('')}` : ''}
        ${pend.length && v.canManage ? `<div class="cup-sub" style="margin-top:12px">Guests waiting for you</div>${pend.map((e) => `<div class="cup-entry">${person(e, 28)}<b class="spacer">${esc(e.name)} <span class="tiny muted">(guest pass)</span></b><button class="btn sm primary" data-act="approve" data-id="${e.entryId}">Let in</button><button class="btn sm link danger" data-act="reject" data-id="${e.entryId}">No</button></div>`).join('')}` : ''}
      </div>
      ${v.canManage ? `<div class="card row" style="justify-content:space-between"><div><b>Ready?</b><div class="small muted">${v.mode === 'online' ? (v.startsAt ? `Starts by itself ${esc(when(v.startsAt))}, or start it now.` : 'Start it when everyone is in.') : 'Only people who checked in play. Everyone else becomes an alternate.'}</div></div>
        <div class="row"><button class="btn link danger" data-act="cancel">Cancel cup</button><button class="btn amber" data-act="start">${icon('play', 18)}${startText}</button></div></div>` : ''}
    </div><aside class="cup-side stack">${code}${aboutHtml(v)}<div class="card"><h2 style="font-size:17px">Prizes</h2><div class="stack" style="gap:10px;margin-top:10px">${prizeRows(v.prizes, v.format, v.teamSize)}</div></div></aside></div>`;
}
function aboutHtml(v) {
  const lines = v.mode === 'online' ? [
    ...(v.teamSize > 1 ? [['users', v.status === 'signup' ? `Sign up on your own. When it starts, teams of ${v.teamSize} are drawn by rank, highest with lowest, so they come out even.` : 'Teams were drawn by rank, highest with lowest. A computer plays for anyone who isn’t there.']] : []),
    ['bolt', 'The game reports the winner the moment it ends. No typing scores.'],
    ['clock', `Each match has ${hoursText(v.matchHours)} to be played. When it closes, whoever showed up goes through.`],
    ['shield', 'The organizer can add time or settle a match.'],
  ] : [
    ['users', 'Check in with the code or the QR. The organizer gives each match a table.'],
    ['clock', `Each match has a ${v.matchMinutes} minute timer on every phone and the TV.`],
    ['check', 'Both players tap who won. If you disagree, the organizer decides. No answer in 3 minutes and it stands.'],
  ];
  return `<div class="card"><h2 style="font-size:17px">How it works</h2><div class="stack" style="gap:10px;margin-top:10px">${lines.map(([ic, t]) => `<div class="row small" style="gap:10px;flex-wrap:nowrap;align-items:flex-start">${icon(ic, 18, '#0F766E')}<span>${t}</span></div>`).join('')}</div></div>`;
}

/** "Your next match" for an online cup, or your table, timer and result buttons for a cup at the table. */
function myMatchHtml(v) {
  const m = v.myMatch;
  if (!v.me) return '';
  if (v.status !== 'running') return '';
  if (v.me.status === 'pending') return `<div class="cup-mine"><p class="cup-wait">${icon('clock', 18, '#B45309')} Waiting for the organizer to let you in.</p></div>`;
  if (!m) {
    const out = v.format !== 'robin' && v.format !== 'score' && v.matches.some((x) => x.status === 'done' && x.winner && ((x.a?.entryId === v.me.entryId) || (x.b?.entryId === v.me.entryId)) && x.winner !== v.me.entryId && !v.matches.some((y) => y.status !== 'done' && (y.a?.entryId === v.me.entryId || y.b?.entryId === v.me.entryId)));
    return `<div class="cup-mine"><div class="label gold">YOUR CUP</div><p style="margin:6px 0 0">${out ? 'You’re out of this one. You still get the prize everyone gets when it ends.' : v.format === 'score' ? 'Play your rounds; scores add up below.' : 'Waiting for your next opponent.'}</p></div>`;
  }
  const meA = m.a?.entryId === v.me.entryId;
  const me = meA ? m.a : m.b; const opp = meA ? m.b : m.a;
  if (!opp || m.status === 'pending') return `<div class="cup-mine"><div class="label gold">YOUR NEXT MATCH</div><p style="margin:6px 0 0">Waiting for the match before to finish${m.notBefore ? `. Opens ${esc(whenShort(m.notBefore))}` : ''}.</p></div>`;
  const faces = `<div class="cup-vs"><div>${person(me, 64)}<b>${me.team ? esc(me.name) : 'You'}</b><span class="tiny">Seed ${me.seed ?? ''}</span></div><span class="vs">vs</span><div>${person(opp, 64)}<b>${esc(opp.name)}</b><span class="tiny">${v.mode === 'online' ? presenceText(v) : `Seed ${opp.seed ?? ''}`}</span></div></div>`;
  if (v.mode === 'online') {
    const o = v.opponent;
    const team = v.teamSize > 1;
    const joinText = !team && o?.here && (o.tableId || o.roomCode) ? `Join ${esc(opp.name)}’s table` : 'Play now';
    return `<div class="cup-mine"><div class="row" style="justify-content:space-between"><span class="label gold">${esc(m.roundName).toUpperCase()}</span>${m.deadline ? `<span class="cup-chip dark">${icon('clock', 13, 'currentColor', 2.6)}Closes ${esc(whenShort(m.deadline))} · <span data-until="${m.deadline}">${span(m.deadline - serverNow())}</span> left</span>` : ''}</div>
      ${faces}
      <div class="cup-mine-note">${m.bestOf > 1 ? `Best of ${m.bestOf}${m.aWins || m.bWins ? ` · games ${meA ? m.aWins : m.bWins} to ${meA ? m.bWins : m.aWins}` : ''}<br>` : ''}${team ? `You play ${esc(opp.name)}. Everyone taps Play now and lands at the same table. A computer covers for anyone who isn’t there.` : `Play ${esc(v.gameName)} with ${esc(opp.name)}. Start a table and invite them, or join theirs.`} The game sends the winner to the bracket.${m.note ? `<br><b>${esc(m.note)}</b>` : ''}</div>
      <button class="btn amber cup-big" data-act="play" data-id="${m.id}">${icon('play', 18)}${joinText}</button></div>`;
  }
  // At the table.
  const mineRep = m.reports[v.me.entryId];
  const oppRep = m.reports[opp.entryId];
  let actions;
  if (!m.table) actions = `<div class="cup-mine-note">Waiting for a free table. You'll get a buzz when it's your turn.</div>`;
  else if (m.status === 'dispute') actions = `<div class="cup-mine-note bad">${icon('shield', 18, '#FDA4AF')} You two picked different winners. ${esc(v.organizer?.name || 'The organizer')} will settle it.</div>`;
  else if (oppRep != null && mineRep == null) {
    const who = oppRep === v.me.entryId ? 'you won' : `${esc(opp.name)} won`;
    actions = `<div class="cup-mine-note"><b>${esc(opp.name)} says ${who}.</b> Is that right?</div><div class="cup-two"><button class="btn primary cup-big" data-act="report" data-id="${m.id}" data-w="${oppRep}">${icon('check', 18, '#fff', 3)}Yes</button><button class="btn soft cup-big" data-act="report" data-id="${m.id}" data-w="${oppRep === v.me.entryId ? opp.entryId : v.me.entryId}">No, ${oppRep === v.me.entryId ? `${esc(opp.name)} won` : 'I won'}</button></div><p class="tiny" style="margin:8px 0 0;color:#C9CCE3">Picking No sends it to the organizer. If you don't answer in 3 minutes, their answer stands.</p>`;
  } else if (mineRep != null) actions = `<div class="cup-mine-note">${icon('clock', 18, '#F5C46B')} You said ${mineRep === v.me.entryId ? 'you won' : mineRep === 0 ? 'it was a draw' : `${esc(opp.name)} won`}. Waiting for ${esc(opp.name)} to confirm.</div><button class="btn ghost-light" data-act="undo" data-id="${m.id}">Change my answer</button>`;
  else actions = `<div class="tiny" style="text-align:center;color:#C9CCE3;font-weight:800">When the game ends, tap who won</div><div class="cup-two"><button class="btn primary cup-big" data-act="report" data-id="${m.id}" data-w="${v.me.entryId}">${icon('trophy', 18, '#fff')}I won</button><button class="btn soft cup-big" data-act="report" data-id="${m.id}" data-w="${opp.entryId}">${esc(opp.name)} won</button></div>${v.format === 'robin' ? `<button class="btn link" style="color:#F5C46B" data-act="report" data-id="${m.id}" data-w="0">It was a draw</button>` : ''}`;
  return `<div class="cup-mine"><div class="row" style="justify-content:space-between"><span class="label gold">${esc(m.roundName).toUpperCase()}${m.table ? ` · ${esc(m.table).toUpperCase()}` : ''}</span></div>${faces}
    ${m.table ? `<div class="cup-timer"><span class="tiny" style="font-weight:800;letter-spacing:.1em;color:#F5C46B">${v.paused ? 'PAUSED' : 'TIME LEFT'}</span><span class="t" ${timerAttr(m)}>${timerText(m)}</span></div>` : ''}${actions}</div>`;
}
function presenceText(v) {
  const o = v.opponent;
  if (!o) return '';
  if (o.here) return `<span class="cup-on"><span class="dot"></span>${o.tableId || o.roomCode ? 'Waiting at a table' : `In ${esc(v.gameName)}`}</span>`;
  return o.status === 'offline' ? 'Offline' : `<span class="cup-on"><span class="dot"></span>Online</span>`;
}

function runningHtml(v) {
  const tabsFor = v.format === 'robin' || v.format === 'score' ? 'Standings' : 'Bracket';
  const prizeStrip = `<div class="cup-prize-strip">${[[3, 'Champion', v.prizes.first], [2, 'Runner-up', v.prizes.second], [1, v.format === 'single' ? 'Semifinalists' : 'Third', v.prizes.third]].map(([t, a, p]) => `<div class="row" style="gap:10px;flex-wrap:nowrap">${cupSvg(t, 38)}<div><b class="small">${a}</b><div class="tiny muted">${t === 3 ? 'Gold' : t === 2 ? 'Silver' : 'Bronze'} Cup + ${fmtN(p)} points${v.teamSize > 1 ? ' each' : ''}</div></div></div>`).join('')}</div>`;
  const mine = myMatchHtml(v);
  const watchBtn = v.mode === 'online' && v.status === 'running' ? v.matches.filter((m) => m.status === 'ready' && m.showed.length && !m.mine).slice(0, 1).map((m) => `<span class="small muted">${esc(m.a?.name)} vs ${esc(m.b?.name)} are playing now</span>`).join('') : '';
  return `<div class="cup-cols"><div class="cup-main">${mine ? `<div class="cup-mine-phone">${mine}</div>` : ''}<div class="card cup-bracket-card"><div class="row" style="justify-content:space-between;margin-bottom:12px"><h2 style="font-size:19px">${tabsFor}</h2>${watchBtn}</div>${bracketHtml(v)}${v.format === 'robin' || v.format === 'score' ? '' : prizeStrip}</div></div>
    <aside class="cup-side stack">${mine ? `<div class="cup-mine-desk">${mine}</div>` : ''}${v.mode === 'table' && v.code && v.status === 'running' ? `<div class="card cup-code small-code"><img src="/api/cups/${v.id}/qr.svg" alt="QR code to check in" width="84" height="84"><div><div class="tiny muted" style="font-weight:800">LATE? CHECK IN WITH</div><div class="cup-code-big">${esc(v.code)}</div></div></div>` : ''}
      ${v.status === 'running' && v.canManage && (v.format === 'robin' || v.format === 'score') ? `<div class="card row" style="justify-content:space-between"><span class="small">Done for the night?</span><button class="btn sm amber" data-act="finish">Finish and give prizes</button></div>` : ''}
      ${v.status === 'running' && v.canManage && v.mode === 'online' ? manageOnlineHtml(v) : ''}
      ${aboutHtml(v)}${v.format === 'robin' || v.format === 'score' ? `<div class="card"><h2 style="font-size:17px">Prizes</h2><div class="stack" style="gap:10px;margin-top:10px">${prizeRows(v.prizes, v.format, v.teamSize)}</div></div>` : ''}</aside></div>`;
}
function manageOnlineHtml(v) {
  const open = v.matches.filter((m) => m.status === 'ready' || m.status === 'dispute');
  if (!open.length) return '';
  return `<div class="card"><h2 style="font-size:17px">Organizer</h2><div class="stack" style="gap:8px;margin-top:8px">${open.map((m) => `<div class="cup-org-m"><div class="small"><b>${esc(m.a?.name)}</b> vs <b>${esc(m.b?.name)}</b>${m.deadline ? ` · closes ${esc(whenShort(m.deadline))}` : ''}</div>
    <div class="row" style="gap:6px"><button class="btn sm soft" data-act="time" data-id="${m.id}" data-min="120">+2 hours</button><button class="btn sm soft" data-act="settle" data-id="${m.id}" data-w="${m.a?.entryId}">${esc(m.a?.name)} won</button><button class="btn sm soft" data-act="settle" data-id="${m.id}" data-w="${m.b?.entryId}">${esc(m.b?.name)} won</button></div></div>`).join('')}</div></div>`;
}

function championHtml(v) {
  const ch = v.champion;
  if (!ch) return '';
  const byPlace = (p) => v.entries.filter((e) => e.place === p);
  const pod = (e, place, h) => (e ? `<div class="cup-pod"><span class="${place === 1 ? 'glow' : ''}">${person(e, place === 1 ? 96 : 72)}</span><b>${esc(e.name)}</b><div class="cup-pod-step p${place}" style="height:${h}px">${cupSvg(tierOf(place), 46)}<span>${place}</span></div></div>` : '');
  const thirds = byPlace(3);
  const mineLine = v.me?.place ? `You finished ${placeWord(v.me.place).toLowerCase()}: ${v.me.place === 1 ? 'Gold' : v.me.place === 2 ? 'Silver' : 'Bronze'} Cup and ${fmtN((v.me.place === 1 ? v.prizes.first : v.me.place === 2 ? v.prizes.second : v.prizes.third) + v.prizes.everyone)} Moon Points.`
    : v.me ? `You got ${fmtN(v.prizes.everyone)} Moon Points and ${fmtN(v.prizes.xp)} XP for playing.` : '';
  return `<section class="cup-champion">${Array.from({ length: 8 }, (_, i) => `<span class="cup-conf" style="left:${8 + i * 11}%;animation-delay:${(i * 0.37) % 1.6}s;background:${['#F59E0B', '#5EEAD4', '#F43F5E', '#A78BFA', '#FDE68A', '#38BDF8'][i % 6]}"></span>`).join('')}
    <div class="cup-champ-main"><div class="label gold">${esc(v.name).toUpperCase()} · FINAL</div><h2 class="cup-pop">${esc(ch.name)} ${ch.team?.length > 1 ? 'are the champions' : 'is the champion'}!</h2>
      <div class="cup-champ-sub">${esc(v.gameName)} · ${countText(v)}${v.finishedAt ? ` · ${esc(when(v.finishedAt))}` : ''}</div>
      <div class="cup-podium">${pod(byPlace(2)[0], 2, 120)}${pod(ch, 1, 170)}${pod(thirds[0], 3, 92)}</div>
      ${thirds.length > 1 ? `<div class="tiny" style="color:#9FC7CF;font-weight:700">${esc(thirds.slice(1).map((e) => e.name).join(', '))} also takes a Bronze Cup</div>` : ''}</div>
    <div class="cup-champ-side"><div class="label" style="color:#FDE68A">${ch.team?.length > 1 ? 'WHAT THEY EACH WON' : `WHAT ${esc(ch.name).toUpperCase()} WON`}</div>
      <div class="cup-reward">${cupSvg(3, 40)}<div><b>Gold Cup</b><div class="tiny muted">On the profile and at the seat</div></div></div>
      <div class="cup-reward"><span class="cup-ic amber">${icon('moon', 22, '#B45309')}</span><div><b>+${fmtN(v.prizes.first + v.prizes.everyone)} Moon Points</b><div class="tiny muted">Spend at the Paper Moon Prize Counter</div></div></div>
      <div class="cup-reward"><span class="cup-ic teal">${icon('star', 20, '#0F766E')}</span><div><b>Cup Champion title</b><div class="tiny muted">Pick it in the Locker</div></div></div>
      ${mineLine ? `<div class="cup-mine-line">${esc(mineLine)}</div>` : ''}
      <a class="btn soft" href="/feed" style="width:100%">${icon('heart', 16)}See it in the family feed</a></div></section>`;
}

function handlersFor(v) {
  const refresh = async () => { C.S.cupRefresh?.(); };
  const post = async (url, body = {}) => { const r = await C.api('POST', url, body); await refresh(); return r; };
  return {
    join: async () => { await post(`/cups/${v.id}/join`); C.toast("You're in!"); },
    leave: async () => { await post(`/cups/${v.id}/leave`); },
    checkin: async () => { await post(`/cups/${v.id}/checkin`); C.toast("You're checked in."); },
    here: async (el) => { await post(`/cups/${v.id}/entries/${el.dataset.id}/checkin`); },
    up: async (el) => {
      const ids = v.entries.filter((e) => e.status === 'in').map((e) => e.entryId);
      const i = ids.indexOf(Number(el.dataset.id));
      if (i > 0) [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
      await post(`/cups/${v.id}/seeds`, { order: ids });
    },
    remove: async (el) => { if (confirmLike(el)) await post(`/cups/${v.id}/entries/${el.dataset.id}/remove`); },
    approve: async (el) => { await post(`/cups/${v.id}/entries/${el.dataset.id}/approve`, { ok: true }); },
    reject: async (el) => { await post(`/cups/${v.id}/entries/${el.dataset.id}/approve`, { ok: false }); },
    start: async () => { await post(`/cups/${v.id}/start`); C.toast('The cup has started!'); },
    cancel: async (el) => { if (confirmLike(el, 'Tap again to cancel')) { await C.api('POST', `/cups/${v.id}/cancel`, {}); C.toast('Cancelled.'); C.go(v.mode === 'open' ? '/cups?tab=open' : '/cups'); } },
    finish: async (el) => { if (confirmLike(el, 'Tap again to finish now')) await post(`/cups/${v.id}/finish`); },
    play: async (el) => { const r = await C.api('POST', `/cups/${v.id}/matches/${el.dataset.id}/play`, {}); C.go(r.url); },
    report: async (el) => { await post(`/cups/${v.id}/matches/${el.dataset.id}/report`, { winner: Number(el.dataset.w) }); },
    undo: async (el) => {
      // Answering again replaces your answer: pick the other one.
      const m = v.matches.find((x) => x.id === Number(el.dataset.id));
      const mine = m.reports[v.me.entryId];
      const other = mine === m.a?.entryId ? m.b?.entryId : m.a?.entryId;
      await post(`/cups/${v.id}/matches/${m.id}/report`, { winner: other });
    },
    settle: async (el) => { await post(`/cups/${v.id}/matches/${el.dataset.id}/report`, { winner: Number(el.dataset.w), asOrganizer: true }); C.toast('Result saved.'); },
    time: async (el) => { await post(`/cups/${v.id}/matches/${el.dataset.id}/time`, { minutes: Number(el.dataset.min) }); },
    score: async (f) => { await post(`/cups/${v.id}/scores`, { entryId: Number(f.entryId), round: Number(f.round), score: Number(f.score) }); C.toast('Score saved.'); },
  };
}
/** Two taps for things that are hard to undo (no browser dialogs). */
let armedUntil = 0; // the live refresh waits for the second tap, or it would redraw the button and forget the first
function confirmLike(el, text = 'Tap again to confirm') {
  if (el.dataset.armed) { armedUntil = 0; return true; }
  armedUntil = Date.now() + 4000;
  el.dataset.armed = '1';
  const old = el.textContent;
  el.textContent = text;
  setTimeout(() => { if (el.isConnected) { delete el.dataset.armed; el.textContent = old; } }, 4000);
  return false;
}

// ---- Event desk (organizer, at the table) ----
export async function pageCupDesk(id) {
  const load = () => C.api('GET', `/cups/${id}`);
  let v = await load();
  if (!v.canManage) { C.go(`/cups/${id}`); return; }
  const draw = (x) => { v = x; offset = v.serverNow - Date.now(); renderDesk(v); };
  draw(v);
  live(v.id, async () => { try { draw(await load()); } catch { /* keep */ } }, 3000);
}
function renderDesk(v) {
  if (v.mode === 'open') return renderOpenDesk(v);
  if (v.mode !== 'table') { C.go(`/cups/${v.id}`); return; }
  const ins = v.entries.filter((e) => e.status === 'in');
  const alts = v.entries.filter((e) => e.status === 'alternate');
  const pend = v.entries.filter((e) => e.status === 'pending');
  const checkList = ins.map((e) => `<div class="cup-entry">${person(e, 30)}<b class="spacer">${esc(e.name)}</b>${e.checkedIn ? `<span class="cup-ok">${icon('check', 13, '#166534', 3)}Here${e.guest ? ', guest' : ''}</span>` : `<button class="btn sm soft" data-act="here" data-id="${e.entryId}">Mark here</button>`}</div>`).join('');
  const swapOpts = alts.map((a) => `<option value="${a.entryId}">${esc(a.name)}</option>`).join('');
  const tables = v.tables.map((t) => {
    const m = v.matches.find((x) => x.table === t && (x.status === 'ready' || x.status === 'dispute'));
    if (!m) {
      const last = v.matches.filter((x) => x.table === t && x.status === 'done').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))[0];
      const w = last && (last.winner === last.a?.entryId ? last.a : last.b);
      return `<div class="cup-tbl done"><div class="cup-tbl-name">${esc(t)}</div>${last && w ? `<div class="cup-tbl-res">${icon('check', 18, '#166534', 3)}${esc(w.name)} won</div><div class="tiny muted">Table free</div>` : `<div class="tiny muted">${v.status === 'running' ? 'Free' : 'Waiting for the start'}</div>`}</div>`;
    }
    const low = m.timerEnds && m.timerEnds - serverNow() < 5 * 60e3;
    const reps = Object.entries(m.reports);
    const repText = reps.length === 1 ? `<div class="tiny">${esc(v.entries.find((e) => e.entryId === Number(reps[0][0]))?.name)} says ${esc(v.entries.find((e) => e.entryId === reps[0][1])?.name || 'draw')} won</div>` : '';
    return `<div class="cup-tbl ${m.status === 'dispute' ? 'bad' : low ? 'low' : ''}"><div class="cup-tbl-name">${esc(t)}</div>
      <div class="row" style="gap:6px">${person(m.a, 26)}<b class="small">${esc(m.a?.name)}</b><span class="tiny muted">vs</span>${person(m.b, 26)}<b class="small">${esc(m.b?.name)}</b></div>
      ${m.status === 'dispute' ? `<div class="cup-tbl-bad">${icon('shield', 18, '#9F1239')}They disagree</div>` : `<div class="cup-tbl-time" ${timerAttr(m)}>${timerText(m)}</div>`}${repText}
      <div class="row" style="gap:6px"><button class="btn sm ${m.status === 'dispute' ? 'dark' : 'soft'}" data-act="settle" data-id="${m.id}" data-w="${m.a?.entryId}">${esc(m.a?.name)} won</button><button class="btn sm ${m.status === 'dispute' ? 'dark' : 'soft'}" data-act="settle" data-id="${m.id}" data-w="${m.b?.entryId}">${esc(m.b?.name)} won</button>${v.format === 'robin' ? `<button class="btn sm soft" data-act="settle" data-id="${m.id}" data-w="0">Draw</button>` : ''}<button class="btn sm soft" data-act="time" data-id="${m.id}" data-min="5">+5 min</button></div></div>`;
  }).join('');
  const upNext = v.matches.filter((m) => m.status === 'ready' && !m.table);
  C.show(`<div class="cup-head-row">${gameTile(v, 54)}<div class="spacer"><div class="row" style="gap:10px"><h1 style="font-size:28px">${esc(v.name)}</h1>${chip('At the table', 'table', 'users')}${statusChip(v)}${v.paused ? chip('Paused', 'warn', 'pause') : ''}</div>
      <div class="small muted" style="font-weight:700">${esc([v.gameName, v.everyone ? 'Everyone bowls' : FORMAT[v.format] || OPEN_FORMAT[v.format], `${ins.length} players`, v.placeName, 'you’re the organizer'].filter(Boolean).join(' · '))}</div></div>
      <a class="btn sm dark" href="/cups/${v.id}/tv">${icon('tv', 16)}TV mode</a><a class="btn sm soft" href="/cups/${v.id}">Player view</a></div>
    <div class="cup-desk">
      <aside class="stack"><div class="card"><h2 style="font-size:18px">Check-in</h2>
        ${v.code ? `<div class="row" style="gap:12px;margin:10px 0;flex-wrap:nowrap"><img src="/api/cups/${v.id}/qr.svg" alt="QR code to check in" width="96" height="96" class="cup-qr"><div><div class="tiny muted" style="font-weight:800">SCAN OR ENTER</div><div class="cup-code-big">${esc(v.code)}</div><div class="tiny muted">${ins.filter((e) => e.checkedIn).length} of ${ins.length} here</div></div></div>` : ''}
        ${checkList}
        ${pend.length ? `<div class="cup-sub" style="margin-top:10px">Guests waiting</div>${pend.map((e) => `<div class="cup-entry">${person(e, 28)}<b class="spacer">${esc(e.name)}</b><button class="btn sm primary" data-act="approve" data-id="${e.entryId}">Let in</button><button class="btn sm link danger" data-act="reject" data-id="${e.entryId}">No</button></div>`).join('')}` : ''}
        ${alts.length ? `<div class="cup-sub" style="margin-top:10px">Alternates</div>${alts.map((e) => `<div class="cup-entry">${person(e, 26)}<span class="spacer">${esc(e.name)}</span></div>`).join('')}` : ''}
        ${v.status === 'running' && alts.length ? `<form data-submit="swap" class="stack" style="gap:6px;margin-top:10px"><div class="cup-sub">Swap someone out</div><div class="row" style="gap:6px"><label class="sr-only" for="swOut">Player leaving</label><select id="swOut" name="out" class="cup-input" style="flex:1">${ins.map((e) => `<option value="${e.entryId}">${esc(e.name)}</option>`).join('')}</select><span class="tiny muted">for</span><label class="sr-only" for="swIn">Player coming in</label><select id="swIn" name="in" class="cup-input" style="flex:1">${swapOpts}</select></div><button class="btn sm soft" type="submit">Swap</button></form>` : ''}
        <p class="tiny muted" style="margin:10px 0 0">No phone? Tap the winner on their table for them.</p></div></aside>
      <div class="stack" style="min-width:0">
        ${v.status === 'signup' ? `<div class="card row" style="justify-content:space-between"><div><b>${ins.filter((e) => e.checkedIn).length} checked in</b><div class="small muted">Only people who checked in play. Everyone else becomes an alternate.</div></div><button class="btn amber" data-act="start">${icon('play', 18)}Start the cup</button></div>` : ''}
        <div class="cup-tbls">${tables}</div>
        ${upNext.length ? `<div class="small" style="font-weight:700">Up next: ${upNext.map((m) => `${esc(m.a?.name)} vs ${esc(m.b?.name)}`).join(' · ')}</div>` : ''}
        <div class="cup-desk-row"><div class="card cup-bracket-card" style="min-width:0;flex:1">${v.status === 'signup' ? '<p class="muted">The bracket appears when you start.</p>' : bracketHtml(v)}</div>
          <div class="card" style="width:270px;flex:none"><h2 style="font-size:18px">${v.status === 'done' ? 'Finished' : v.status === 'running' ? 'Running' : 'Not started'}</h2>
            <p class="small muted" style="margin:6px 0 12px">Timers run on everyone's phone and the TV. A free table gets the next match by itself.</p>
            <div class="stack" style="gap:8px">${v.status === 'running' ? `<button class="btn soft" data-act="pause">${icon(v.paused ? 'play' : 'pause', 16)}${v.paused ? 'Resume timers' : 'Pause all timers'}</button>` : ''}
            ${v.status === 'running' && (v.format === 'robin' || v.format === 'score') ? '<button class="btn amber" data-act="finish">Finish and give prizes</button>' : ''}
            ${v.status !== 'done' ? '<button class="btn link danger" data-act="cancel">Cancel cup</button>' : ''}</div></div></div>
      </div></div>`, {
    ...handlersFor(v),
    pause: async () => { await C.api('POST', `/cups/${v.id}/pause`, { paused: !v.paused }); C.S.cupRefresh?.(); },
    swap: async (f) => { await C.api('POST', `/cups/${v.id}/swap`, { out: Number(f.out), in: Number(f.in) }); C.toast('Swapped.'); C.S.cupRefresh?.(); },
  });
}

// ---- TV mode ----
export async function pageCupTv(id) {
  const load = () => C.api('GET', `/cups/${id}`);
  let v = await load();
  const draw = (x) => { v = x; offset = v.serverNow - Date.now(); renderTv(v); };
  draw(v);
  live(v.id, async () => { try { draw(await load()); } catch { /* keep */ } }, 3000);
  document.body.classList.add('cup-tv');
}
function renderTv(v) {
  document.body.classList.add('cup-tv');
  const live = v.matches.filter((m) => m.table && (m.status === 'ready' || m.status === 'dispute'));
  const done = v.tables.map((t) => v.matches.filter((m) => m.table === t && m.status === 'done').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0))[0]).filter(Boolean);
  const row = (m) => {
    const st = m.status === 'dispute' ? 'bad' : m.timerEnds && m.timerEnds - serverNow() < 5 * 60e3 ? 'low' : '';
    const names = m.heat ? `<b>${esc(m.heat.map((p) => p.name).join(', '))}</b>` : `${person(m.a, 30)}<b>${esc(m.a?.name)}</b>${m.aScore != null && m.status !== 'done' ? '' : ''}<span class="tv-vs">vs</span>${person(m.b, 30)}<b>${esc(m.b?.name)}</b>`;
    return `<div class="tv-row ${st}"><div><div class="tv-tbl">${esc(m.table || '')}</div><div class="row" style="gap:8px;flex-wrap:nowrap">${names}</div><div class="tv-sub">${m.status === 'dispute' ? 'The organizer is settling the result' : esc(m.roundName)}</div></div><div class="tv-time" ${m.status === 'dispute' ? '' : timerAttr(m)}>${m.status === 'dispute' ? '…' : timerText(m)}</div></div>`;
  };
  const doneRows = done.filter((m) => !live.some((l) => l.table === m.table)).slice(0, 2).map((m) => { const w = m.heat ? m.heat.find((p) => p.entryId === m.winner) : m.winner === m.a?.entryId ? m.a : m.b; return `<div class="tv-row ok"><div><div class="tv-tbl">${esc(m.table)}</div><div class="row" style="gap:8px">${person(w, 30)}<b>${esc(w?.name)}</b></div><div class="tv-sub">Won · table free</div></div><div class="tv-time" style="color:#22C55E">Done</div></div>`; }).join('');
  const ch = v.status === 'done' && v.champion ? `<div class="tv-champ">${cupSvg(3, 80)}<div><div class="tv-tbl" style="color:#FDE68A">CHAMPION</div><div class="tv-champ-name">${esc(v.champion.name)}</div></div></div>` : '';
  C.show(`<div class="tv">
    <div class="tv-top"><div><div class="tv-title">${esc(v.name)}</div><div class="tv-sub2">${esc([v.gameName, v.everyone ? 'Everyone bowls' : FORMAT[v.format] || OPEN_FORMAT[v.format], v.status === 'signup' ? 'Checking in' : v.status === 'done' ? 'Finished' : v.paused ? 'Paused' : 'Live'].join(' · '))}</div></div>
      ${v.code && v.status !== 'done' ? `<div class="tv-join"><img src="/api/cups/${v.id}/qr.svg" alt="" width="92" height="92"><div><div class="tv-tbl" style="color:#F5C46B">${v.mode === 'open' ? 'FOLLOW ALONG ON YOUR PHONE' : 'JOIN ON YOUR PHONE'}</div><div class="tv-code">${esc(v.code)}</div><div class="tv-sub">${esc(location.host)}/${v.mode === 'open' ? 'b' : 'e'}</div></div></div>` : ''}
      <a class="btn sm ghost-light" href="/cups/${v.id}/desk" aria-label="Leave TV mode">Exit</a></div>
    <div class="tv-body"><div class="tv-bracket">${v.mode === 'open' && v.status !== 'signup' ? K.openTvBody(v) : v.status === 'signup' ? `<div class="tv-wait"><div class="tv-tbl" style="color:#F5C46B">${v.mode === 'open' ? 'IN THE BRACKET' : 'CHECKED IN'}</div><div class="cup-avs big">${v.entries.filter((e) => e.status === 'in' && e.checkedIn).map((e) => `<span>${person(e, 64)}<b>${esc(e.name)}</b></span>`).join('')}</div></div>` : bracketHtml(v, { dark: true })}</div>
      <div class="tv-side">${ch}<div class="tv-tbl">${v.everyone ? 'SCORES' : v.winMode === 'bowl' ? 'ON THE LANES' : v.mode === 'open' ? 'ON THE COURTS' : 'AT THE TABLES'}</div>${live.map(row).join('')}${doneRows}${!live.length && !doneRows && v.status !== 'done' ? `<div class="tv-sub">${v.everyone ? (v.status === 'signup' ? 'Scores show here when it starts.' : K.bowlProgress(v)) : 'Tables fill up when the cup starts.'}</div>` : ''}
        ${v.mode === 'open' ? '' : `<div class="tv-prize">${cupSvg(3, 40)}Champion wins the Gold Cup and ${fmtN(v.prizes.first)} Moon Points</div>`}</div></div></div>`, {});
}

// ---- /e/<code>: check in from a phone (or get a guest pass) ----
export async function pageEventCode(code) {
  stopLive();
  if (!code) {
    C.show(`<div class="cup-phone-wrap"><div class="card stack"><h1 style="font-size:26px">Join a tournament</h1><p class="muted" style="margin:0">Type the code on the TV or the organizer's phone.</p>
      <form data-submit="code" class="stack"><label class="cup-field">CODE<input class="cup-input cup-code-input" name="code" autocomplete="off" autocapitalize="characters" placeholder="MOON 42" required autofocus></label><button class="btn primary" type="submit">Next</button><p class="form-error" role="alert"></p></form></div></div>`, {
      code: async (f) => C.go(`/e/${encodeURIComponent(f.code.replace(/\s+/g, ''))}`),
    });
    return;
  }
  let info;
  try { info = await C.api('GET', `/cups/code/${encodeURIComponent(code)}`); } catch (e) {
    C.show(`<div class="cup-phone-wrap"><div class="card"><h2>No tournament with that code</h2><p class="muted">${esc(e.message)}</p><a class="btn primary" href="/e">Try another code</a></div></div>`);
    return;
  }
  if (info.guest) { C.go(`/cups/${info.id}`, { replace: true }); return; }
  if (info.signedIn && info.mayJoin) {
    C.show(`<div class="cup-phone-wrap"><div class="cup-event-card">${chip('At the table', 'table-light', 'users')}<h1>${esc(info.name)}</h1><div>${esc([info.game, info.placeName].filter(Boolean).join(' · '))}</div></div>
      <div class="card stack" style="align-items:center;text-align:center"><p style="margin:0">Hi ${esc(C.S.me.name)}! Tap to check in. Your matches, timers and result buttons show up on this phone.</p><button class="btn primary cup-big" data-act="go" style="width:100%">${icon('check', 18, '#fff', 3)}I'm here</button><p class="form-error" role="alert"></p></div></div>`, {
      go: async () => { await C.api('POST', `/cups/code/${encodeURIComponent(code)}/checkin`, {}); C.toast("You're checked in."); C.go(`/cups/${info.id}`); },
    });
    return;
  }
  C.show(`<div class="cup-phone-wrap"><div class="cup-event-card">${chip('At the table', 'table-light', 'users')}<h1>${esc(info.name)}</h1><div>${esc([info.game, info.placeName].filter(Boolean).join(' · '))}</div></div>
    ${info.signedIn ? '<div class="card"><p style="margin:0">This tournament is for another family. Ask the organizer, or join with a guest pass below.</p></div>' : `<div class="card stack"><b>Have an account?</b><a class="btn primary" href="/?next=${encodeURIComponent(`/e/${code}`)}">Sign in, then check in</a></div>`}
    <div class="card stack"><b>No account? Get a guest pass for tonight</b><p class="small muted" style="margin:0">The organizer lets you in. Guest passes end after the event and don't earn prizes.</p>
      <form data-submit="guest" class="stack"><label class="cup-field">YOUR NAME<input class="cup-input" name="name" maxlength="30" required autocomplete="given-name"></label><button class="btn soft" type="submit">Join as a guest</button><p class="form-error" role="alert"></p></form></div></div>`, {
    guest: async (f) => { const r = await C.api('POST', `/cups/code/${encodeURIComponent(code)}/guest`, { name: f.name }); C.go(`/cups/${r.id}`); },
  });
}

export { stopLive as leaveCupPages };

/** Shared pieces for open brackets (open.js). */
export const K = {
  get C() { return C; }, chip, person, gameTile, statusChip, modeChip, cupSvg, icon, fmtN, when, whenShort, span, timerText, timerAttr, serverNow, live, stopLive,
  setOffset: (o) => { offset = o; }, confirmLike, handlersFor, bracketHtml, standingsHtml, avStack, openTvBody: null, bowlProgress: null,
};

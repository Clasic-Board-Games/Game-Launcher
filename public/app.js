// Family game launcher: single-page front end. No build step.
import { initFriends, attachSocket, reportPresence, topbarButton, bindTopbar, pageFriends, handleClick as friendsClick, handleSubmit as friendsSubmit, reloadFriends, clearFriends, refreshFriends, friendState, addFriendSlot, postToGame } from './friends.js';
import { initAv, avRoute, clearAv, pageAudioVideo, openAvPanel, gearSvg } from './av.js';
import { initParty, attachPartySocket, partyTopbar, bindPartyTop, clearParty } from './party.js';
import { initRewards, loadProgress, clearProgress, levelChip, attachRewardsSocket, pageRewards, pageLocker, pagePrizes, profileLevelHtml, familyPrizeState } from './rewards.js';
import { initRanks, attachRanksSocket, rankChip, rankHero, seasonLine, pastSeasonsHtml, seasonNotice } from './ranks.js';
import { initCouch, attachCouchSocket, couchTopbar, bindCouchTop, setWatching, howToHtml, pageJoinTable, pageTvPair, mountFamilyTvs } from './couch.js';
import { initCups, attachCupsSocket, pageCups, pageCupNew, pageCup, pageCupDesk, pageCupTv, pageEventCode, leaveCupPages } from './cups.js';
import { pageOpenPublic, pageKeeper } from './open.js';
import { initFeed, pageFeed, feedUnread } from './feed.js';
import { initInPerson, attachInPersonSocket, inPersonTopbar, loadInPersonNeeds, pageInPerson, pageInPersonNew, pageInPersonGame, pageInPersonEdit } from './in-person.js';
import { initLibrary, pageLibrary } from './library.js';
import { initPeople, pagePlayers, pageRelativeInvite, loadRelatives, relativesMain, relativesForm, relativesHandlers, presetLink, mountLobbies } from './people.js';
const S = {
  me: null, family: null, colors: [], hasFamilies: true, progress: null, looks: {},
  games: [], socket: null, room: null, roomCode: null, game: null, playOpen: false, endArmed: false,
};

const $view = document.getElementById('view');
const $top = document.getElementById('topbar');
const $play = document.getElementById('play');
const $toasts = document.getElementById('toasts');

// ---------- helpers ----------
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = (name) => esc((name || '?').trim().charAt(0).toUpperCase());
// A player's picture: their animated avatar and frame when they picked one in the Locker, else their initial.
const av = (u, size = 36) => {
  const look = S.looks?.[u.id ?? u.userId];
  if (look && window.LvAvatars && (look.avatar !== 'letter' || look.frame)) return `<span class="av av-lv" aria-hidden="true" style="width:${size}px;height:${size}px">${window.LvAvatars.svg(u, look)}</span>`;
  return `<span class="av" aria-hidden="true" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px;background:${esc(u.color)}">${initial(u.name)}</span>`;
};
// On the shared ladder (docs/RANKS.md) that's a badge; other games have their own coloured title.
const rankBadge = (r) => (!r ? '' : r.placed !== undefined ? rankChip(r) : `<span class="badge" style="background:${esc(r.color)};color:${esc(r.textColor)}">${esc(r.label)}</span>`);
const roleLabel = { parent: 'Parent', player: 'Player', kid: 'Kid account (PIN sign-in)', guest: 'Guest' };
const gameById = (id) => S.games.find((g) => g.id === id);
// Game-night crest: a hex badge holding a fan of cards and a rolled die (built by scripts/brand/build.py).
const LOGO_INNER = { light: '<path d="M60 6 L107 33 L107 87 L60 114 L13 87 L13 33 Z" fill="#1F2340" stroke="#F59E0B" stroke-width="7" stroke-linejoin="round"/><path d="M60 16 L98 38 L98 82 L60 104 L22 82 L22 38 Z" fill="none" stroke="#ffffff1a" stroke-width="2" stroke-linejoin="round"/><g transform="rotate(-24 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="#0F766E" stroke="#1F2340" stroke-width="4"/><path d="M52 44 l7 12 -7 12 -7 -12z" fill="#FFF8EE"/></g><g transform="rotate(-6 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="#F5C46B" stroke="#1F2340" stroke-width="4"/><path d="M52 44 l7 12 -7 12 -7 -12z" fill="#1F2340"/></g><g transform="rotate(12 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="#FFF8EE" stroke="#1F2340" stroke-width="4"/><path d="M52 44 l7 12 -7 12 -7 -12z" fill="#F59E0B"/></g><g transform="translate(76 76) rotate(16)"><rect x="-19" y="-19" width="38" height="38" rx="9" fill="#fff" stroke="#1F2340" stroke-width="4"/><circle cx="0" cy="0" r="3.6" fill="#1F2340"/><circle cx="-9" cy="-9" r="3.6" fill="#1F2340"/><circle cx="9" cy="-9" r="3.6" fill="#1F2340"/><circle cx="-9" cy="9" r="3.6" fill="#1F2340"/><circle cx="9" cy="9" r="3.6" fill="#1F2340"/></g><path d="M93 20 l2.6 6.4 6.4 2.6 -6.4 2.6 -2.6 6.4 -2.6 -6.4 -6.4 -2.6 6.4 -2.6z" fill="#F5C46B"/><path d="M24 22 l1.8 4.2 4.2 1.8 -4.2 1.8 -1.8 4.2 -1.8 -4.2 -4.2 -1.8 4.2 -1.8z" fill="#5EEAD4"/>', dark: '<path d="M60 6 L107 33 L107 87 L60 114 L13 87 L13 33 Z" fill="#2E3358" stroke="#F59E0B" stroke-width="7" stroke-linejoin="round"/><path d="M60 16 L98 38 L98 82 L60 104 L22 82 L22 38 Z" fill="none" stroke="#ffffff1a" stroke-width="2" stroke-linejoin="round"/><g transform="rotate(-24 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="#0F766E" stroke="#1F2340" stroke-width="4"/><path d="M52 44 l7 12 -7 12 -7 -12z" fill="#FFF8EE"/></g><g transform="rotate(-6 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="#F5C46B" stroke="#1F2340" stroke-width="4"/><path d="M52 44 l7 12 -7 12 -7 -12z" fill="#1F2340"/></g><g transform="rotate(12 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="#FFF8EE" stroke="#1F2340" stroke-width="4"/><path d="M52 44 l7 12 -7 12 -7 -12z" fill="#F59E0B"/></g><g transform="translate(76 76) rotate(16)"><rect x="-19" y="-19" width="38" height="38" rx="9" fill="#fff" stroke="#1F2340" stroke-width="4"/><circle cx="0" cy="0" r="3.6" fill="#1F2340"/><circle cx="-9" cy="-9" r="3.6" fill="#1F2340"/><circle cx="9" cy="-9" r="3.6" fill="#1F2340"/><circle cx="-9" cy="9" r="3.6" fill="#1F2340"/><circle cx="9" cy="9" r="3.6" fill="#1F2340"/></g><path d="M93 20 l2.6 6.4 6.4 2.6 -6.4 2.6 -2.6 6.4 -2.6 -6.4 -6.4 -2.6 6.4 -2.6z" fill="#F5C46B"/><path d="M24 22 l1.8 4.2 4.2 1.8 -4.2 1.8 -1.8 4.2 -1.8 -4.2 -4.2 -1.8 4.2 -1.8z" fill="#5EEAD4"/>' };
const logoMark = (size, onDark = false) => `<svg width="${size}" height="${size}" viewBox="0 0 120 120" aria-hidden="true">${onDark ? LOGO_INNER.dark : LOGO_INNER.light}</svg>`;
const brand = () => (S.family ? `${S.family.name.replace(/^the\s+/i, '').replace(/\s+family$/i, '')} Family Games` : 'Family Games');

function fmt(kind, value) {
  if (value === null || value === undefined || value === -Infinity) return '—';
  switch (kind) {
    case 'money': return '$' + Number(value).toLocaleString('en-US');
    case 'percent': return value + '%';
    case 'date': return relDate(value);
    case 'duration': return Math.round(value / 60) + ' min';
    default: return typeof value === 'number' ? value.toLocaleString('en-US') : esc(value);
  }
}
function relDate(ms) {
  if (!ms) return '—';
  const days = Math.floor((Date.now() - ms) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return new Date(ms).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const cell = (c) => (c.kind === 'rank' ? rankBadge(c.rank) : fmt(c.kind, c.value));
const cover = (g) => {
  const c = g.cover?.colors || ['#1D4ED8', '#B91C1C', '#15803D'];
  const step = 100 / c.length;
  const stripes = `linear-gradient(90deg,${c.map((col, i) => `${col} ${i * step}% ${(i + 1) * step}%`).join(',')})`;
  // Cover art (if the game has it) sits on top of the stripes, which show while it loads.
  return g.cover?.image ? `url('${g.cover.image}') ${g.cover.position || 'center'}/cover no-repeat,${stripes}` : stripes;
};
const gameIcon = (g, size = 48) => (g.icon ? `<img class="game-icon" src="${esc(g.icon)}" alt="" width="${size}" height="${size}">` : '');
const gameMeta = (g) => [g.category, g.players && `${g.players.min === g.players.max ? g.players.min : `${g.players.min}–${g.players.max}`} players`,
  g.durationMinutes && `about ${g.durationMinutes} min`, g.ages && `ages ${g.ages}`].filter(Boolean).join(' · ');

async function api(method, url, body) {
  const res = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
  return data;
}

function toast(html, { error = false, ms = 5000, actions = [] } = {}) {
  const t = document.createElement('div');
  t.className = 'toast' + (error ? ' error' : '');
  t.innerHTML = `<span style="flex:1">${html}</span>`;
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'btn sm amber'; b.textContent = a.label;
    b.onclick = () => { t.remove(); a.run(); };
    t.appendChild(b);
  }
  $toasts.appendChild(t);
  if (ms) setTimeout(() => t.remove(), ms);
}

// ---------- view + event delegation ----------
let handlers = {};
function show(html, h = {}) {
  handlers = h;
  $view.innerHTML = html;
  const focus = $view.querySelector('[autofocus]');
  if (focus) focus.focus();
}
$view.addEventListener('click', (e) => {
  if (friendsClick(e)) return;
  const el = e.target.closest('[data-act]');
  if (el && handlers[el.dataset.act]) { e.preventDefault(); handlers[el.dataset.act](el, e); }
});
$view.addEventListener('submit', async (e) => {
  if (e.target.closest('form.fr-picker')) { friendsSubmit(e); return; }
  const form = e.target.closest('form[data-submit]');
  if (!form || !handlers[form.dataset.submit]) return;
  e.preventDefault();
  const err = form.querySelector('.form-error');
  if (err) err.textContent = '';
  const btn = form.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  try {
    await handlers[form.dataset.submit](Object.fromEntries(new FormData(form)), form);
  } catch (ex) {
    if (err) err.textContent = ex.message; else toast(esc(ex.message), { error: true });
  } finally {
    if (btn) btn.disabled = false;
  }
});
$view.addEventListener('input', (e) => {
  const el = e.target.closest('[data-input]');
  if (el && handlers[el.dataset.input]) handlers[el.dataset.input](el, e);
});
$view.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el && handlers[el.dataset.change]) handlers[el.dataset.change](el, e);
});

// ---------- routing ----------
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey || a.hasAttribute('download')) return;
  const url = new URL(a.href);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/tv' || /^\/admin(\/|$)/.test(url.pathname)) return;
  e.preventDefault();
  go(url.pathname + url.search);
});
window.addEventListener('popstate', () => route());
function go(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  route();
  window.scrollTo(0, 0);
}

const routes = [
  [/^\/join\/([^/]+)$/, (m) => pageInvite(m[1]), { public: true }],
  [/^\/join$/, () => pageJoinCode(), { public: true }],
  [/^\/j$/, () => pageJoinTable(''), { public: true }],
  [/^\/j\/([A-Za-z0-9]{4,6})$/, (m) => pageJoinTable(m[1]), { public: true }],
  [/^\/tv\/pair$/, () => pageTvPair()],
  [/^\/relatives\/([^/]+)$/, (m) => pageRelativeInvite(m[1]), { public: true }],
  [/^\/$/, () => pageLibrary()],
  [/^\/game\/([a-z0-9-]+)$/, (m) => pageGame(m[1])],
  [/^\/game\/([a-z0-9-]+)\/play$/, (m) => pagePlayExternal(m[1])],
  [/^\/players$/, () => pagePlayers()],
  [/^\/players\/(\d+)$/, (m) => pagePlayer(Number(m[1]))],
  [/^\/rankings$/, () => pageRankings()],
  [/^\/family$/, () => pageFamily()],
  [/^\/me$/, () => pageMe()],
  [/^\/rewards$/, () => pageRewards()],
  [/^\/locker$/, () => pageLocker()],
  [/^\/prizes$/, () => pagePrizes()],
  [/^\/settings\/audio-video$/, () => pageAudioVideo()],
  [/^\/friends$/, () => pageFriends()],
  [/^\/room\/([A-Za-z0-9]+)$/, (m) => pageRoom(m[1].toUpperCase())],
  [/^\/cups$/, () => pageCups()],
  [/^\/cups\/new$/, () => pageCupNew()],
  [/^\/cups\/(\d+)$/, (m) => pageCup(Number(m[1])), { public: true }],
  [/^\/cups\/(\d+)\/desk$/, (m) => pageCupDesk(Number(m[1]))],
  [/^\/cups\/(\d+)\/tv$/, (m) => pageCupTv(Number(m[1]))],
  [/^\/b\/([A-Za-z0-9]+)$/, (m) => pageOpenPublic(m[1].toUpperCase()), { public: true }],
  [/^\/k\/([A-Za-z0-9_-]+)$/, (m) => pageKeeper(m[1]), { public: true }],
  [/^\/e$/, () => pageEventCode(''), { public: true }],
  [/^\/e\/([A-Za-z0-9]+)$/, (m) => pageEventCode(m[1].toUpperCase()), { public: true }],
  [/^\/feed$/, () => pageFeed()],
  [/^\/in-person$/, () => pageInPerson()],
  [/^\/in-person\/new$/, () => pageInPersonNew()],
  [/^\/in-person\/(\d+)$/, (m) => pageInPersonGame(Number(m[1]))],
  [/^\/in-person\/(\d+)\/edit$/, (m) => pageInPersonEdit(Number(m[1]))],
];

async function route() {
  const path = location.pathname;
  // Leaving a game page: drop the playing layout, and close an in-launcher game unless we're on its room.
  document.body.classList.remove('playing', 'phone-play', 'phone-top', 'game-menu', 'cup-guest');
  document.body.classList.toggle('slim-top', path.startsWith('/in-person'));
  S.playingGame = null;
  leaveCupPages();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (S.playOpen && path !== `/room/${S.roomCode}`) { closePlay(); S.autoOpen = false; }
  for (const [re, fn, opts] of routes) {
    const m = path.match(re);
    if (!m) continue;
    if (!S.me && !opts?.public) return pageAuth();
    if (S.me) avRoute();
    renderTop();
    try { await fn(m); } catch (e) { show(`<div class="card"><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p><a class="btn primary" href="/">Back to the library</a></div>`); }
    reportPresence();
    return;
  }
  if (!S.me) return pageAuth();
  renderTop();
  show('<div class="card"><h2>Page not found</h2><p><a href="/">Back to the library</a></p></div>');
}

function renderTop() {
  if (!S.me) { $top.hidden = true; return; }
  $top.hidden = false;
  const p = location.pathname;
  const on = (test) => (test ? ' class="on" aria-current="page"' : '');
  $top.innerHTML = `<div class="topbar-inner">
    <a class="brand" href="/">${logoMark(36, true)}<span>${esc(brand())}</span></a>
    <nav class="nav" aria-label="Main">
      <a href="/"${on(p === '/' || p.startsWith('/game/') || p.startsWith('/room/'))}>Library</a>
      <a href="/players"${on(p.startsWith('/players'))}>Players</a>
      <a href="/rankings"${on(p === '/rankings')}>Rankings</a>
      <a href="/cups"${on(p.startsWith('/cups'))}>Cups</a>
      <a href="/feed"${on(p === '/feed')}>Feed${S.feedUnread ? `<span class="nav-dot" aria-label="${S.feedUnread} new">${S.feedUnread > 9 ? '9+' : S.feedUnread}</span>` : ''}</a>
      <a href="/family"${on(p === '/family')}>Family</a>
      ${S.me.admin ? '<a href="/admin">Admin</a>' : ''}
    </nav>
    ${S.playingGame ? `<span class="playing-chip">Playing ${esc(S.playingGame.name)}</span>
      <button type="button" class="fs-btn av-top-btn" id="gameAvBtn" aria-label="Audio and video settings" title="Audio and video settings">${gearSvg(18)}<span class="label">Audio &amp; video</span></button>
      ${couchTopbar()}
      <button type="button" class="fs-btn" id="gameFsBtn">Full screen</button>` : inPersonTopbar()}
    ${partyTopbar()}
    ${topbarButton()}
    ${levelChip()}
    <a class="me-chip" href="/me">${av(S.me, 32)}<span>${esc(S.me.name)}</span></a>
  </div>`;
  bindTopbar();
  bindPartyTop();
  bindCouchTop();
  const avBtn = document.getElementById('gameAvBtn');
  if (avBtn) avBtn.onclick = () => openAvPanel();
  const fs = document.getElementById('gameFsBtn');
  if (fs) fs.onclick = () => {
    // The stage (game frame plus the friends bubble) goes full screen, not the bare frame.
    const stage = document.getElementById('gameStage') || document.getElementById('gameFrame');
    try { stage?.requestFullscreen?.().catch(() => {}); } catch { /* not allowed */ }
  };
  sizePlayOverlay();
}

// In-launcher games open in an overlay that starts below the launcher's header.
function sizePlayOverlay() {
  $play.style.top = $top.hidden ? '0px' : `${$top.offsetHeight}px`;
}
window.addEventListener('resize', sizePlayOverlay);

// ---------- auth pages ----------
function swatches(selected, name = 'color') {
  return `<div class="swatches" role="group" aria-label="Avatar colour">${S.colors.map((c, i) =>
    `<button type="button" class="swatch" data-act="pickColor" data-color="${c}" aria-label="Colour ${i + 1}" aria-pressed="${c === selected}" style="background:${c}"></button>`).join('')}
    <input type="hidden" name="${name}" value="${esc(selected)}"></div>`;
}
const pickColor = (el) => {
  const group = el.closest('.swatches');
  group.querySelectorAll('.swatch').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
  group.querySelector('input[type=hidden]').value = el.dataset.color;
};

function pageAuth(tab) {
  $top.hidden = true;
  // New families can only be made on a fresh install: the first visitor sets up
  // the family and everyone else joins it by invite or family code.
  tab = S.hasFamilies ? (tab === 'kid' ? 'kid' : 'signin') : 'new';
  const tabBtn = (id, label) => `<button type="button" role="tab" aria-selected="${tab === id}" data-act="tab" data-tab="${id}">${label}</button>`;
  let body = '';
  if (tab === 'signin') {
    body = `<form class="stack" data-submit="signin">
      <label class="field">Email<input type="email" name="email" autocomplete="email" required autofocus></label>
      <label class="field">Password<input type="password" name="password" autocomplete="current-password" required></label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary" type="submit">Sign in</button>
      <p class="small muted" style="margin:0">Got an invite link? Open it to make your profile. Have a family code? <a href="/join">Join with the code</a>.</p>
      <p class="small muted couch-here" style="margin:0">Laptop plugged into the TV? <a href="/tv?here=1">Use this computer as the TV</a>.</p>
    </form>`;
  } else if (tab === 'kid') {
    const saved = localStorage.getItem('familyCode') || '';
    body = `<form class="stack" data-submit="kidFamily">
      <label class="field">Family code<input name="code" value="${esc(saved)}" placeholder="e.g. HARDY-7Q2K" required autofocus style="text-transform:uppercase"></label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary" type="submit">Find my family</button>
    </form><div id="kidPick"></div>`;
  } else {
    body = `<form class="stack" data-submit="newFamily">
      <h2 style="font-size:24px">Set up your family</h2>
      <p class="muted" style="margin:0">This is a new game room. You'll be the parent account and can invite everyone else.</p>
      <label class="field">Family name<input name="familyName" required autofocus></label>
      <label class="field">Your display name<input name="name" placeholder="Dad" required maxlength="30"></label>
      <span style="font-weight:800">Pick a colour</span>${swatches(S.colors[0])}
      <label class="field">Email<input type="email" name="email" autocomplete="email" required></label>
      <label class="field">Password (8 or more characters)<input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary" type="submit">Create our family</button>
    </form>`;
  }
  show(`<div class="auth">
    <div class="row" style="justify-content:center;margin-bottom:18px">${logoMark(56)}<h1 style="font-size:32px">Family Games</h1></div>
    <div class="card">
      ${S.hasFamilies ? `<div class="tabs" role="tablist">${tabBtn('signin', 'Sign in')}${tabBtn('kid', 'Kid sign-in')}</div>` : ''}
      ${body}
    </div></div>
    <section class="showcase" id="showcase" aria-labelledby="showcaseHead" hidden></section>`, {
    tab: (el) => pageAuth(el.dataset.tab),
    pickColor,
    signin: async (f) => { await api('POST', '/login', f); await boot(); },
    newFamily: async (f) => { await api('POST', '/families', f); await boot(); },
    kidFamily: async (f) => {
      const code = f.code.trim().toUpperCase();
      const data = await api('GET', `/families/${encodeURIComponent(code)}/profiles`);
      localStorage.setItem('familyCode', code);
      const box = document.getElementById('kidPick');
      if (!data.profiles.length) { box.innerHTML = '<p class="muted">No PIN profiles in this family yet. Ask a parent to add you.</p>'; return; }
      box.innerHTML = `<form class="stack" data-submit="kidPin" style="margin-top:16px">
        <h2 style="font-size:22px">Who's playing?</h2>
        <div class="profile-pick">${data.profiles.map((p) => `<button type="button" data-act="pickKid" data-id="${p.id}" aria-pressed="false">${av(p, 56)}${esc(p.name)}</button>`).join('')}</div>
        <input type="hidden" name="userId"><input type="hidden" name="familyCode" value="${esc(code)}">
        <label class="field">Your PIN<input class="pin-input" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary" type="submit">Let's play</button></form>`;
    },
    pickKid: (el) => {
      const form = el.closest('form');
      form.querySelectorAll('[data-act=pickKid]').forEach((b) => b.setAttribute('aria-pressed', String(b === el)));
      form.querySelector('[name=userId]').value = el.dataset.id;
      form.querySelector('[name=pin]').focus();
    },
    kidPin: async (f) => {
      if (!f.userId) throw new Error('Tap your picture first.');
      await api('POST', '/login/pin', f); await boot();
    },
  });
  loadShowcase();
}

// The games in this room, on the sign-in page. The list comes from the loaded
// game manifests (/api/showcase), so a new game appears here by itself.
let showcaseList = null;
async function loadShowcase() {
  const box = document.getElementById('showcase');
  if (!box) return;
  try { showcaseList ||= (await api('GET', '/showcase')).games; } catch { return; }
  const list = showcaseList;
  if (!list.length || !box.isConnected) return;
  const art = (g) => g.banner || g.cover.image;
  box.innerHTML = `<h2 id="showcaseHead">${list.length} game${list.length === 1 ? '' : 's'} in the game room</h2>
    <ul class="showcase-grid">${list.map((g) => `<li class="showcase-card">
      <div class="showcase-art" style="background:${art(g) ? `url('${art(g)}') ${g.banner ? 'center' : (g.cover.position || 'center')}/cover no-repeat,` : ''}${cover({ cover: { colors: g.cover.colors } })}" aria-hidden="true">
        ${g.status === 'coming-soon' ? '<span class="badge">Coming soon</span>' : ''}</div>
      <div class="showcase-body">
        <h3 class="game-title">${gameIcon(g, 32)}${esc(g.name)}</h3>
        ${g.playsLike ? `<p class="plays-like">Plays like ${esc(g.playsLike)}</p>` : ''}
        ${g.tagline ? `<p class="small muted">${esc(g.tagline)}</p>` : ''}
      </div></li>`).join('')}</ul>
    <p class="small muted showcase-note">Every game here is our own original version. Names of the classic games belong to their owners, and those owners don't make or endorse these games.</p>`;
  box.hidden = false;
}

function signupFields(isKid) {
  return isKid
    ? `<label class="field">Pick a 4-digit PIN<input class="pin-input" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>
       <p class="small muted" style="margin:0">Kid accounts skip email and password. A parent approves the profile first.</p>`
    : `<label class="field">Email<input type="email" name="email" autocomplete="email" required></label>
       <label class="field">Password (8 or more characters)<input type="password" name="password" autocomplete="new-password" minlength="8" required></label>`;
}

async function afterSignup(res) {
  if (res.pending) {
    show(`<div class="auth"><div class="card"><h1 style="font-size:28px">Almost there</h1><p>${esc(res.message)}</p><a class="btn primary" href="/">Go to sign in</a></div></div>`);
    return;
  }
  await boot('/');
}

async function pageInvite(token) {
  $top.hidden = true;
  let inv;
  try { inv = await api('GET', `/invites/${encodeURIComponent(token)}`); } catch (e) {
    show(`<div class="auth"><div class="card"><h1 style="font-size:28px">Invite not found</h1><p>${esc(e.message)}</p><a class="btn primary" href="/">Go to sign in</a></div></div>`);
    return;
  }
  const isKid = inv.role === 'kid';
  show(`<div class="auth"><form class="card" data-submit="signup">
    <span class="badge" style="align-self:flex-start;background:#DDF3EF;color:#0A4F49">Invited by ${esc(inv.invitedBy || 'your family')}</span>
    <h1 style="font-size:32px">Join ${esc(inv.familyName)}</h1>
    <p class="muted" style="margin:0">Make your player profile. It works for every game in the library, and your stats follow you from game to game.</p>
    <label class="field">Display name<input name="name" value="${esc(inv.name)}" maxlength="30" required autofocus></label>
    <span style="font-weight:800">Pick a colour</span>${swatches(S.colors[1] || S.colors[0])}
    ${signupFields(isKid)}
    <input type="hidden" name="inviteToken" value="${esc(token)}">
    <p class="form-error" role="alert"></p>
    <button class="btn primary" type="submit">Create my profile</button>
  </form></div>`, {
    pickColor,
    signup: async (f) => afterSignup(await api('POST', '/signup', f)),
  });
}

function pageJoinCode(isKid = false) {
  $top.hidden = true;
  show(`<div class="auth"><form class="card" data-submit="signup">
    <h1 style="font-size:32px">Join your family</h1>
    <p class="muted" style="margin:0">Use the family code a parent gave you. A parent approves new profiles before they can play.</p>
    <label class="field">Family code<input name="familyCode" value="${esc(localStorage.getItem('familyCode') || '')}" required style="text-transform:uppercase" autofocus></label>
    <label class="field">Display name<input name="name" maxlength="30" required></label>
    <span style="font-weight:800">Pick a colour</span>${swatches(S.colors[3] || S.colors[0])}
    <label class="check"><input type="checkbox" name="asKid" data-change="toggleKid" ${isKid ? 'checked' : ''}> I'm a kid (use a PIN instead of email)</label>
    ${signupFields(isKid)}
    <p class="form-error" role="alert"></p>
    <button class="btn primary" type="submit">Create my profile</button>
    <a href="/" class="small">I already have an account</a>
  </form></div>`, {
    pickColor,
    toggleKid: (el) => pageJoinCode(el.checked),
    signup: async (f) => afterSignup(await api('POST', '/signup', { ...f, familyCode: f.familyCode.trim().toUpperCase(), asKid: !!f.asKid })),
  });
}

// ---------- library: public/library.js ----------

// "New" for a week after a game first goes live, "Updated" for three days after an
// update (both set by the auto-updater, docs/AUTO_UPDATE.md).
function updateBadge(g) {
  const u = g.recentUpdate;
  if (!u) return '';
  return u.kind === 'new'
    ? '<span class="badge" style="background:#F59E0B;color:#1F2340;margin-left:6px">New</span>'
    : '<span class="badge" style="background:#DDF3EF;color:#0A4F49;margin-left:6px">Updated</span>';
}
function whatsNew(g) {
  const w = g.recentUpdate?.kind === 'updated' ? g.recentUpdate.whatsNew : null;
  return w?.length ? `<p class="small" style="margin:4px 0 0;color:#0A4F49"><b>What's new:</b> ${esc(w.join(' · '))}</p>` : '';
}

// ---------- game detail ----------
// Ranked games share one ladder of badges, unless the game is co-op or ranked by a stat.
const onLadder = (g) => g.ranking.type === 'openskill' && g.ranking.badges !== false;
function describeManifest(g) {
  const r = g.ranking;
  const lines = [`game: "${g.id}"`, 'rank:', `  type: ${r.type}`, `  label: ${r.label}`];
  if (onLadder(g)) lines.push('  badges: Iron 4 to Challenger');
  else if (r.tiers?.length) lines.push(`  titles: ${r.tiers.map((t) => t.name).join(', ')}`);
  if (r.levelEvery) lines.push(`  level every: ${r.levelEvery}`);
  if (r.ladders?.length) lines.push(`  ladders: ${r.ladders.map((l) => l.label).join(', ')}`);
  if (r.stat) lines.push(`  from stat: ${r.stat}`);
  lines.push('stats:');
  for (const s of g.stats) lines.push(`  - ${s.key} (${s.aggregate})`);
  lines.push('leaderboard columns:');
  lines.push('  ' + g.leaderboard.columns.join(', '));
  return lines.join('\n');
}

async function pageGame(id) {
  const d = await api('GET', `/games/${id}`);
  const g = d.game;
  if (g.casino) return pageCasino(g);
  const me = d.me;
  const tiles = me ? [
    { k: 'Your rank', v: rankBadge(me.rank) },
    { k: onLadder(g) ? 'Points' : g.ranking.label, v: me.rank.placed === false ? '—' : fmt('number', me.rank.score) },
    ...(d.myCounts.inPerson ? [{ k: 'Online games', v: d.myCounts.online }, { k: 'In-person games', v: d.myCounts.inPerson }] : [{ k: 'Games played', v: me.played }]), { k: 'Wins', v: me.wins },
    ...me.stats.slice(0, 2).map((s) => ({ k: s.label, v: cell(s) })),
  ] : [];
  const notSetUp = g.kind === 'external' && !g.playable && g.status !== 'coming-soon';
  show(`<a class="back" href="/">&larr; Library</a>
    ${g.banner ? `<div class="game-banner" style="background:url('${g.banner}') center/cover no-repeat,${cover(g)}" aria-hidden="true"></div>` : ''}
    <div class="section-head"><div><h1 class="game-title" style="font-size:40px">${gameIcon(g, 56)}${esc(g.name)}</h1><p class="muted" style="margin:4px 0 0">${esc(gameMeta(g))}</p>${g.playsLike ? `<p class="plays-like" style="margin:4px 0 0">Plays like ${esc(g.playsLike)}</p>` : ''}</div>
      <div class="row">${g.playable ? `<button class="btn primary" data-act="host">${g.kind === 'external' ? 'Play' : 'Host a room'}</button>` : `<span class="badge" style="background:#F3EADB;color:#565B7A;font-size:15px;padding:8px 14px">${notSetUp ? 'Not set up yet' : 'Coming soon'}</span>`}
      ${g.inPerson && S.me.role !== 'guest' ? `<a class="btn amber" href="/in-person/new?game=${esc(g.id)}">Played in person? Log it</a>` : ''}
      <a class="btn outline" href="/family">Invite someone to play</a></div></div>
    ${g.description ? `<p style="max-width:760px;margin:-6px 0 22px;line-height:1.5">${esc(g.description)}</p>` : ''}
    <div class="stat-tiles">${tiles.map((t) => `<div class="stat-tile"><div class="k">${esc(t.k)}</div><div class="v">${t.v}</div></div>`).join('')}</div>
    ${g.howToPlay?.steps?.length ? `<details class="card stack couch-howto"${d.me?.played ? '' : ' open'}><summary><h2 style="display:inline">How to play</h2></summary>${howToHtml(g)}</details>` : ''}
    ${g.playable ? `<section class="card stack game-lobby" id="gameLobby" data-game="${esc(g.id)}" style="margin-bottom:20px"></section>` : ''}
    <div class="split">
      <div class="main stack">
        <div class="card tight">
          <h2 style="padding:12px 14px 0">Leaderboards</h2>
          <div class="tabs" role="tablist" aria-label="Leaderboard">
            <button class="tab" role="tab" data-act="lbTab" data-tab="all" aria-selected="true">Everyone</button>
            <button class="tab" role="tab" data-act="lbTab" data-tab="family" aria-selected="false">${esc(d.myFamily.name)}</button>
            <button class="tab" role="tab" data-act="lbTab" data-tab="families" aria-selected="false">Families</button>
            ${(d.boards || []).map((b) => `<button class="tab" role="tab" data-act="lbTab" data-tab="board-${esc(b.key)}" aria-selected="false">${esc(b.label)}</button>`).join('')}
          </div>
          <div data-lb="all">${playerBoard(d.leaderboard, g, true)}</div>
          <div data-lb="family" hidden>${playerBoard(d.familyLeaderboard, g, false)}</div>
          <div data-lb="families" hidden>${familyBoardTable(d.families, onLadder(g) ? 'rank' : g.ranking.label, d.myFamily.id)}</div>
          ${(d.boards || []).map((b) => `<div data-lb="board-${esc(b.key)}" hidden>${playerBoard(b.board, g, true)}</div>`).join('')}
        </div>
        ${d.ladders ? `<div class="card tight"><h2 style="padding:12px 14px 0">Ladders</h2>
          <p class="small muted" style="margin:2px 14px 8px">The skill rating behind each way to play. Your badge counts all of them together. Everyone on the site, top 20.</p>
          <div class="table-wrap"><table><thead><tr><th>Ladder</th><th>#</th><th>Player</th><th>Family</th><th>Rating</th><th>Played</th><th>Wins</th></tr></thead><tbody>
          ${d.ladders.map((l) => (l.rows.length ? l.rows : [null]).map((r, i) => `<tr>${i === 0 ? `<td rowspan="${Math.max(1, l.rows.length)}" style="font-weight:800">${esc(l.label)}</td>` : ''}
            ${r ? `<td>${i + 1}</td><td><a class="player-btn" href="/players/${esc(r.playerId)}">${av({ name: r.displayName, color: r.color })}${esc(r.displayName)}</a>${addFriendSlot({ id: Number(r.playerId), name: r.displayName })}</td><td class="fam-tag">${esc(r.familyName)}</td><td style="font-weight:800">${r.rating}</td><td>${r.games}</td><td>${r.wins}</td>` : '<td colspan="6" class="muted">No ranked games yet</td>'}</tr>`).join('')).join('')}
          </tbody></table></div></div>` : ''}
        ${d.recent.length ? recentGames(d) : ''}
      </div>
      <aside class="side card stack">
        <h2>What this game reports</h2>
        <p class="small muted" style="margin:0">The launcher doesn't know the rules of any game. Each game tells it which stats it tracks and how it ranks players:</p>
        <pre class="manifest">${esc(describeManifest(g))}</pre>
        <div style="font-weight:800;margin-top:4px">Family totals</div>
        ${d.familyTotals.map((t) => `<div class="kv"><span>${esc(t.label)}</span><strong>${fmt(t.kind, t.value)}</strong></div>`).join('')}
      </aside>
    </div>`, {
    host: () => (g.kind === 'external' ? launchExternal(g) : hostRoom(g.id)),
    whereTab: (el) => {
      for (const t of $view.querySelectorAll('[data-act="whereTab"]')) t.setAttribute('aria-selected', String(t === el));
      for (const pane of $view.querySelectorAll('[data-where]')) pane.hidden = pane.dataset.where !== el.dataset.tab;
    },
    lbTab: (el) => {
      for (const t of $view.querySelectorAll('[data-act="lbTab"]')) t.setAttribute('aria-selected', String(t === el));
      for (const pane of $view.querySelectorAll('[data-lb]')) pane.hidden = pane.dataset.lb !== el.dataset.tab;
    },
  });  if (g.playable) mountLobbies(g.id);
}

// Paper Moon Casino: one tile for every casino table. Chips, not ranks: your bank, how to earn
// chips, and the chip boards for your family and the whole site. Play money only.
async function pageCasino(g) {
  const d = await api('GET', '/casino');
  const n = (v) => Number(v || 0).toLocaleString('en-US');
  const board = (rows, what) => (rows.length ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>Player</th><th>Family</th><th>${what === 'win' ? 'Biggest win this week' : 'Chips'}</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr${String(r.playerId) === String(S.me.id) ? ' style="background:#FFF7E0"' : ''}><td>${i + 1}</td><td><a class="player-btn" href="/players/${esc(r.playerId)}">${av({ name: r.displayName, color: r.color })}${esc(r.displayName)}</a>${addFriendSlot({ id: Number(r.playerId), name: r.displayName })}</td><td class="fam-tag">${esc(r.familyName)}</td><td style="font-weight:800">${n(r.value)}${r.owes ? ` <span class="badge" style="background:#FDE4EA;color:#BE123C" title="Has a Paper Moon Bank loan out">owes ${n(r.owes)}</span>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : `<p class="muted" style="padding:0 14px 14px">${what === 'win' ? 'No table wins this week yet.' : 'Nobody has opened the casino yet.'}</p>`);
  const loanBoard = (rows) => (rows.length ? `<div class="table-wrap"><table><thead><tr><th>Player</th><th>Family</th><th>Owes the bank</th><th>Borrowed</th><th>Paid back</th></tr></thead><tbody>
    ${rows.map((r) => `<tr${String(r.playerId) === String(S.me.id) ? ' style="background:#FFF7E0"' : ''}><td><a class="player-btn" href="/players/${esc(r.playerId)}">${av({ name: r.displayName, color: r.color })}${esc(r.displayName)}</a></td><td class="fam-tag">${esc(r.familyName)}</td><td style="font-weight:800;color:#BE123C">${n(r.owed)}</td><td>${n(r.borrowed)}</td><td>${n(r.paid)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted" style="padding:0 14px 14px">Nobody owes the bank right now.</p>');
  const me = d.me;
  const earn = [['First time in the casino', '10,000'], [`Daily top-up when you are under ${n(me.topUpTo)}`, `up to ${n(me.topUpTo)}`], ['Daily streak, days 1 to 7', me.streakTable.map(n).join(' · ')],
    ['Win any ranked launcher game', '+250'], ['Win a game against bots', '+50'], ['Rescue grant at zero, once a day', `+${n(me.rescue)}`]];
  show(`<a class="back" href="/">&larr; Library</a>
    ${g.banner ? `<div class="game-banner" style="background:url('${g.banner}') center/cover no-repeat,${cover(g)}" aria-hidden="true"></div>` : ''}
    <div class="section-head"><div><h1 class="game-title" style="font-size:40px">${gameIcon(g, 56)}${esc(g.name)}</h1><p class="muted" style="margin:4px 0 0">${esc(g.tagline || '')}</p></div>
      <div class="row">${g.playable ? '<button class="btn primary" data-act="host">Enter the casino</button>' : '<span class="badge" style="background:#F3EADB;color:#565B7A;font-size:15px;padding:8px 14px">Not set up yet</span>'}</div></div>
    ${g.description ? `<p style="max-width:760px;margin:-6px 0 22px;line-height:1.5">${esc(g.description)}</p>` : ''}
    <div class="stat-tiles">
      <div class="stat-tile"><div class="k">Chip bank</div><div class="v">${n(me.chips)}</div></div>
      <div class="stat-tile"><div class="k">Daily streak</div><div class="v">${me.streak} day${me.streak === 1 ? '' : 's'}</div></div>
      <div class="stat-tile"><div class="k">${me.checkedInToday ? 'Streak bonus tomorrow' : 'Streak bonus today'}</div><div class="v">+${n(me.nextStreakBonus)}</div></div>
      ${me.loan?.owed ? `<div class="stat-tile"><div class="k">Owed to the bank</div><div class="v" style="color:#BE123C">${n(me.loan.owed)}</div></div>` : ''}
      <div class="stat-tile"><div class="k">Daily top-up</div><div class="v" style="font-size:18px">${me.canTopUp ? `Ready (+${n(me.topUpTo - me.chips)})` : me.toppedUpToday ? 'Taken today' : `Over ${n(me.topUpTo)}`}</div></div>
    </div>
    <div class="split">
      <div class="main stack">
        <div class="card tight">
          <h2 style="padding:12px 14px 0">Chip boards</h2>
          <div class="tabs" role="tablist" aria-label="Chip board">
            <button class="tab" role="tab" data-act="lbTab" data-tab="fchips" aria-selected="true">${esc(d.family.name)} · chips</button>
            <button class="tab" role="tab" data-act="lbTab" data-tab="schips" aria-selected="false">Everyone · chips</button>
            <button class="tab" role="tab" data-act="lbTab" data-tab="fwin" aria-selected="false">${esc(d.family.name)} · biggest win</button>
            <button class="tab" role="tab" data-act="lbTab" data-tab="swin" aria-selected="false">Everyone · biggest win</button>
            <button class="tab" role="tab" data-act="lbTab" data-tab="loans" aria-selected="false">Loans</button>
          </div>
          <div data-lb="fchips">${board(d.family.chips, 'chips')}</div>
          <div data-lb="schips" hidden>${board(d.site.chips, 'chips')}</div>
          <div data-lb="fwin" hidden>${board(d.family.win, 'win')}</div>
          <div data-lb="swin" hidden>${board(d.site.win, 'win')}</div>
          <div data-lb="loans" hidden><p class="tiny muted" style="padding:0 14px">Paper Moon Bank: everyone can see who has a loan out. A loan leaves this list once it's paid.</p>${loanBoard(d.loans || [])}</div>
        </div>
        ${d.history.length ? `<div class="card"><h2 style="margin-bottom:6px">Your chip bank</h2>${d.history.map((h) => `<div class="list-row"><div style="flex:1"><div style="font-weight:800">${esc(h.note || h.reason)}</div><div class="tiny muted">${relDate(Date.parse(h.at))} · bank ${n(h.balance)}</div></div>
          <strong style="color:${h.delta >= 0 ? '#166534' : '#9A2A12'}">${h.delta >= 0 ? '+' : '−'}${n(Math.abs(h.delta))}</strong></div>`).join('')}</div>` : ''}
      </div>
      <aside class="side card stack">
        <h2>How to earn chips</h2>
        ${earn.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('')}
        <p class="small muted" style="margin:6px 0 0">Chips are play money for fun. They can never be bought, sold or cashed out. One bank works at every table: Domeroll, Rollhouse, Velvet Nine, Velvet Ace and Showdown Hold'em.</p>
      </aside>
    </div>`, {
    host: () => launchExternal(g),
    lbTab: (el) => {
      for (const t of $view.querySelectorAll('[data-act="lbTab"]')) t.setAttribute('aria-selected', String(t === el));
      for (const pane of $view.querySelectorAll('[data-lb]')) pane.hidden = pane.dataset.lb !== el.dataset.tab;
    },
  });
}

// Names in a match, with each player's family when the table mixed families.
const whereTag = (m) => `<span class="ip-tag ip-where${m.inPerson ? ' irl' : ''}">${m.inPerson ? 'In person' : 'Online'}</span>`;
/** A game's latest matches. Once some were played in person there are tabs to tell them apart. */
function recentGames(d) {
  const both = d.recentInPerson.length > 0;
  const rows = (list) => list.map((m) => `<div class="list-row">
    <div style="flex:1"><div style="font-weight:800">${matchPlayers(m)}</div>
    <div class="tiny muted">${relDate(m.endedAt)}${m.ranked ? '' : ' · unranked'}${m.summary?.text ? ' · ' + esc(m.summary.text) : ''}</div></div>${both ? whereTag(m) : ''}</div>`).join('') || '<p class="muted" style="margin:0">None yet.</p>';
  const tabs = [['all', 'All', d.recent], ['online', 'Online', d.recentOnline], ['inPerson', 'In person', d.recentInPerson]];
  return `<div class="card"><h2 style="margin-bottom:6px">Recent games</h2>${both ? `<div class="tabs" role="tablist" aria-label="Recent games">${tabs.map(([k, label], i) => `<button class="tab" role="tab" data-act="whereTab" data-tab="${k}" aria-selected="${!i}">${label}</button>`).join('')}</div>
    ${tabs.map(([k, , list], i) => `<div data-where="${k}"${i ? ' hidden' : ''}>${rows(list)}</div>`).join('')}` : rows(d.recent)}</div>`;
}
function matchPlayers(m) {
  const guests = m.summary?.guests ? ` and ${m.summary.guests} guest${m.summary.guests > 1 ? 's' : ''}` : '';
  const mixed = new Set(m.players.map((p) => p.familyId)).size > 1;
  return m.players.map((p) => `${esc(p.name)}${mixed ? ` <span class="fam-tag">(${esc(p.familyName)})</span>` : ''}${p.winner ? ' (won)' : ''}${mixed ? addFriendSlot(p) : ''}`).join(', ') + guests;
}

function playerBoard(lb, g, withFamily) {
  if (!lb.rows.length) return '<p class="muted" style="padding:10px 14px">Nobody has played yet. The leaderboard fills in after the first game.</p>';
  return `<p class="small muted" style="margin:6px 14px 4px">Ranked by ${onLadder(g) && (!g.leaderboard.sortBy || g.leaderboard.sortBy === 'score') ? 'rank' : esc(g.ranking.label)}, using the columns ${esc(g.name)} chooses.</p>
    <div class="table-wrap"><table>
    <thead><tr><th>#</th><th>Player</th>${withFamily ? '<th>Family</th>' : ''}${lb.columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${lb.rows.map((r) => `<tr${r.user.id === S.me.id ? ' class="mine"' : ''}><td style="font-weight:800">${r.position}</td>
      <td><a class="player-btn" href="/players/${r.user.id}">${av(r.user)}${esc(r.user.name)}</a>${addFriendSlot(r.user)}</td>
      ${withFamily ? `<td class="fam-tag">${esc(r.user.familyName)}</td>` : ''}
      ${r.cells.map((c) => `<td>${cell(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function familyBoardTable(rows, scoreLabel, myFamilyId, where = 'in this game') {
  if (!rows.length) return '<p class="muted" style="padding:10px 14px">No family has played yet.</p>';
  return `<p class="small muted" style="margin:6px 14px 4px">Each family's score is the average ${esc(scoreLabel)} of its best 3 players ${esc(where)} (fewer if fewer have played).</p>
    <div class="table-wrap"><table>
    <thead><tr><th>#</th><th>Family</th><th>${rows[0].rank?.placed !== undefined ? 'Average rank' : 'Score'}</th><th>Best players</th><th>Players</th><th>Wins</th>${rows[0].played !== undefined ? '<th>Games</th>' : ''}</tr></thead>
    <tbody>${rows.map((r) => `<tr${r.family.id === myFamilyId ? ' class="mine"' : ''}><td style="font-weight:800">${r.position}</td>
      <td style="font-weight:800">${esc(r.family.name)}</td>
      <td>${r.rank ? `${rankBadge(r.rank)} ` : ''}${r.rank?.placed !== undefined ? '' : `<strong>${fmt('number', r.score)}</strong>`}</td>
      <td><div class="fam-top">${r.top.map((p) => `<a href="/players/${p.id}" title="${esc(p.name)}: ${esc(p.rank?.placed !== undefined ? p.rank.label : String(p.score))}">${av(p, 28)}</a>`).join('')}</div></td>
      <td>${r.players}</td><td>${r.wins}</td>${r.played !== undefined ? `<td>${r.played}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

// ---------- players ----------
async function pagePlayer(id) {
  const d = await api('GET', `/players/${id}`);
  const p = d.player;
  const shared = new URLSearchParams(location.search).has('add') && p.id !== S.me.id && friendState(p.id) === 'none' && p.familyId !== S.me.familyId;
  const friend = F_state(p);
  show(`<a class="back" href="/players">&larr; All players</a>
    <div class="profile-head">${av(p, 84)}
      <div style="flex:1 1 240px"><h1 style="font-size:36px">${esc(p.name)}</h1><p class="muted" style="margin:4px 0 0">${esc(p.familyName)} · ${esc(roleLabel[p.role])} · joined ${new Date(p.createdAt).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</p>
        ${friend ? `<div class="row" style="margin-top:8px">${shared ? `<span class="small" style="font-weight:800">${esc(p.name)} shared their friend link.</span>` : ''}${friend}</div>` : ''}</div>
      <div class="rk-overall" title="One rank across every ranked game with two or more people, compared with everyone on the site"><div class="tiny muted" style="font-weight:800;text-align:center">Overall rank</div>${rankHero(d.overall?.rank, 120)}${d.overallPosition ? `<div class="tiny muted" style="font-weight:800">#${d.overallPosition} of ${d.overallOf}</div>` : ''}</div>
      <div class="mini-tiles">
        <div><div class="tiny muted" style="font-weight:800">Games played</div><div style="font-size:24px;font-weight:800">${d.played}</div></div>
        <div><div class="tiny muted" style="font-weight:800">Wins</div><div style="font-size:24px;font-weight:800">${d.wins}</div></div>
        <div><div class="tiny muted" style="font-weight:800">Win rate</div><div style="font-size:24px;font-weight:800">${d.winRate == null ? '—' : d.winRate + '%'}</div></div>
        ${d.casino ? `<div title="Paper Moon Casino chip bank (play money)"><div class="tiny muted" style="font-weight:800">Casino chips</div><div style="font-size:24px;font-weight:800">${fmt('number', d.casino.chips)}</div>${d.casino.streak ? `<div class="tiny muted" style="font-weight:800">${d.casino.streak}-day streak</div>` : ''}</div>` : ''}
      </div></div>
    <div id="lvProfile"></div>
    ${pastSeasonsHtml(d.pastSeasons)}
    <div class="card tight">
      <h2 style="padding:12px 14px 0">Ranks by game</h2>
      <p class="small muted" style="margin:2px 14px 12px">Every ranked game has its own badge, from Iron 4 up to Challenger. ${d.season ? esc(seasonLine(d.season)) : ''}</p>
      <div class="rank-cards">${d.games.map((c) => `<a class="rank-card${c.played ? '' : ' soon'}" href="/game/${c.gameId}" style="text-decoration:none;color:inherit">
        <div class="row" style="justify-content:space-between;align-items:start;gap:8px"><h3 style="font-size:19px">${esc(c.game)}</h3><span class="badge" style="background:${c.played ? '#DDF3EF' : '#F3EADB'};color:${c.played ? '#0A4F49' : '#565B7A'}">${c.played ? `${c.played} played` : 'Not played yet'}</span></div>
        <div class="tiny muted" style="font-weight:700">${esc(c.system)}</div>
        <div class="row" style="gap:10px">${rankBadge(c.rank)}<span style="font-weight:800">${c.rank.placed !== undefined ? (c.rank.placed ? `${c.rank.points}${c.rank.level ? ' / 100' : ''} points` : '') : c.rank.label !== String(c.rank.score) ? `${fmt('number', c.rank.score)} ${esc(c.rank.scoreLabel)}` : esc(c.rank.scoreLabel)}</span></div>
        <div class="kv small"><span>Games / wins</span><strong>${c.played} / ${c.wins}</strong></div>
        ${c.stats.map((s) => `<div class="kv small"><span>${esc(s.label)}</span><strong>${cell(s)}</strong></div>`).join('')}
      </a>`).join('')}</div>
    </div>
    ${d.recent.length ? `<div class="card" style="margin-top:18px"><h2 style="margin-bottom:6px">Recent games</h2>${d.recent.map((m) => `<div class="list-row">
      <div style="flex:1"><div style="font-weight:800">${esc(m.game)}: ${matchPlayers(m)}</div>
      <div class="tiny muted">${relDate(m.endedAt)}${m.ranked ? '' : ' · unranked'}${m.summary?.text ? ' · ' + esc(m.summary.text) : ''}</div></div>${m.inPerson ? whereTag(m) : ''}</div>`).join('')}</div>` : ''}`, {
  });
  // Site-wide level, title and badges (docs/PROGRESS.md).
  profileLevelHtml(p.id).then((html) => { const el = document.getElementById('lvProfile'); if (el) el.innerHTML = html; }).catch(() => {});
}
// The friend button on someone's profile: nothing for your own family or yourself.
function F_state(p) {
  if (p.id === S.me.id || p.familyId === S.me.familyId) return '';
  const st = friendState(p.id);
  if (st === 'friends') return '<span class="badge" style="background:#DDF3EF;color:#0A4F49">Friends</span>';
  return `<span class="af-big">${addFriendSlot(p)}</span>`;
}

// ---------- family rankings ----------
async function pageRankings() {
  const d = await api('GET', '/rankings/families');
  show(`<div class="section-head"><div><h1 style="font-size:36px">Family rankings</h1>
      <p class="muted" style="margin:4px 0 0">How every family on the site stacks up. A family's score is the average of its best ${d.topN} players, so bigger families don't win just by having more people.</p></div>
      <a class="btn outline" href="/players">All players</a></div>
    <div class="card tight" style="margin-bottom:18px">
      <h2 style="padding:12px 14px 0">Overall</h2>
      <p class="small muted" style="margin:2px 14px 4px">From the overall rank: one badge across every ranked game with two or more people.</p>
      ${familyBoardTable(d.overall, 'rank', d.myFamilyId, 'across all games')}
    </div>
    ${d.games.length ? d.games.map((g) => `<div class="card tight" style="margin-bottom:18px">
      <div class="row" style="justify-content:space-between;padding:12px 14px 0"><h2>${esc(g.game)}</h2><a class="btn sm soft" href="/game/${g.gameId}">Game page</a></div>
      ${familyBoardTable(g.rows, g.rows[0].rank?.placed !== undefined ? 'rank' : g.scoreLabel, d.myFamilyId)}</div>`).join('')
      : '<div class="card"><p class="muted" style="margin:0">No games played yet. Family rankings show up after the first game.</p></div>'}
    <p class="small muted">${d.families.length} famil${d.families.length === 1 ? 'y' : 'ies'} on the site: ${d.families.map((f) => `${esc(f.name)} (${f.members})`).join(', ')}.</p>`);
}

// ---------- family ----------
async function pageFamily(lastInvite) {
  const parent = S.me.role === 'parent';
  const linkTo = new URLSearchParams(location.search).get('link');
  if (linkTo && parent) presetLink(linkTo);
  const [fam, rel, prizeOff] = await Promise.all([api('GET', '/family'), loadRelatives(), parent ? familyPrizeState() : {}]);
  // Only offer the kids' casino switch when this launcher has a casino.
  if (parent && S.casinoTile === undefined) S.casinoTile = (await api('GET', '/games').catch(() => ({ games: [] }))).games.some((g) => g.casino);
  const hub = parent ? await api('GET', '/hub/link').catch(() => null) : null;
  const cars = parent ? await api('GET', '/cars').catch(() => null) : null;
  const memberRow = (m) => `<div class="member">${av(m)}
    <div style="flex:1 1 160px"><div style="font-weight:800;font-size:17px">${esc(m.name)}${m.id === S.me.id ? ' (you)' : ''}</div><div class="small muted">${esc(roleLabel[m.role])}</div></div>
    <a class="btn sm soft" href="/players/${m.id}">Stats</a>
    ${parent && m.role === 'kid' && S.casinoTile ? `<button class="btn sm ${m.casinoEnabled ? 'amber' : 'soft'}" data-act="casinoSwitch" data-id="${m.id}" data-on="${m.casinoEnabled ? 1 : 0}" aria-pressed="${m.casinoEnabled}" title="Paper Moon Casino uses play chips only. Off: ${esc(m.name)} doesn't see the casino at all.">Casino: ${m.casinoEnabled ? 'On' : 'Off'}</button>` : ''}
    ${parent && m.role === 'kid' ? `<button class="btn sm ${prizeOff[m.id] ? 'soft' : 'amber'}" data-act="prizeSwitch" data-id="${m.id}" data-on="${prizeOff[m.id] ? 0 : 1}" aria-pressed="${!prizeOff[m.id]}" title="Where Moon Points from leveling up are spent. Off: ${esc(m.name)} still earns points but can't spend them.">Prize Counter: ${prizeOff[m.id] ? 'Off' : 'On'}</button>` : ''}
    ${parent && m.hasPin ? `<details><summary class="btn sm soft" style="list-style:none">Change PIN</summary>
      <form class="row" data-submit="setPin" style="margin-top:8px"><input type="hidden" name="id" value="${m.id}">
      <label class="sr-only" for="pin-${m.id}">New PIN for ${esc(m.name)}</label>
      <input id="pin-${m.id}" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="4 digits" required style="width:110px">
      <button class="btn sm primary" type="submit">Save</button></form></details>` : ''}
  </div>`;
  show(`<div class="section-head"><h1 style="font-size:36px">${esc(fam.family.name)}</h1><a class="btn outline" href="/in-person">In-person games</a></div>
    <p class="muted" style="margin:6px 0 24px;font-size:17px">One family account, one profile per person. Everyone here can play every game in the library.</p>
    <div class="split">
      <div class="main stack">
        ${fam.members.map(memberRow).join('')}
        ${fam.pending.length ? `<h2 style="font-size:22px;margin-top:12px">Waiting for approval</h2>${fam.pending.map((m) => `<div class="member pending">${av(m)}
          <div style="flex:1 1 160px"><div style="font-weight:800">${esc(m.name)}</div><div class="small muted">${esc(roleLabel[m.role])} · signed up ${relDate(m.createdAt)}</div></div>
          <button class="btn sm primary" data-act="approve" data-id="${m.id}">Approve</button><button class="btn sm soft" data-act="deny" data-id="${m.id}">Decline</button></div>`).join('')}` : ''}
        ${parent ? `<h2 style="font-size:22px;margin-top:12px">Pending invites</h2>
          ${fam.invites.length ? fam.invites.map((i) => `<div class="member pending">
            <div style="flex:1 1 200px"><div style="font-weight:800">${esc(i.name)}</div><div class="small muted">${esc(roleLabel[i.role])}${i.contact ? ' · ' + esc(i.contact) : ''} · invited ${relDate(i.createdAt)}${i.inviter ? ' by ' + esc(i.inviter) : ''}</div></div>
            <button class="btn sm soft" data-act="copyInvite" data-token="${esc(i.token)}">Copy link</button>
            <button class="btn link" data-act="cancelInvite" data-token="${esc(i.token)}">Cancel</button></div>`).join('') : '<p class="muted" style="margin:0">No invites waiting.</p>'}` : ''}
        ${relativesMain(rel, parent)}
      </div>
      <aside class="side stack">
        ${parent ? relativesForm(rel) : ''}
        ${parent ? `<form class="card stack" data-submit="invite">
          <h2>Invite a family member</h2>
          <label class="field">Name<input name="name" placeholder="e.g. Aunt Jo" required maxlength="30"></label>
          <label class="field">Email or phone (for your notes)<input name="contact" placeholder="Where you'll send the link"></label>
          <label class="field">Account type<select name="role"><option value="player">Player (adult)</option><option value="kid">Kid (PIN sign-in, parent approves)</option><option value="parent">Parent (can manage the family)</option><option value="guest">Guest</option></select></label>
          <p class="form-error" role="alert"></p>
          <button class="btn primary" type="submit">Make invite link</button>
          ${lastInvite ? `<div class="link-out" id="inviteLink">${esc(lastInvite)}</div><button type="button" class="btn sm soft" data-act="copyText" data-text="${esc(lastInvite)}">Copy link</button>
            <p class="tiny muted" style="margin:0">Send this link by text or email. It works once and expires in 7 days.</p>` : ''}
        </form>
        <form class="card stack" data-submit="addKid">
          <h2>Add a kid profile</h2>
          <p class="small muted" style="margin:0">For kids without email. They sign in with the family code, their picture and a PIN.</p>
          <label class="field">Name<input name="name" required maxlength="30"></label>
          <span style="font-weight:800">Colour</span>${swatches(S.colors[2] || S.colors[0])}
          <label class="field">4-digit PIN<input name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required style="width:130px"></label>
          <p class="form-error" role="alert"></p>
          <button class="btn primary" type="submit">Add kid</button>
        </form>` : ''}
        <div id="familyTvs"></div>
        ${parent ? hubCard(hub) : ''}
        ${parent ? carsCard(cars) : ''}
        ${fam.family.code ? `<div class="code-box">Family code <span class="code">${esc(fam.family.code)}</span><br>Kids use it to sign in. New people can use it at <a href="/join">/join</a> to sign up, then a parent approves them.</div>` : ''}
      </aside>
    </div>`, {
    pickColor,
    ...relativesHandlers(() => pageFamily(lastInvite)),
    invite: async (f) => { const r = await api('POST', '/invites', f); await pageFamily(location.origin + r.path); },
    addKid: async (f) => { await api('POST', '/members', f); toast(`${esc(f.name)} was added.`); await pageFamily(); },
    setPin: async (f) => { await api('PATCH', `/members/${f.id}`, { pin: f.pin }); toast('PIN updated.'); await pageFamily(); },
    approve: async (el) => { await api('POST', `/members/${el.dataset.id}/approve`); await pageFamily(); },
    casinoSwitch: async (el) => {
      const on = el.dataset.on !== '1';
      await api('PATCH', `/members/${el.dataset.id}`, { casinoEnabled: on });
      toast(on ? 'Casino switched on. Play chips only, never real money.' : 'Casino switched off. It is hidden for them now.', { ms: 3500 });
      await pageFamily();
    },
    prizeSwitch: async (el) => {
      const on = el.dataset.on !== '1';
      await api('PATCH', `/progress/kids/${el.dataset.id}`, { prizeCounter: on });
      toast(on ? 'Prize Counter switched on.' : 'Prize Counter switched off. They still earn Moon Points.', { ms: 3500 });
      await pageFamily();
    },
    deny: async (el) => { await api('DELETE', `/members/${el.dataset.id}`); await pageFamily(); },
    cancelInvite: async (el) => { await api('DELETE', `/invites/${el.dataset.token}`); await pageFamily(); },
    copyInvite: (el) => copy(`${location.origin}/join/${el.dataset.token}`),
    copyText: (el) => copy(el.dataset.text),
    hubConnect: async (f) => { const r = await api('POST', '/hub/link', f); toast(`Connected to Family Hub. Key ${esc(r.fingerprint)}`); await pageFamily(); },
    hubDisconnect: async () => { await api('DELETE', '/hub/link'); toast('Family Hub disconnected.'); await pageFamily(); },
    carCode: async () => { S.carCode = await api('POST', '/cars/code'); await pageFamily(); },
    carRemove: async (el) => {
      if (!confirm(`Disconnect ${el.dataset.name}? Games finished in it after now won’t count until it’s paired again.`)) return;
      await api('DELETE', `/cars/${el.dataset.id}`); toast('Car disconnected.'); await pageFamily();
    },
  });
  mountFamilyTvs();
}

// Car screens: offline games on the family's car player (docs/CAR_GAMES.md).
function carsCard(c) {
  if (!c) return '';
  const code = S.carCode && S.carCode.expiresAt > Date.now() ? S.carCode : null;
  const ago = (t) => (t ? relDate(t) : 'never');
  return `<div class="card stack">
    <h2>🚗 Car screens</h2>
    <p class="small muted" style="margin:0">Kids play ${c.games.length ? esc(c.games.map((g) => g.name).join(', ')) : 'games'} on the car’s touch screen with no internet, passing it around. Finished games come here the next time the car is online: they count for XP, badges and history, never ranks.</p>
    ${c.cars.map((x) => `<div class="row" style="align-items:center;gap:10px"><div style="flex:1"><b>${esc(x.name)}</b><div class="tiny muted">Last online ${ago(x.lastSeen)} · ${x.games} game${x.games === 1 ? '' : 's'} sent</div></div>
      <button class="btn sm soft" type="button" data-act="carRemove" data-id="${x.id}" data-name="${esc(x.name)}">Disconnect</button></div>`).join('')}
    ${code ? `<div class="code-box" style="margin:0">On the car: Grown-ups → Car games → Connect. Game site <b>${esc(code.address)}</b>, code<br><span class="code">${esc(code.code)}</span><br><span class="tiny">Works once, for 10 minutes.</span></div>`
      : `<button class="btn sm primary" type="button" data-act="carCode">${c.cars.length ? 'Add another car' : 'Add a car'}</button>`}
  </div>`;
}

// Family Hub (the family's organizer) signs kids in on their computers: docs/FAMILY_HUB.md.
function hubCard(hub) {
  if (!hub) return '';
  if (hub.connected) return `<div class="card stack">
    <h2>🔗 Family Hub</h2>
    <p class="small muted" style="margin:0">Connected to <b>${esc(hub.hubUrl)}</b>. Kids who open 🎲 Family Games on their computer are signed in automatically. Who plays as who is set in Family Hub → Settings → Kids computers.</p>
    <div class="code-box" style="margin:0">Hub key <span class="code" style="font-size:14px">${esc(hub.fingerprint)}</span><br><span class="tiny">It should match the key shown in Family Hub.</span></div>
    <p class="small muted" style="margin:0">${hub.linkedPlayers} player${hub.linkedPlayers === 1 ? '' : 's'} linked.</p>
    <button class="btn sm soft" type="button" data-act="hubDisconnect">Disconnect</button>
  </div>`;
  return `<form class="card stack" data-submit="hubConnect">
    <h2>🔗 Sign in with Family Hub</h2>
    <p class="small muted" style="margin:0">Let your Family Hub sign your kids in on their computers (the 🎲 Family Games tile). It can sign in kids and players, never parents. Family codes and PINs keep working.</p>
    <label class="field">Family Hub address<input name="hubUrl" type="url" required placeholder="https://yourfamily.thefamilyhub.online"></label>
    <p class="form-error" role="alert"></p>
    <button class="btn primary" type="submit">Connect</button>
  </form>`;
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast(`Copy this: ${esc(text)}`, { ms: 12000 }); }
}

// ---------- my profile ----------
async function pageMe() {
  show(`<div class="auth" style="margin-top:0">
    <form class="card" data-submit="save">
      <h1 style="font-size:30px">Your profile</h1>
      <label class="field">Display name<input name="name" value="${esc(S.me.name)}" maxlength="30" required></label>
      <span style="font-weight:800">Colour</span>${swatches(S.me.color)}
      ${S.me.role !== 'kid' ? '<label class="field">New password (leave blank to keep)<input type="password" name="password" autocomplete="new-password" minlength="8"></label>' : '<p class="small muted" style="margin:0">Ask a parent if you want a new PIN.</p>'}
      <p class="form-error" role="alert"></p>
      <button class="btn primary" type="submit">Save</button>
    </form>
    <div class="card stack" style="margin-top:16px">
      <h2>Audio and video</h2>
      <p class="small muted" style="margin:0">Your microphone, speakers, camera, volumes and push-to-talk, set once for every game.</p>
      <a class="btn outline" href="/settings/audio-video" style="align-self:flex-start">${gearSvg(18)} Audio &amp; video settings</a>
    </div>
    <div class="card stack" style="margin-top:16px">
      <h2>Level and rewards</h2>
      <p class="small muted" style="margin:0">Your level, quests, badges, animated avatars and the Prize Counter.</p>
      <div class="row" style="gap:8px"><a class="btn outline" href="/rewards">Rewards</a><a class="btn outline" href="/locker">Locker</a><a class="btn outline" href="/prizes">Prize Counter</a></div>
    </div>
    <div class="row" style="margin-top:16px;justify-content:space-between">
      <a class="btn outline" href="/players/${S.me.id}">See my stats</a>
      <button class="btn soft" data-act="logout">Sign out</button>
    </div></div>`, {
    pickColor,
    save: async (f) => {
      const body = { name: f.name, color: f.color };
      if (f.password) body.password = f.password;
      const r = await api('PATCH', `/members/${S.me.id}`, body);
      S.me = { ...S.me, ...r.member }; renderTop(); toast('Saved.');
    },
    logout: async () => {
      await api('POST', '/logout');
      S.socket?.disconnect(); S.socket = null; S.me = null; S.family = null;
      clearFriends();
      clearAv();
      clearParty();
      clearProgress();
      go('/', { replace: true });
    },
  });
}

// ---------- realtime: rooms and play ----------
function socket() {
  if (S.socket) return S.socket;
  const s = io({ transports: ['websocket', 'polling'] });
  S.socket = s;
  s.on('connect', () => { if (S.roomCode) s.emit('room:join', { code: S.roomCode }, () => {}); });
  s.on('connect_error', (e) => { if (/sign in/i.test(e.message)) { S.me = null; route(); } });
  s.on('room:update', (room) => {
    if (room.code !== S.roomCode) return;
    S.room = room;
    if (location.pathname === `/room/${room.code}`) renderLobby();
    if (S.playOpen) { renderPlayBar(); renderResultsLayer(); }
  });
  s.on('game:started', ({ code }) => { if (code === S.roomCode) openPlay(); });
  // The auto-updater has a new version of the game this player is in: it goes live
  // once their table finishes, never mid-game. Shown once per game per half hour.
  s.on('launcher:update-waiting', ({ gameId, name }) => {
    S.updateNoticeAt = S.updateNoticeAt || {};
    if (Date.now() - (S.updateNoticeAt[gameId] || 0) < 30 * 60e3) return;
    S.updateNoticeAt[gameId] = Date.now();
    toast(`<b>A new version of ${esc(name)} is ready.</b><br>It installs after this game ends. Keep playing, nothing changes mid-game.`, { ms: 9000 });
  });
  s.on('game:ended', ({ code }) => {
    if (code !== S.roomCode) return;
    closePlay();
    toast('The host ended the game.');
    go(`/room/${code}`);
  });
  s.on('game:state', (payload) => {
    S.game = payload;
    postToFrame({ type: 'state', view: payload.view, ctx: payload.ctx });
    if (S.playOpen) { renderPlayBar(); renderResultsLayer(); }
  });
  attachSocket(s);
  attachPartySocket(s);
  attachCouchSocket(s);
  attachRewardsSocket(s);
  attachRanksSocket(s);
  attachCupsSocket(s);
  attachInPersonSocket(s);
  return s;
}

const emit = (event, data = {}) => new Promise((resolve, reject) => {
  socket().emit(event, data, (res) => (res?.ok ? resolve(res) : reject(new Error(res?.error || 'Something went wrong.'))));
});

async function hostRoom(gameId) {
  const g = gameById(gameId);
  if (g?.kind === 'external') return launchExternal(g);
  try {
    const { room } = await emit('room:create', { gameId });
    S.roomCode = room.code; S.room = room; S.game = null;
    go(`/room/${room.code}`);
  } catch (e) { toast(esc(e.message), { error: true }); }
}

// Games with their own server and lobby open inside the launcher, below its header,
// so the menu stays on screen. The game gets a signed player token in its URL.
function launchExternal(g) {
  go(`/game/${g.id}/play`);
}

async function pagePlayExternal(id) {
  if (!S.games.length) S.games = (await api('GET', '/games')).games;
  const g = gameById(id);
  if (!g || g.kind !== 'external') { go(`/game/${id}`, { replace: true }); return; }
  show('<p class="muted">Opening the game…</p>');
  // ?join=<table> (from a friend's invite or the Join button): the game opens straight at that table.
  const join = new URLSearchParams(location.search).get('join');
  // &scan=1: they scanned the TV's code, so they're in the same room. The game starts with mic and camera off.
  const scanned = new URLSearchParams(location.search).get('scan') === '1';
  // ?watch=<table> (Watch button): open a friend's table from a spectator seat, if they allow it.
  const watch = join ? null : new URLSearchParams(location.search).get('watch');
  // ?cup=<match> (Play now in a team cup): the game opens the table for that cup match.
  const cup = new URLSearchParams(location.search).get('cup');
  if (join || watch || cup) history.replaceState(history.state, '', location.pathname);
  let url;
  try {
    ({ url } = await api('POST', `/games/${g.id}/launch`, watch ? { watch } : undefined));
    if (join) url += `&join=${encodeURIComponent(join)}${scanned ? '&quiet=1' : ''}`;
    else if (cup && !watch) url += `&cup=${encodeURIComponent(cup)}`;
  } catch (e) {
    show(`<div class="card stack" style="max-width:520px"><h2>Can't open ${esc(g.name)}</h2><p class="muted" style="margin:0">${esc(e.message)}</p><a class="btn primary" href="/game/${esc(g.id)}" style="align-self:flex-start">Back</a></div>`);
    return;
  }
  if (location.pathname !== `/game/${g.id}/play`) return; // navigated away while loading
  S.playingGame = g;
  document.body.classList.add('playing');
  renderTop();
  const phone = isPhone();
  document.body.classList.toggle('phone-play', phone);
  show(`<div class="game-stage" id="gameStage">
    <iframe class="game-frame" id="gameFrame" title="${esc(g.name)}" src="${esc(url)}"
      allow="fullscreen; microphone; camera; autoplay; clipboard-write; display-capture; screen-wake-lock" allowfullscreen></iframe>
    ${phone ? `<button type="button" class="tap-to-play" id="tapToPlay">Tap to play full screen</button>
      <button type="button" class="corner-menu" id="cornerMenu" aria-label="Show the launcher menu" aria-pressed="false">☰</button>` : ''}
  </div>`);
  document.getElementById('gameFrame').focus();
  setWatching(watch ? { gameId: g.id, tableId: watch } : null);
  renderTop();
  if (phone) setupPhonePlay();
}

// Phones: the launcher header hides during play so the board gets the whole screen.
// The first tap goes full screen (taps inside the game frame never reach this page,
// so a one-time cover catches it). A corner button brings the header back.
function isPhone() {
  return matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
}

async function enterPhoneFullscreen() {
  const stage = document.getElementById('gameStage');
  try { if (!document.fullscreenElement && stage?.requestFullscreen) await stage.requestFullscreen({ navigationUI: 'hide' }); } catch { /* not allowed (iPhone Safari) */ }
  const hold = S.playingGame?.phone;
  if (hold === 'any') return; // plays upright and sideways: turning the phone turns the game
  try { await screen.orientation?.lock?.(hold === 'portrait' ? 'portrait' : 'landscape'); } catch { /* only works in full screen, on some phones */ }
}

function setupPhonePlay() {
  const cover = document.getElementById('tapToPlay');
  const corner = document.getElementById('cornerMenu');
  cover.onclick = async () => { cover.remove(); await enterPhoneFullscreen(); document.getElementById('gameFrame')?.focus(); };
  corner.onclick = async () => {
    const showing = document.body.classList.toggle('phone-top');
    corner.setAttribute('aria-pressed', String(showing));
    corner.setAttribute('aria-label', showing ? 'Hide the launcher menu' : 'Show the launcher menu');
    if (showing) { if (document.fullscreenElement) await document.exitFullscreen().catch(() => {}); }
    else await enterPhoneFullscreen();
  };
}

async function pageRoom(code) {
  if (!S.games.length) S.games = (await api('GET', '/games')).games;
  await refreshFamilyCache();
  if (S.roomCode !== code || !S.room) {
    show('<p class="muted">Joining room…</p>');
    try {
      const { room } = await emit('room:join', { code });
      S.roomCode = code; S.room = room;
    } catch (e) {
      show(`<div class="card stack" style="max-width:520px"><h2>Can't join that room</h2><p class="muted" style="margin:0">${esc(e.message)}</p><a class="btn primary" href="/" style="align-self:flex-start">Back to the library</a></div>`);
      return;
    }
  }
  renderLobby();
  if (S.room.status === 'playing' && !S.playOpen && S.autoOpen !== false) openPlay();
}

function renderLobby() {
  const r = S.room;
  if (!r) return;
  const g = gameById(r.gameId) || { name: r.gameName, options: [], stats: [], ranking: {} };
  const host = r.hostId === S.me.id;
  const seatedIds = new Set(r.seats.map((s) => s.userId));
  const empty = Math.max(0, (r.maxPlayers || r.seats.length) - r.seats.length);
  const canStart = host && r.status === 'lobby' && r.seats.length >= r.minPlayers;
  const optionField = (o) => {
    const val = r.options[o.key];
    if (o.type === 'boolean') return `<label class="check"><input type="checkbox" data-change="opt" data-key="${esc(o.key)}" ${val ? 'checked' : ''} ${host && r.status === 'lobby' ? '' : 'disabled'}> ${esc(o.label)}</label>`;
    return `<label class="field">${esc(o.label)}<select data-change="opt" data-key="${esc(o.key)}" ${host && r.status === 'lobby' ? '' : 'disabled'}>${o.choices.map((c, i) =>
      `<option value="${i}" ${c.value === val ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label>`;
  };
  handlers = {
    copyLink: () => copy(`${location.origin}/room/${r.code}`),
    invite: async (el) => { try { await emit('friends:invite', { userId: Number(el.dataset.id), roomCode: r.code }); toast(`Invite sent to ${esc(el.dataset.name)}.`); } catch (e) { toast(esc(e.message), { error: true }); } },
    kick: (el) => emit('room:kick', { userId: Number(el.dataset.id) }).catch((e) => toast(esc(e.message), { error: true })),
    opt: (el) => {
      const o = g.options.find((x) => x.key === el.dataset.key);
      const value = o.type === 'boolean' ? el.checked : o.choices[Number(el.value)].value;
      emit('room:settings', { options: { [o.key]: value } }).catch((e) => toast(esc(e.message), { error: true }));
    },
    ranked: (el) => emit('room:settings', { ranked: el.checked }).catch((e) => toast(esc(e.message), { error: true })),
    access: (el) => emit('room:settings', { access: el.value }).catch((e) => toast(esc(e.message), { error: true })),
    start: async (el) => {
      el.disabled = true;
      try { await emit('room:start'); } catch (e) { toast(esc(e.message), { error: true }); el.disabled = false; }
    },
    resume: () => openPlay(),
    rematch: () => emit('room:reset').catch((e) => toast(esc(e.message), { error: true })),
    leave: async () => {
      await emit('room:leave').catch(() => {});
      S.roomCode = null; S.room = null; S.game = null;
      go(r.gameId ? `/game/${r.gameId}` : '/');
    },
  };
  const others = fam_cache.filter((m) => !seatedIds.has(m.id));
  $view.innerHTML = `<a class="back" href="/game/${esc(r.gameId)}">&larr; ${esc(g.name)}</a>
    <div class="split">
      <div class="main stack" style="gap:20px">
        <div class="room-banner">
          <div><div style="font-size:14px;font-weight:700;color:#C3C6DD">${esc(g.name)} · Room code</div>
            <div class="room-code">${esc(r.code)}</div>
            <div style="font-size:15px;color:#D9DBEA">${r.access === 'friends' ? 'Friends only: your family, relatives and friends see this table in the library.' : 'Open table: everyone sees it in the library and can sit down. Or share the code or invite link.'}</div></div>
          <button class="btn sm amber" data-act="copyLink">Copy invite link</button>
        </div>
        ${r.status === 'playing' ? `<div class="card row" style="justify-content:space-between"><strong>The game is running.</strong><button class="btn primary" data-act="resume">Back to the game</button></div>` : ''}
        ${r.status === 'finished' && r.result ? resultsTable(r.result, g, true) : ''}
        <div>
          <h2 style="font-size:24px;margin-bottom:12px">At the table (${r.seats.length} of ${r.maxPlayers})</h2>
          <div class="seats">${r.seats.map((s) => `<div class="seat">${av({ name: s.name, color: s.color })}
            <div style="display:flex;flex-direction:column;flex:1"><span style="font-weight:800">${esc(s.name)}</span>
              <span class="tiny muted"><span class="${s.online ? 'dot-online' : 'dot-offline'}"></span> ${s.userId === r.hostId ? 'Host' : s.online ? 'Ready' : 'Away'}</span>
              <span class="seat-af">${addFriendSlot({ id: s.userId, name: s.name })}</span></div>
            ${host && s.userId !== r.hostId && r.status === 'lobby' ? `<button class="btn link small" data-act="kick" data-id="${s.userId}" aria-label="Remove ${esc(s.name)} from the table">Remove</button>` : ''}
          </div>`).join('')}${r.status === 'lobby' ? Array.from({ length: Math.min(empty, 6) }, () => '<div class="seat empty">Open seat</div>').join('') : ''}</div>
        </div>
        ${r.status === 'lobby' && others.length ? `<div><h2 style="font-size:20px;margin-bottom:10px">Invite from your family</h2>
          <div class="row" style="gap:10px">${others.map((m) => `<button class="invite-btn" data-act="invite" data-id="${m.id}" data-name="${esc(m.name)}">${av(m, 32)}Invite ${esc(m.name)}</button>`).join('')}
          <a class="btn sm soft" href="/family">+ Someone new</a></div>
          <p class="tiny muted">They get a pop-up with a Join button if they have the site open.</p></div>` : ''}
      </div>
      <aside class="side card stack">
        <h2>Room settings</h2>
        ${g.options.map(optionField).join('')}
        <label class="check"><input type="checkbox" data-change="ranked" ${r.ranked ? 'checked' : ''} ${host && r.status === 'lobby' ? '' : 'disabled'}> Ranked (counts toward ${esc(g.ranking.label || 'ranks')})</label>
        <label class="field">Who can join<select data-change="access" ${host && r.status !== 'playing' ? '' : 'disabled'}>
          <option value="open" ${r.access !== 'friends' ? 'selected' : ''}>Open to everyone</option>
          <option value="friends" ${r.access === 'friends' ? 'selected' : ''}>Friends only (family, relatives, friends and anyone you invite)</option></select></label>
        ${host ? '' : '<p class="small muted" style="margin:0">Only the host can change settings.</p>'}
        <div class="stack" style="margin-top:auto">
          ${r.status === 'lobby' ? (host
            ? `<button class="btn primary" data-act="start" ${canStart ? '' : 'disabled'}>Start game</button>${canStart ? '' : `<p class="tiny muted" style="margin:0">Needs at least ${r.minPlayers} player${r.minPlayers === 1 ? '' : 's'}.</p>`}`
            : '<p class="muted" style="margin:0">Waiting for the host to start…</p>') : ''}
          ${r.status === 'finished' && host ? '<button class="btn primary" data-act="rematch">Rematch</button>' : ''}
          <button class="btn soft" data-act="leave">Leave room</button>
        </div>
      </aside>
    </div>`;
}

let fam_cache = [];
async function refreshFamilyCache() {
  try { fam_cache = (await api('GET', '/family')).members; } catch { fam_cache = []; }
}

function resultsTable(result, g, withTitle) {
  if (result.error) return `<div class="card"><p class="form-error">${esc(result.error)}</p></div>`;
  const statCols = (g.stats || []).filter((s) => result.players.some((p) => p.stats && p.stats[s.key] !== undefined)).slice(0, 3);
  const winners = result.players.filter((p) => p.winner).map((p) => p.name);
  return `<div class="card tight">
    ${withTitle ? `<h2 style="padding:12px 14px 0">${esc(winners.join(' and '))} ${winners.length > 1 ? 'win' : 'wins'}!</h2>` : ''}
    ${result.summary?.text ? `<p class="small muted" style="margin:2px 14px 4px">${esc(result.summary.text)}</p>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Place</th><th>Player</th>${statCols.map((s) => `<th>${esc(s.label)}</th>`).join('')}<th>${esc(g.ranking?.label || 'Score')}</th><th>Rank</th></tr></thead>
    <tbody>${result.players.map((p) => `<tr><td style="font-weight:800">${p.place}</td><td><span class="player-btn">${av({ name: p.name, color: p.color }, 30)}${esc(p.name)}</span>${addFriendSlot({ id: p.userId, name: p.name })}</td>
      ${statCols.map((s) => `<td>${fmt(s.format, p.stats[s.key])}</td>`).join('')}
      <td><strong>${fmt('number', p.rank?.score)}</strong> ${p.delta ? `<span class="${p.delta > 0 ? 'delta-up' : 'delta-down'}">${p.delta > 0 ? '+' : ''}${p.delta}</span>` : ''}</td>
      <td>${rankBadge(p.rank)}</td></tr>`).join('')}</tbody></table></div></div>`;
}

// Plug-in play: the game's own page runs in a frame; the launcher keeps a thin bar with Exit and Full screen.
function goFullscreen() {
  try { if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); } catch { /* not allowed */ }
}
function leaveFullscreen() {
  try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch { /* ignore */ }
}

// Opens in the window below the launcher's header, like the games with their own server.
// Full screen only when the player presses Full screen in the play bar.
function openPlay() {
  const r = S.room;
  const g = gameById(r?.gameId);
  if (!r || !g?.clientUrl) return;
  if (!S.playOpen) {
    S.playOpen = true; S.endArmed = false;
    $play.hidden = false;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('in-game');
    $play.innerHTML = `<div class="play-bar" id="playBar"></div>
      <div class="play-stage"><iframe class="play-frame" id="playFrame" title="${esc(g.name)}" src="${esc(g.clientUrl)}" allow="fullscreen"></iframe>
      <div id="resultsLayer"></div></div>`;
  }
  sizePlayOverlay();
  renderPlayBar();
  renderResultsLayer();
}

function closePlay() {
  S.playOpen = false;
  $play.hidden = true;
  $play.innerHTML = '';
  document.body.style.overflow = '';
  document.body.classList.remove('in-game');
  leaveFullscreen();
}

function renderPlayBar() {
  const bar = document.getElementById('playBar');
  if (!bar || !S.room) return;
  const r = S.room; const g = gameById(r.gameId);
  const ctx = S.game?.ctx;
  const host = r.hostId === S.me.id;
  let turn = '';
  if (r.status === 'finished') turn = 'Game over';
  else if (ctx?.turn != null) turn = ctx.turn === S.me.id ? 'Your turn' : `${ctx.players.find((p) => p.id === ctx.turn)?.name || 'Someone'}'s turn`;
  bar.innerHTML = `<span class="title">${esc(g.name)}</span>
    <span class="tag">Room ${esc(r.code)}${r.ranked ? ' · Ranked' : ''}</span>
    ${turn ? `<span class="turn">${esc(turn)}</span>` : ''}
    ${ctx?.spectator ? '<span class="tag">Watching</span>' : ''}
    <span class="spacer"></span>
    ${host && r.status === 'playing' ? `<button class="quiet" id="endBtn">${S.endArmed ? 'Tap again to stop (no result saved)' : 'End game'}</button>` : ''}
    <button class="quiet" id="fsBtn">${document.fullscreenElement ? 'Window' : 'Full screen'}</button>
    <button class="exit" id="exitBtn"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>Back to launcher</button>`;
  bar.querySelector('#exitBtn').onclick = () => { closePlay(); S.autoOpen = false; go(`/room/${r.code}`); };
  bar.querySelector('#fsBtn').onclick = () => { if (document.fullscreenElement) leaveFullscreen(); else goFullscreen(); };
  const end = bar.querySelector('#endBtn');
  if (end) end.onclick = () => {
    if (!S.endArmed) { S.endArmed = true; renderPlayBar(); setTimeout(() => { S.endArmed = false; if (S.playOpen) renderPlayBar(); }, 4000); return; }
    emit('room:end').catch((e) => toast(esc(e.message), { error: true }));
  };
}
document.addEventListener('fullscreenchange', () => { if (S.playOpen) renderPlayBar(); });

function renderResultsLayer() {
  const layer = document.getElementById('resultsLayer');
  if (!layer || !S.room) return;
  const r = S.room; const g = gameById(r.gameId);
  if (r.status !== 'finished' || !r.result || layer.dataset.shownFor === String(r.result.matchId)) {
    if (r.status !== 'finished') { layer.innerHTML = ''; delete layer.dataset.shownFor; }
    return;
  }
  layer.dataset.shownFor = String(r.result.matchId);
  layer.innerHTML = `<div class="results-layer"><div class="results-card">
    ${resultsTable(r.result, g, true)}
    <p class="small muted" style="margin:0;text-align:center">${esc(g.name)} reported these results. They're saved to everyone's profile${r.ranked ? ' and ranks' : ' (unranked game)'}.</p>
    <div class="row" style="justify-content:center">
      <button class="btn outline" id="seeBoard">See the final board</button>
      <button class="btn primary" id="toLobby">${r.hostId === S.me.id ? 'Back to the lobby for a rematch' : 'Back to the lobby'}</button>
    </div></div></div>`;
  layer.querySelector('#seeBoard').onclick = () => { layer.innerHTML = ''; };
  layer.querySelector('#toLobby').onclick = () => { closePlay(); S.autoOpen = false; go(`/room/${r.code}`); };
}

function postToFrame(msg) {
  const frame = document.getElementById('playFrame');
  if (frame?.contentWindow) frame.contentWindow.postMessage({ fgl: 1, ...msg }, location.origin);
}

window.addEventListener('message', (e) => {
  const frame = document.getElementById('playFrame');
  if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin) return;
  const msg = e.data;
  if (!msg || msg.fgl !== 1) return;
  if (msg.type === 'ready' && S.game) postToFrame({ type: 'state', view: S.game.view, ctx: S.game.ctx });
  if (msg.type === 'move') {
    socket().emit('game:move', { move: msg.move }, (res) => postToFrame({ type: 'move-result', id: msg.id, ok: !!res?.ok, error: res?.error }));
  }
});

// ---------- boot ----------
async function boot(path) {
  const me = await api('GET', '/me');
  S.me = me.user; S.family = me.family || null; S.colors = me.colors; S.hasFamilies = me.hasFamilies;
  if (S.me) {
    socket();
    await Promise.all([refreshFamilyCache(), loadProgress()]);
    if (!S.games.length) S.games = (await api('GET', '/games').catch(() => ({ games: [] }))).games;
    document.title = brand();
    Promise.all([feedUnread(), loadInPersonNeeds()]).then(() => renderTop());
    if (S.me.role !== 'guest') void seasonNotice(S.me.id);
  }
  // Sign-in links can carry ?next=/somewhere (the tournament check-in page uses it).
  const next = new URLSearchParams(location.search).get('next');
  if (!path && S.me && next && /^\/[A-Za-z0-9/_-]*$/.test(next)) path = next;
  if (path) go(path, { replace: true }); else route();
}

// Keep the room's lobby fresh when people join the family mid-session.
window.addEventListener('focus', () => { if (S.me) { refreshFamilyCache(); reloadFriends(); loadProgress().then(() => renderTop()); } });

// The launcher never runs inside a frame. If it lands in one (a game's address that
// fell back to the launcher, or any page framed by mistake), show a short note
// instead of a second copy of the launcher's menu.
if (window.self !== window.top) {
  document.getElementById('topbar').hidden = true;
  document.getElementById('view').innerHTML = '<div class="card" style="max-width:520px;margin:40px auto"><h2>This game isn\'t available right now</h2><p class="muted" style="margin:0">It may still be starting. Go back to the library and try again in a minute.</p></div>';
} else {
  initFriends({ S, api, emit, esc, av, go, toast, gameById, show, games: () => S.games });
  initAv({ S, api, esc, toast, show });
  initParty({ S, emit, esc, av, go, toast, gameById, games: () => S.games, hostRoom });
  initRanks({ api, esc, go, postToGame });
  initRewards({ S, api, esc, go, toast, show, renderTop: () => renderTop(), games: () => S.games });
  initCouch({ S, api, emit, esc, av, go, toast, gameById, show });
  initCups({ S, api, esc, av, go, toast, show, renderTop: () => renderTop() });
  initFeed({ S, api, esc, av, go, toast, show, renderTop: () => renderTop() });
  initInPerson({ S, api, esc, av, go, toast, show, cover, renderTop: () => renderTop() });
  initLibrary({ S, api, esc, av, show, toast, go, cover, gameIcon, updateBadge, whatsNew, hostRoom, relDate, refreshFriends });
  initPeople({ S, api, emit, esc, av, go, toast, show, copy, swatches, pickColor, relDate, boot, addFriendSlot, refreshFriends });
  boot().catch((e) => show(`<div class="card"><h2>Can't reach the server</h2><p class="muted">${esc(e.message)}</p></div>`));
}

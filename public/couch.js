// Couch play in the launcher (docs/COUCH.md): share a table by QR, put it on a paired TV,
// let guests in, How to play, and reactions for people watching.
// Talks to server/couch.js. The TV itself runs public/tv.html (no sign-in, its own cookie).
import { currentTable, onTableChange } from './friends.js';

let C; // helpers from app.js: S, api, emit, esc, av, go, toast, gameById
const K = { asks: new Map(), sheet: null, watch: null };

export const REACTIONS = [
  { id: 'love', emoji: '❤️', label: 'Love' }, { id: 'cheer', emoji: '🎉', label: 'Cheer' }, { id: 'fire', emoji: '🔥', label: 'Fire' },
  { id: 'ha', emoji: '😂', label: 'Ha' }, { id: 'wow', emoji: '😮', label: 'Wow' }, { id: 'gg', emoji: '🤝', label: 'GG' },
];
const GUEST_COLORS = ['#7C3AED', '#0F766E', '#B91C1C', '#1D4ED8', '#B45309', '#BE185D', '#15803D', '#475569'];

export function initCouch(ctx) {
  C = ctx;
  onTableChange(() => { if (K.sheet === 'share') openShare(); });
}

export function attachCouchSocket(s) {
  s.on('guest:ask', (a) => showAsk(a));
  s.on('guest:gone', ({ id, status, by }) => {
    const el = K.asks.get(id);
    if (el) { el.remove(); K.asks.delete(id); }
    if (status === 'approved' && by && by !== C.S.me?.name) C.toast(`${C.esc(by)} let a guest in.`, { ms: 3000 });
  });
  s.on('watch:reaction', (r) => floatReaction(r));
}

// ---------------------------------------------------------------- play bar buttons
/** Extra header buttons while a TV/couch game is open. */
export function couchTopbar() {
  const g = C.S.playingGame;
  if (!g) return '';
  if (K.watch && K.watch.gameId === g.id) return '<button type="button" class="fs-btn" id="couchHowBtn">How to play</button>';
  return `${g.casino ? '' : '<button type="button" class="fs-btn" id="couchShareBtn" title="Let people at home join with their phone">Share table</button>'}
    ${g.tv ? '<button type="button" class="fs-btn" id="couchTvBtn" title="Show this table on a TV">TV</button>' : ''}
    ${g.howToPlay?.steps?.length ? '<button type="button" class="fs-btn" id="couchHowBtn">How to play</button>' : ''}`;
}
export function bindCouchTop() {
  const b = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  b('couchShareBtn', () => openShare());
  b('couchTvBtn', () => openTvPicker());
  b('couchHowBtn', () => openHowTo(C.S.playingGame));
}

function sheet(html, kind) {
  closeSheet();
  K.sheet = kind;
  const el = document.createElement('div');
  el.className = 'couch-sheet-bg';
  el.id = 'couchSheet';
  el.innerHTML = `<div class="couch-sheet card stack" role="dialog" aria-modal="true">${html}</div>`;
  el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-couch="close"]')) closeSheet(); });
  (document.fullscreenElement || document.body).appendChild(el);
  return el;
}
function closeSheet() { document.getElementById('couchSheet')?.remove(); K.sheet = null; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
const closeBtn = '<button type="button" class="couch-x" data-couch="close" aria-label="Close">×</button>';

async function openShare() {
  const g = C.S.playingGame;
  const t = currentTable();
  if (!g) return;
  if (!t) {
    sheet(`${closeBtn}<h2>Share your table</h2><p class="muted" style="margin:0">Sit down at a table in ${C.esc(g.name)} first. Then this shows a code and a QR for people at home to scan.</p>`, 'share');
    return;
  }
  let r;
  try { r = await C.api('POST', '/tables/code', { gameId: g.id, tableId: t.id }); } catch (e) { C.toast(C.esc(e.message), { error: true }); return; }
  const url = `${location.origin}${r.url}`;
  const el = sheet(`${closeBtn}<h2>Join ${C.esc(g.name)}</h2>
    <div class="couch-share"><img class="couch-qr" src="/api/qr.svg?d=${encodeURIComponent(r.url)}" alt="QR code for ${C.esc(url)}" width="220" height="220">
    <div class="stack" style="gap:8px"><div class="tiny muted" style="font-weight:800">Or type the code</div><div class="couch-code">${C.esc(r.code)}</div>
    <div class="small muted">at <b>${C.esc(location.host)}/j</b></div>
    <button type="button" class="btn sm soft" data-couch="copy">Copy link</button></div></div>
    ${r.walkIn ? `<div class="couch-door">
      <div class="couch-seg" role="group" aria-label="How people get in">
        <button type="button" data-entry="open" aria-pressed="${r.entry === 'open'}" ${r.canManage && r.canOpen ? '' : 'disabled'}>Walk right in</button>
        <button type="button" data-entry="ask" aria-pressed="${r.entry === 'ask'}" ${r.canManage ? '' : 'disabled'}>Ask me first</button></div>
      <label class="check"><input type="checkbox" data-couch="lock" ${r.locked ? 'checked' : ''} ${r.canManage ? '' : 'disabled'}> Lock the room: nobody else can scan in</label></div>` : ''}
    <p class="small muted" style="margin:0">${r.walkIn && r.entry === 'open'
      ? 'Anyone who scans types a first name and sits down. New people join before a game starts. During a game, the code only lets people back into their own seat.'
      : `Family members sit right down. Someone without an account types their first name, and you or a parent taps Let in.${r.walkIn ? ' During a game, the code only lets people back into their own seat.' : ''}`}
      ${r.walkIn ? 'To remove someone, tap the ✕ on their seat in the game.' : ''} ${r.walkIn && !r.canOpen && r.entry === 'ask' ? 'A parent can switch this to Walk right in.' : ''} Guest passes end at 3 AM and never count on rankings.</p>`, 'share');
  const change = async (body) => {
    try { await C.api('POST', '/tables/code/settings', { code: r.code, ...body }); } catch (e) { C.toast(C.esc(e.message), { error: true }); }
    openShare();
  };
  el.querySelectorAll('[data-entry]').forEach((b) => { b.onclick = () => change({ entry: b.dataset.entry }); });
  const lock = el.querySelector('[data-couch="lock"]');
  if (lock) lock.onchange = () => change({ locked: lock.checked });
  el.querySelector('[data-couch="copy"]').onclick = () => (navigator.clipboard?.writeText(url) || Promise.reject()).then(() => C.toast('Link copied.', { ms: 2500 }), () => C.toast(C.esc(url), { ms: 10000 }));
}

/** A laptop or desktop, which can be plugged into a TV and be its screen. */
const isComputer = () => matchMedia('(hover: hover) and (pointer: fine)').matches && !!document.documentElement.requestFullscreen;
const hereButton = (cls = 'btn primary') => (isComputer() ? `<button type="button" class="${cls}" data-couch="here">Use this computer as the TV</button>` : '');

/** Make this browser a TV. A parent is signed in right here, so there's no code to scan; anyone else gets the code
 *  screen. The table you're sitting at goes straight onto it. */
async function useThisComputer(btn, newTab) {
  const tab = newTab ? window.open('about:blank', '_blank') : null; // opened inside the click, or the browser blocks it
  const go = () => { if (tab) tab.location.href = '/tv?here=1'; else location.href = '/tv?here=1'; };
  btn.disabled = true;
  try {
    let tv = await C.api('GET', '/tv/state').then((s) => s.tv, () => null);
    if (!tv && C.S.me?.role === 'parent') {
      const [{ tvs }, p] = await Promise.all([C.api('GET', '/tv/devices'), C.api('POST', '/tv/start')]);
      const names = new Set(tvs.map((t) => t.name));
      let name = 'Laptop';
      for (let i = 2; names.has(name); i++) name = `Laptop ${i}`;
      ({ tv } = await C.api('POST', '/tv/pair', { code: p.code, name }));
      await C.api('GET', `/tv/poll?p=${encodeURIComponent(p.poll)}`); // sets this browser's TV cookie
      await C.api('GET', '/tv/state'); // so it shows as on right away
    }
    const g = C.S.playingGame;
    const t = tv && g?.tv ? currentTable() : null;
    if (t) await C.api('POST', `/tv/devices/${tv.id}/show`, { gameId: g.id, tableId: t.id });
    go();
  } catch (e) { tab?.close(); C.toast(C.esc(e.message), { error: true }); }
  btn.disabled = false;
}

async function openTvPicker() {
  const g = C.S.playingGame;
  const t = currentTable();
  let tvs = [];
  try { ({ tvs } = await C.api('GET', '/tv/devices')); } catch (e) { C.toast(C.esc(e.message), { error: true }); return; }
  const parent = C.S.me.role === 'parent';
  const el = sheet(`${closeBtn}<h2>Where does the board go?</h2>
    ${!t ? `<p class="muted" style="margin:0">Sit down at a table first. The TV shows the board and everyone's turn; your hand stays on your phone.</p>` : ''}
    ${tvs.length ? `<div class="stack" style="gap:8px">${tvs.map((tv) => `<div class="couch-tv-row">
      <span class="couch-tv-dot${tv.online ? ' on' : ''}" aria-hidden="true"></span>
      <div style="flex:1"><div style="font-weight:800">${C.esc(tv.name)}</div><div class="tiny muted">${tv.online ? (tv.showing ? `Showing ${C.esc(tv.showing.gameName)}` : 'On and ready') : 'Off, or the TV page is closed'}</div></div>
      ${tv.showing ? `<button class="btn sm soft" data-tv-clear="${tv.id}">Stop</button>` : ''}
      <button class="btn sm primary" data-tv-show="${tv.id}" ${t ? '' : 'disabled'}>Show here</button></div>`).join('')}</div>`
    : '<p class="muted" style="margin:0">No TV paired yet.</p>'}
    <p class="small muted" style="margin:0">To add a TV: open <b>${C.esc(location.host)}/tv</b> in the TV's browser. It shows a code${parent ? ' to scan with this phone' : ' for a parent to scan'}. No browser on the TV? Plug in a laptop and use that.</p>
    ${hereButton('btn outline')}
    <button type="button" class="btn soft" data-couch="close">Keep the board on this screen</button>`, 'tv');
  // In a new tab, so you keep your seat in this one.
  const here = el.querySelector('[data-couch="here"]');
  if (here) here.onclick = async () => { await useThisComputer(here, true); openTvPicker(); };
  el.querySelectorAll('[data-tv-show]').forEach((b) => { b.onclick = async () => {
    b.disabled = true;
    try {
      await C.api('POST', `/tv/devices/${b.dataset.tvShow}/show`, { gameId: g.id, tableId: t?.id });
      closeSheet();
      C.toast(`${C.esc(g.name)} is on the TV. Your hand stays here.`, { ms: 3500 });
    } catch (e) { C.toast(C.esc(e.message), { error: true }); b.disabled = false; }
  }; });
  el.querySelectorAll('[data-tv-clear]').forEach((b) => { b.onclick = async () => {
    try { await C.api('POST', `/tv/devices/${b.dataset.tvClear}/clear`); openTvPicker(); } catch (e) { C.toast(C.esc(e.message), { error: true }); }
  }; });
}

/** How to play: steps from the game's manifest (howToPlay.steps), plus a video when the game has one. */
export function howToHtml(g, { compact = false } = {}) {
  const h = g?.howToPlay;
  if (!h?.steps?.length) return '';
  return `${h.video ? `<video class="couch-video" src="${C.esc(h.video)}" controls preload="metadata" playsinline></video>` : ''}
    ${h.goal ? `<p style="margin:0;font-weight:700">${C.esc(h.goal)}</p>` : ''}
    <ol class="couch-steps${compact ? ' compact' : ''}">${h.steps.map((s) => `<li><b>${C.esc(s.title)}</b><span>${C.esc(s.text)}</span></li>`).join('')}</ol>
    ${h.tip ? `<p class="small muted" style="margin:0"><b>Tip:</b> ${C.esc(h.tip)}</p>` : ''}`;
}
function openHowTo(g) {
  if (!g) return;
  sheet(`${closeBtn}<h2>How to play ${C.esc(g.name)}</h2>${howToHtml(g) || '<p class="muted">This game has no rules card yet.</p>'}`, 'how');
}

// ---------------------------------------------------------------- guests asking to sit down
function showAsk(a) {
  if (K.asks.has(a.id)) return;
  const t = document.createElement('div');
  t.className = 'toast couch-ask';
  t.innerHTML = `<span class="av" aria-hidden="true" style="width:34px;height:34px;font-size:15px;background:${C.esc(a.color)}">${C.esc((a.name || '?').charAt(0).toUpperCase())}</span>
    <span style="flex:1"><b>${C.esc(a.name)}</b> ${a.back ? `dropped out and wants their seat back at your ${C.esc(a.gameName)} table.` : `wants to join your ${C.esc(a.gameName)} table as a guest.`}</span>`;
  const btn = (label, cls, answer) => {
    const b = document.createElement('button');
    b.className = `btn sm ${cls}`; b.textContent = label;
    b.onclick = async () => {
      b.disabled = true;
      try { await C.api('POST', '/guest/answer', { id: a.id, answer }); } catch (e) {
        C.toast(C.esc(e.message), { error: true });
        // A game is on: keep the request so they can be let in when it ends.
        if (/A game is on/.test(e.message)) { b.disabled = false; return; }
      }
      t.remove(); K.asks.delete(a.id);
    };
    t.appendChild(b);
  };
  btn('Let in', 'amber', 'in');
  btn('No thanks', 'soft', 'no');
  document.getElementById('toasts').appendChild(t);
  K.asks.set(a.id, t);
  setTimeout(() => { if (t.isConnected) { t.remove(); K.asks.delete(a.id); } }, 10 * 60 * 1000);
}

// ---------------------------------------------------------------- watching
/** pagePlayExternal calls this once the frame is up. watch = { gameId, tableId } or null. */
export function setWatching(watch) {
  K.watch = watch;
  document.getElementById('couchReactBar')?.remove();
  if (!watch) return;
  const stage = document.getElementById('gameStage');
  if (!stage) return;
  const bar = document.createElement('div');
  bar.id = 'couchReactBar';
  bar.className = 'couch-react-bar';
  bar.innerHTML = `<span class="tiny" style="font-weight:800;opacity:.85">Watching</span>${REACTIONS.map((r) => `<button type="button" data-react="${r.id}" aria-label="${r.label}" title="${r.label}">${r.emoji}</button>`).join('')}`;
  bar.onclick = async (e) => {
    const b = e.target.closest('[data-react]');
    if (!b) return;
    try { await C.emit('watch:react', { gameId: watch.gameId, tableId: watch.tableId, r: b.dataset.react }); floatReaction({ r: b.dataset.react, from: C.S.me }); } catch (ex) { C.toast(C.esc(ex.message), { error: true, ms: 2000 }); }
  };
  stage.appendChild(bar);
}
function floatReaction({ r, from }) {
  const re = REACTIONS.find((x) => x.id === r);
  const stage = document.getElementById('gameStage');
  if (!re || !stage) return;
  const el = document.createElement('div');
  el.className = 'couch-float';
  el.style.left = `${10 + Math.random() * 70}%`;
  el.innerHTML = `<span class="e">${re.emoji}</span><span class="n">${C.esc(from?.name || '')}</span>`;
  stage.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

// ---------------------------------------------------------------- pages
/** /j/:code (public): join a table from a QR or a typed code. */
export async function pageJoinTable(codeIn) {
  const code = String(codeIn || '').toUpperCase();
  let j;
  try {
    if (!code) throw new Error('Type the code from the TV or the host\'s screen.');
    j = await C.api('GET', `/j/${encodeURIComponent(code)}`);
  } catch (e) {
    C.show(`<div class="card stack couch-phone"><h2>${code ? 'That code didn\'t work' : 'Join a table'}</h2><p class="muted" style="margin:0">${C.esc(e.message)}</p>
      <form class="stack" data-submit="code"><label class="field">Table code<input name="code" maxlength="5" autocomplete="off" style="text-transform:uppercase;font-size:24px;letter-spacing:.2em" required></label><button class="btn primary" type="submit">Join</button></form></div>`,
    { code: (f) => C.go(`/j/${String(f.code || '').trim().toUpperCase()}`) });
    return;
  }
  const me = C.S.me;
  // Already sat at this table, or just signed in to join it: straight to the seat.
  let sit = false;
  try { sit = !!me && sessionStorage.getItem(SIT_KEY) === code; } catch { /* private window */ }
  if (me && j.door === 'open' && (j.back || sit)) {
    try { sessionStorage.removeItem(SIT_KEY); } catch { /* private window */ }
    location.replace(j.next);
    return;
  }
  // Party games only take new people before a game starts. This page keeps checking and opens up by itself.
  // Someone who was already playing can always get back in from here.
  if (j.door !== 'open') {
    const [title, text] = {
      playing: ['A game is on', `${j.hostName}'s ${j.gameName} game has started. You can join when it ends. Keep this page open: it lets you in as soon as they finish.`],
      locked: ['The room is locked', `${j.hostName} locked the room. Ask them to unlock it, then this page opens up by itself.`],
      empty: ['Nobody is at the table yet', `This page opens up as soon as ${j.hostName} is back at the table.`],
    }[j.door] || ['Not right now', 'Try again in a moment.'];
    C.show(`<div class="card stack couch-phone" style="text-align:center"><div class="couch-spinner" aria-hidden="true"></div><h2>${C.esc(title)}</h2><p class="muted" style="margin:0">${C.esc(text)}</p>
      <div id="couchBack"></div>
      ${me ? '' : `<p class="small" style="margin:0">Were you playing with your account? <a href="${signInHref(code)}" data-act="signin">Sign in</a> to get back to your seat.</p>`}</div>`,
    { back: (el) => takeBack(j, el), signin: () => signIn(code) });
    watchDoor(j, true);
    return;
  }
  if (me) {
    C.show(`<div class="card stack couch-phone"><h2>Join ${C.esc(j.hostName)}'s ${C.esc(j.gameName)} table</h2>
      <p class="muted" style="margin:0">${j.playing} at the table now.</p>
      <a class="btn primary" href="${C.esc(j.next)}">Join as ${C.esc(me.name)}</a>
      <button type="button" class="btn soft" data-act="notme">Not ${C.esc(me.name)}? Switch player</button></div>`,
    { notme: async () => { await C.api('POST', '/logout'); location.reload(); } });
    return;
  }
  chooseHow(j);
}

const SIT_KEY = 'fgl-sit'; // the code to sit down at right after signing in
const signInHref = (code) => `/?next=/j/${encodeURIComponent(code)}`;
function signIn(code) {
  try { sessionStorage.setItem(SIT_KEY, code); } catch { /* private window: they tap Join once more */ }
  location.href = signInHref(code);
}

/** Scanned without being signed in: your account, a guest, or a guest who dropped out and wants their seat back. */
function chooseHow(j) {
  C.show(`<div class="card stack couch-phone">
    <div class="tiny muted" style="font-weight:800">${C.esc(j.familyName)}</div>
    <h2>Join ${C.esc(j.hostName)}'s ${C.esc(j.gameName)} table</h2>
    <div id="couchBack"></div>
    <button type="button" class="btn primary couch-choice" data-act="signin"><b>Sign in to your account</b><span>Your games count for your rank</span></button>
    <button type="button" class="btn outline couch-choice" data-act="guest"><b>Play as a guest</b><span>Just type your first name</span></button></div>`,
  { signin: () => signIn(j.code), guest: () => guestForm(j), back: (el) => takeBack(j, el) });
  watchDoor(j, false);
}

/** "Already playing? Tap your name": the guests who dropped out of this table. */
function drawBack(j) {
  const box = document.getElementById('couchBack');
  if (!box) return;
  const list = j.dropped || [];
  const key = list.map((p) => p.id).join();
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = list.length ? `<div class="couch-back"><b>Were you already playing? Tap your name</b><div class="couch-names">${list.map((p) => `<button type="button" data-act="back" data-id="${p.id}">
    <span class="av" aria-hidden="true" style="width:30px;height:30px;font-size:14px;background:${C.esc(p.color)}">${C.esc((p.name || '?').charAt(0).toUpperCase())}</span>${C.esc(p.name)}</button>`).join('')}</div></div>` : '';
}
async function takeBack(j, el) {
  const name = el.textContent.trim().slice(1).trim();
  el.disabled = true;
  try {
    const r = await C.api('POST', '/guest/back', { code: j.code, userId: Number(el.dataset.id) });
    if (r.status === 'approved') { location.href = r.next; return; }
    waitForAnswer(j, r, name);
  } catch (e) { C.toast(C.esc(e.message), { error: true }); el.disabled = false; }
}

/** While this page is up: keep the dropped-out names fresh, and start over when the door opens or shuts. */
function watchDoor(j, waiting) {
  drawBack(j);
  const box = document.getElementById('couchBack');
  setTimeout(async function check() {
    if (!box.isConnected) return;
    let now;
    try { now = await C.api('GET', `/j/${encodeURIComponent(j.code)}`); } catch (e) { if (e.status === 404 && box.isConnected) pageJoinTable(j.code); else setTimeout(check, 8000); return; }
    if (!box.isConnected) return;
    if (now.door !== j.door) { pageJoinTable(j.code); return; }
    drawBack(now);
    setTimeout(check, waiting ? 3000 : 5000);
  }, waiting ? 3000 : 5000);
}

function guestForm(j) {
  let color = GUEST_COLORS[0];
  C.show(`<div class="card stack couch-phone">
    <div class="tiny muted" style="font-weight:800">${C.esc(j.familyName)}</div>
    <h2>Play as a guest</h2>
    <form class="stack" data-submit="ask">
      <label class="field">Your first name<input name="name" maxlength="12" autocomplete="given-name" required autofocus></label>
      <div class="field">Pick a color<div class="swatches" role="group" aria-label="Color">${GUEST_COLORS.map((c, i) => `<button type="button" class="swatch" data-act="gcolor" data-color="${c}" aria-label="Color ${i + 1}" aria-pressed="${i === 0}" style="background:${c}"></button>`).join('')}</div></div>
      <p class="form-error" role="alert"></p>
      <button class="btn primary" type="submit">${j.entry === 'open' ? 'Join' : 'Ask to join'}</button>
      <p class="tiny muted" style="margin:0">${j.entry === 'open' ? '' : `${C.esc(j.hostName)} or a parent lets you in. `}Your guest pass ends at 3 AM and your games don't count on rankings.</p>
      <button type="button" class="btn soft" data-act="how">Back</button>
    </form></div>`, {
    gcolor: (el) => { color = el.dataset.color; el.parentNode.querySelectorAll('.swatch').forEach((b) => b.setAttribute('aria-pressed', String(b === el))); },
    how: () => pageJoinTable(j.code),
    ask: async (f) => {
      const r = await C.api('POST', '/guest/ask', { code: j.code, name: f.name, color });
      if (r.status === 'approved') { location.href = r.next; return; }
      waitForAnswer(j, r, f.name);
    },
  });
}
function waitForAnswer(j, r, name) {
  C.show(`<div class="card stack couch-phone" style="text-align:center"><div class="couch-spinner" aria-hidden="true"></div>
    <h2>Asking ${C.esc(j.hostName)}…</h2><p class="muted" style="margin:0" id="askState">Hi ${C.esc(name)}! Hang on while someone at the table lets you in.</p></div>`);
  const tick = async () => {
    if (!location.pathname.startsWith('/j/')) return;
    let s;
    try { s = await C.api('GET', `/guest/ask/${encodeURIComponent(r.id)}?s=${encodeURIComponent(r.secret)}`); } catch { setTimeout(tick, 3000); return; }
    if (s.status === 'approved') { location.href = s.next; return; }
    if (s.status === 'declined') { document.getElementById('askState').textContent = 'Not this time. Ask the host if you should try again.'; return; }
    if (s.status === 'expired' || s.status === 'used') { document.getElementById('askState').textContent = 'That request ended. Scan the code again to ask once more.'; return; }
    const st = document.getElementById('askState');
    if (st && s.door === 'playing') st.textContent = 'A game just started. Hang on: they can let you in when it ends.';
    setTimeout(tick, 2000);
  };
  setTimeout(tick, 1500);
}

/** /tv/pair?code=: a parent pairs the TV that shows this code. */
export async function pageTvPair() {
  const pre = (new URLSearchParams(location.search).get('code') || '').toUpperCase();
  if (C.S.me.role !== 'parent') {
    C.show(`<div class="card stack couch-phone"><h2>Pair a TV</h2><p class="muted" style="margin:0">Ask a parent to scan the code on the TV. Only parents can add TVs.</p><a class="btn primary" href="/">Back</a></div>`);
    return;
  }
  C.show(`<div class="card stack couch-phone"><h2>Pair a TV</h2>
    <form class="stack" data-submit="pair">
      <label class="field">Code on the TV<input name="code" maxlength="4" value="${C.esc(pre)}" autocomplete="off" required style="text-transform:uppercase;font-size:28px;letter-spacing:.3em"></label>
      <label class="field">Name this TV<input name="name" maxlength="30" value="Living room" required></label>
      <label class="check"><input type="checkbox" name="kids" checked> Kids can put their tables on this TV</label>
      <p class="form-error" role="alert"></p>
      <button class="btn primary" type="submit">Pair this TV</button>
      <p class="tiny muted" style="margin:0">The TV can only show tables. It never sees profiles, messages or the casino bank. Remove it any time from the Family page.</p>
    </form></div>`, {
    pair: async (f) => {
      const r = await C.api('POST', '/tv/pair', { code: f.code, name: f.name, kidsCanHost: !!f.kids });
      C.show(`<div class="card stack couch-phone" style="text-align:center"><h2>${C.esc(r.tv.name)} TV is paired</h2>
        <p class="muted" style="margin:0">Open a game, sit at a table and tap <b>TV</b> to put the board on it.</p><a class="btn primary" href="/">Pick a game</a></div>`);
    },
  });
}

/** Family page card: this family's TVs (parents rename, switch kids' hosting, remove). */
export async function mountFamilyTvs() {
  const box = document.getElementById('familyTvs');
  if (!box) return;
  let tvs = [];
  try { ({ tvs } = await C.api('GET', '/tv/devices')); } catch { return; }
  const parent = C.S.me.role === 'parent';
  box.innerHTML = `<div class="card stack"><h2>TVs</h2>
    ${tvs.length ? tvs.map((tv) => `<div class="couch-tv-row"><span class="couch-tv-dot${tv.online ? ' on' : ''}" aria-hidden="true"></span>
      <div style="flex:1"><div style="font-weight:800">${C.esc(tv.name)}</div><div class="tiny muted">${tv.online ? 'On' : 'Off'} · kids ${tv.kidsCanHost ? 'can' : "can't"} host</div></div>
      ${parent ? `<button class="btn sm soft" data-tvkids="${tv.id}" data-on="${tv.kidsCanHost ? 1 : 0}">Kids: ${tv.kidsCanHost ? 'On' : 'Off'}</button><button class="btn sm soft" data-tvdel="${tv.id}">Remove</button>` : ''}</div>`).join('')
    : '<p class="small muted" style="margin:0">No TVs yet.</p>'}
    <p class="tiny muted" style="margin:0">Add a TV: open <b>${C.esc(location.host)}/tv</b> in its browser${parent ? ' and scan the code' : ', then a parent scans the code'}. No browser on the TV? Plug a laptop into it and press the button${isComputer() ? '' : ' that shows here on the laptop'}.</p>
    ${hereButton()}</div>`;
  box.onclick = async (e) => {
    const here = e.target.closest('[data-couch="here"]');
    if (here) { await useThisComputer(here); return; }
    const k = e.target.closest('[data-tvkids]');
    const d = e.target.closest('[data-tvdel]');
    try {
      if (k) await C.api('PUT', `/tv/devices/${k.dataset.tvkids}`, { kidsCanHost: k.dataset.on !== '1' });
      if (d) {
        if (!d.dataset.armed) { d.dataset.armed = '1'; d.textContent = 'Tap again'; return; }
        await C.api('DELETE', `/tv/devices/${d.dataset.tvdel}`);
      }
      if (k || d) mountFamilyTvs();
    } catch (ex) { C.toast(C.esc(ex.message), { error: true }); }
  };
}

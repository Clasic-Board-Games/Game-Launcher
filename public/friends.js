// Friends: the Friends button and drawer, invite pop-ups, the Friends page and
// the in-game bubble. Talks to server/friends.js over the launcher's socket.
let C; // helpers from app.js: S, socket, emit, esc, av, go, toast, gameById, games
const F = {
  list: new Map(), // userId -> friend (with .presence)
  incoming: new Map(), // invite id -> invite sent to me
  outgoing: new Map(), // friend id -> latest invite I sent them
  privacy: { visible: true, showGame: true, invites: true, watch: 'friends' },
  requests: { incoming: [], outgoing: [] }, // friend requests from / to other families
  canAddAcross: false, search: null, // last search: { q, players }
  suggest: { table: [], recent: [] }, // other-family players at my table now / played with lately
  open: false, pickerFor: null, pickerScope: null, loaded: false, wasPlaying: false,
  table: null, // { gameId, id, name, status, openSeats }: my table in the external game open in the frame
  lobby: null, // last table:lobby from the server, passed on to the game frame
};
let layer; let drawer; let cards; let bubble;

const STATUS = {
  playing: { label: 'Playing', dot: '#F59E0B', order: 0 },
  watching: { label: 'Watching', dot: '#F59E0B', order: 1 },
  lobby: { label: 'In a lobby', dot: '#22C55E', order: 1 },
  online: { label: 'Online', dot: '#22C55E', order: 2 },
  away: { label: 'Away', dot: '#A3A3A3', order: 3 },
  offline: { label: 'Offline', dot: '#CBD5E1', order: 4 },
};

export function initFriends(ctx) {
  C = ctx;
  layer = document.createElement('div');
  layer.className = 'friends-layer';
  layer.innerHTML = `<aside class="friends-drawer" id="friendsDrawer" aria-label="Friends" hidden></aside>
    <div class="invite-cards" id="inviteCards" aria-live="polite"></div>
    <button type="button" class="friends-bubble" id="friendsBubble" aria-label="Friends"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"></circle><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"></path><circle cx="17" cy="9" r="2.6"></circle><path d="M16.5 14.6c2.6.2 4.4 2 5 5"></path></svg><span class="count" id="bubbleCount"></span></button>`;
  document.body.appendChild(layer);
  drawer = layer.querySelector('#friendsDrawer');
  cards = layer.querySelector('#inviteCards');
  bubble = layer.querySelector('#friendsBubble');
  bubble.onclick = () => toggleDrawer();
  drawer.addEventListener('click', onDrawerClick);
  drawer.addEventListener('submit', onDrawerSubmit);
  cards.addEventListener('click', onCardClick);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && F.open) toggleDrawer(false); });
  // Clicking anywhere else closes the drawer.
  document.addEventListener('pointerdown', (e) => {
    if (F.open && !e.target.closest('#friendsDrawer, #friendsBtn, #friendsBubble, .invite-card')) toggleDrawer(false);
  });

  // In full screen only the full-screen element shows, so the layer moves inside it.
  document.addEventListener('fullscreenchange', placeLayer);
  new MutationObserver(onBodyClass).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  setInterval(tick, 1000);
  setupIdle();
}

/** Called when the socket (re)connects. */
export function attachSocket(s) {
  s.on('connect', () => { load(); reportPresence(); });
  s.on('friends:presence', (p) => {
    const f = F.list.get(p.userId);
    if (!f) { if (p.userId !== C.S.me?.id) load(); return; }
    f.presence = p;
    refresh();
  });
  s.on('friends:invite', (inv) => { F.incoming.set(inv.id, inv); renderCards(); });
  s.on('friends:changed', () => load());
  s.on('friends:request', (r) => {
    const fam = r.from.familyName ? ` (${C.esc(r.from.familyName)})` : '';
    C.toast(`${C.esc(r.from.name)}${fam} wants to be friends.`, { ms: 15000, actions: [
      { label: 'Accept', run: () => quickFriend('accept', r.from.id) },
      { label: 'Profile', run: () => C.go(`/players/${r.from.id}`) },
    ] });
  });
  s.on('friends:invite-update', (inv) => {
    if (inv.from.id === C.S.me?.id) F.outgoing.set(inv.to.id, inv);
    if (inv.to.id === C.S.me?.id) {
      if (['sent', 'later'].includes(inv.status)) F.incoming.set(inv.id, inv); else F.incoming.delete(inv.id);
      renderCards();
    }
    if (inv.from.id === C.S.me?.id && ['joined', 'declined', 'later'].includes(inv.status)) {
      const words = { joined: 'is on the way', declined: 'said not now', later: 'will join after their game' }[inv.status];
      C.toast(`${C.esc(inv.to.name)} ${words}.`, { ms: 4000 });
    }
    refresh();
  });
  s.on('table:lobby', (data) => {
    if (!F.table || data.gameId !== F.table.gameId || data.tableId !== F.table.id) return;
    F.lobby = data;
    loadSuggest(); // someone sat down or left: refresh "At your table"
    postToGame({ type: 'lobby', tableId: data.tableId, members: data.members, invites: data.invites });
  });
  if (s.connected) { load(); reportPresence(); }
}

// ---------- external game frame bridge ----------
// A game with its own server runs in #gameFrame. It tells us which table the player
// sits at ({ fgl: 1, type: 'table' }) and can ask us to open the invite picker
// ({ type: 'invite' }). We send it the family's avatars and who's invited
// ({ type: 'lobby' }) so its lobby can show them. The game side is
// launcher-bridge.ts in each game repo; see docs/LAUNCHER_SYNC.md.
function gameFrame() { return document.getElementById('gameFrame'); }
function frameOrigin(frame) { try { return new URL(frame.src, location.href).origin; } catch { return location.origin; } }
function playingGameId() { return (location.pathname.match(/^\/game\/([a-z0-9-]+)\/play$/) || [])[1] || null; }
export function postToGame(msg) {
  const frame = gameFrame();
  if (frame?.contentWindow) frame.contentWindow.postMessage({ fgl: 1, ...msg }, frameOrigin(frame));
}
window.addEventListener('message', (e) => {
  const frame = gameFrame();
  if (!frame || e.source !== frame.contentWindow || e.origin !== frameOrigin(frame)) return;
  const msg = e.data;
  if (!msg || msg.fgl !== 1) return;
  const gameId = playingGameId();
  if (!gameId) return;
  if (msg.type === 'hello') {
    // The game (re)loaded: it sits at no table until it says so.
    postToGame({ type: 'welcome', launcher: 1 });
    document.body.classList.remove('game-menu');
    if (F.table) { F.table = null; F.lobby = null; reportPresence(); }
  }
  if (msg.type === 'table') {
    const t = msg.table && typeof msg.table.id === 'string' && msg.table.id ? msg.table : null;
    const same = F.table && t && F.table.id === t.id;
    // status 'over': the game ended and they're still at the table. mode and ladder: which of the game's modes is up, for the TV.
    F.table = t ? { gameId, id: t.id.slice(0, 80), name: String(t.name || '').slice(0, 60), status: ['playing', 'over'].includes(t.status) ? t.status : 'waiting', host: t.host === true, mode: t.mode ? String(t.mode).slice(0, 40) : undefined, ladder: t.ladder ? String(t.ladder).slice(0, 40) : undefined, openSeats: Number.isFinite(t.openSeats) ? t.openSeats : undefined } : null;
    if (!same) F.lobby = null;
    reportPresence();
    tableListeners.forEach((fn) => { try { fn(F.table); } catch { /* ignore */ } });
  }
  // The host removed someone from the table. If they were a guest, their pass ends too (docs/COUCH.md).
  if (msg.type === 'kicked' && F.table?.host && /^\d+$/.test(String(msg.playerId))) {
    C.api('POST', '/guest/remove', { userId: Number(msg.playerId), gameId, tableId: F.table.id }).catch(() => { /* a family member, not a guest */ });
  }
  // The game's phone layout has its own bar and menu, so our floating buttons stay off it (styles.css, body.game-menu).
  if (msg.type === 'phone-menu') {
    document.body.classList.toggle('game-menu', msg.on === true);
    postToGame({ type: 'phone-menu', ok: msg.on === true });
  }
  // From that menu: the friends list, or our top bar (a guest has no friends list).
  if (msg.type === 'open' && document.body.classList.contains('game-menu')) {
    if (msg.what === 'friends' && C?.S.me?.role !== 'guest') toggleDrawer(true);
    else if (['friends', 'menu'].includes(msg.what)) {
      const corner = document.getElementById('cornerMenu');
      if (corner) { if (!document.body.classList.contains('phone-top')) corner.click(); }
      else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else C.toast('The launcher menu is at the top of the screen.', { ms: 2500 });
    }
  }
  if (msg.type === 'invite') {
    F.pickerFor = null;
    toggleDrawer(true);
    C.toast(F.table ? 'Tap Invite next to a friend to bring them to your table.' : 'Tap Invite next to a friend to send them an invite.', { ms: 3500 });
  }
});

const tableListeners = new Set();
/** The external table this player sits at (or null), for couch.js. */
export function currentTable() { return F.table; }
export function onTableChange(fn) { tableListeners.add(fn); }
export function sendToGame(msg) { postToGame(msg); }

async function load() {
  try {
    const r = await C.emit('friends:get');
    F.list = new Map(r.friends.map((f) => [f.id, f]));
    F.incoming = new Map(r.invites.incoming.map((i) => [i.id, i]));
    F.outgoing = new Map(r.invites.outgoing.map((i) => [i.to.id, i]));
    F.privacy = r.privacy;
    F.requests = r.requests || { incoming: [], outgoing: [] };
    F.canAddAcross = !!r.canAddAcross;
    F.loaded = true;
    refresh();
    renderCards();
    loadSuggest();
    showNotices(r.notices);
  } catch { /* signed out */ }
}
/** "An admin made you friends with...": each shows once, then the server forgets it. */
const shownNotices = new Set();
function showNotices(notices = []) {
  const fresh = notices.filter((x) => !shownNotices.has(x.id));
  if (!fresh.length) return;
  // Nobody is looking at this tab: keep them until someone is.
  if (document.hidden) { document.addEventListener('visibilitychange', () => load(), { once: true }); return; }
  for (const x of fresh) {
    shownNotices.add(x.id);
    C.toast(C.esc(x.text), { ms: 15000, actions: [{ label: 'See friends', run: () => C.go('/friends') }] });
  }
  C.emit('friends:notices-seen', { ids: fresh.map((x) => x.id) }).catch(() => {});
}
/** People from other families you could add: at your table now, and played with lately. */
let suggestTimer = null;
function loadSuggest() {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(async () => {
    if (!C?.S.me) return;
    try { const r = await C.emit('friends:suggest'); F.suggest = { table: r.table || [], recent: r.recent || [] }; refresh(); } catch { /* signed out */ }
  }, 300);
}
/**
 * The Add friend button for any player shown anywhere (seats, results, leaderboards, players page).
 * Nothing for yourself, your own family or existing friends; guests can't be added.
 * Pages drop in addFriendSlot(p); refresh() re-renders every slot when requests change.
 */
export function addFriendButton(p) {
  if (!F.loaded || !F.canAddAcross || !p || p.id === C.S.me?.id || p.role === 'guest') return '';
  if (p.familyId !== undefined && p.familyId === C.S.me?.familyId) return '';
  switch (friendState(p.id)) {
    case 'friends': return '';
    case 'sent': return '<span class="af-done">Requested</span>';
    case 'incoming': return `<button type="button" class="af-btn" data-fr="accept" data-id="${p.id}">Accept friend</button>`;
    default: return `<button type="button" class="af-btn" data-fr="request" data-id="${p.id}" aria-label="Add ${C.esc(p.name || 'player')} as a friend">+ Add friend</button>`;
  }
}
export function addFriendSlot(p) {
  if (!p || p.id == null) return '';
  return `<span class="af-slot" data-af="${Number(p.id)}" data-role="${C.esc(p.role || '')}" data-fam="${p.familyId ?? ''}" data-name="${C.esc(p.name || '')}">${addFriendButton(p)}</span>`;
}
function refreshSlots() {
  for (const el of document.querySelectorAll('[data-af]')) {
    const p = { id: Number(el.dataset.af), role: el.dataset.role || undefined, name: el.dataset.name, familyId: el.dataset.fam === '' ? undefined : Number(el.dataset.fam) };
    const html = addFriendButton(p);
    if (el.innerHTML !== html) el.innerHTML = html;
  }
}
/** 'friends' | 'sent' | 'incoming' | 'none' for another player. */
export function friendState(userId) {
  if (F.list.has(userId)) return 'friends';
  if (F.requests.outgoing.some((r) => r.user.id === userId)) return 'sent';
  if (F.requests.incoming.some((r) => r.user.id === userId)) return 'incoming';
  return 'none';
}
export const reloadFriends = () => { if (C?.S.me) load(); };
export function clearFriends() {
  F.list.clear(); F.incoming.clear(); F.outgoing.clear(); F.loaded = false;
  toggleDrawer(false); renderCards();
}

// ---------- presence ----------
let idle = false; let lastInput = Date.now();
const IDLE_MS = 5 * 60 * 1000;
function setupIdle() {
  const wake = () => { lastInput = Date.now(); if (idle) { idle = false; reportPresence(); } };
  for (const ev of ['pointerdown', 'keydown', 'pointermove', 'wheel', 'touchstart']) addEventListener(ev, wake, { passive: true });
  // Clicks inside a game frame never reach this page; focus moving into it counts as activity.
  addEventListener('blur', wake);
  document.addEventListener('visibilitychange', wake);
}

/** Tell the server where this tab is. Called on every page change. */
export function reportPresence() {
  if (!C?.S.me || !C.S.socket) return;
  const m = location.pathname.match(/^\/game\/([a-z0-9-]+)\/play$/);
  if (!m || (F.table && F.table.gameId !== m[1])) { F.table = null; F.lobby = null; }
  const table = F.table ? { id: F.table.id, name: F.table.name, status: F.table.status, openSeats: F.table.openSeats, mode: F.table.mode, ladder: F.table.ladder, ...(F.table.host ? { host: true } : {}) } : null;
  C.S.socket.emit('presence:update', { where: m ? 'game' : 'site', gameId: m ? m[1] : null, idle, table }, () => {});
  updateBubble();
}
const isPlaying = () => document.body.classList.contains('playing') || document.body.classList.contains('in-game');

function tick() {
  if (!idle && Date.now() - lastInput > IDLE_MS && !isPlaying()) { idle = true; reportPresence(); }
  // Countdowns on invite cards and outgoing invites.
  for (const el of document.querySelectorAll('[data-expires]')) {
    const left = Math.max(0, Number(el.dataset.expires) - Date.now());
    el.textContent = left ? `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}` : 'expired';
  }
  let changed = false;
  for (const [id, inv] of F.incoming) if (inv.expiresAt < Date.now()) { F.incoming.delete(id); changed = true; }
  if (changed) renderCards();
}

// ---------- shared bits ----------
const friends = () => [...F.list.values()].sort((a, b) =>
  (STATUS[a.presence.status]?.order ?? 9) - (STATUS[b.presence.status]?.order ?? 9) || a.name.localeCompare(b.name));
export const onlineCount = () => [...F.list.values()].filter((f) => f.presence.status !== 'offline').length;

function avDot(f, size = 40) {
  const st = STATUS[f.presence.status] || STATUS.offline;
  return `<span class="fr-av" style="width:${size}px;height:${size}px">${C.av(f, size)}<span class="fr-dot" style="background:${st.dot}" aria-hidden="true"></span></span>`;
}

function describe(p) {
  const ago = (ms) => {
    if (!ms) return 'Offline';
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 2) return 'Just left';
    if (min < 60) return `Seen ${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `Seen ${h} hour${h === 1 ? '' : 's'} ago`;
    const d = Math.round(h / 24);
    return d === 1 ? 'Seen yesterday' : `Seen ${d} days ago`;
  };
  switch (p.status) {
    case 'playing': return `Playing ${C.esc(p.gameName)}`;
    case 'watching': return `Watching ${C.esc(p.gameName)}`;
    case 'lobby': return `In a ${C.esc(p.gameName)} lobby${p.openSeats ? ` · ${p.openSeats} seat${p.openSeats === 1 ? '' : 's'} open` : ''}`;
    case 'online': return 'Online';
    case 'away': return 'Away';
    default: return ago(p.lastSeen);
  }
}

function outgoingNote(f) {
  const inv = F.outgoing.get(f.id);
  if (!inv) return '';
  if (inv.status === 'sent' && inv.expiresAt > Date.now()) return `<div class="fr-sent">Invite to ${C.esc(inv.gameName)} sent · <span data-expires="${inv.expiresAt}"></span></div>`;
  if ((inv.status === 'joined' || inv.status === 'seated') && Date.now() - inv.createdAt < 10 * 60 * 1000) return `<div class="fr-sent">${inv.status === 'seated' ? 'At your table' : 'On the way'}</div>`;
  if (inv.status === 'later') return `<div class="fr-sent">Joining your ${C.esc(inv.gameName)} game after theirs</div>`;
  if (inv.status === 'declined' && Date.now() - inv.createdAt < 10 * 60 * 1000) return '<div class="fr-sent muted">Said not now</div>';
  return '';
}

function actions(f, scope) {
  const p = f.presence;
  const out = [];
  if (p.roomCode && C.S.roomCode && p.roomCode === C.S.roomCode) return '<span class="tiny muted" style="font-weight:800">At your table</span>';
  if (p.status === 'lobby' && p.tableId && p.openSeats && !(F.table && F.table.id === p.tableId)) out.push(`<button class="btn sm primary" data-fr="jointable" data-game="${C.esc(p.gameId)}" data-table="${C.esc(p.tableId)}">Join</button>`);
  if (p.status === 'lobby' && p.roomCode && p.openSeats) out.push(`<button class="btn sm primary" data-fr="join" data-code="${C.esc(p.roomCode)}">Join</button>`);
  if ((p.status === 'playing' || p.status === 'watching') && p.canWatch && p.roomCode) out.push(`<button class="btn sm primary" data-fr="watch" data-code="${C.esc(p.roomCode)}">Watch</button>`);
  if (p.status === 'playing' && p.canWatch && !p.roomCode && p.tableId && p.gameId) out.push(`<button class="btn sm primary" data-fr="watchtable" data-game="${C.esc(p.gameId)}" data-table="${C.esc(p.tableId)}">Watch</button>`);
  if (p.status !== 'offline' && p.invites !== false) out.push(`<button class="btn sm amber" data-fr="pick" data-id="${f.id}" data-scope="${scope}" aria-expanded="${F.pickerFor === f.id && F.pickerScope === scope}">Invite</button>`);
  return out.join('');
}

function picker(f) {
  const S = C.S;
  const games = (C.games() || []).filter((g) => g.playable);
  const inLobby = S.room && S.roomCode && S.room.status === 'lobby' && S.room.seats?.some((s) => s.userId === S.me.id);
  const opts = [];
  if (inLobby) opts.push({ value: `room:${S.roomCode}`, label: `My ${S.room.gameName} room`, hint: 'joins your table' });
  const t = F.table && F.table.status === 'waiting' ? F.table : null;
  if (t) opts.push({ value: `table:${t.gameId}:${t.id}`, label: `My ${C.gameById(t.gameId)?.name || 'game'} table${t.name ? ` (${t.name})` : ''}`, hint: 'joins your table' });
  for (const g of games) if ((!inLobby || g.id !== S.room.gameId) && (!t || g.id !== t.gameId)) opts.push({ value: `game:${g.id}`, label: g.name, hint: g.kind === 'external' ? 'opens its lobby' : 'new room' });
  if (!opts.length) return '<p class="small muted" style="margin:0">No games are ready to play yet.</p>';
  return `<form class="fr-picker" data-friend="${f.id}">
    <div class="small" style="font-weight:800">Invite ${C.esc(f.name)} to…</div>
    ${opts.map((o, i) => `<label class="fr-opt"><input type="radio" name="target" value="${C.esc(o.value)}" ${i === 0 ? 'checked' : ''}> <span>${C.esc(o.label)}</span><span class="tiny muted" style="margin-left:auto">${C.esc(o.hint)}</span></label>`).join('')}
    <label class="field small">Add a note (optional)<input name="note" maxlength="80" placeholder="One quick round?"></label>
    <div class="row" style="gap:8px"><button class="btn sm primary" type="submit" style="flex:1">Send invite</button><button class="btn sm soft" type="button" data-fr="unpick">Cancel</button></div>
  </form>`;
}

function friendRow(f, scope) {
  return `<div class="fr-row ${f.presence.status === 'offline' ? 'off' : ''}">
    <div class="fr-main">${avDot(f, f.presence.status === 'offline' ? 34 : 40)}
      <div class="fr-text"><div class="fr-name">${C.esc(f.name)}${f.role === 'kid' ? ' <span class="tiny muted">· kid</span>' : f.role === 'guest' ? ' <span class="tiny muted">· guest</span>' : ''}${f.relation === 'relative' && f.relationTag ? ` <span class="fr-fam rel">${C.esc(f.relationTag)}</span>` : f.sameFamily === false ? ` <span class="fr-fam">${C.esc(f.familyName)}</span>` : ''}</div>
      <div class="tiny muted">${describe(f.presence)}</div>${outgoingNote(f)}</div>
      <div class="fr-acts">${actions(f, scope)}</div></div>
    ${F.pickerFor === f.id && F.pickerScope === scope ? picker(f) : ''}
  </div>`;
}

export function listHtml({ compact = false, scope = 'drawer' } = {}) {
  if (!F.loaded) return '<p class="muted small">Loading friends…</p>';
  const all = friends();
  if (!all.length) return `<p class="muted small" style="margin:0">${F.suggest.table.length || F.suggest.recent.length ? 'No friends yet. Tap + Add friend next to anyone here to send a request.' : 'No friends yet. Everyone who joins your family shows up here, and you can add players from other families on the Friends page.'}</p>`;
  const groups = [
    ['Playing now', all.filter((f) => ['playing', 'watching', 'lobby'].includes(f.presence.status))],
    ['Online', all.filter((f) => ['online', 'away'].includes(f.presence.status))],
    ['Offline', all.filter((f) => f.presence.status === 'offline')],
  ];
  return groups.filter(([, list]) => list.length).map(([title, list]) => `<div class="fr-group">${title}</div>${(compact && title === 'Offline' ? list.slice(0, 4) : list).map((f) => friendRow(f, scope)).join('')}`).join('');
}

// ---------- drawer ----------
export function toggleDrawer(force) {
  F.open = force ?? !F.open;
  if (!F.open) F.pickerFor = null;
  drawer.hidden = !F.open;
  if (F.open) { renderDrawer(); drawer.querySelector('.fr-close')?.focus(); loadSuggest(); }
  document.getElementById('friendsBtn')?.setAttribute('aria-expanded', String(F.open));
}

function renderDrawer() {
  if (!F.open) return;
  const n = onlineCount();
  drawer.innerHTML = `<div class="fr-head"><h2>Friends</h2><span class="fr-online"><span class="fr-pip"></span>${n} online</span>
      <button type="button" class="fr-close" data-fr="close" aria-label="Close friends">×</button></div>
    ${F.privacy.visible ? '' : '<p class="fr-hidden">You appear offline. <a href="/friends">Change</a></p>'}
    <div class="fr-scroll">${drawerRequestsHtml()}${suggestHtml('table')}${listHtml()}${suggestHtml('recent', 3)}</div>
    <div class="fr-foot"><a class="btn sm soft" href="/friends">Friends page</a><a class="btn sm soft" href="/players">Find players</a></div>`;
}

// Friend requests right in the drawer, with one-tap Accept.
function drawerRequestsHtml() {
  const list = F.requests.incoming;
  if (!list.length) return '';
  return `<div class="fr-group">Friend requests</div>${list.map((r) => `<div class="fr-row"><div class="fr-main">
    <a href="/players/${r.user.id}" class="fr-who">${C.av(r.user, 36)}<div class="fr-text"><div class="fr-name">${C.esc(r.user.name)} <span class="fr-fam">${C.esc(r.user.familyName)}</span></div><div class="tiny muted">Wants to be friends</div></div></a>
    <div class="fr-acts"><button class="btn sm primary" data-fr="accept" data-id="${r.user.id}">Accept</button><button class="btn sm soft" data-fr="decline" data-id="${r.user.id}" aria-label="Decline">✕</button></div></div></div>`).join('')}`;
}

// "At your table" and "Played with recently": other-family players with an Add friend button.
function suggestHtml(kind, max = 12) {
  if (!F.canAddAcross) return '';
  const list = (F.suggest[kind] || []).filter((p) => p.canAdd !== false && friendState(p.id) !== 'friends').slice(0, max);
  if (!list.length) return '';
  const title = kind === 'table' ? 'At your table' : 'Played with recently';
  const sub = (p) => {
    if (kind === 'table') return 'Sitting with you now';
    const lp = p.lastPlayed;
    return lp ? `Played ${C.esc(lp.game)} ${agoShort(lp.at)}${lp.games > 1 ? ` · ${lp.games} games together` : ''}` : '';
  };
  return `<div class="fr-group">${title}</div>${list.map((p) => `<div class="fr-row"><div class="fr-main">
    <a href="/players/${p.id}" class="fr-who">${C.av(p, 36)}<div class="fr-text"><div class="fr-name">${C.esc(p.name)} <span class="fr-fam">${C.esc(p.familyName)}</span></div><div class="tiny muted">${sub(p)}</div></div></a>
    <div class="fr-acts">${addFriendButton(p)}</div></div></div>`).join('')}`;
}
function agoShort(ms) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 60) return 'just now';
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function refreshFriends() { refresh(); }
function refresh() {
  renderDrawer();
  refreshSlots();
  const recent = document.getElementById('frRecent');
  if (recent) { const html = suggestHtml('recent'); recent.innerHTML = html ? `<div class="card stack" style="gap:2px"><h2>Played with recently</h2><p class="small muted" style="margin:0 0 4px">Players from other families you shared a table with in the last 30 days.</p>${html.replace(/^<div class="fr-group">[^<]*<\/div>/, '')}</div>` : ''; }
  const atTable = document.getElementById('frAtTable');
  if (atTable) { const html = suggestHtml('table'); atTable.innerHTML = html ? `<div class="card stack" style="gap:2px"><h2>At your table</h2>${html.replace(/^<div class="fr-group">[^<]*<\/div>/, '')}</div>` : ''; }
  const card = document.getElementById('friendsCard');
  if (card) card.innerHTML = listHtml({ compact: true, scope: 'card' });
  const page = document.getElementById('friendsPageList');
  if (page) page.innerHTML = listHtml({ scope: 'page' });
  const reqs = document.getElementById('friendRequests');
  if (reqs) reqs.innerHTML = requestsHtml();
  const found = document.getElementById('frSearchResults');
  if (found) found.innerHTML = searchHtml();
  const across = document.getElementById('friendsAcross');
  if (across) across.innerHTML = acrossHtml();
  const add = document.getElementById('frAdd');
  const can = F.loaded && F.canAddAcross ? '1' : '0';
  if (add && (add.dataset.can !== can || !F.loaded || add.querySelector('p:only-child'))) { add.dataset.can = can; add.innerHTML = addHtml(); }
  const n = onlineCount();
  const c = document.getElementById('friendsCount');
  if (c) c.textContent = String(n);
  const head = document.getElementById('friendsCardCount');
  if (head) head.textContent = `${n} online`;
  updateBubble();
}

async function sendInvite(friendId, target, note) {
  const S = C.S;
  let payload;
  if (target.startsWith('room:')) payload = { userId: friendId, roomCode: target.slice(5), note };
  else if (target.startsWith('table:')) {
    const [, gameId, ...rest] = target.split(':');
    payload = { userId: friendId, gameId, tableId: rest.join(':'), note };
  }
  else {
    const g = C.gameById(target.slice(5));
    if (g?.kind === 'external') payload = { userId: friendId, gameId: g.id, note };
    else {
      // A new room for this game, then invite into it.
      if (S.roomCode) await C.emit('room:leave').catch(() => {});
      const { room } = await C.emit('room:create', { gameId: g.id });
      S.roomCode = room.code; S.room = room; S.game = null;
      payload = { userId: friendId, roomCode: room.code, note };
      C.go(`/room/${room.code}`);
    }
  }
  const { invite } = await C.emit('friends:invite', payload);
  F.outgoing.set(friendId, invite);
  F.pickerFor = null;
  refresh();
  C.toast(`Invite sent to ${C.esc(invite.to.name)}.`, { ms: 3000 });
  return invite;
}

/** Open an external game straight at a table in its own lobby. */
function goToTable(gameId, tableId) {
  toggleDrawer(false);
  C.go(`/game/${gameId}/play?join=${encodeURIComponent(tableId)}`);
}

async function goToRoom(code) {
  const S = C.S;
  if (S.roomCode && S.roomCode !== code) await C.emit('room:leave').catch(() => {});
  if (S.roomCode !== code) { S.roomCode = null; S.room = null; S.game = null; }
  toggleDrawer(false);
  C.go(`/room/${code}`);
}

function onDrawerClick(e) { handleClick(e); }
export function handleClick(e) {
  const el = e.target.closest('[data-fr]');
  if (!el) return false;
  e.preventDefault();
  const act = el.dataset.fr;
  if (act === 'close') toggleDrawer(false);
  if (act === 'pick') {
    const same = F.pickerFor === Number(el.dataset.id) && F.pickerScope === el.dataset.scope;
    F.pickerFor = same ? null : Number(el.dataset.id); F.pickerScope = el.dataset.scope; refresh();
  }
  if (act === 'unpick') { F.pickerFor = null; refresh(); }
  // "Invite to play" anywhere on a page (Players page cards): open the drawer with that friend's game picker.
  if (act === 'invitefriend') { F.pickerFor = Number(el.dataset.id); F.pickerScope = 'drawer'; toggleDrawer(true); }
  if (act === 'join' || act === 'watch') goToRoom(el.dataset.code);
  if (act === 'jointable') goToTable(el.dataset.game, el.dataset.table);
  if (act === 'watchtable') { toggleDrawer(false); C.go(`/game/${el.dataset.game}/play?watch=${encodeURIComponent(el.dataset.table)}`); }
  if (act === 'sharelink') {
    const url = `${location.origin}/players/${C.S.me.id}?add=1`;
    (navigator.clipboard?.writeText(url) || Promise.reject()).then(
      () => C.toast('Link copied. Anyone who opens it gets an Add friend button for you.', { ms: 4000 }),
      () => C.toast(`Your friend link: ${C.esc(url)}`, { ms: 10000 }));
  }
  if (['request', 'accept', 'decline', 'remove'].includes(act)) friendAction(act, Number(el.dataset.id), el);
  return true;
}

// ---------- friends from other families ----------
async function friendAction(act, userId, el) {
  if (act === 'remove' && el?.dataset.confirm && !el.dataset.armed) {
    el.dataset.armed = '1'; el.textContent = 'Tap again to remove';
    setTimeout(() => { if (el.isConnected) { delete el.dataset.armed; el.textContent = 'Remove friend'; } }, 4000);
    return;
  }
  if (el) el.disabled = true;
  try {
    const ev = { request: 'friends:request', accept: 'friends:accept', decline: 'friends:remove', remove: 'friends:remove' }[act];
    const r = await C.emit(ev, { userId });
    const nextState = act === 'request' ? (r.request?.status === 'accepted' ? 'friends' : 'sent') : act === 'accept' ? 'friends' : 'none';
    for (const p of [...(F.search?.players || []), ...F.suggest.table, ...F.suggest.recent]) if (p.id === userId) p.state = nextState;
    if (act === 'request') C.toast(r.request?.status === 'accepted' ? 'You are now friends.' : 'Friend request sent. They can accept with one tap.', { ms: 3000 });
    if (act === 'accept') C.toast('You are now friends.', { ms: 3000 });
    await load();
  } catch (ex) { C.toast(C.esc(ex.message), { error: true }); if (el) el.disabled = false; }
}
/** Accept / add from a toast, where there's no button to disable. */
function quickFriend(act, userId) { friendAction(act, Number(userId), null); }

function requestsHtml() {
  const { incoming, outgoing } = F.requests;
  if (!incoming.length && !outgoing.length) return '';
  const who = (u) => `<a href="/players/${u.id}" style="display:flex;gap:10px;align-items:center;flex:1;text-decoration:none;color:inherit">${C.av(u, 36)}<div class="fr-text"><div class="fr-name">${C.esc(u.name)}</div><div class="tiny muted">${C.esc(u.familyName)}</div></div></a>`;
  return `<div class="card stack"><h2>Friend requests</h2>
    ${incoming.map((r) => `<div class="fr-row"><div class="fr-main">${who(r.user)}<div class="fr-acts">
      <button class="btn sm primary" data-fr="accept" data-id="${r.user.id}">Accept</button><button class="btn sm soft" data-fr="decline" data-id="${r.user.id}">Decline</button></div></div></div>`).join('')}
    ${outgoing.map((r) => `<div class="fr-row"><div class="fr-main">${who(r.user)}<div class="fr-acts">
      <span class="tiny muted" style="font-weight:800">Request sent</span><button class="btn sm soft" data-fr="decline" data-id="${r.user.id}">Cancel</button></div></div></div>`).join('')}
  </div>`;
}

function acrossHtml() {
  const across = [...F.list.values()].filter((f) => f.sameFamily === false && f.relation !== 'relative').sort((a, b) => a.name.localeCompare(b.name));
  if (!across.length) return '';
  return `<div class="card stack"><h2>Friends from other families</h2>
    ${across.map((f) => `<div class="fr-row"><div class="fr-main">${C.av(f, 34)}<div class="fr-text"><div class="fr-name">${C.esc(f.name)}</div><div class="tiny muted">${C.esc(f.familyName)}</div></div>
    <div class="fr-acts"><a class="btn sm soft" href="/players/${f.id}">Stats</a><button class="btn sm soft" data-fr="remove" data-confirm="1" data-id="${f.id}">Remove friend</button></div></div></div>`).join('')}</div>`;
}

function addHtml() {
  if (!F.loaded) return '<p class="small muted" style="margin:0">Loading…</p>';
  if (!F.canAddAcross) return '<p class="small muted" style="margin:0">Guest accounts are friends with their own family. Ask a parent to make you a player or kid account to add friends from other families.</p>';
  return `<form class="row" data-submit="findPlayers" style="gap:8px">
      <label class="sr-only" for="frSearch">Player or family name</label>
      <input id="frSearch" name="q" type="search" minlength="2" maxlength="40" placeholder="Type a player or family name" autocomplete="off" required style="flex:1" value="${C.esc(F.search?.q || '')}">
      <button class="btn sm primary" type="submit">Search</button></form>
    <div id="frSearchResults" class="stack" style="gap:4px">${searchHtml()}</div>
    <p class="tiny muted" style="margin:0">They get a friend request and can accept with one tap. Once they do, you see each other online and what you're playing, and can send game invites. You can also tap + Add friend next to anyone at your table, on results, leaderboards and the Players page.</p>
    <button type="button" class="btn sm soft" data-fr="sharelink" style="align-self:flex-start">Copy my friend link</button>`;
}

function searchHtml() {
  if (!F.search) return '';
  if (!F.search.players.length) return `<p class="small muted" style="margin:0">Nobody in another family matches "${C.esc(F.search.q)}".</p>`;
  const btn = (p) => ({
    none: `<button class="btn sm primary" data-fr="request" data-id="${p.id}">Add friend</button>`,
    sent: '<span class="tiny muted" style="font-weight:800">Request sent</span>',
    incoming: `<button class="btn sm primary" data-fr="accept" data-id="${p.id}">Accept</button>`,
    friends: '<span class="tiny muted" style="font-weight:800">Friends</span>',
  }[p.state] || '');
  return F.search.players.map((p) => `<div class="fr-row"><div class="fr-main">
    <a href="/players/${p.id}" style="display:flex;gap:10px;align-items:center;flex:1;text-decoration:none;color:inherit">${C.av(p, 36)}<div class="fr-text"><div class="fr-name">${C.esc(p.name)}</div><div class="tiny muted">${C.esc(p.familyName)}</div></div></a>
    <div class="fr-acts">${btn(p)}</div></div></div>`).join('');
}
function onDrawerSubmit(e) { handleSubmit(e); }
export async function handleSubmit(e) {
  const form = e.target.closest('form.fr-picker');
  if (!form) return false;
  e.preventDefault();
  const btn = form.querySelector('button[type=submit]');
  btn.disabled = true;
  const fd = new FormData(form);
  try { await sendInvite(Number(form.dataset.friend), String(fd.get('target')), String(fd.get('note') || '')); } catch (ex) { C.toast(C.esc(ex.message), { error: true }); btn.disabled = false; }
  return true;
}

// ---------- incoming invites ----------
function renderCards() {
  const list = [...F.incoming.values()].filter((i) => i.expiresAt > Date.now()).sort((a, b) => a.createdAt - b.createdAt);
  const busy = isPlaying();
  cards.innerHTML = list.filter((i) => i.status === 'sent' || i.remind).map((i) => {
    const g = C.gameById(i.gameId);
    const icon = g?.icon ? `<img src="${C.esc(g.icon)}" alt="" width="44" height="44" style="border-radius:12px">` : C.av(i.from, 44);
    return `<div class="invite-card" role="alertdialog" aria-label="Game invite from ${C.esc(i.from.name)}">
      <div class="row" style="gap:12px;flex-wrap:nowrap">${icon}<div><div style="font-weight:800">${i.remind ? `Ready to join ${C.esc(i.from.name)}?` : `${C.esc(i.from.name)} invited you`}</div>
        <div class="small" style="color:#D9DBEA">to play <b style="color:#fff">${C.esc(i.gameName)}</b></div></div></div>
      ${i.note ? `<div class="invite-note">“${C.esc(i.note)}”</div>` : ''}
      ${busy && !i.remind ? '<div class="tiny" style="color:#C3C6DD">You\'re in a game, so you won\'t be pulled out.</div>' : ''}
      <div class="row" style="gap:8px">
        ${busy && !i.remind ? `<button class="btn sm amber" data-inv="later" data-id="${i.id}" style="flex:1">Join after this game</button><button class="btn sm ghost-light" data-inv="join" data-id="${i.id}">Leave and join</button>`
          : `<button class="btn sm amber" data-inv="join" data-id="${i.id}" style="flex:1">Join game</button>`}
        <button class="btn sm ghost-light" data-inv="decline" data-id="${i.id}">Not now</button>
      </div>
      ${i.status === 'sent' ? `<div class="tiny" style="color:#C3C6DD">Invite ends in <span data-expires="${i.expiresAt}"></span></div>` : ''}
    </div>`;
  }).join('');
  updateBubble();
}

async function onCardClick(e) {
  const el = e.target.closest('[data-inv]');
  if (!el) return;
  const inv = F.incoming.get(el.dataset.id);
  if (!inv) return;
  el.disabled = true;
  try {
    const { invite } = await C.emit('friends:respond', { id: inv.id, answer: el.dataset.inv });
    if (invite.status === 'later') { inv.status = 'later'; inv.expiresAt = invite.expiresAt; inv.remind = false; renderCards(); return; }
    F.incoming.delete(inv.id);
    renderCards();
    if (invite.status === 'joined') {
      if (invite.roomCode) await goToRoom(invite.roomCode);
      else if (invite.tableId) goToTable(invite.gameId, invite.tableId);
      else C.go(C.gameById(invite.gameId)?.kind === 'external' ? `/game/${invite.gameId}/play` : `/game/${invite.gameId}`);
    }
  } catch (ex) {
    F.incoming.delete(inv.id); renderCards();
    C.toast(C.esc(ex.message), { error: true });
  }
}

// After a game ends, bring back invites the player put off.
function remindLater() {
  let any = false;
  for (const inv of F.incoming.values()) if (inv.status === 'later') { inv.remind = true; any = true; }
  if (any) renderCards();
}

// ---------- top bar, bubble, full screen ----------
export function topbarButton() {
  return `<button type="button" class="friends-btn" id="friendsBtn" aria-expanded="${F.open}" aria-controls="friendsDrawer">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"></circle><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"></path><circle cx="17" cy="9" r="2.6"></circle><path d="M16.5 14.6c2.6.2 4.4 2 5 5"></path></svg>
    <span class="label">Friends</span><span class="count" id="friendsCount">${onlineCount()}</span></button>`;
}
export function bindTopbar() {
  const b = document.getElementById('friendsBtn');
  if (b) b.onclick = () => toggleDrawer();
}

function placeLayer() {
  const fs = document.fullscreenElement;
  const host = fs && fs !== document.documentElement && fs.tagName !== 'IFRAME' ? fs : document.body;
  if (layer.parentElement !== host) host.appendChild(layer);
  updateBubble();
}

function onBodyClass() {
  const playing = isPlaying();
  if (F.wasPlaying && !playing) remindLater();
  if (F.wasPlaying !== playing) renderCards();
  F.wasPlaying = playing;
  updateBubble();
}

// The bubble stands in for the Friends button whenever the launcher's top bar is hidden.
function updateBubble() {
  if (!layer) return;
  const fs = document.fullscreenElement;
  const topHidden = (fs && fs !== document.documentElement) || (document.body.classList.contains('phone-play') && !document.body.classList.contains('phone-top'));
  const show = !!C?.S.me && C.S.me.role !== 'guest' && isPlaying() && topHidden; // guests have no friends list, and it would cover the game's own buttons
  layer.classList.toggle('bubble-on', show);
  const pending = [...F.incoming.values()].filter((i) => i.status === 'sent').length;
  const count = layer.querySelector('#bubbleCount');
  count.textContent = pending ? '!' : String(onlineCount() || '');
  count.classList.toggle('alert', !!pending);
}

// ---------- Friends page ----------
export function pageFriends() {
  const p = F.privacy;
  C.show(`<div class="section-head"><div><h1 style="font-size:36px">Friends</h1>
      <p class="muted" style="margin:4px 0 0">Everyone in your family is your friend, and you can add players from other families too. See who's on, invite them to a game, or watch theirs.</p></div>
      <a class="btn outline" href="/players">Browse all players</a></div>
    <div class="split">
      <div class="main stack">
        <div id="friendRequests" class="stack">${requestsHtml()}</div>
        <div id="frAtTable"></div>
        <div id="frRecent"></div>
        <div class="card stack" id="friendsPageList">${listHtml({ scope: 'page' })}</div>
        <div id="friendsAcross">${acrossHtml()}</div>
      </div>
      <aside class="side stack">
        <div class="card stack" id="add">
          <h2>Add friends from other families</h2>
          <div id="frAdd" class="stack" data-can="${F.loaded && F.canAddAcross ? 1 : 0}">${addHtml()}</div>
        </div>
        <form class="card stack" data-submit="privacy">
          <h2>Privacy</h2>
          <label class="check"><input type="checkbox" name="visible" ${p.visible ? 'checked' : ''}> Show me as online</label>
          <label class="check"><input type="checkbox" name="showGame" ${p.showGame ? 'checked' : ''}> Show which game I'm playing</label>
          <label class="check"><input type="checkbox" name="invites" ${p.invites ? 'checked' : ''}> Let friends invite me to games</label>
          <label class="field small">Who can watch my games from another home
            <select name="watch">${[['friends', 'Friends and family'], ['family', 'Family only'], ['nobody', 'Nobody']].map(([v, l]) => `<option value="${v}" ${(p.watch || 'friends') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <p class="tiny muted" style="margin:0">Turn off "Show me as online" to appear offline. Friends can't invite you while you look offline. Watchers never see anyone's hand, and kids' games can only be watched by their family.</p>
          <p class="form-error" role="alert"></p>
          <button class="btn primary" type="submit">Save</button>
        </form>
        <div class="card stack">
          <h2>How invites work</h2>
          <p class="small muted" style="margin:0">Tap Invite next to a friend and pick a game. They get a pop-up wherever they are on the site, even inside another game, and can join now or right after their game. Invites last 5 minutes.</p>
        </div>
      </aside>
    </div>`, {
    findPlayers: async (f) => {
      const q = String(f.q || '').trim();
      const r = await C.emit('friends:search', { q });
      F.search = { q, players: r.players };
      refresh();
    },
    privacy: async (f) => {
      const r = await C.emit('friends:privacy', { visible: !!f.visible, showGame: !!f.showGame, invites: !!f.invites, watch: f.watch });
      F.privacy = r.privacy; refresh(); C.toast('Saved.', { ms: 2500 });
    },
  });
  loadSuggest();
  refresh();
  if (location.hash === '#add') setTimeout(() => document.getElementById('frSearch')?.focus(), 50);
}

// Search as you type on the Friends page (debounced), no Search press needed.
let searchTimer = null; let searchSeq = 0;
document.addEventListener('input', (e) => {
  if (e.target.id !== 'frSearch') return;
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    if (q.length < 2) { F.search = null; refresh(); return; }
    try {
      const r = await C.emit('friends:search', { q });
      if (seq === searchSeq) { F.search = { q, players: r.players }; refresh(); }
    } catch { /* ignore */ }
  }, 250);
});

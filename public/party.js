// Party voice: a voice call that belongs to the launcher, so it keeps going while people move
// around the site and switch games. Server side: server/party.js. Docs: docs/PARTY.md.
//
// Why the call survives: the launcher is a one-page app (pages change with history.pushState) and
// every game runs in a frame under the launcher's header, so the LiveKit room on this page never
// stops. A reload rejoins by itself (the server keeps your place for 45 seconds).
//
// Games keep their own table voice. While a party is on, the game leaves the mic to the party
// ({ fgl: 1, type: 'party' } to the game frame; launcher-av.ts and voice.ts in each game repo), and
// the player can switch to the table's voice for that game ("Use table voice").
import { avSettings, openAvPanel } from './av.js';

let C; // helpers from app.js: S, emit, esc, av, go, toast, gameById, games, hostRoom
const P = {
  party: null, invites: new Map(), canStart: true,
  lk: null, room: null, connecting: false, voiceError: '', elsewhere: false, audioBlocked: false,
  muted: false, deaf: false, pttHeld: false, tableVoice: false, gameInVoice: false,
  speaking: new Set(),
  panel: false, view: 'main', // main | invite | bring
  candidates: [], startOpen: false,
  tripCardHidden: '', wasPlaying: false,
};
let layer; let panel; let cardsEl; let mini; let modal;

const ICON = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  micOff: '<path d="M9 9v2a3 3 0 0 0 5.1 2.1M15 10V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18"/>',
  head: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="5" height="7" rx="2"/><rect x="16" y="14" width="5" height="7" rx="2"/>',
  headOff: '<path d="M4 15v-3a8 8 0 0 1 12.5-6.6M20 12v3"/><rect x="3" y="14" width="5" height="7" rx="2"/><rect x="16" y="14" width="5" height="7" rx="2"/><path d="M3 3l18 18"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  leave: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  wave: '<path d="M3 12h2M7 8v8M11 5v14M15 9v6M19 11v2"/>',
  crown: '<path d="M3 18h18L19 7l-4 4-3-6-3 6-4-4z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
};
const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

export function initParty(ctx) {
  C = ctx;
  layer = document.createElement('div');
  layer.className = 'party-layer';
  layer.innerHTML = `<aside class="party-panel" id="partyPanel" aria-label="Party" hidden></aside>
    <div class="party-cards" id="partyCards" aria-live="polite"></div>
    <div class="party-mini" id="partyMini" hidden></div>
    <div class="party-modal-back" id="partyModal" hidden></div>`;
  document.body.appendChild(layer);
  panel = layer.querySelector('#partyPanel');
  cardsEl = layer.querySelector('#partyCards');
  mini = layer.querySelector('#partyMini');
  modal = layer.querySelector('#partyModal');
  layer.addEventListener('click', (e) => { if (!e.target.closest('#partyCards')) onClick(e); });
  // The cards sit in the Friends invite column (renderCards), outside this layer.
  cardsEl.addEventListener('click', onClick);
  layer.addEventListener('submit', onSubmit);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (P.startOpen) closeStart(); else if (P.panel) togglePanel(false); }
  });
  document.addEventListener('pointerdown', (e) => {
    if (P.panel && !e.target.closest('#partyPanel, #partyBtn, #partyMini, .party-card, #partyModal, .toast')) togglePanel(false);
    // Browsers only play sound after a tap: the first one starts party audio after a reload.
    if (P.audioBlocked && P.room) P.room.startAudio().then(() => { P.audioBlocked = false; render(); }).catch(() => {});
  });
  // Admin is its own page, which would end the call: open it in a new tab while in a party.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || !P.party || !P.room || a.target) return;
    let url; try { url = new URL(a.href); } catch { return; }
    if (url.origin === location.origin && /^\/admin(\/|$)/.test(url.pathname)) { e.preventDefault(); window.open(url.href, '_blank'); }
  }, true);
  // Launcher push-to-talk for the party (key presses inside a game frame come from the game).
  addEventListener('keydown', (e) => {
    const s = avSettings();
    if (!s.pushToTalk || !P.room || e.code !== s.pttKey || e.repeat || typing()) return;
    e.preventDefault(); P.pttHeld = true; syncMic();
  });
  const release = (e) => { if (P.pttHeld && (!e || e.code === avSettings().pttKey)) { P.pttHeld = false; syncMic(); } };
  addEventListener('keyup', release);
  addEventListener('blur', () => release());
  window.addEventListener('fgl-av-change', () => applySettings());
  window.addEventListener('message', onGameMessage);
  document.addEventListener('fullscreenchange', placeLayer);
  new MutationObserver(onBodyClass).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  addEventListener('resize', renderMini);
  setInterval(tick, 1000);
}

export function attachPartySocket(s) {
  s.on('connect', () => load());
  s.on('party:update', (party) => setParty(party));
  s.on('party:invite', (inv) => { P.invites.set(inv.partyId, inv); renderCards(); });
  s.on('party:invite-gone', ({ partyId }) => { P.invites.delete(partyId); renderCards(); });
  if (s.connected) load();
}

export function clearParty() {
  void disconnectVoice();
  P.party = null; P.invites.clear(); P.panel = false; P.startOpen = false;
  render();
}

async function load() {
  try {
    const r = await C.emit('party:get');
    P.canStart = r.canStart;
    P.invites = new Map(r.invites.map((i) => [i.partyId, i]));
    // Coming back after a reload: the mute choice is remembered for this tab.
    try { P.muted = sessionStorage.getItem('fgl-party-muted') === '1'; P.deaf = sessionStorage.getItem('fgl-party-deaf') === '1'; } catch { /* storage off */ }
    setParty(r.party);
  } catch { /* signed out */ }
}

function setParty(party) {
  const had = P.party;
  P.party = party;
  if (!party) {
    if (had) void disconnectVoice();
    P.tableVoice = false; P.view = 'main';
  } else if (!P.room && !P.connecting && !P.elsewhere && party.voiceReady) {
    void connectVoice();
  }
  if (party && !party.voiceReady) P.voiceError = 'Voice is not set up on this server yet.';
  render();
  postParty();
}

// ---------- voice (LiveKit) ----------
function micOptions(s = avSettings()) {
  return { deviceId: s.micId || undefined, noiseSuppression: s.noiseSuppression, echoCancellation: s.echoCancellation, autoGainControl: s.autoGainControl };
}

async function connectVoice() {
  if (!P.party || P.connecting) return;
  P.connecting = true; P.voiceError = ''; P.elsewhere = false; render();
  try {
    const { url, token } = await C.emit('party:token');
    P.lk = P.lk || await import('/vendor/livekit-client.mjs');
    const { Room, RoomEvent, Track } = P.lk;
    const s = avSettings();
    const room = new Room({ adaptiveStream: false, dynacast: false, audioCaptureDefaults: micOptions(s), audioOutput: s.speakerId ? { deviceId: s.speakerId } : undefined });
    room
      .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
        if (track.kind !== Track.Kind.Audio) return;
        const el = track.attach(); el.style.display = 'none'; el.dataset.party = p.identity; document.body.appendChild(el);
        applyVolume(p);
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((e) => e.remove()))
      .on(RoomEvent.ActiveSpeakersChanged, (list) => { P.speaking = new Set(list.map((p) => p.identity)); render(); })
      .on(RoomEvent.ParticipantConnected, (p) => applyVolume(p))
      .on(RoomEvent.AudioPlaybackStatusChanged, () => { P.audioBlocked = !room.canPlaybackAudio; render(); })
      .on(RoomEvent.Disconnected, (reason) => {
        if (P.room !== room) return;
        P.room = null; P.speaking.clear();
        document.querySelectorAll('audio[data-party]').forEach((e) => e.remove());
        // Same player joined the party call from another tab: that tab has it now.
        if (reason === P.lk.DisconnectReason?.DUPLICATE_IDENTITY) P.elsewhere = true;
        else if (P.party) { P.voiceError = 'Party voice dropped.'; setTimeout(() => { if (P.party && !P.room && !P.elsewhere) void connectVoice(); }, 3000); }
        render(); postParty();
      });
    await room.connect(url, token);
    P.room = room;
    await room.startAudio().catch(() => {});
    P.audioBlocked = !room.canPlaybackAudio;
    if (s.joinMuted && !sessionStorageHas('fgl-party-muted')) P.muted = true;
    await syncMic();
    room.remoteParticipants.forEach((p) => applyVolume(p));
  } catch (e) {
    P.voiceError = e?.message || 'Party voice could not connect.';
  }
  P.connecting = false;
  render(); postParty();
}

function sessionStorageHas(key) { try { return sessionStorage.getItem(key) !== null; } catch { return false; } }

async function disconnectVoice() {
  const r = P.room;
  P.room = null; P.speaking.clear(); P.pttHeld = false;
  document.querySelectorAll('audio[data-party]').forEach((e) => e.remove());
  if (r) await r.disconnect().catch(() => {});
  postParty();
}

/** Mic open = not muted, not deafened, not talking at a game table instead, and (with push-to-talk) the key held. */
function micWanted() {
  const ptt = avSettings().pushToTalk;
  return !!P.room && !P.muted && !P.deaf && !P.tableVoice && (!ptt || P.pttHeld);
}

async function syncMic() {
  if (!P.room) return;
  const want = micWanted();
  const enabled = P.room.localParticipant.isMicrophoneEnabled;
  if (want !== enabled) {
    try { await P.room.localParticipant.setMicrophoneEnabled(want, micOptions()); }
    catch {
      P.muted = true;
      C.toast('Your microphone did not start. Allow microphone access for this site in your browser, then unmute.', { error: true, ms: 8000 });
    }
  }
  try { sessionStorage.setItem('fgl-party-muted', P.muted ? '1' : '0'); sessionStorage.setItem('fgl-party-deaf', P.deaf ? '1' : '0'); } catch { /* storage off */ }
  C.S.socket?.emit('party:state', { muted: P.muted || !P.room, deaf: P.deaf, tableVoice: P.tableVoice }, () => {});
  render();
}

function applyVolume(p) { p.setVolume(P.deaf ? 0 : avSettings().speakerVolume / 100); }

async function applySettings() {
  const r = P.room;
  if (!r) return;
  const s = avSettings();
  r.remoteParticipants.forEach((p) => applyVolume(p));
  await r.switchActiveDevice('audiooutput', s.speakerId || 'default').catch(() => {});
  const track = r.localParticipant.getTrackPublication(P.lk.Track.Source.Microphone)?.audioTrack;
  if (track) await track.restartTrack(micOptions(s)).catch(() => {});
  await syncMic();
}

// ---------- game frame bridge ----------
function gameFrame() { return document.getElementById('gameFrame'); }
function frameOrigin(frame) { try { return new URL(frame.src, location.href).origin; } catch { return location.origin; } }
function postToGame(msg) {
  const frame = gameFrame();
  if (frame?.contentWindow) frame.contentWindow.postMessage({ fgl: 1, ...msg }, frameOrigin(frame));
}
/** Tell the game whether a party has the mic. Only while the call is really on, so a failed call never silences a game. */
function postParty() {
  postToGame({ type: 'party', party: { active: !!(P.party && P.room), name: P.party?.name || '', tableVoice: P.tableVoice } });
}
function onGameMessage(e) {
  const frame = gameFrame();
  if (!frame || e.source !== frame.contentWindow || e.origin !== frameOrigin(frame)) return;
  const m = e.data;
  if (!m || m.fgl !== 1) return;
  if (m.type === 'hello') { P.gameInVoice = false; setTableVoice(false); postParty(); }
  if (m.type === 'party-voice') {
    P.gameInVoice = !!m.inTable;
    if (!P.gameInVoice && P.tableVoice) setTableVoice(false);
    render();
  }
  if (m.type === 'party-table-voice') setTableVoice(!!m.on && P.gameInVoice);
  if (m.type === 'party-ptt') { P.pttHeld = !!m.down; void syncMic(); }
}

function setTableVoice(on) {
  if (P.tableVoice === on) return;
  P.tableVoice = on;
  if (on && P.party) C.toast(`You're talking at the ${C.esc(playingName())} table now. You still hear your party, but they can't hear you until you switch back.`, { ms: 6000 });
  void syncMic();
  postParty();
}

function playingName() { return C.S.playingGame?.name || 'game'; }
function isPlaying() { return document.body.classList.contains('playing'); }

function onBodyClass() {
  const playing = isPlaying();
  if (P.wasPlaying && !playing) {
    // Left the game page: back to party voice.
    P.gameInVoice = false; setTableVoice(false);
  }
  if (P.wasPlaying !== playing) { P.wasPlaying = playing; renderCards(); }
  renderMini();
}

function placeLayer() {
  const fs = document.fullscreenElement;
  const host = fs && fs !== document.documentElement && fs.tagName !== 'IFRAME' ? fs : document.body;
  if (layer.parentElement !== host) host.appendChild(layer);
  renderMini();
}

function tick() {
  for (const el of layer.querySelectorAll('[data-left]')) {
    const left = Math.max(0, Number(el.dataset.left) - Date.now());
    el.textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
  }
  let changed = false;
  for (const [id, inv] of P.invites) if (inv.expiresAt < Date.now()) { P.invites.delete(id); changed = true; }
  if (P.party?.trip && P.party.trip.expiresAt < Date.now()) { P.party.trip = null; changed = true; }
  if (changed) render();
}

function typing() {
  const el = document.activeElement;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
}

// ---------- rendering ----------
const me = () => C.S.me?.id;
const isHost = () => P.party && P.party.hostId === me();
const talkingNow = (m) => P.speaking.has(`u${m.id}`) && !(m.id === me() && !micWanted());
function talkerName() {
  if (!P.party) return '';
  const m = P.party.members.find(talkingNow);
  return m ? (m.id === me() ? 'You' : m.name) : '';
}

function render() {
  renderTopPill();
  renderPanel();
  renderCards();
  renderMini();
}

/** Top bar: "Start a party", or the live party pill. */
export function partyTopbar() {
  if (!C?.S.me) return '';
  if (!P.party) {
    const n = pendingInvites().length;
    if (!P.canStart && !n) return '<span id="partyBtn" hidden></span>';
    if (n) return `<button type="button" class="party-start-btn invited" id="partyBtn" aria-label="Party invites: ${n}">${icon('users', 16)}<span class="label">Party</span><span class="count">${n}</span></button>`;
    return `<button type="button" class="party-start-btn" id="partyBtn">${icon('plus', 16)}<span class="label">Party</span></button>`;
  }
  return `<button type="button" class="party-pill" id="partyBtn" aria-expanded="${P.panel}" aria-controls="partyPanel">${pillInner()}</button>`;
}
function pillInner() {
  const n = P.party.members.length;
  const live = !!P.room;
  const talk = talkerName();
  const faces = P.party.members.filter((m) => m.id !== me()).slice(0, 3).map((m) => `<span class="pp-face">${C.av(m, 22)}</span>`).join('');
  const micIcon = !live ? '' : `<span class="pp-mic${micWanted() || (avSettings().pushToTalk && !P.muted && !P.deaf && !P.tableVoice) ? '' : ' off'}">${icon(micWanted() || (avSettings().pushToTalk && !P.muted && !P.deaf && !P.tableVoice) ? 'mic' : 'micOff', 16)}</span>`;
  return `<span class="pp-dot${live ? '' : ' down'}"></span><span class="pp-name"><span class="label">Party · </span>${n}</span><span class="pp-faces">${faces}</span>
    ${talk ? `<span class="pp-talk">${icon('wave', 14)}<span class="label">${C.esc(talk)}</span></span>` : ''}${micIcon}`;
}
export function bindPartyTop() {
  const b = document.getElementById('partyBtn');
  if (!b) return;
  b.onclick = () => {
    if (P.party) return togglePanel();
    // Invites waiting: show their cards again (Join / Join muted / Not now) instead of starting a new party.
    if (pendingInvites().length) { renderCards(); cardsEl.querySelector('.party-card button')?.focus(); return; }
    openStart();
  };
}
const pendingInvites = () => [...P.invites.values()].filter((i) => i.expiresAt > Date.now() && i.partyId !== P.party?.id);
function renderTopPill() {
  const b = document.getElementById('partyBtn');
  if (!b) return;
  const wantPill = !!P.party;
  if (!wantPill) {
    const n = String(pendingInvites().length);
    if (b.classList.contains('party-pill') || (b.querySelector('.count')?.textContent || '0') !== n) { b.outerHTML = partyTopbar() || '<span id="partyBtn" hidden></span>'; bindPartyTop(); }
    return;
  }
  if (!b.classList.contains('party-pill')) { b.outerHTML = partyTopbar(); bindPartyTop(); return; }
  if (wantPill) { b.innerHTML = pillInner(); b.setAttribute('aria-expanded', String(P.panel)); }
}

function togglePanel(force) {
  P.panel = force ?? !P.panel;
  if (!P.panel) P.view = 'main';
  render();
  if (P.panel) panel.querySelector('button')?.focus();
}

function memberRow(m) {
  const talking = talkingNow(m);
  const status = m.tableVoice ? `${C.esc(m.where.label)} · talking at the table` : C.esc(m.where.label);
  const flags = [m.host ? `<span class="pm-crown" title="Party leader">${icon('crown', 14)}</span>` : '', m.role === 'kid' ? '<span class="pm-tag">kid</span>' : ''].join('');
  const right = m.deaf ? `<span class="pm-icon off" title="Deafened">${icon('headOff', 18)}</span>`
    : m.muted ? `<span class="pm-icon off" title="Muted">${icon('micOff', 18)}</span>`
      : talking ? `<span class="pm-icon talk" title="Talking">${icon('wave', 20)}</span>` : '';
  return `<li class="pm${talking ? ' talking' : ''}"><span class="pm-av">${C.av(m, 38)}</span>
    <span class="pm-text"><span class="pm-name">${C.esc(m.id === me() ? `${m.name} (you)` : m.name)}${flags}</span><span class="pm-where">${status}</span></span>${right}</li>`;
}

function voiceLine() {
  if (!P.party) return '';
  if (P.elsewhere) return `<div class="pv-note">Party voice is on in another tab. <button type="button" class="btn link" data-pt="here">Use it here</button></div>`;
  if (P.connecting) return '<div class="pv-note">Connecting voice…</div>';
  if (!P.room) return `<div class="pv-note err">${C.esc(P.voiceError || 'Voice is off.')} ${P.party.voiceReady ? '<button type="button" class="btn link" data-pt="retry">Try again</button>' : ''}</div>`;
  if (P.audioBlocked) return '<div class="pv-note"><button type="button" class="btn sm primary" data-pt="audio">Tap to hear your party</button></div>';
  if (P.tableVoice) return `<div class="pv-note table">You're talking at the ${C.esc(playingName())} table, so your party can't hear you. <button type="button" class="btn link" data-pt="party-voice">Back to party voice</button></div>`;
  if (avSettings().pushToTalk) return `<div class="pv-note">Push-to-talk: hold ${C.esc(keyLabel(avSettings().pttKey))} to talk.</div>`;
  return '';
}
function keyLabel(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  return { Space: 'the space bar', ShiftLeft: 'Left Shift', ControlLeft: 'Left Ctrl', AltLeft: 'Left Alt', Backquote: '`' }[code] || code;
}

function renderPanel() {
  const open = P.panel && !!P.party;
  panel.hidden = !open;
  document.getElementById('partyBtn')?.setAttribute('aria-expanded', String(open));
  if (!open) return;
  const p = P.party;
  if (P.view === 'invite') return renderInvitePicker();
  if (P.view === 'bring') return renderBringPicker();
  const pending = p.pending.length ? `<p class="pv-pending"><b>Invited:</b> ${p.pending.map((i) => C.esc(i.to.name)).join(', ')}</p>` : '';
  const access = isHost() ? `<div class="pv-access" role="group" aria-label="Who can join">
      <button type="button" data-pt="access" data-v="invite" aria-pressed="${p.access === 'invite'}">Invited only</button>
      <button type="button" data-pt="access" data-v="friends" aria-pressed="${p.access === 'friends'}">Friends can join</button></div>`
    : `<p class="pv-sub">${p.access === 'friends' ? 'Friends can join' : 'Invited only'}</p>`;
  const mutedNow = P.muted || P.deaf;
  panel.innerHTML = `<div class="pv-head"><span class="pp-dot${P.room ? '' : ' down'}"></span><h2>${C.esc(p.name)}</h2>
      <button type="button" class="pv-close" data-pt="close" aria-label="Close party">${icon('x', 18)}</button></div>
    <p class="pv-sub">Voice · ${p.members.length} of ${p.max}</p>
    ${voiceLine()}
    <ul class="pv-members">${p.members.map(memberRow).join('')}</ul>
    ${pending}
    <div class="pv-actions">
      <button type="button" class="btn sm primary" data-pt="invite">${icon('plus', 16)}Invite</button>
      ${isHost() ? `<button type="button" class="btn sm amber" data-pt="bring">${icon('play', 14)}Bring party to a game</button>` : ''}
    </div>
    ${access}
    <div class="pv-controls">
      <button type="button" data-pt="mute" aria-pressed="${mutedNow}" class="${mutedNow ? 'on' : ''}">${icon(mutedNow ? 'micOff' : 'mic')}<span>${P.muted ? 'Unmute' : 'Mute'}</span></button>
      <button type="button" data-pt="deaf" aria-pressed="${P.deaf}" class="${P.deaf ? 'on' : ''}">${icon(P.deaf ? 'headOff' : 'head')}<span>${P.deaf ? 'Undeafen' : 'Deafen'}</span></button>
      <button type="button" data-pt="settings">${icon('gear')}<span>Audio</span></button>
      <button type="button" data-pt="leave" class="leave">${icon('leave')}<span>Leave</span></button>
    </div>`;
}

async function loadCandidates() {
  try { P.candidates = (await C.emit('party:candidates')).people; } catch { P.candidates = []; }
}
const online = (f) => f.presence && f.presence.status !== 'offline';
const presenceLabel = (f) => {
  const s = f.presence || {};
  const g = s.gameName ? ` ${s.gameName}` : '';
  return { playing: `Playing${g}`, watching: `Watching${g}`, lobby: `In a${g} lobby`, online: 'Online', away: 'Away', offline: 'Offline' }[s.status] || 'Offline';
};

function renderInvitePicker() {
  const list = P.candidates.filter((f) => !f.inParty).sort((a, b) => Number(online(b)) - Number(online(a)) || a.name.localeCompare(b.name));
  panel.innerHTML = `<div class="pv-head"><button type="button" class="pv-close" data-pt="back" aria-label="Back">${icon('back', 18)}</button><h2>Invite to the party</h2></div>
    <ul class="pv-pick">${list.map((f) => `<li>${C.av(f, 34)}<span class="pm-text"><span class="pm-name">${C.esc(f.name)}${f.relationTag ? `<span class="pm-tag">${C.esc(f.relationTag)}</span>` : ''}</span><span class="pm-where">${presenceLabel(f)}</span></span>
      ${f.invited ? '<span class="pv-sent">Invited</span>' : online(f) ? `<button type="button" class="btn sm primary" data-pt="send" data-id="${f.id}">Invite</button>` : ''}</li>`).join('') || '<li class="muted">No friends to invite yet.</li>'}</ul>`;
}

function renderBringPicker() {
  const n = P.party.members.length;
  const list = (C.games() || []).filter((g) => g.playable !== false);
  panel.innerHTML = `<div class="pv-head"><button type="button" class="pv-close" data-pt="back" aria-label="Back">${icon('back', 18)}</button><h2>Bring your party to a game</h2></div>
    <p class="pv-sub">Everyone gets a Join button and a minute to sit down. You go first and open a table.</p>
    <ul class="pv-games">${list.map((g) => {
      const max = g.players?.max; const min = g.players?.min || 1;
      const fits = !max || n <= max;
      return `<li><button type="button" data-pt="go" data-id="${C.esc(g.id)}"><b>${C.esc(g.name)}</b><span>${min === max ? `${max} players` : `${min}–${max ?? '?'} players`}${fits ? ` · fits all ${n}` : ` · only ${max} of ${n} fit`}</span></button></li>`;
    }).join('')}</ul>`;
}

function inviteCard(inv) {
  const faces = inv.people.slice(0, 4).map((u) => C.av(u, 26)).join('');
  return `<div class="invite-card party-card" role="alertdialog" aria-label="Party invite from ${C.esc(inv.from.name)}">
    <div class="row" style="gap:12px;flex-wrap:nowrap">${C.av(inv.from, 44)}<div><div style="font-weight:800">${C.esc(inv.from.name)} invited you to a party</div>
      <div class="small" style="color:#D9DBEA">${C.esc(inv.name)} · ${inv.count} in voice now</div></div></div>
    <div class="pc-faces">${faces}</div>
    <div class="row" style="gap:8px">
      <button class="btn sm amber" data-pt="accept" data-id="${C.esc(inv.partyId)}" style="flex:1">Join party</button>
      <button class="btn sm ghost-light" data-pt="accept-muted" data-id="${C.esc(inv.partyId)}">Join muted</button>
      <button class="btn sm ghost-light" data-pt="decline" data-id="${C.esc(inv.partyId)}">Not now</button>
    </div>
    <div class="tiny" style="color:#C3C6DD">You stay where you are. Joining a party never takes you out of a game.</div></div>`;
}

function tripCard() {
  const p = P.party;
  const t = p?.trip;
  if (!t || isHost() || t.expiresAt < Date.now()) return '';
  const playing = isPlaying() && C.S.playingGame?.id !== t.gameId;
  if (t.mine === 'join' || t.mine === 'skip') return '';
  if (t.mine === 'later' && playing) return '';
  if (C.S.playingGame?.id === t.gameId && t.mine) return '';
  const host = p.members.find((m) => m.host) || { name: 'Your party leader', color: '#1F2340' };
  const left = Math.max(0, t.expiresAt - Date.now());
  const seat = t.mine === 'later' ? '' : ` · seat saved <span data-left="${t.expiresAt}">${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}</span>`;
  return `<div class="invite-card party-card" role="alertdialog" aria-label="${C.esc(host.name)} is starting ${C.esc(t.gameName)}">
    <div class="row" style="gap:12px;flex-wrap:nowrap">${C.av(host, 44)}<div><div style="font-weight:800">${t.mine === 'later' ? `Ready? Your party is in ${C.esc(t.gameName)}` : `${C.esc(host.name)} is starting ${C.esc(t.gameName)}`}</div>
      <div class="small" style="color:#D9DBEA">${t.target ? `Your seat is waiting${seat}` : `Waiting for ${C.esc(host.name)} to open a table…`}. Party voice comes with you.</div></div></div>
    <div class="row" style="gap:8px">
      ${playing ? `<button class="btn sm amber" data-pt="trip" data-a="later" style="flex:1">Go after this game</button><button class="btn sm ghost-light" data-pt="trip" data-a="join">Leave and join</button>`
        : `<button class="btn sm amber" data-pt="trip" data-a="join" style="flex:1">Join table</button>`}
      <button class="btn sm ghost-light" data-pt="trip" data-a="skip">Skip this one</button>
    </div></div>`;
}

function renderCards() {
  if (!cardsEl) return;
  const list = pendingInvites();
  cardsEl.innerHTML = tripCard() + list.map(inviteCard).join('');
  attachCards();
  renderTopPill();
}

// The Friends invite cards and these share one column. friends.js redraws that column with innerHTML
// (on every friends reload, which also runs when the window gets focus), which takes our cards out of
// the page: put them straight back, or an invite vanishes before the player can tap Join.
let cardsWatch = null;
function attachCards() {
  const host = document.getElementById('inviteCards');
  if (!host) return;
  if (cardsEl.parentElement !== host) host.prepend(cardsEl);
  if (cardsWatch?.host !== host) {
    cardsWatch?.obs.disconnect();
    const obs = new MutationObserver(() => { if (cardsEl.parentElement !== host) host.prepend(cardsEl); });
    obs.observe(host, { childList: true });
    cardsWatch = { host, obs };
  }
}

/** Phones (and full screen, where the top bar is hidden): a small party bar instead of the pill. */
function renderMini() {
  if (!mini) return;
  const fs = document.fullscreenElement;
  const topHidden = (fs && fs !== document.documentElement) || (document.body.classList.contains('phone-play') && !document.body.classList.contains('phone-top'));
  const narrow = matchMedia('(max-width: 640px)').matches;
  const show = !!P.party && (topHidden || narrow);
  mini.hidden = !show;
  mini.classList.toggle('floating', !!topHidden);
  document.body.classList.toggle('party-mini-on', show && !topHidden);
  if (!show) return;
  const talk = talkerName();
  const faces = P.party.members.filter((m) => m.id !== me()).slice(0, 3).map((m) => C.av(m, 24)).join('');
  const live = micWanted() || (avSettings().pushToTalk && !P.muted && !P.deaf && !P.tableVoice);
  mini.innerHTML = `<button type="button" class="pm-open" data-pt="open" aria-label="Open party">
      <span class="pp-dot${P.room ? '' : ' down'}"></span>
      <span class="pm-text"><span class="pm-name">${C.esc(P.party.name)} · ${P.party.members.length}</span><span class="pm-where">${talk ? `${icon('wave', 12)} ${C.esc(talk)} ${talk === 'You' ? 'are' : 'is'} talking` : P.tableVoice ? 'Talking at the table' : P.room ? 'Voice on' : 'Voice off'}</span></span>
      <span class="pp-faces">${faces}</span></button>
    <button type="button" class="pm-mic${live ? '' : ' off'}" data-pt="mute" aria-label="${P.muted ? 'Unmute' : 'Mute'}" aria-pressed="${P.muted}">${icon(live ? 'mic' : 'micOff', 20)}</button>`;
}

// ---------- start a party ----------
async function openStart() {
  if (!C.S.me) return;
  P.startOpen = true;
  modal.hidden = false;
  modal.innerHTML = '<div class="party-modal" role="dialog" aria-modal="true" aria-label="Start a party"><p class="muted">Loading friends…</p></div>';
  await loadCandidates();
  if (!P.startOpen) return;
  const list = [...P.candidates].sort((a, b) => Number(online(b)) - Number(online(a)) || a.name.localeCompare(b.name));
  modal.innerHTML = `<form class="party-modal" role="dialog" aria-modal="true" aria-labelledby="pmTitle" data-pt-form="start">
    <div class="pv-head"><h2 id="pmTitle">Start a party</h2><button type="button" class="pv-close" data-pt="start-close" aria-label="Close">${icon('x', 18)}</button></div>
    <p class="muted" style="margin:0">A voice call that stays on while you move around the site and switch games.</p>
    <div class="pmod-grid">
      <label class="field">Party name<input name="name" maxlength="40" value="${C.esc(`${C.S.me.name}'s party`)}"></label>
      <fieldset class="pmod-access"><legend>Who can join</legend>
        <label><input type="radio" name="access" value="invite" checked> Invited only</label>
        <label><input type="radio" name="access" value="friends"> Friends can join</label></fieldset>
    </div>
    <div style="font-weight:800">Invite people</div>
    <ul class="pv-pick pmod-list">${list.map((f) => `<li><label>${C.av(f, 34)}<span class="pm-text"><span class="pm-name">${C.esc(f.name)}${f.relationTag ? `<span class="pm-tag">${C.esc(f.relationTag)}</span>` : ''}</span><span class="pm-where">${presenceLabel(f)}${online(f) ? '' : ' · can be invited once online'}</span></span>
      <input type="checkbox" name="invite" value="${f.id}" ${online(f) ? '' : 'disabled'}></label></li>`).join('') || '<li class="muted">Add friends on the Players page to invite them.</li>'}</ul>
    <div class="row" style="justify-content:flex-end"><span class="tiny muted" style="flex:1">Up to 8 people. Your mic, speakers and talk key come from Audio &amp; video settings.</span>
      <button type="button" class="btn sm outline" data-pt="start-close">Cancel</button><button type="submit" class="btn sm primary">${icon('mic', 16)}Start party</button></div>
  </form>`;
  modal.querySelector('input[name=name]')?.focus();
}
function closeStart() { P.startOpen = false; modal.hidden = true; modal.innerHTML = ''; }

async function onSubmit(e) {
  const form = e.target.closest('[data-pt-form]');
  if (!form) return;
  e.preventDefault();
  const fd = new FormData(form);
  const btn = form.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  try {
    // Make sure the browser lets us use the mic while we still have the click.
    P.muted = false; P.deaf = false;
    try { sessionStorage.removeItem('fgl-party-muted'); sessionStorage.removeItem('fgl-party-deaf'); } catch { /* storage off */ }
    const r = await C.emit('party:create', { name: fd.get('name'), access: fd.get('access'), invite: fd.getAll('invite').map(Number) });
    closeStart();
    for (const msg of r.problems || []) C.toast(C.esc(msg), { ms: 6000 });
    P.panel = true;
    setParty(r.party);
  } catch (ex) {
    C.toast(C.esc(ex.message), { error: true });
  } finally { if (btn) btn.disabled = false; }
}

// ---------- clicks ----------
async function onClick(e) {
  const el = e.target.closest('[data-pt]');
  if (!el) return;
  const act = el.dataset.pt;
  const id = el.dataset.id;
  try {
    switch (act) {
      case 'close': togglePanel(false); break;
      case 'open': togglePanel(true); break;
      case 'start-close': closeStart(); break;
      case 'back': P.view = 'main'; renderPanel(); break;
      case 'invite': P.view = 'invite'; renderPanel(); await loadCandidates(); renderPanel(); break;
      case 'send':
        await C.emit('party:invite', { userId: Number(id) });
        await loadCandidates(); renderPanel();
        break;
      case 'bring': P.view = 'bring'; renderPanel(); break;
      case 'go': {
        await C.emit('party:bring', { gameId: id });
        togglePanel(false);
        await C.hostRoom(id);
        break;
      }
      case 'access': await C.emit('party:settings', { access: el.dataset.v }); break;
      case 'mute':
        if (P.deaf) { P.deaf = false; P.muted = false; P.room?.remoteParticipants.forEach(applyVolume); }
        else P.muted = !P.muted;
        if (!P.muted && P.tableVoice) setTableVoice(false);
        await syncMic();
        break;
      case 'deaf':
        P.deaf = !P.deaf;
        P.room?.remoteParticipants.forEach(applyVolume);
        await syncMic();
        break;
      case 'settings': togglePanel(false); openAvPanel(); break;
      case 'leave':
        await C.emit('party:leave');
        await disconnectVoice();
        setParty(null);
        P.panel = false; render();
        break;
      case 'retry': P.voiceError = ''; await connectVoice(); break;
      case 'here': P.elsewhere = false; await connectVoice(); break;
      case 'audio': await P.room?.startAudio(); P.audioBlocked = false; render(); break;
      case 'party-voice': setTableVoice(false); render(); break;
      case 'accept': case 'accept-muted': {
        P.muted = act === 'accept-muted'; P.deaf = false;
        try { sessionStorage.setItem('fgl-party-muted', P.muted ? '1' : '0'); } catch { /* storage off */ }
        const r = await C.emit('party:respond', { partyId: id, answer: 'join' });
        P.invites.delete(id);
        setParty(r.party);
        break;
      }
      case 'decline':
        P.invites.delete(id); renderCards();
        await C.emit('party:respond', { partyId: id, answer: 'decline' }).catch(() => {});
        break;
      case 'trip': {
        const r = await C.emit('party:trip', { answer: el.dataset.a });
        if (el.dataset.a === 'join') goToTrip(r.gameId, r.target);
        break;
      }
      default: break;
    }
  } catch (ex) {
    C.toast(C.esc(ex.message), { error: true });
  }
}

function goToTrip(gameId, target) {
  if (target?.roomCode) return C.go(`/room/${target.roomCode}`);
  const g = C.gameById(gameId);
  if (g?.kind === 'external') return C.go(`/game/${gameId}/play${target?.tableId ? `?join=${encodeURIComponent(target.tableId)}` : ''}`);
  return C.go(`/game/${gameId}`);
}

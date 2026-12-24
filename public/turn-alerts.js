// Turn alerts: the "your turn" sounds for every turn-based game.
//
// A game only says whose turn it is: { fgl: 1, type: 'turn', turn: { key, isMe, name, names } }
// (packages/client/src/launcher-turn.ts in each game repo). Everything else happens here, on the
// launcher page, from the player's own settings (av.js keeps them with the other Audio & video
// settings, account scope 'shared'):
//   turnSounds   on/off for all of it
//   turnVolume   0-100, multiplied by gameVolume
//   turnPack     'chime' | 'marimba' | 'arcade' | 'knock'   the sound for your turn
//   turnOthers   'off' | 'tick' | 'name'                    what you hear on someone else's turn
//   turnNames    say "Your turn" out loud too
//   turnVibrate  short double buzz on your turn (phones that allow it)
//   turnBlink    blink the tab title (and show a notification, if allowed) while the tab is hidden
//   turnNudge    seconds before the chime plays again, softer, if it is still your turn (0 = never)
// See docs/LAUNCHER_SYNC.md, "Turn alerts".

export const TURN_DEFAULTS = {
  turnSounds: true, turnVolume: 70, turnPack: 'chime', turnOthers: 'off',
  turnNames: false, turnVibrate: true, turnBlink: true, turnNudge: 15,
};
export const TURN_PACKS = [
  ['chime', 'Bell chime', 'Two bright bells'],
  ['marimba', 'Marimba', 'Four quick notes'],
  ['arcade', 'Arcade', 'Retro bleep'],
  ['knock', 'Knock knock', 'Wood knocks, quiet'],
];
export const TURN_OTHERS = [['off', 'Silent'], ['tick', 'Soft tick'], ['name', 'Say their name']];
export const TURN_NUDGES = [[0, 'Never'], [15, '15 seconds'], [30, '30 seconds'], [60, '1 minute']];

let getSettings = () => ({ ...TURN_DEFAULTS, gameVolume: 80 });
let ac = null;
let current = null; // the turn the game last reported
let nudgeTimer = 0;
let blinkTimer = 0;
let baseTitle = '';
let note = null;

/** Clean settings: anything odd falls back to the default. */
export function turnSettings(s = getSettings()) {
  const out = { ...TURN_DEFAULTS };
  if (typeof s.turnSounds === 'boolean') out.turnSounds = s.turnSounds;
  if (Number.isFinite(s.turnVolume)) out.turnVolume = Math.max(0, Math.min(100, Math.round(s.turnVolume)));
  if (TURN_PACKS.some((p) => p[0] === s.turnPack)) out.turnPack = s.turnPack;
  if (TURN_OTHERS.some((o) => o[0] === s.turnOthers)) out.turnOthers = s.turnOthers;
  for (const k of ['turnNames', 'turnVibrate', 'turnBlink']) if (typeof s[k] === 'boolean') out[k] = s[k];
  if (TURN_NUDGES.some((n) => n[0] === s.turnNudge)) out.turnNudge = s.turnNudge;
  out.gameVolume = Number.isFinite(s.gameVolume) ? Math.max(0, Math.min(100, s.gameVolume)) : 80;
  return out;
}

// ---------- sounds (made live with Web Audio, no files) ----------
function audio() {
  if (!ac) {
    const A = window.AudioContext || window.webkitAudioContext;
    if (!A) return null;
    try { ac = new A(); } catch { return null; }
  }
  if (ac.state === 'suspended') void ac.resume().catch(() => {});
  return ac;
}
const level = (s) => (s.turnVolume / 100) * (s.gameVolume / 100);

function tone(s, at, f, dur, type, g, f2) {
  const c = audio(); if (!c) return;
  const peak = g * level(s) * 0.6;
  if (peak <= 0.0002) return;
  const t = c.currentTime + at, o = c.createOscillator(), v = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.5);
  v.gain.setValueAtTime(0.0001, t);
  v.gain.exponentialRampToValueAtTime(peak, t + 0.012);
  v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(v); v.connect(c.destination); o.start(t); o.stop(t + dur + 0.05);
}

function knock(s, at, g, f) {
  const c = audio(); if (!c) return;
  const gain = g * level(s) * 2.2;
  if (gain <= 0.0005) return;
  const t = c.currentTime + at, len = Math.floor(c.sampleRate * 0.08), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
  const src = c.createBufferSource(), bp = c.createBiquadFilter(), v = c.createGain();
  bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 6; v.gain.value = gain;
  src.buffer = b; src.connect(bp); bp.connect(v); v.connect(c.destination); src.start(t);
  tone(s, at, f / 2, 0.12, 'sine', g * 0.5);
}

/** The your-turn sound. g = loudness (1 normal, lower for the reminder). */
export function playMine(s = turnSettings(), g = 1, pack = s.turnPack) {
  if (pack === 'chime') { tone(s, 0, 659.25, 1.1, 'sine', g); tone(s, 0, 1318.5, 0.6, 'sine', g * 0.25); tone(s, 0.15, 987.77, 1.4, 'sine', g); tone(s, 0.15, 1975.5, 0.7, 'sine', g * 0.2); }
  if (pack === 'marimba') [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(s, i * 0.085, f, 0.45, 'triangle', g));
  if (pack === 'arcade') { tone(s, 0, 440, 0.12, 'square', g * 0.35, 880); tone(s, 0.13, 1318.5, 0.18, 'square', g * 0.3); tone(s, 0.24, 1760, 0.25, 'square', g * 0.25); }
  if (pack === 'knock') { knock(s, 0, g, 1400); knock(s, 0.17, g, 1400); tone(s, 0.4, 880, 0.5, 'sine', g * 0.5); }
}

/**
 * The rank-up sound (ranks.js): a short chime for a new level, a longer fanfare for a new tier.
 * It follows the game volume, not the turn sound settings.
 */
export function playRankUp(big) {
  const s = { turnVolume: 100, gameVolume: turnSettings().gameVolume };
  if (!big) {
    [523.25, 659.25, 783.99].forEach((f, i) => tone(s, i * 0.09, f, 0.4, 'triangle', 0.5));
    tone(s, 0.27, 1046.5, 1.1, 'sine', 0.55); tone(s, 0.27, 2093, 0.6, 'sine', 0.12);
    return;
  }
  // Three quick calls, then a held chord with sparkles on top.
  [[0, 392], [0.15, 392], [0.3, 523.25]].forEach(([at, f]) => { tone(s, at, f, 0.32, 'triangle', 0.55); tone(s, at, f / 2, 0.32, 'sine', 0.35); });
  [261.63, 523.25, 659.25, 783.99, 1046.5].forEach((f) => tone(s, 0.55, f, 2.2, 'triangle', 0.3));
  [1318.5, 1568, 2093, 2637].forEach((f, i) => tone(s, 0.8 + i * 0.12, f, 0.7, 'sine', 0.16));
}

/** The soft cue for someone else's turn. */
export function playOther(s = turnSettings()) {
  const p = s.turnPack;
  if (p === 'chime') tone(s, 0, 523.25, 0.5, 'sine', 0.3);
  if (p === 'marimba') tone(s, 0, 392, 0.3, 'triangle', 0.35);
  if (p === 'arcade') tone(s, 0, 330, 0.07, 'square', 0.12);
  if (p === 'knock') knock(s, 0, 0.35, 900);
}

export function say(s, text, delay = 0) {
  if (!window.speechSynthesis || !text) return;
  const vol = level(s);
  if (vol <= 0) return;
  setTimeout(() => {
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.volume = Math.min(1, vol * 1.2); u.rate = 1.05;
      window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
    } catch { /* no voice */ }
  }, delay);
}

// ---------- tab blink and notification ----------
function stopBlink() {
  clearInterval(blinkTimer); blinkTimer = 0;
  if (baseTitle) { document.title = baseTitle; baseTitle = ''; }
  try { note?.close(); } catch { /* gone */ }
  note = null;
}

function startBlink(s, gameName) {
  stopBlink();
  if (!s.turnBlink || !document.hidden) return;
  baseTitle = document.title;
  const alt = `● Your turn! · ${gameName || baseTitle}`;
  let on = false;
  blinkTimer = setInterval(() => {
    if (!document.hidden || !current?.isMe || !gameFrame()) { stopBlink(); return; }
    on = !on; document.title = on ? alt : baseTitle;
  }, 900);
  document.title = alt;
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      note = new Notification(`Your turn in ${gameName || 'your game'}`, { body: 'Tap to jump back to the table.', tag: 'fgl-turn', icon: '/favicon.svg' });
      note.onclick = () => { window.focus(); note?.close(); };
    } catch { /* some phones only allow notifications from a service worker */ }
  }
}

/** Ask the browser for notifications (from a button press). Resolves to the permission. */
export async function askNotifications() {
  if (!('Notification' in window)) return 'unsupported';
  try { return await Notification.requestPermission(); } catch { return Notification.permission; }
}

// ---------- turns from the game ----------
function gameFrame() { return document.getElementById('gameFrame'); }
function gameName() { return (gameFrame()?.title || '').trim().slice(0, 40); }

function stopAll() {
  clearTimeout(nudgeTimer); nudgeTimer = 0;
  stopBlink();
}

function onTurn(raw) {
  const turn = raw && typeof raw === 'object' && raw.key != null
    ? { key: String(raw.key).slice(0, 80), isMe: raw.isMe === true, name: typeof raw.name === 'string' ? raw.name.slice(0, 40) : '', names: raw.names === true }
    : null;
  if (turn && current && turn.key === current.key && turn.isMe === current.isMe) return;
  current = turn;
  stopAll();
  if (!turn) return;
  const s = turnSettings();
  if (!s.turnSounds) return;
  const names = s.turnNames || turn.names;
  if (turn.isMe) {
    playMine(s);
    if (names) say(s, 'Your turn', 650);
    if (s.turnVibrate && navigator.vibrate) { try { navigator.vibrate([120, 60, 120]); } catch { /* not allowed */ } }
    startBlink(s, gameName());
    if (s.turnNudge > 0) {
      const key = turn.key;
      nudgeTimer = setTimeout(() => {
        if (current?.key === key && current.isMe && gameFrame()) playMine(turnSettings(), 0.45);
      }, s.turnNudge * 1000);
    }
  } else {
    if (names && turn.name) say(s, `${turn.name}'s turn`);
    else if (s.turnOthers === 'name' && turn.name) say(s, `${turn.name}'s turn`);
    else if (s.turnOthers === 'tick') playOther(s);
  }
}

/** Start listening. get() returns the current Audio & video settings. */
export function initTurnAlerts(get) {
  getSettings = get;
  window.addEventListener('message', (e) => {
    const frame = gameFrame();
    if (!frame || e.source !== frame.contentWindow) return;
    const msg = e.data;
    if (!msg || msg.fgl !== 1 || msg.type !== 'turn') return;
    onTurn(msg.turn);
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) stopBlink(); });
  // Browsers only allow sound after a tap: wake the audio on the first one so the first chime plays.
  const unlock = () => { audio(); window.removeEventListener('pointerdown', unlock, true); window.removeEventListener('keydown', unlock, true); };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
  // Leaving the game (the frame goes away) stops any blink or reminder.
  new MutationObserver(() => { if (current && !gameFrame()) { current = null; stopAll(); } }).observe(document.body, { childList: true, subtree: true });
}

/** Forget the current turn (sign out, leaving a game). */
export function clearTurn() { current = null; stopAll(); }

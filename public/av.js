// Audio & video settings: one place to pick your microphone, speakers and camera, set
// volumes and voice options for EVERY game. Games read them; they don't keep their own.
//
// Where things live:
//   - Account settings (volumes, noise suppression, push-to-talk, join defaults) are saved on the
//     server in user_settings scope 'shared' (GET/PUT /api/me/settings), so they follow you to
//     every device.
//   - Which mic, speakers and camera to use is kept on THIS device only (localStorage
//     'fgl-av-device'): device ids differ from one computer or browser to the next.
//   - The combined settings are mirrored to localStorage 'fgl-av'. Games run on this same site
//     (/play/<id>/), so they read that at start, and the browser's storage event tells an open
//     game about every change. The launcher also posts { fgl: 1, type: 'av', settings } to the
//     game frame. A game asks for this panel with { fgl: 1, type: 'av-open' }.
// The game side is launcher-av.ts in each game repo; see docs/LAUNCHER_SYNC.md, "Audio & video".
import { TURN_DEFAULTS, TURN_PACKS, TURN_OTHERS, TURN_NUDGES, initTurnAlerts, turnSettings, playMine, playOther, say, askNotifications, clearTurn } from './turn-alerts.js';

let C; // helpers from app.js: S, api, esc, toast, show

export const AV_ACCOUNT_DEFAULTS = {
  speakerVolume: 70, gameVolume: 80, micVolume: 80,
  noiseSuppression: true, echoCancellation: true, autoGainControl: true,
  pushToTalk: false, pttKey: 'Space', joinMuted: false, joinCamera: false,
  ...TURN_DEFAULTS, // Turn alerts (turn-alerts.js)
};
const DEVICE_DEFAULTS = { micId: '', speakerId: '', camId: '', micLabel: '', speakerLabel: '', camLabel: '' };
const KINDS = { micId: 'audioinput', speakerId: 'audiooutput', camId: 'videoinput' };
const DEVICE_KEY = 'fgl-av-device';
const MIRROR_KEY = 'fgl-av';
// Each game used to remember its own picks under these keys. The first time, we take one over.
const OLD_GAME_KEYS = ['ss-device', 'ih-device', 'ts-device', 'lc-device', 'wc-device', 'ps-device', 'bs-device', 'rr-device', 'kf-device', 'st-device'];

const A = {
  account: { ...AV_ACCOUNT_DEFAULTS },
  device: { ...DEVICE_DEFAULTS },
  loadedFor: null, // user id the account settings were loaded for
  saveTimer: 0,
  devices: [], // last enumerateDevices()
  mic: null, cam: null, raf: 0, ctx: null, // running tests
  capturing: false, // waiting for a push-to-talk key
  modal: null, layer: null,
};

const hasSink = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
const media = () => navigator.mediaDevices;

// ---------- storage ----------
function readJson(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }

function loadDevice() {
  let d = readJson(DEVICE_KEY);
  if (!d) {
    // First time on this device: keep whatever a game had picked before.
    d = { ...DEVICE_DEFAULTS };
    for (const k of OLD_GAME_KEYS) {
      const o = readJson(k);
      if (!o) continue;
      d.micId ||= String(o.mic || ''); d.speakerId ||= String(o.spk || ''); d.camId ||= String(o.cam || '');
    }
    try { localStorage.setItem(DEVICE_KEY, JSON.stringify(d)); } catch { /* storage off */ }
  }
  A.device = { ...DEVICE_DEFAULTS, ...pick(d, DEVICE_DEFAULTS) };
}

function pick(o, defaults) {
  const out = {};
  if (o && typeof o === 'object') for (const k of Object.keys(defaults)) if (typeof o[k] === typeof defaults[k]) out[k] = o[k];
  return out;
}

/** Everything a game needs, in one object. */
export function avSettings() { return { ...A.account, micId: A.device.micId, speakerId: A.device.speakerId, camId: A.device.camId, v: 1 }; }

function publish() {
  const s = avSettings();
  try { localStorage.setItem(MIRROR_KEY, JSON.stringify(s)); } catch { /* storage off */ }
  postToGame({ type: 'av', settings: s });
  // Party voice (party.js) runs on this page and applies changes live too.
  window.dispatchEvent(new CustomEvent('fgl-av-change', { detail: s }));
}

async function ensureLoaded() {
  if (!C?.S.me) return;
  if (A.loadedFor === C.S.me.id) return;
  A.loadedFor = C.S.me.id;
  loadDevice();
  try {
    const { shared } = await C.api('GET', '/me/settings');
    A.account = { ...AV_ACCOUNT_DEFAULTS, ...pick(shared, AV_ACCOUNT_DEFAULTS) };
  } catch { A.loadedFor = null; }
  publish();
  void resolveDevices();
}

// Some browsers hand out new device ids now and then. We also keep each device's name, and when the
// saved id is gone but a device with the same name is there, we switch to its new id.
async function resolveDevices() {
  let list = [];
  try { list = await media().enumerateDevices(); } catch { return; }
  const patch = {};
  for (const [key, kind] of Object.entries(KINDS)) {
    const id = A.device[key]; const label = A.device[key.replace('Id', 'Label')];
    if (!id || !label || list.some((d) => d.kind === kind && d.deviceId === id)) continue;
    const same = list.find((d) => d.kind === kind && d.label === label);
    if (same) patch[key] = same.deviceId;
  }
  if (Object.keys(patch).length) setDevice(patch, true);
}

function setAccount(patch) {
  Object.assign(A.account, patch);
  publish();
  clearTimeout(A.saveTimer);
  A.saveTimer = setTimeout(async () => {
    try { await C.api('PUT', '/me/settings', { shared: A.account }); setSaved('Saved. Every game uses these now.'); }
    catch (e) { setSaved(`Could not save: ${e.message}`, true); }
  }, 350);
}

function setDevice(patch, quiet = false) {
  Object.assign(A.device, patch);
  try { localStorage.setItem(DEVICE_KEY, JSON.stringify(A.device)); } catch { /* storage off */ }
  publish();
  if (!quiet) setSaved('Saved on this device. Every game uses it now.');
}

function setSaved(text, error = false) {
  document.querySelectorAll('.av-saved').forEach((el) => { el.textContent = text; el.classList.toggle('err', error); });
}

// ---------- game frame bridge ----------
function gameFrame() { return document.getElementById('gameFrame'); }
function frameOrigin(frame) { try { return new URL(frame.src, location.href).origin; } catch { return location.origin; } }
function postToGame(msg) {
  const frame = gameFrame();
  if (frame?.contentWindow) frame.contentWindow.postMessage({ fgl: 1, ...msg }, frameOrigin(frame));
}

window.addEventListener('message', (e) => {
  const frame = gameFrame();
  if (!frame || e.source !== frame.contentWindow || e.origin !== frameOrigin(frame)) return;
  const msg = e.data;
  if (!msg || msg.fgl !== 1) return;
  if (msg.type === 'hello') ensureLoaded().then(() => postToGame({ type: 'av', settings: avSettings() }));
  if (msg.type === 'av-open') openAvPanel();
});

// ---------- setup ----------
export function initAv(ctx) {
  C = ctx;
  initTurnAlerts(() => A.account);
  A.layer = document.createElement('div');
  A.layer.className = 'av-layer';
  A.layer.innerHTML = `<button type="button" class="av-bubble" id="avBubble" aria-label="Audio and video settings" title="Audio and video settings">${gearSvg(22)}</button>`;
  document.body.appendChild(A.layer);
  A.layer.querySelector('#avBubble').onclick = () => openAvPanel();
  document.addEventListener('fullscreenchange', placeLayer);
  new MutationObserver(updateBubble).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  media()?.addEventListener?.('devicechange', () => { if (document.querySelector('.av-panel')) fillDevices(); else void resolveDevices(); });
  document.addEventListener('keydown', (e) => {
    if (A.capturing) { onCaptureKey(e); return; }
    if (e.key === 'Escape' && A.modal) closeAvPanel();
  }, true);
}

/** Load settings once signed in (call on every route; it only fetches once per user). */
export function avRoute() {
  stopTests();
  if (!document.querySelector('.av-modal')) A.capturing = false;
  void ensureLoaded();
}

/** Forget the signed-in user's settings (sign out). */
export function clearAv() { clearTurn(); A.loadedFor = null; A.account = { ...AV_ACCOUNT_DEFAULTS }; closeAvPanel(); }

export const gearSvg = (size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"></path></svg>`;

// In full screen only the full-screen element shows, so the bubble and pop-up move inside it.
function fsHost() {
  const fs = document.fullscreenElement;
  return fs && fs !== document.documentElement && fs.tagName !== 'IFRAME' ? fs : document.body;
}
function placeLayer() {
  const host = fsHost();
  if (A.layer && A.layer.parentElement !== host) host.appendChild(A.layer);
  if (A.modal && A.modal.parentElement !== host) host.appendChild(A.modal);
  updateBubble();
}
// The bubble shows during play whenever the launcher's top bar (with its gear button) is hidden.
function updateBubble() {
  if (!A.layer) return;
  const fs = document.fullscreenElement;
  const b = document.body.classList;
  const topHidden = (fs && fs !== document.documentElement) || (b.contains('phone-play') && !b.contains('phone-top'));
  A.layer.classList.toggle('bubble-on', !!C?.S.me && C.S.me.role !== 'guest' && b.contains('playing') && !!topHidden);
}

// ---------- page and pop-up ----------
export async function pageAudioVideo() {
  await ensureLoaded();
  C.show(`<div class="av-page">
    <div class="section-head"><div><h1 style="font-size:36px">Audio &amp; video</h1>
      <p class="muted" style="margin:4px 0 0">Set your microphone, speakers and camera once. Every game uses them, and changes reach a game you have open right away.</p></div></div>
    ${panelHtml()}
  </div>`);
  bindPanel(document.querySelector('.av-panel'));
}

export async function openAvPanel() {
  if (!C?.S.me) return;
  await ensureLoaded();
  if (A.modal) { A.modal.querySelector('.av-close')?.focus(); return; }
  const m = document.createElement('div');
  m.className = 'av-modal';
  m.innerHTML = `<div class="av-backdrop" data-av="close"></div>
    <div class="av-sheet" role="dialog" aria-modal="true" aria-labelledby="avTitle">
      <div class="av-sheet-head"><h2 id="avTitle">${gearSvg(22)} Audio &amp; video</h2><button type="button" class="av-close" data-av="close" aria-label="Close">×</button></div>
      <div class="av-sheet-body">${panelHtml()}</div>
    </div>`;
  A.modal = m;
  fsHost().appendChild(m);
  m.addEventListener('click', (e) => { if (e.target.closest('[data-av="close"]')) closeAvPanel(); });
  bindPanel(m.querySelector('.av-panel'));
  m.querySelector('.av-close').focus();
}

export function closeAvPanel() {
  if (!A.modal) return;
  stopTests();
  A.capturing = false;
  A.modal.remove();
  A.modal = null;
  gameFrame()?.focus();
}

const keyLabel = (code) => {
  if (!code) return 'none';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'Numpad ' + code.slice(6);
  return { Space: 'Space bar', Backquote: '` (backtick)', ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', AltLeft: 'Left Alt', AltRight: 'Right Alt', CapsLock: 'Caps Lock', Tab: 'Tab' }[code] || code;
};

function panelHtml() {
  const a = A.account;
  const esc = C.esc;
  const check = (name, on, label, hint = '') => `<label class="av-check"><input type="checkbox" data-acc="${name}" ${on ? 'checked' : ''}><span><b>${label}</b>${hint ? `<span class="tiny muted">${hint}</span>` : ''}</span></label>`;
  const slider = (name, label) => `<label class="field av-slider">${label}<span class="av-range"><input type="range" min="0" max="100" step="1" data-acc="${name}" value="${Number(a[name])}"><output>${Number(a[name])}%</output></span></label>`;
  return `<div class="av-panel">
    <div class="av-allow card" data-av-allow hidden>
      <p class="small" style="margin:0">Your browser hides device names until you allow the microphone and camera.</p>
      <button type="button" class="btn sm amber" data-av="allow">Show my devices</button>
    </div>
    <div class="av-grid">
      <section class="card stack">
        <h2>🎙️ Microphone</h2>
        <label class="field">Microphone<select data-dev="micId" data-kind="audioinput"></select></label>
        <div class="row"><button type="button" class="btn sm soft" data-av="mic">Test microphone</button>
          <div class="av-meter" role="meter" aria-label="Microphone level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i></div></div>
        <p class="tiny muted av-mic-note" style="margin:0">Talk and watch the bar move. Nobody else hears the test.</p>
        ${check('noiseSuppression', a.noiseSuppression, 'Reduce background noise', 'Filters keyboards, fans and room noise.')}
        ${check('echoCancellation', a.echoCancellation, 'Stop echo', 'Keep on unless you use headphones and sound strange.')}
        ${check('autoGainControl', a.autoGainControl, 'Level my voice automatically', 'Evens out quiet and loud talking.')}
      </section>
      <section class="card stack">
        <h2>🔊 Speakers and volume</h2>
        <label class="field">Speakers<select data-dev="speakerId" data-kind="audiooutput" ${hasSink ? '' : 'disabled'}></select></label>
        ${hasSink ? '' : '<p class="tiny muted" style="margin:0">This browser always plays through your system speakers. Change them in your computer or phone settings.</p>'}
        <button type="button" class="btn sm soft" data-av="sound" style="align-self:flex-start">Play test sound</button>
        ${slider('speakerVolume', 'Voice chat volume')}
        ${slider('gameVolume', 'Game sounds volume')}
      </section>
      <section class="card stack">
        <h2>📷 Camera</h2>
        <label class="field">Camera<select data-dev="camId" data-kind="videoinput"></select></label>
        <div class="av-cam"><video playsinline muted></video><span class="av-cam-off">Camera preview is off</span></div>
        <button type="button" class="btn sm soft" data-av="cam" style="align-self:flex-start">Preview camera</button>
        <p class="tiny muted" style="margin:0">Nothing is sent while you preview. Games with camera cards use this camera.</p>
      </section>
      <section class="card stack">
        <h2>🗣️ Talking in games</h2>
        ${check('pushToTalk', a.pushToTalk, 'Push-to-talk', 'Your mic stays off until you hold the talk key.')}
        <div class="row av-ptt" ${a.pushToTalk ? '' : 'hidden'}>
          <span class="small"><b>Talk key:</b> <span class="av-key">${esc(keyLabel(a.pttKey))}</span></span>
          <button type="button" class="btn sm soft" data-av="key">Change key</button>
        </div>
        ${check('joinMuted', a.joinMuted, 'Join tables with my mic muted', 'Unmute yourself when you are ready to talk.')}
        ${check('joinCamera', a.joinCamera, 'Turn my camera on when I join a table', 'Only in games that show cameras.')}
      </section>
      <section class="card stack av-turn">
        <h2>🔔 Turn alerts</h2>
        <p class="tiny muted" style="margin:0">Every turn-based game plays these when it is your turn.</p>
        ${check('turnSounds', a.turnSounds, 'Play turn sounds', 'Off mutes every turn alert.')}
        <label class="field av-slider">Turn sound volume<span class="av-range"><input type="range" min="0" max="100" step="5" data-acc="turnVolume" value="${Number(a.turnVolume)}"><output>${Number(a.turnVolume)}%</output></span></label>
        <div class="av-packs" role="radiogroup" aria-label="Sound for your turn">
          ${TURN_PACKS.map(([id, name, hint]) => `<label class="av-pack"><input type="radio" name="turnPack" data-acc="turnPack" value="${id}" ${a.turnPack === id ? 'checked' : ''}><span><b>${name}</b><span class="tiny muted">${hint}</span></span></label>`).join('')}
        </div>
        <label class="field">When it is someone else's turn<select data-acc="turnOthers">${TURN_OTHERS.map(([id, name]) => `<option value="${id}" ${a.turnOthers === id ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
        ${check('turnNames', a.turnNames, 'Say "Your turn" out loud', 'Uses your browser\'s voice after the chime.')}
        ${check('turnVibrate', a.turnVibrate, 'Buzz my phone', 'A short double buzz on your turn (Android phones).')}
        ${check('turnBlink', a.turnBlink, 'Blink the tab when I am in another tab', 'The tab title blinks until you come back.')}
        <label class="field">Remind me if I forget<select data-acc="turnNudge">${TURN_NUDGES.map(([n, name]) => `<option value="${n}" ${a.turnNudge === n ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
        <div class="row"><button type="button" class="btn sm soft" data-av="turn-test">Play my turn sound</button>
          ${'Notification' in window && Notification.permission !== 'granted' ? '<button type="button" class="btn sm soft" data-av="turn-notify">Also show a pop-up in other tabs</button>' : ''}</div>
      </section>
    </div>
    <p class="small av-saved" aria-live="polite" style="margin:4px 0 0">Changes save as you make them.</p>
  </div>`;
}

let panel = null; // the open panel (page or pop-up)

function bindPanel(el) {
  panel = el;
  el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.dev) {
      const label = t.value ? (A.devices.find((d) => d.deviceId === t.value)?.label || '') : '';
      setDevice({ [t.dataset.dev]: t.value, [t.dataset.dev.replace('Id', 'Label')]: label });
      restartTests(t.dataset.dev);
      return;
    }
    if (t.dataset.acc && (t.type === 'radio' || t.tagName === 'SELECT')) {
      const key = t.dataset.acc, val = key === 'turnNudge' ? Number(t.value) : t.value;
      setAccount({ [key]: val });
      const ts = turnSettings(A.account);
      if (key === 'turnPack') playMine(ts);
      if (key === 'turnOthers' && val === 'tick') playOther(ts);
      if (key === 'turnOthers' && val === 'name') say(ts, "Grandpa's turn");
      return;
    }
    if (t.dataset.acc && t.type === 'checkbox') {
      setAccount({ [t.dataset.acc]: t.checked });
      if (t.dataset.acc === 'pushToTalk') el.querySelector('.av-ptt').hidden = !t.checked;
      if (['noiseSuppression', 'echoCancellation', 'autoGainControl'].includes(t.dataset.acc)) restartTests('micId');
    }
  });
  el.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.acc && t.type === 'range') {
      const v = Math.max(0, Math.min(100, Math.round(Number(t.value) || 0)));
      t.nextElementSibling.textContent = v + '%';
      setAccount({ [t.dataset.acc]: v });
    }
  });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-av]');
    if (!b) return;
    const act = b.dataset.av;
    if (act === 'allow') allowDevices();
    if (act === 'mic') toggleMic();
    if (act === 'cam') toggleCam();
    if (act === 'sound') testSound();
    if (act === 'turn-test') { const ts = turnSettings(A.account); playMine({ ...ts, turnVolume: ts.turnSounds ? ts.turnVolume : 0 }); if (!ts.turnSounds) C.toast('Turn sounds are off. Switch on "Play turn sounds" first.'); else if (ts.turnNames) say(ts, 'Your turn', 650); }
    if (act === 'turn-notify') askNotifications().then((p) => { if (p === 'granted') { b.remove(); C.toast('Done. You will get a pop-up on your turn while you are in another tab.'); } else C.toast('The browser said no. You can allow notifications for this site in the address bar.', { error: true }); });
    if (act === 'key') { A.capturing = true; el.querySelector('.av-key').textContent = 'press a key…'; b.textContent = 'Press Esc to cancel'; }
  });
  fillDevices();
}

function onCaptureKey(e) {
  e.preventDefault(); e.stopPropagation();
  A.capturing = false;
  if (e.code !== 'Escape' && e.code) setAccount({ pttKey: e.code });
  if (!panel) return;
  panel.querySelector('.av-key').textContent = keyLabel(A.account.pttKey);
  panel.querySelector('[data-av="key"]').textContent = 'Change key';
}

async function fillDevices() {
  if (!panel) return;
  await resolveDevices();
  try { A.devices = await media().enumerateDevices(); } catch { A.devices = []; }
  const names = { audioinput: 'microphone', audiooutput: 'speakers', videoinput: 'camera' };
  let unlabeled = false;
  panel.querySelectorAll('select[data-dev]').forEach((sel) => {
    const kind = sel.dataset.kind;
    const list = A.devices.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default');
    if (list.some((d) => !d.label) || (kind !== 'audiooutput' && !list.length && A.devices.some((d) => d.kind === kind))) unlabeled = true;
    const chosen = A.device[sel.dataset.dev];
    sel.innerHTML = `<option value="">Default ${names[kind]}</option>` + list.map((d, i) => `<option value="${C.esc(d.deviceId)}">${C.esc(d.label || `${names[kind][0].toUpperCase() + names[kind].slice(1)} ${i + 1}`)}</option>`).join('');
    sel.value = chosen && list.some((d) => d.deviceId === chosen) ? chosen : '';
    if (chosen && !list.some((d) => d.deviceId === chosen) && !unlabeled) {
      sel.insertAdjacentHTML('beforeend', '<option value="__gone" disabled>Your saved device is not plugged in</option>');
    }
  });
  const allow = panel.querySelector('[data-av-allow]');
  if (allow) allow.hidden = !unlabeled;
}

async function allowDevices() {
  let s = null;
  try { s = await media().getUserMedia({ audio: true, video: true }); } catch {
    try { s = await media().getUserMedia({ audio: true }); } catch { C.toast('The browser blocked the microphone. Allow it in the address bar, then try again.', { error: true }); }
  }
  s?.getTracks().forEach((t) => t.stop());
  fillDevices();
}

function micConstraints() {
  const a = A.account;
  return { deviceId: A.device.micId ? { exact: A.device.micId } : undefined, noiseSuppression: a.noiseSuppression, echoCancellation: a.echoCancellation, autoGainControl: a.autoGainControl };
}

async function toggleMic() {
  if (A.mic) { stopMic(); return; }
  const btn = panel?.querySelector('[data-av="mic"]');
  try { A.mic = await media().getUserMedia({ audio: micConstraints() }); } catch {
    try { A.mic = await media().getUserMedia({ audio: true }); } catch { if (btn) btn.textContent = 'Microphone blocked'; return; }
  }
  fillDevices();
  if (btn) btn.textContent = 'Stop test';
  const ctx = new AudioContext();
  A.ctx = ctx;
  const an = ctx.createAnalyser();
  ctx.createMediaStreamSource(A.mic).connect(an);
  const buf = new Uint8Array(an.fftSize);
  const meter = panel?.querySelector('.av-meter');
  const tick = () => {
    if (!A.mic || !meter) return;
    an.getByteTimeDomainData(buf);
    let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    const pct = Math.round(Math.min(100, (peak / 128) * 160));
    meter.firstElementChild.style.width = pct + '%';
    meter.setAttribute('aria-valuenow', String(pct));
    A.raf = requestAnimationFrame(tick);
  };
  tick();
}

function stopMic() {
  A.mic?.getTracks().forEach((t) => t.stop()); A.mic = null;
  cancelAnimationFrame(A.raf);
  if (A.ctx) { void A.ctx.close().catch(() => {}); A.ctx = null; }
  const btn = panel?.querySelector('[data-av="mic"]'); if (btn) btn.textContent = 'Test microphone';
  const m = panel?.querySelector('.av-meter i'); if (m) m.style.width = '0';
}

async function toggleCam() {
  if (A.cam) { stopCam(); return; }
  const btn = panel?.querySelector('[data-av="cam"]');
  try { A.cam = await media().getUserMedia({ video: { deviceId: A.device.camId ? { exact: A.device.camId } : undefined, width: 640, height: 480 } }); } catch {
    try { A.cam = await media().getUserMedia({ video: true }); } catch { if (btn) btn.textContent = 'Camera blocked'; return; }
  }
  fillDevices();
  const v = panel?.querySelector('.av-cam video');
  if (v) { v.srcObject = A.cam; v.parentElement.classList.add('on'); await v.play().catch(() => {}); }
  if (btn) btn.textContent = 'Stop preview';
}

function stopCam() {
  A.cam?.getTracks().forEach((t) => t.stop()); A.cam = null;
  const v = panel?.querySelector('.av-cam video');
  if (v) { v.srcObject = null; v.parentElement.classList.remove('on'); }
  const btn = panel?.querySelector('[data-av="cam"]'); if (btn) btn.textContent = 'Preview camera';
}

function restartTests(which) {
  if (which === 'micId' && A.mic) { stopMic(); void toggleMic(); }
  if (which === 'camId' && A.cam) { stopCam(); void toggleCam(); }
}

function stopTests() { stopMic(); stopCam(); }

function testSound() {
  const ctx = new AudioContext();
  const o = ctx.createOscillator(); const g = ctx.createGain(); const dst = ctx.createMediaStreamDestination();
  o.type = 'sine';
  o.frequency.setValueAtTime(523, ctx.currentTime); o.frequency.setValueAtTime(659, ctx.currentTime + 0.18); o.frequency.setValueAtTime(784, ctx.currentTime + 0.36);
  g.gain.value = 0.25 * (A.account.speakerVolume / 100);
  o.connect(g).connect(dst); o.start(); o.stop(ctx.currentTime + 0.6);
  const a = new Audio();
  a.srcObject = dst.stream;
  if (A.device.speakerId && a.setSinkId) void a.setSinkId(A.device.speakerId).catch(() => {});
  void a.play().catch(() => {});
  setTimeout(() => void ctx.close().catch(() => {}), 1000);
}

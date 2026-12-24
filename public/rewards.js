// Player levels and rewards (docs/PROGRESS.md): the level chip in the top bar, the Rewards page
// (quests, streak, family goal, event, reward track, badges), the Locker (avatars, frames, titles and
// cosmetics for every game), the Prize Counter, XP toasts and the level-up celebration.
// Moon Points come only from playing. Nothing here costs real money and there are no random prizes.
let C = null; // { S, api, esc, go, toast, show, renderTop, games }
let catalog = null;
let artMod = null;

export function initRewards(ctx) {
  C = ctx;
  // The avatar animations, once for every inline avatar on the page.
  if (window.LvAvatars && !document.getElementById('lvAvatarCss')) {
    const st = document.createElement('style');
    st.id = 'lvAvatarCss';
    st.textContent = window.LvAvatars.css;
    document.head.appendChild(st);
  }
}

const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (a, b) => Math.max(0, Math.min(100, Math.round((100 * a) / Math.max(1, b))));
const TIER = ['', 'Bronze', 'Silver', 'Gold'];
const TIER_COLOR = ['#D6CBB5', '#C2410C', '#94A3B8', '#F59E0B'];

/** The level hexagon: amber, gold from 50, diamond from 100 (no level cap). */
export function levelHex(n, size = 30) {
  const lv = Number(n) || 1;
  const fill = lv >= 100 ? '#67E8F9' : lv >= 50 ? '#FACC15' : '#F59E0B';
  const stroke = lv >= 100 ? ' stroke="#fff" stroke-width="5"' : lv >= 50 ? ' stroke="#FEF3C7" stroke-width="5"' : '';
  const fs = String(lv).length < 3 ? 44 : 34;
  return `<svg class="lv-hex" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><path d="M50 4l40 23v46L50 96 10 73V27z" fill="${fill}"${stroke}/><text x="50" y="53" text-anchor="middle" dominant-baseline="central" font-family="Fredoka,sans-serif" font-size="${fs}" font-weight="600" fill="#1F2340">${lv}</text></svg>`;
}

function icon(name, size = 20, color = 'currentColor') {
  const inner = artMod?.ICONS[name] || artMod?.ICONS.star || '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">${inner}</svg>`;
}

/** A badge hexagon in its colour, ringed by its tier. Locked ones are grey with a lock. */
function badgeSvg(b, tier, size = 64) {
  if (!tier) return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><path d="M50 4l40 23v46L50 96 10 73V27z" fill="#EFE7D8" stroke="#D6CBB5" stroke-width="4"/><g transform="translate(30 30) scale(1.65)" stroke="#8A8470" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${artMod?.ICONS[b.icon] || ''}</g></svg>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true"><path d="M50 4l40 23v46L50 96 10 73V27z" fill="${b.color}" stroke="${TIER_COLOR[Math.min(3, tier)]}" stroke-width="7" stroke-linejoin="round"/><g transform="translate(30 30) scale(1.65)" stroke="#fff" fill="none" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${artMod?.ICONS[b.icon] || ''}</g></svg>`;
}

// ---- Data ----
async function ensureArt() { if (!artMod) artMod = await import('./reward-art.js'); return artMod; }
async function ensureCatalog() { if (!catalog) catalog = await C.api('GET', '/progress/catalog'); return catalog; }

/** Called at sign-in and when the window gets focus: my level and everyone's avatars. */
export async function loadProgress() {
  const S = C.S;
  if (!S.me) return;
  const [me, looks] = await Promise.all([C.api('GET', '/progress/me').catch(() => null), C.api('GET', '/progress/looks').catch(() => null)]);
  if (me) S.progress = me;
  if (looks) S.looks = looks.looks;
}
export function clearProgress() { if (C?.S) { C.S.progress = null; C.S.looks = {}; } }

/** Small level chip for the top bar: level, XP bar and Moon Points. */
export function levelChip() {
  const p = C.S.progress;
  if (!p) return '';
  return `<a class="lv-chip" href="/rewards" title="Level ${p.level}: ${fmtN(p.xpIn)} of ${fmtN(p.xpNeed)} XP to the next level. ${fmtN(p.points)} Moon Points.">
    ${levelHex(p.level, 30)}<span class="lv-chip-bar"><span style="width:${pct(p.xpIn, p.xpNeed)}%"></span></span>
    <span class="lv-pts">${moonSvg(14)}${fmtN(p.points)}</span></a>`;
}
const moonSvg = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3a9 9 0 1 0 6 13.5A7.5 7.5 0 0 1 15 3z" fill="#F5C46B"/></svg>`;

// ---- Live updates: XP toast, level-up, table mates leveling up ----
export function attachRewardsSocket(s) {
  s.on('progress:update', (u) => {
    const S = C.S;
    if (S.progress) Object.assign(S.progress, { level: u.level, xpIn: u.xpIn, xpNeed: u.xpNeed, xpTotal: u.xpTotal, points: u.points, streak: u.streak, look: u.look });
    if (u.look && S.me) S.looks = { ...(S.looks || {}), [S.me.id]: u.look };
    C.renderTop();
    if (u.levelsReached?.length) { levelUp(u); return; }
    if (u.quiet || !u.gained) {
      const extra = (u.rewards || []).filter((r) => r.kind !== 'points');
      if (extra.length) C.toast(extra.map((r) => C.esc(r.text)).join('<br>'), { ms: 6000 });
      return;
    }
    const lines = (u.breakdown || []).filter((b) => b.xp > 0).map((b) => `${C.esc(b.text)} +${b.xp}`).join(' · ');
    const extra = (u.rewards || []).map((r) => C.esc(r.text)).join('<br>');
    C.toast(`<b>+${fmtN(u.gained)} XP</b> from ${C.esc(u.game || 'your game')}<br><span class="tiny" style="opacity:.85">${lines}</span>${extra ? `<br><span class="tiny">${extra}</span>` : ''}`, { ms: 7000, actions: [{ label: 'Rewards', run: () => C.go('/rewards') }] });
  });
  s.on('progress:announce', (a) => {
    C.toast(`🎉 <b>${C.esc(a.name)}</b> reached level ${a.level}${a.game ? ` playing ${C.esc(a.game)}` : ''}!`, { ms: 6000 });
  });
}

/** The level-up celebration. Shown over everything, games included; one tap closes it. */
async function levelUp(u) {
  await ensureArt();
  const S = C.S;
  document.querySelector('.lv-up')?.remove();
  const el = document.createElement('div');
  el.className = 'lv-up';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', `Level ${u.level}`);
  const confetti = Array.from({ length: 18 }, (_, i) => `<i style="left:${(i * 37) % 100}%;background:${['#F59E0B', '#5EEAD4', '#F472B6', '#A78BFA', '#FDE68A'][i % 5]};animation-delay:${(i % 6) * 0.25}s"></i>`).join('');
  const rewards = (u.rewards || []).map((r) => `<li>${icon(r.kind === 'points' ? 'moon' : r.kind === 'badge' ? 'trophy' : r.kind === 'quest' ? 'check' : 'gift', 18)}<span>${C.esc(r.text)}</span></li>`).join('');
  el.innerHTML = `<div class="lv-up-confetti" aria-hidden="true">${confetti}</div>
    <div class="lv-up-card">
      <div class="lv-up-rays" aria-hidden="true"></div>
      <div class="lv-up-av">${window.LvAvatars ? window.LvAvatars.svg(S.me, u.look) : ''}<span class="lv-up-hex">${levelHex(u.level, 64)}</span></div>
      <div class="pill" style="align-self:center">Level up</div>
      <h2>Level ${u.level}!</h2>
      <p class="muted" style="margin:0">${u.gained ? `+${fmtN(u.gained)} XP from ${C.esc(u.game || 'your game')}.` : ''} ${fmtN(u.xpIn)} of ${fmtN(u.xpNeed)} XP to level ${u.level + 1}.</p>
      ${rewards ? `<ul class="lv-up-list">${rewards}</ul>` : ''}
      <div class="row" style="justify-content:center"><button class="btn amber" data-x="close">Nice!</button><button class="btn soft" data-x="locker">Open the Locker</button></div>
    </div>`;
  el.addEventListener('click', (e) => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (x || e.target === el) el.remove();
    if (x === 'locker') C.go('/locker');
  });
  document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { el.remove(); document.removeEventListener('keydown', esc); } });
  document.body.appendChild(el);
  el.querySelector('[data-x=close]').focus();
}

// ---- Shared bits ----
function unlockText(u, cat) {
  if (!u) return '';
  if (u.free) return 'Free';
  if (u.level) return `Level ${u.level}`;
  if (u.points) return `${fmtN(u.points)} pts`;
  if (u.quest) return 'Quest set';
  if (u.goal) return 'Family goal';
  if (u.rank) return `Reach ${u.rank}`;
  if (u.cup) return 'Win a tournament';
  if (u.streak) return `${u.streak}-day streak`;
  if (u.event) return (cat?.events || []).find((e) => e.id === u.event)?.name || 'Event';
  if (u.badge) { const b = (cat?.badges || []).find((x) => x.id === u.badge); return `${b ? b.name : 'Badge'} ${TIER[u.tier || 1].toLowerCase()}`; }
  return '';
}
function itemArt(it, size = 72) {
  const S = C.S;
  if (it.slot === 'avatar') return `<span class="lk-av" style="width:${size}px;height:${size}px">${window.LvAvatars.svg(S.me, { avatar: it.kind, frame: currentLook().frame, frameColor: currentLook().frameColor })}</span>`;
  if (it.slot === 'frame') return `<span class="lk-av" style="width:${size}px;height:${size}px">${window.LvAvatars.svg(S.me, { avatar: currentLook().avatar, frame: it.kind, frameColor: it.color })}</span>`;
  if (it.slot === 'title') return `<span class="lk-title">${C.esc(it.id === 'title:none' ? 'No title' : it.name)}</span>`;
  return `<span class="lk-art">${artMod.ART[it.id] || ''}</span>`;
}
const currentLook = () => C.S.progress?.look || { avatar: 'letter', frame: null };
function equippedId(me, slot) {
  const id = me.equipped?.[slot];
  if (id) return id;
  return catalogItems().find((i) => i.slot === slot && i.unlock?.free)?.id;
}
function catalogItems() {
  const c = catalog;
  return c ? [...c.avatars, ...c.frames, ...c.titles, ...c.cosmetics] : [];
}
const tabsHtml = (tabs, on, act) => `<div class="tabs" role="tablist">${tabs.map(([id, label]) => `<button type="button" role="tab" data-act="${act}" data-tab="${id}" aria-selected="${id === on}">${label}</button>`).join('')}</div>`;

function headCard(me) {
  const S = C.S;
  const title = me.look?.title;
  return `<div class="card lv-head">
    <span class="lv-head-av">${window.LvAvatars.svg(S.me, me.look)}<span class="lv-head-hex">${levelHex(me.level, 44)}</span></span>
    <div style="flex:1 1 240px;min-width:0">
      <h1 style="font-size:32px">${C.esc(S.me.name)}</h1>
      ${title ? `<div class="lv-title-tag">${C.esc(title)}</div>` : ''}
      <div class="lv-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${me.xpNeed}" aria-valuenow="${me.xpIn}" aria-label="XP to the next level"><span style="width:${pct(me.xpIn, me.xpNeed)}%"></span></div>
      <div class="small muted" style="font-weight:700">Level ${me.level} · ${fmtN(me.xpIn)} / ${fmtN(me.xpNeed)} XP to level ${me.level + 1} · ${fmtN(me.xpTotal)} XP in all</div>
    </div>
    <div class="lv-head-side">
      <div class="lv-points">${moonSvg(22)}<div><div style="font-size:24px;font-weight:800">${fmtN(me.points)}</div><div class="tiny muted" style="font-weight:800">Moon Points</div></div></div>
      <div class="row" style="gap:8px"><a class="btn sm soft" href="/locker">Locker</a><a class="btn sm amber" href="/prizes">Prize Counter</a></div>
    </div></div>`;
}

// ---- /rewards ----
export async function pageRewards() {
  await Promise.all([ensureArt(), ensureCatalog()]);
  const tab = new URLSearchParams(location.search).get('tab') || 'today';
  const me = await C.api('GET', '/progress/me');
  C.S.progress = me;
  const body = tab === 'track' ? trackHtml(me) : tab === 'badges' ? badgesHtml(me) : todayHtml(me);
  C.show(`<div class="lv-page">${headCard(me)}
    ${tabsHtml([['today', 'Today'], ['track', 'Reward track'], ['badges', 'Badges']], tab, 'rwTab')}
    ${body}</div>`, {
    rwTab: (el) => C.go(`/rewards${el.dataset.tab === 'today' ? '' : `?tab=${el.dataset.tab}`}`, { replace: true }),
    swap: async (el) => { await C.api('POST', '/progress/swap', { quest: el.dataset.id }); C.toast('Quest swapped.'); await pageRewards(); },
    pinBadge: async (el) => {
      const id = el.dataset.id;
      let pins = [...(me.look?.pinned || [])];
      if (pins.includes(id)) pins = pins.filter((x) => x !== id);
      else if (pins.length >= 3) { C.toast('You can pin 3 badges. Unpin one first.', { ms: 3500 }); return; }
      else pins.push(id);
      const r = await C.api('POST', '/progress/pin', { badges: pins });
      C.S.looks = { ...(C.S.looks || {}), [C.S.me.id]: r.look };
      await pageRewards();
    },
  });
}

function questRow(q, canSwap) {
  return `<div class="lv-quest${q.done ? ' done' : ''}">
    <span class="lv-quest-ic">${icon(q.done ? 'check' : q.type === 'win' ? 'trophy' : q.type === 'family' || q.type === 'relative' ? 'users' : q.type === 'casino' ? 'chip' : q.type === 'minutes' ? 'clock' : q.type === 'teach' ? 'grad' : q.type === 'newGame' || q.type === 'distinct' ? 'compass' : 'star', 20)}</span>
    <div style="flex:1;min-width:0"><div style="font-weight:800">${C.esc(q.text)}</div>
      <div class="lv-bar sm"><span style="width:${pct(q.progress, q.n)}%"></span></div>
      <div class="tiny muted" style="font-weight:700">${q.done ? 'Done' : `${fmtN(q.progress)} of ${fmtN(q.n)}`}</div></div>
    <span class="lv-xp">+${q.xp} XP</span>
    ${canSwap && !q.done ? `<button class="btn sm soft" data-act="swap" data-id="${q.id}" title="Trade this quest for another (once a day)">Swap</button>` : ''}
  </div>`;
}

function todayHtml(me) {
  const q = me.quests;
  const s = me.streakInfo;
  const g = me.familyGoal;
  const ev = me.event;
  const ms = catalog.streakMilestones;
  const nextMs = ms.find((m) => m.days > s.days);
  const X = catalog.xp;
  return `<div class="lv-grid">
    <div class="stack">
      <div class="card stack"><div class="row" style="justify-content:space-between"><h2>Daily quests</h2><span class="tiny muted" style="font-weight:800">New ones every morning${q.daily.swapUsed ? '' : ' · 1 free swap a day'}</span></div>
        ${q.daily.quests.map((x) => questRow(x, !q.daily.swapUsed)).join('')}</div>
      <div class="card stack"><div class="row" style="justify-content:space-between"><h2>This week</h2><span class="tiny muted" style="font-weight:800">Finish both for a Quest set cosmetic</span></div>
        ${q.weekly.quests.map((x) => questRow(x, false)).join('')}</div>
      <div class="card stack"><h2>How you earn XP</h2>
        <div class="lv-earn">
          <div><b>+${X.finish}</b><span>every finished game</span></div>
          <div><b>+${X.perMinute}/min</b><span>time played (up to ${X.maxMinutes} min)</span></div>
          <div><b>+${X.firstOfDay}</b><span>first game of the day</span></div>
          <div><b>+${X.withFamily}</b><span>playing with family or relatives</span></div>
          <div><b>+${X.teacher}</b><span>playing with someone new to the game</span></div>
          <div><b>+${X.winBase} to ${X.winMax}</b><span>a small bonus for winning</span></div>
          <div><b>+${X.casinoRound}</b><span>a casino round (up to ${X.casinoDailyMax} a day, never by bet size)</span></div>
          <div><b>0</b><span>leaving a game before the end</span></div>
        </div>
        <p class="tiny muted" style="margin:0">Each game keeps its own ranks too. Levels never stop: after 50 every level is ${fmtN(4000)} XP.</p></div>
    </div>
    <div class="stack">
      <div class="card stack"><div class="row" style="justify-content:space-between"><h2>${icon('flame', 22, '#EA580C')} ${s.days}-day streak</h2></div>
        <div class="lv-week">${s.week.map((d) => `<span class="${d.played ? 'on' : ''}${d.today ? ' today' : ''}" title="${d.day}">${new Date(d.day + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' })}</span>`).join('')}</div>
        <p class="small muted" style="margin:0">Play any game each day. ${s.skipFree ? 'You have 1 free skip day this week, so one missed day won’t break it.' : 'You used this week’s free skip day.'}${nextMs ? ` Next: ${nextMs.days} days for ${C.esc(nextMs.text)}.` : ''}</p></div>
      ${g ? `<div class="card stack"><h2>${icon('users', 22, '#BE123C')} Family goal</h2>
        <p class="small muted" style="margin:0">Play ${g.target} games this week with 2 or more of your family. Everyone gets ${fmtN(g.reward.points)} Moon Points and a family prize.</p>
        <div class="lv-bar"><span style="width:${pct(g.count, g.target)}%"></span></div>
        <div class="small" style="font-weight:800">${g.done ? 'Reached! 🎉' : `${g.count} of ${g.target} games`}</div>
        <div class="row" style="gap:6px">${g.members.map((m) => `<span class="lv-mem" title="${C.esc(m.name)}: ${m.games} this week">${C.esc(m.name)} <b>${m.games}</b></span>`).join('')}</div></div>` : ''}
      ${ev ? `<div class="card stack lv-event" style="--ev:${ev.color}"><h2>${icon(ev.icon, 22, ev.color)} ${C.esc(ev.name)}</h2>
        <p class="small" style="margin:0">${C.esc(ev.blurb)}</p>
        <div class="lv-bar"><span style="width:${pct(ev.progress, ev.goal)}%;background:${ev.color}"></span></div>
        <div class="small" style="font-weight:800">${ev.done ? 'Complete! 🎉' : `${ev.progress} of ${ev.goal} games`}${ev.doubleXpNow ? ' · Double XP today' : ''} · ends ${new Date(ev.endsOn + 'T12:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</div></div>` : ''}
      <div class="card stack"><h2>Recent XP</h2>
        ${me.recentXp.length ? me.recentXp.map((x) => `<div class="kv small"><span>${C.esc(x.note || x.reason)}</span><strong>+${x.amount}</strong></div>`).join('') : '<p class="small muted" style="margin:0">Finish a game to earn your first XP.</p>'}</div>
    </div></div>`;
}

function trackHtml(me) {
  const all = catalogItems();
  const byLevel = new Map();
  for (const it of all) if (it.unlock?.level) { if (!byLevel.has(it.unlock.level)) byLevel.set(it.unlock.level, []); byLevel.get(it.unlock.level).push(it); }
  const from = Math.max(2, me.level - 2);
  const rows = [];
  for (let lv = from; lv < from + 24; lv++) {
    const pts = lv % 5 === 0 ? 500 : 250;
    const items = byLevel.get(lv) || [];
    const state = lv <= me.level ? 'got' : lv === me.level + 1 ? 'next' : '';
    rows.push(`<div class="lv-track-row ${state}">${levelHex(lv, 40)}
      <div style="flex:1;min-width:0"><div style="font-weight:800">${moonSvg(14)} ${fmtN(pts)} Moon Points</div>
      ${items.length ? `<div class="small muted">${items.map((i) => C.esc(`${slotLabel(i.slot)}: ${i.name}`)).join(' · ')}</div>` : ''}</div>
      <span class="tiny muted" style="font-weight:800">${state === 'got' ? 'Unlocked' : state === 'next' ? `${fmtN(me.xpNeed - me.xpIn)} XP to go` : ''}</span></div>`);
  }
  return `<div class="card stack"><h2>Reward track</h2>
    <p class="small muted" style="margin:0">Every level pays 250 Moon Points, every 5th level 500. New avatars and frames unlock along the way, and after level 50 a new frame every 10 levels. There’s no top level.</p>
    ${rows.join('')}</div>`;
}

const SLOT_LABEL = { avatar: 'Avatar', frame: 'Frame', title: 'Title', 'table-theme': 'Table theme', 'card-back': 'Card back', dice: 'Dice', pawn: 'Pawn',
  'casino-felt': 'Casino felt', 'casino-chips': 'Chips', 'casino-dice': 'Shooter dice', 'casino-back': 'Casino cards', emotes: 'Emotes' };
const slotLabel = (slot) => SLOT_LABEL[slot] || 'Game look';

function badgesHtml(me) {
  const pins = me.look?.pinned || [];
  const all = [...catalog.badges];
  for (const id of Object.keys(me.badges)) if (!all.some((b) => b.id === id)) {
    const ev = catalog.events.find((e) => id.startsWith(e.id + '-'));
    if (ev) all.push({ id, name: `${ev.name} ${id.slice(ev.id.length + 1)}`, icon: ev.icon, color: ev.color, tiers: [ev.goal], how: `Played ${ev.goal} games during ${ev.name}`, event: true });
  }
  return `<div class="card stack"><div class="row" style="justify-content:space-between"><h2>Badges</h2><span class="tiny muted" style="font-weight:800">Tap a badge to pin it to your profile (up to 3)</span></div>
    <div class="lv-badges">${all.map((b) => {
      const tier = b.event ? (me.badges[b.id] ? 3 : 0) : (me.badges[b.id] || 0);
      const v = me.stats?.[b.metric] || 0;
      const next = b.tiers?.[tier];
      const pinned = pins.includes(b.id);
      return `<button type="button" class="lv-badge${pinned ? ' pinned' : ''}" ${tier ? `data-act="pinBadge" data-id="${b.id}"` : 'disabled'} aria-pressed="${pinned}">
        ${badgeSvg(b, tier, 64)}<b>${C.esc(b.name)}</b>
        <span class="tiny muted">${tier ? `${TIER[Math.min(3, tier)]}${b.event ? '' : next ? ` · ${fmtN(v)} / ${fmtN(next)} for ${TIER[tier + 1]}` : ' · top tier'}` : `${C.esc(b.how)}${b.tiers ? ` · ${fmtN(v)} / ${fmtN(b.tiers[0])}` : ''}`}</span>
        ${pinned ? '<span class="lv-pin">Pinned</span>' : ''}</button>`;
    }).join('')}</div></div>`;
}

// ---- /locker ----
export async function pageLocker() {
  await Promise.all([ensureArt(), ensureCatalog()]);
  const me = await C.api('GET', '/progress/me');
  C.S.progress = me;
  const tab = new URLSearchParams(location.search).get('tab') || 'me';
  const owned = new Set(me.owned);
  const items = catalogItems();
  const tile = (it) => {
    const has = owned.has(it.id);
    const on = equippedId(me, it.slot) === it.id;
    const status = on ? '<span class="lk-tag on">Using</span>' : has ? '<span class="lk-tag">Owned</span>' : `<span class="lk-tag lock">${icon('lock', 12)} ${C.esc(unlockText(it.unlock, catalog))}</span>`;
    const can = has && !on && !it.pack;
    return `<button type="button" class="lk-item${on ? ' on' : ''}${has ? '' : ' locked'}" ${can ? `data-act="equip" data-id="${it.id}"` : !has && it.unlock?.points ? `data-act="toPrizes"` : 'aria-disabled="true"'} title="${C.esc(it.name)}">
      <span class="lk-pic">${itemArt(it)}</span><b>${C.esc(it.name)}</b>${status}</button>`;
  };
  const section = (title, sub, list) => `<div class="card stack"><div><h2>${title}</h2>${sub ? `<p class="small muted" style="margin:2px 0 0">${sub}</p>` : ''}</div><div class="lk-grid">${list.map(tile).join('')}</div></div>`;
  const bySlot = (slot) => items.filter((i) => i.slot === slot);
  let body = '';
  if (tab === 'me') {
    body = section('Avatars', 'Animated avatars show everywhere your picture does, games included.', bySlot('avatar'))
      + section('Frames', 'A ring around your avatar.', bySlot('frame'))
      + section('Titles', 'Shown under your name on your profile and at tables.', bySlot('title'));
  } else if (tab === 'tables') {
    body = section('Table themes', 'The host’s theme covers the whole table.', bySlot('table-theme'))
      + section('Card backs', 'Your own: everyone sees your cards with your back.', bySlot('card-back'))
      + section('Dice', 'Your own dice in any game that rolls them.', bySlot('dice'))
      + section('Pawns', 'Your own playing piece.', bySlot('pawn'));
  } else if (tab === 'casino') {
    body = me.casinoAllowed
      ? section('Casino felts', 'The first seat at a table picks the felt.', bySlot('casino-felt'))
        + section('Chip styles', 'Your chips on the felt.', bySlot('casino-chips'))
        + section('Shooter dice', 'The dice you throw at the craps tables.', bySlot('casino-dice'))
        + section('Casino card backs', 'Blackjack, baccarat and hold’em.', bySlot('casino-back'))
      : '<div class="card"><p class="muted" style="margin:0">The casino isn’t switched on for you.</p></div>';
  } else if (tab === 'games') {
    const installed = (C.games() || []).filter((g) => items.some((i) => i.slot === `game-${g.id}`));
    body = installed.map((g) => {
      const list = bySlot(`game-${g.id}`);
      return section(C.esc(g.name), C.esc(list[0]?.kind || ''), list);
    }).join('') || '<div class="card"><p class="muted" style="margin:0">No games here yet.</p></div>';
  } else if (tab === 'emotes') {
    body = section('Emote packs', 'Preset messages for game tables and the casino. No free typing, so they are safe for everyone.', bySlot('emotes'));
  }
  C.show(`<div class="lv-page">${headCard(me)}
    ${tabsHtml([['me', 'Avatar and frame'], ['tables', 'Game tables'], ['casino', 'Casino'], ['games', 'Every game'], ['emotes', 'Emotes']], tab, 'lkTab')}
    ${tab !== 'me' && tab !== 'emotes' ? '<p class="small muted" style="margin:0 0 12px">What you pick here is saved to your account and sent to every game. Each game shows its pieces as it adds support for them.</p>' : ''}
    <div class="stack">${body}</div></div>`, {
    lkTab: (el) => C.go(`/locker${el.dataset.tab === 'me' ? '' : `?tab=${el.dataset.tab}`}`, { replace: true }),
    equip: async (el) => {
      const r = await C.api('POST', '/progress/equip', { item: el.dataset.id });
      C.S.looks = { ...(C.S.looks || {}), [C.S.me.id]: r.look };
      if (C.S.progress) C.S.progress.look = r.look;
      C.renderTop();
      await pageLocker();
    },
    toPrizes: () => C.go('/prizes'),
  });
}

// ---- /prizes ----
let armed = null;
export async function pagePrizes() {
  await Promise.all([ensureArt(), ensureCatalog()]);
  const me = await C.api('GET', '/progress/me');
  C.S.progress = me;
  const owned = new Set(me.owned);
  const shop = catalogItems().filter((i) => i.unlock?.points && (me.casinoAllowed || !i.slot.startsWith('casino-')));
  const buyBtn = (id, cost, label = 'Get it') => {
    const can = me.points >= cost && !me.prizeOff;
    return `<button class="btn sm ${armed === id ? 'amber' : 'primary'}" data-act="buy" data-id="${id}" ${can ? '' : 'disabled'}>${armed === id ? `Tap again: ${fmtN(cost)} pts` : can ? label : `${fmtN(cost)} pts`}</button>`;
  };
  const chips = me.casinoAllowed ? `<div class="card stack"><div><h2>Casino chips</h2><p class="small muted" style="margin:2px 0 0">Moon Points turn into Paper Moon play chips. Chips can’t turn back into points.</p></div>
    <div class="lk-grid">${catalog.chipBundles.map((b) => `<div class="lk-item"><span class="lk-pic"><span class="lk-art">${artMod.ART['casino-chips:classic'] || ''}</span></span><b>${C.esc(b.name)}</b><span class="lk-tag">${fmtN(b.points)} pts</span>${buyBtn(b.id, b.points, 'Trade')}</div>`).join('')}</div></div>` : '';
  const groups = new Map();
  const groupOf = (it) => (it.slot.startsWith('game-') ? 'Game looks' : it.slot.startsWith('casino-') ? 'Casino looks' : ['title', 'emotes'].includes(it.slot) ? 'Titles and emotes' : 'Game tables');
  for (const k of ['Titles and emotes', 'Game tables', 'Casino looks', 'Game looks']) groups.set(k, []);
  for (const it of shop) groups.get(groupOf(it)).push(it);
  for (const [k, v] of groups) if (!v.length) groups.delete(k);
  C.show(`<div class="lv-page">${headCard(me)}
    <div class="section-head" style="margin-bottom:12px"><div><h1 style="font-size:30px">Paper Moon Prize Counter</h1>
      <p class="muted" style="margin:4px 0 0">Spend Moon Points you earned by playing. Points can’t be bought, and every prize is shown before you pick it. No surprises.</p></div></div>
    ${me.prizeOff ? '<div class="card"><p style="margin:0;font-weight:800">A parent switched the Prize Counter off for you. You still earn Moon Points and can spend them later.</p></div>' : ''}
    <div class="stack">${chips}
    ${[...groups].map(([name, list]) => `<div class="card stack"><h2>${C.esc(name)}</h2><div class="lk-grid">${list.map((it) => `<div class="lk-item${owned.has(it.id) ? ' on' : ''}"><span class="lk-pic">${itemArt(it)}</span><b>${C.esc(it.name)}</b><span class="tiny muted">${C.esc(it.slot.startsWith('game-') ? ((C.games() || []).find((g) => g.id === it.gameId)?.name || it.gameId) : slotLabel(it.slot))}</span>${owned.has(it.id) ? '<span class="lk-tag on">Owned</span>' : `<span class="lk-tag">${fmtN(it.unlock.points)} pts</span>${buyBtn(it.id, it.unlock.points)}`}</div>`).join('')}</div></div>`).join('')}
    </div></div>`, {
    buy: async (el) => {
      const id = el.dataset.id;
      if (armed !== id) { armed = id; await pagePrizes(); setTimeout(() => { if (armed === id) { armed = null; if (location.pathname === '/prizes') pagePrizes(); } }, 4000); return; }
      armed = null;
      const r = await C.api('POST', '/progress/buy', { item: id });
      C.toast(r.chips != null ? `Done! Your casino bank is ${fmtN(r.chips)} chips.` : 'Done! It’s in your Locker.', { ms: 4000 });
      if (C.S.progress) C.S.progress.points = r.points;
      C.renderTop();
      await pagePrizes();
    },
  });
}

// ---- Profile: level, title and badges on a player's page ----
export async function profileLevelHtml(userId) {
  await Promise.all([ensureArt(), ensureCatalog()]);
  const p = await C.api('GET', `/progress/players/${userId}`);
  const pinned = (p.look?.pinned || []).map((id) => catalog.badges.find((b) => b.id === id) || eventBadge(id)).filter(Boolean);
  const earned = Object.entries(p.badges).map(([id, tier]) => [catalog.badges.find((b) => b.id === id) || eventBadge(id), tier]).filter(([b]) => b);
  return `<div class="card lv-prof">
    <div class="row" style="gap:14px">${levelHex(p.level, 52)}<div><div style="font-size:22px;font-weight:800;font-family:Fredoka,sans-serif">Level ${p.level}${p.look?.title ? ` · ${C.esc(p.look.title)}` : ''}</div>
      <div class="lv-bar" style="width:220px"><span style="width:${pct(p.xpIn, p.xpNeed)}%"></span></div>
      <div class="tiny muted" style="font-weight:800">${fmtN(p.xpTotal)} XP · best streak ${p.stats.bestStreak} day${p.stats.bestStreak === 1 ? '' : 's'} · ${p.stats.quests} quest${p.stats.quests === 1 ? '' : 's'}</div></div></div>
    ${pinned.length ? `<div class="row lv-pinned">${pinned.map((b) => `<span class="lv-pinned-b">${badgeSvg(b, p.badges[b.id] || 3, 48)}<span><b>${C.esc(b.name)}</b><br><span class="tiny muted">${TIER[Math.min(3, p.badges[b.id] || 3)]}</span></span></span>`).join('')}</div>` : ''}
    ${earned.length ? `<div class="row" style="gap:4px"><span class="tiny muted" style="font-weight:800;margin-right:6px">All badges</span>${earned.map(([b, t]) => `<span title="${C.esc(b.name)} (${TIER[Math.min(3, t)]})">${badgeSvg(b, t, 30)}</span>`).join('')}</div>` : '<p class="tiny muted" style="margin:0">No badges yet.</p>'}
  </div>`;
}
function eventBadge(id) {
  const ev = catalog.events.find((e) => id.startsWith(e.id + '-'));
  return ev && { id, name: `${ev.name} ${id.slice(ev.id.length + 1)}`, icon: ev.icon, color: ev.color };
}

// ---- Family page: parent switch for a kid's Prize Counter ----
export async function familyPrizeState() {
  try { return (await C.api('GET', '/progress/family')).prizeOff; } catch { return {}; }
}

// Rank badges on the launcher's own pages, and the moment after a ranked game when your badge moves
// (docs/RANKS.md). Badges are looping pictures in /ranks: m-* small, b-* big with wings, s-* a still
// for people who turned motion down. Inside a game the same badges come from the game's rank-badge.ts.
import { playRankUp } from './turn-alerts.js';

let C = null; // { api, esc, go, postToGame }
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function initRanks(ctx) { C = ctx; }

/** Small badge picture on its own (beside a name). */
export function rankIcon(r, size = 26) {
  if (!r?.icon) return '';
  return `<img class="rk-i" src="${C.esc(still() ? r.still || r.icon : r.icon)}" width="${size}" height="${size}" alt="${C.esc(r.label)}" title="${C.esc(r.label)}">`;
}
/** Badge picture plus its name, for tables and cards. Unranked players get a plain chip. */
export function rankChip(r, size = 34) {
  if (!r.placed) return `<span class="rk-chip none" title="Finish ${r.placement.of} ranked games to get a rank">Unranked${r.placement.played ? ` · ${r.placement.played} of ${r.placement.of}` : ''}</span>`;
  return `<span class="rk-chip">${rankIcon(r, size)}<b>${C.esc(r.label)}</b></span>`;
}
/** The big badge with its name and points bar (profile, game page). */
export function rankHero(r, size = 132) {
  if (!r?.placed) return `<div class="rk-hero none"><div class="rk-empty" style="width:${size}px;height:${size}px">?</div><b>Unranked</b><span class="small muted">${r?.placement?.played || 0} of ${r?.placement?.of || 3} placement games</span></div>`;
  return `<div class="rk-hero"><img src="${C.esc(still() ? r.still : r.badge)}" width="${size}" height="${size}" alt=""><b>${C.esc(r.label)}</b>${bar(r)}</div>`;
}
const bar = (r) => (r.level
  ? `<span class="rk-bar" role="img" aria-label="${r.points} of 100 points"><i style="width:${r.points}%;background:${C.esc(r.color)}"></i></span><span class="small muted">${r.points} / 100 points</span>`
  : `<span class="small muted">${r.points} points</span>`);

// ---- Seasons ----
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });
/** Which season is on and when it ends, for the profile. */
export const seasonLine = (s) => `Season ${s.number}, ends ${day(s.endsOn)}. Then everyone drops one tier and keeps their best badges here.`;
/** Best badges from finished seasons, on the profile. */
export function pastSeasonsHtml(list) {
  if (!list?.length) return '';
  return `<div class="card" style="margin-bottom:18px"><h2>Past seasons</h2>
    <p class="small muted" style="margin:2px 0 12px">The best badge from each finished season, to keep.</p>
    <div class="rk-seasons">${list.map((s) => `<section><h3>Season ${s.season}</h3><div class="rk-past">
      ${s.overall ? `<div>${rankIcon(s.overall, 72)}<b>${C.esc(s.overall.label)}</b><span class="tiny muted">Overall</span></div>` : ''}
      ${s.games.map((g) => `<div>${rankIcon(g.rank, 56)}<b>${C.esc(g.rank.label)}</b><span class="tiny muted">${C.esc(g.game)}</span></div>`).join('')}</div></section>`).join('')}</div></div>`;
}
/** Once per device: a new season started and this player's ranks dropped a tier. */
export async function seasonNotice(userId) {
  const s = await C.api('GET', '/ranks/season').catch(() => null);
  if (!s?.last) return;
  const key = `fgl-season-${userId}`;
  try { if (Number(localStorage.getItem(key)) >= s.number) return; localStorage.setItem(key, String(s.number)); } catch { return; }
  const best = [...(s.last.overall ? [{ rank: s.last.overall, game: 'Overall' }] : []), ...s.last.games][0];
  document.querySelector('.rk-moment')?.remove();
  const el = document.createElement('div');
  el.className = 'rk-moment card-only';
  el.setAttribute('role', 'status');
  el.innerHTML = `<div class="rk-box"><span class="rk-game">Season ${s.number} · ends ${day(s.endsOn)}</span>
    <div class="rk-pic"><img src="${C.esc(still() ? best.rank.still : best.rank.badge)}" alt="" width="84" height="84"></div>
    <div class="rk-words"><h2>Season ${s.number} is here!</h2><p>You finished Season ${s.last.season} at ${C.esc(best.rank.label)}${best.game === 'Overall' ? ' overall' : ` in ${C.esc(best.game)}`}. That badge stays on your profile. Everyone starts one tier lower.</p>
      <a class="btn sm amber" href="/players/${Number(userId)}" data-x>See my badges</a></div>
    <button type="button" class="rk-x" data-x aria-label="Close">×</button></div>`;
  el.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) el.remove(); });
  document.body.appendChild(el);
}

// ---- After a ranked game ----
export function attachRanksSocket(s) {
  s.on('rank:update', (u) => {
    C.postToGame({ type: 'ranks' }); // the badges beside names in the game refresh
    setTimeout(() => moment(u), 1800); // let the game's own ending land first
  });
}

const TITLE = { placed: 'You got your rank!', 'tier-up': 'New tier!', 'level-up': 'Rank up!', 'level-down': 'Rank down', none: 'Rank points' };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Going up fills the screen; everything else is a card at the top that leaves by itself. */
async function moment(u, tries = 0) {
  // One celebration at a time: wait for the level-up card to be closed.
  if (document.querySelector('.lv-up') && tries < 60) { setTimeout(() => moment(u, tries + 1), 1000); return; }
  document.querySelector('.rk-moment')?.remove();
  const { before, after, delta, change } = u;
  const up = change === 'placed' || change === 'tier-up' || change === 'level-up';
  const el = document.createElement('div');
  el.className = `rk-moment ${up ? 'full' : 'card-only'}${change === 'tier-up' || change === 'placed' ? ' tier' : ''}`;
  el.style.setProperty('--rk', after.color);
  el.setAttribute('role', up ? 'dialog' : 'status');
  if (up) { el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', `${TITLE[change]} ${after.label}`); }
  const pic = (r) => (r.placed ? C.esc(still() ? r.still : r.badge) : '');
  const from = up && before.placed ? before : after;
  const placing = !after.placed;
  const sign = delta > 0 ? `+${delta}` : String(delta ?? '').replace('-', '−');
  const prize = u.reward ? `<p class="rk-prize">You earned the ${C.esc(u.reward.frame.name)} frame${u.reward.frames > 1 ? ' (and the ones below it)' : ''} and ${u.reward.points.toLocaleString('en-US')} Moon Points</p>` : '';
  el.innerHTML = `${up ? '<div class="rk-rays" aria-hidden="true"></div>' : ''}
    <div class="rk-box">
      <span class="rk-game">${C.esc(u.game)} · ranked</span>
      ${placing ? `<div class="rk-dots" aria-hidden="true">${Array.from({ length: after.placement.of }, (_, i) => `<i class="${i < after.placement.played ? 'on' : ''}"></i>`).join('')}</div>`
    : `<div class="rk-pic"><img src="${pic(from)}" alt="" width="240" height="240"></div>`}
      <div class="rk-words"><h2>${placing ? `Placement game ${after.placement.played} of ${after.placement.of}` : up ? TITLE[change] : C.esc(after.label)}</h2>
      ${placing ? `<p>${after.placement.of - after.placement.played} more ranked game${after.placement.of - after.placement.played === 1 ? '' : 's'} until you get your badge.</p>${prize}`
    : `${up ? `<p class="rk-name">${C.esc(from.label)}</p>` : change === 'level-down' ? `<p>Down from ${C.esc(before.label)}</p>` : ''}
      <div class="rk-line"><span class="rk-bar"><i style="width:${from === after && !up ? barAt(before, after) : from.points}%"></i></span>
        <span class="rk-pts"><b>${after.points}</b>${after.level ? ' / 100' : ' points'}${delta == null ? '' : ` <em class="${delta < 0 ? 'down' : 'up'}">${sign}</em>`}</span></div>${prize}`}</div>
      ${up ? '<button type="button" class="btn amber" data-x>Nice!</button>' : '<button type="button" class="rk-x" data-x aria-label="Close">×</button>'}
    </div>`;
  const close = () => { el.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', key);
  el.addEventListener('click', (e) => { if (e.target.closest('[data-x]') || (up && e.target === el)) close(); });
  document.body.appendChild(el);
  if (up) el.querySelector('[data-x]').focus();
  if (placing) { setTimeout(close, 8000); return; }
  const fill = el.querySelector('.rk-line .rk-bar i');
  await wait(500);
  if (!up) { fill.style.width = `${after.level ? after.points : 100}%`; setTimeout(close, 8000); return; }
  const tier = change !== 'level-up';
  // Fill the old level to the top, flash, and swap in the new badge.
  if (before.placed) {
    fill.style.width = '100%';
    await wait(still() ? 0 : 900);
    el.classList.add('burst');
    playRankUp(tier);
    await wait(still() ? 0 : 260);
    el.querySelector('.rk-pic img').src = pic(after);
    fill.style.transition = 'none'; fill.style.width = '0%';
    void fill.offsetWidth; fill.style.transition = '';
  } else { el.classList.add('burst'); playRankUp(tier); }
  el.querySelector('.rk-name').textContent = after.label;
  fill.style.width = `${after.level ? after.points : 100}%`;
}
/** Where the bar starts when the badge stays the same: the old points, or full when a level was lost. */
const barAt = (before, after) => (before.label === after.label ? before.points : 100);

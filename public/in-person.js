// Games played in real life (docs/IN_PERSON.md): log who played and how it ended, ranked or casual, the "did they
// get it right?" check another player answers, and the family's list of logged games with undo.
import { rankIcon } from './ranks.js';

let C = null; // { S, api, esc, av, go, toast, show, cover, renderTop }
export function initInPerson(ctx) { C = ctx; }
const esc = (v) => C.esc(v);

const P = {
  back: '<path d="M15 5l-7 7 7 7"/>', check: '<path d="M5 12.5l4.5 4.5L19 7"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 5H5c0 3 1 5 3.4 5M16 5h3c0 3-1 5-3.4 5M12 13v4M8.5 20h7M10 17h4"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 9h.01M15 15h.01M12 12h.01"/>', undo: '<path d="M9 7L4.5 11.5 9 16M5 11.5h9a5 5 0 0 1 0 10h-2"/>',
  edit: '<path d="M4 20l1-4L16.5 4.5l3 3L8 19z"/>', lock: '<rect x="5" y="10" width="14" height="10" rx="3"/><path d="M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10"/>',
  people: '<circle cx="9" cy="8" r="3.4"/><path d="M3 20c0-4 2.6-6 6-6s6 2 6 6M16 5.2a3.2 3.2 0 0 1 0 5.8M17.5 14.4c2.3.7 3.5 2.6 3.5 5.6"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
};
const ic = (n, s = 20, w = 2.4) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`;
/** Undo and delete take two taps. True on the second one. */
const sure = (el, text) => { if (el.dataset.sure) return true; el.dataset.sure = '1'; el.textContent = text; return false; };
const names = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const fmtScore = (v, unit) => (v == null ? '' : unit === 'dollars' ? `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US')}` : v.toLocaleString('en-US').replace('-', '−'));
const coverBox = (g, cls = '') => `<span class="ip-cover ${cls}" style="${esc(coverStyle(g))}">${g?.cover ? '' : ic('dice', 28)}</span>`;
const coverStyle = (g) => (g?.cover ? `background:${C.cover(g)}` : 'background:var(--ink)');
const dayText = (ms) => {
  const d = Math.round((new Date().setHours(12, 0, 0, 0) - new Date(ms).setHours(12, 0, 0, 0)) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `on ${new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d > 300 ? { year: 'numeric' } : {}) })}`;
};
const pill = (act, v, label, on) => `<button type="button" class="ip-pill" data-act="${act}" data-v="${esc(v)}" aria-pressed="${!!on}">${esc(label)}</button>`;

// ---------- the button in the top bar, and live updates ----------
let needs = 0;
/** "Log a game", or how many logged games are waiting on you. */
export function inPersonTopbar() {
  if (!C?.S.me || C.S.me.role === 'guest') return '';
  return needs ? `<a class="btn amber sm ip-top" href="/in-person?show=needs">${ic('check', 18, 3)}<span>${needs} to check</span></a>`
    : `<a class="btn amber sm ip-top" href="/in-person/new" aria-label="Log a game you played in person">${ic('edit', 18)}<span>Log a game</span></a>`;
}
export async function loadInPersonNeeds() {
  if (!C?.S.me || C.S.me.role === 'guest') { needs = 0; return; }
  try { needs = (await C.api('GET', '/in-person/waiting')).needs; } catch { /* keep the last count */ }
}
export function attachInPersonSocket(s) {
  s.on('in-person:update', async (u) => {
    await loadInPersonNeeds();
    C.renderTop();
    const here = location.pathname;
    if (here === `/in-person/${u.id}`) { if (u.kind === 'dropped') C.go('/in-person'); else pageInPersonGame(u.id).catch(() => {}); return; }
    if (here === '/in-person') pageInPerson().catch(() => {});
    const look = [{ label: 'Take a look', run: () => C.go(`/in-person/${u.id}`) }];
    const who = `<b>${esc(u.by || 'Someone')}</b>`;
    if (u.kind === 'confirm' && u.needsYou) C.toast(`${who} logged a ranked game of ${esc(u.title)}. Did they get it right?`, { ms: 15000, actions: look });
    else if (u.kind === 'issue' && u.needsYou) C.toast(`${u.mine ? 'Someone says something’s off in your' : `Players disagree about a`} ${esc(u.title)} game.`, { ms: 15000, actions: look });
    else if (u.kind === 'logged' && !u.mine) C.toast(`${who} logged a game of ${esc(u.title)} you played in person.`, { actions: look });
    else if ((u.kind === 'confirmed' || u.kind === 'settled') && u.mine) C.toast(`Your ${esc(u.title)} game counts now.`, { actions: look });
    else if (u.kind === 'timeout' && u.mine) C.toast(`Nobody confirmed your ${esc(u.title)} game, so it was saved as casual.`, { actions: look });
  });
}

// ---------- logging a game ----------
let D = null; // setup: games, people, badges
let F = null; // the form
const SHELVES = [['all', 'All'], ['board', 'Board'], ['card', 'Cards'], ['dice-tile', 'Dice and tiles'], ['two-player', 'Two player'], ['party', 'Party'], ['kids', 'Kids']];
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const blank = () => ({ step: 'game', edit: null, key: newKey(), game: null, title: '', find: '', shelf: 'all', who: [`u${C.S.me.id}`], guests: [], ranked: true, when: 'today', date: '',
  how: 'final', rounds: [{}], round: 0, scores: {}, order: [], winner: null, draw: false, teams: {}, teamWin: null, together: null });
const draftKey = () => `fgl-in-person-${C.S.me.id}`;
// A long game is scored round by round, so what's typed survives a locked phone or a closed tab for a day.
const saveDraft = () => { try { if (F && !F.edit && F.step !== 'game') localStorage.setItem(draftKey(), JSON.stringify({ at: Date.now(), F })); } catch { /* storage off */ } };
const dropDraft = () => { try { localStorage.removeItem(draftKey()); } catch { /* storage off */ } };
const readDraft = () => { try { const d = JSON.parse(localStorage.getItem(draftKey())); return d && Date.now() - d.at < 864e5 && d.F?.game ? d.F : null; } catch { return null; } };

const game = () => (F.game === 'other' ? { id: null, name: F.title.trim() || 'Another game', playsLike: 'Not in the launcher', ...D.other, canRank: false } : D.games.find((g) => g.id === F.game));
const person = (k) => {
  if (k[0] === 'g') return { key: k, name: k.slice(2), color: '#565B7A', guest: true };
  const u = D.people.find((p) => `u${p.id}` === k);
  return u && { ...u, key: k };
};
const roster = () => F.who.map(person).filter(Boolean);
const scoredGame = (g) => g.score === 'high' || g.score === 'low';
const howNow = () => { const g = game(); return scoredGame(g) ? (F.how === 'rounds' && !g.rounds ? 'final' : F.how) : g.score; };
const num = (v) => (/^-?\d+$/.test(String(v ?? '')) ? Number(v) : null);
const filled = () => F.rounds.filter((r, i) => i === 0 || F.who.some((k) => num(r[k]) != null));
function points(k) {
  if (howNow() === 'final') return num(F.scores[k]);
  const xs = F.rounds.map((r) => num(r[k])).filter((v) => v != null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) : null;
}
const teamOf = (k) => F.teams[k] ?? (F.who.indexOf(k) < Math.ceil(F.who.length / 2) ? 0 : 1);
/** Why this game can't be ranked, or ''. The server checks the same rules. */
function noRank() {
  const g = game();
  if (!g.id) return 'Games that aren’t in the launcher are always casual.';
  if (!g.canRank) return g.casualBecause || `${g.name} has no ranks.`;
  if (F.when === 'earlier') return 'Ranked games have to be logged by the next day.';
  const real = roster().filter((p) => !p.guest);
  if (real.length < 2) return 'Ranked needs two or more people with accounts.';
  if (g.score === 'teams' && new Set(real.map((p) => teamOf(p.key))).size < 2) return 'Ranked needs someone with an account on each team.';
  return '';
}
const isRanked = () => F.ranked && !noRank();
/** What's still missing before it can be saved, or ''. */
function missing() {
  const ks = F.who;
  switch (howNow()) {
    case 'final': return ks.every((k) => num(F.scores[k]) != null) ? '' : 'Fill in everyone’s score';
    case 'rounds': { const i = filled().findIndex((r) => ks.some((k) => num(r[k]) == null)); return i < 0 ? '' : `Finish round ${F.rounds.indexOf(filled()[i]) + 1}`; }
    case 'order': return F.order.length ? '' : 'Tap who finished first';
    case 'winner': return F.winner || F.draw ? '' : 'Pick who won';
    case 'teams': return new Set(ks.map(teamOf)).size < 2 ? 'Put players on both teams' : F.teamWin == null ? 'Pick the team that won' : '';
    default: return F.together == null ? 'Did you win or lose?' : '';
  }
}
const countOk = () => { const { min, max } = game().players; return F.who.length >= min && F.who.length <= max; };

export async function pageInPersonNew() {
  D = await C.api('GET', '/in-person/setup');
  const want = new URLSearchParams(location.search).get('game');
  F = blank();
  if (want && D.games.some((g) => g.id === want)) pickGame(want);
  render();
}
export async function pageInPersonEdit(id) {
  const [setup, { log }] = await Promise.all([C.api('GET', '/in-person/setup'), C.api('GET', `/in-person/${id}`)]);
  if (!log.can.edit) { C.go(`/in-person/${id}`, { replace: true }); return; }
  D = setup;
  // Everyone already in the game stays pickable, even if they aren't the editor's own friend.
  for (const p of log.players) if (p.id && !D.people.some((x) => x.id === p.id)) D.people.push({ id: p.id, name: p.name, color: p.color, kid: p.kid, tag: 'Player' });
  const keys = log.players.map((p) => (p.id ? `u${p.id}` : `g:${p.name}`));
  const byKey = (list) => Object.fromEntries(keys.map((k, i) => [k, String(list?.[i] ?? '')]));
  const n = log.input;
  F = { ...blank(), step: 'score', edit: log, game: log.gameId || 'other', title: log.title, who: keys, guests: keys.filter((k) => k[0] === 'g'), ranked: log.ranked, when: n.when, date: n.date || '',
    how: n.how, rounds: n.rounds ? n.rounds.map(byKey) : [{}], scores: n.scores ? byKey(n.scores) : {}, order: (n.order || []).map((i) => keys[i]),
    winner: n.how === 'winner' && n.winner != null ? keys[n.winner] : null, draw: !!n.draw, teams: n.teams ? Object.fromEntries(keys.map((k, i) => [k, n.teams[i]])) : {}, teamWin: n.how === 'teams' ? n.winner : null, together: n.together ?? null };
  render();
}
function pickGame(id) {
  const g = id === 'other' ? D.other : D.games.find((x) => x.id === id);
  const table = [...new Set([`u${C.S.me.id}`, ...D.lastTable.map((x) => `u${x}`)])];
  Object.assign(F, blank(), { step: 'who', game: id, find: F.find, shelf: F.shelf, how: g.rounds && id !== 'other' ? 'rounds' : 'final', who: table.length > 1 && table.length <= g.players.max ? table : table.slice(0, 1) });
}
const redraw = () => { saveDraft(); render(); };
const step = (s) => { F.step = s; redraw(); window.scrollTo(0, 0); };

function gameStep() {
  const q = F.find.trim().toLowerCase();
  const list = D.games.filter((g) => (F.shelf === 'all' || g.shelf === F.shelf) && (!q || `${g.name} ${g.playsLike}`.toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="ip-games" id="ipGames">${list.map((g) => `<button type="button" class="ip-game" data-act="pick" data-v="${esc(g.id)}">
      <span class="ip-cover" style="${esc(coverStyle(g))}"></span><span class="ip-game-t"><b>${esc(g.name)}</b><span class="muted">${esc(g.playsLike.replace(/^the /, ''))}</span>
      <span class="ip-tag ${g.canRank ? 'teal' : ''}">${g.canRank ? 'Ranked or casual' : 'Casual only'}</span></span></button>`).join('')}
    <button type="button" class="ip-game other" data-act="pick" data-v="other">${ic('plus', 26)}<b>Another game</b><span class="muted">Not in the launcher, casual only</span></button></div>`;
}
function whoStep() {
  const g = game();
  const why = noRank();
  const ranked = isRanked();
  const { min, max } = g.players;
  const all = [...D.people.map((p) => ({ ...p, key: `u${p.id}` })), ...F.guests.map(person)];
  const mode = (v, on, icon, name, text, off) => `<button type="button" class="ip-mode" data-act="mode" data-v="${v}" aria-pressed="${on}"${off ? ' disabled' : ''}><b>${ic(icon, 22)}${name}</b><span class="muted">${text}</span></button>`;
  return `${F.game === 'other' ? `<label class="field">What game was it?<input name="title" data-input="title" maxlength="40" placeholder="Monopoly, Spades, Cornhole" value="${esc(F.title)}"></label>` : ''}
    <section class="stack"><div class="ip-modes">${mode('ranked', ranked, 'trophy', 'Ranked', 'Counts toward your badge', !!why)}${mode('casual', !ranked, 'dice', 'Casual', 'History, wins and XP only')}</div>
      <p class="muted ip-note">${esc(why || (ranked ? `Moves everyone’s ${g.name} rank, just like an online game.` : 'Saved to everyone’s history. Nobody’s rank moves.'))}</p>
      ${ranked && g.ranked ? `<p class="ip-rules">Ranked rules: ${esc(g.ranked)}</p>` : ''}</section>
    <section class="stack"><div class="ip-h"><h2>Who played?</h2><b class="${countOk() ? 'muted' : 'ip-bad'}">${F.who.length} picked${min === max ? `, needs ${min}` : `, ${min} to ${max} can play`}</b></div>
      <div class="ip-people">${all.map((p) => { const on = F.who.includes(p.key); const r = p.guest ? null : D.badges[g.id]?.[p.id];
    return `<button type="button" class="ip-person" data-act="who" data-v="${esc(p.key)}" aria-pressed="${on}"${!on && F.who.length >= max ? ' disabled' : ''}>${C.av(p, 42)}<span class="ip-pn"><b>${esc(p.name)}</b><span class="muted">${p.guest ? 'Guest, no account' : esc(r?.placed ? r.label : p.tag)}</span></span>${r?.placed ? rankIcon(r, 38) : ''}<span class="ip-box">${on ? ic('check', 18, 3.4) : ''}</span></button>`; }).join('')}
      <form class="ip-guest" data-submit="guest"><input name="guest" maxlength="30" aria-label="Guest’s name" placeholder="Guest’s name" autocomplete="off"${F.who.length >= max ? ' disabled' : ''}><button class="btn sm soft" type="submit"${F.who.length >= max ? ' disabled' : ''}>${ic('plus', 18, 3)}Add guest</button></form></div></section>
    <section class="stack"><h2>When was it?</h2><div class="ip-pills">${[['today', 'Today'], ['yesterday', 'Yesterday'], ['earlier', 'Earlier']].map(([v, l]) => pill('when', v, l, F.when === v)).join('')}
      ${F.when === 'earlier' ? `<input type="date" class="ip-date" data-change="date" aria-label="The day you played" value="${esc(F.date)}" max="${new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10)}">` : ''}</div></section>`;
}
function scoreStep() {
  const g = game();
  const h = howNow();
  const ps = roster();
  const out = [];
  if (scoredGame(g)) out.push(`<div class="ip-pills" role="group" aria-label="How to enter scores">${[...(g.rounds ? [['rounds', 'By round']] : []), ['final', 'Final score'], ['order', 'Order only']].map(([v, l]) => pill('how', v, l, h === v)).join('')}</div>`);
  if (h === 'rounds') out.push(`<div class="ip-pills"><b>Round</b>${F.rounds.map((_, i) => pill('round', i, String(i + 1), i === F.round)).join('')}<button type="button" class="ip-pill dash" data-act="addRound">${ic('plus', 16, 3)}Next round</button></div>`);
  if (h === 'rounds' || h === 'final') {
    const minus = g.unit !== 'dollars' && (g.score === 'low' || g.rounds);
    out.push(`<form class="card ip-scores" data-submit="next"><div class="ip-sh muted"><span>${h === 'rounds' ? `Round ${F.round + 1}` : g.unit === 'dollars' ? 'Final cash' : 'Final score'}</span>${h === 'rounds' ? '<span class="ip-total">Total</span>' : ''}</div>
      ${ps.map((p, i) => `<div class="ip-sr">${C.av(p, 40)}<label for="ips${i}">${esc(p.name)}</label>
        ${minus ? `<button type="button" class="ip-minus" data-act="minus" data-v="${esc(p.key)}" aria-label="Make ${esc(p.name)}’s score minus or plus" title="Plus or minus">±</button>` : ''}
        <input id="ips${i}" data-input="score" data-k="${esc(p.key)}" inputmode="numeric" autocomplete="off" enterkeyhint="next" placeholder="0" class="${g.unit === 'dollars' ? 'wide' : ''}" value="${esc((h === 'final' ? F.scores : F.rounds[F.round])[p.key] ?? '')}" aria-label="${esc(p.name)}, ${h === 'rounds' ? `round ${F.round + 1}` : 'final score'}">
        ${h === 'rounds' ? `<b class="ip-total" data-total="${esc(p.key)}"></b>` : ''}</div>`).join('')}<button type="submit" class="sr-only" tabindex="-1">Next</button></form><p class="ip-over" id="ipOver" hidden></p>`);
  }
  if (h === 'order') out.push(`<p class="muted ip-note">Tap people in the order they finished. Only know the winner? Tap just them and everyone else shares second.</p><div class="stack">${ps.map((p) => { const i = F.order.indexOf(p.key);
    return `<button type="button" class="ip-person big" data-act="order" data-v="${esc(p.key)}" aria-pressed="${i >= 0}"><span class="ip-medal m${i + 1}">${i >= 0 ? i + 1 : ''}</span>${C.av(p, 40)}<span class="ip-pn"><b>${esc(p.name)}</b></span></button>`; }).join('')}</div>`);
  if (h === 'winner') out.push(`<div class="ip-duel">${ps.map((p) => `<button type="button" data-act="winner" data-v="${esc(p.key)}" aria-pressed="${F.winner === p.key}">${C.av(p, 84)}<b>${esc(p.name)}</b><span>${F.winner === p.key ? 'Winner' : '&nbsp;'}</span></button>`).join('')}</div>
    ${g.draws ? `<button type="button" class="ip-wide" data-act="draw" aria-pressed="${F.draw}">It was a draw</button>` : ''}`);
  if (h === 'teams') out.push(`<p class="muted ip-note">Tap a name to move them to the other team.</p><div class="ip-duel">${[0, 1].map((t) => `<div class="ip-team${F.teamWin === t ? ' on' : ''}"><h3>Team ${t ? 'B' : 'A'}</h3>${ps.filter((p) => teamOf(p.key) === t).map((p) => `<button type="button" class="ip-swap" data-act="swap" data-v="${esc(p.key)}">${C.av(p, 32)}<b>${esc(p.name)}</b></button>`).join('')}
    <button type="button" class="btn dark sm" data-act="teamWin" data-v="${t}" aria-pressed="${F.teamWin === t}">${F.teamWin === t ? 'Winners' : 'This team won'}</button></div>`).join('')}</div>`);
  if (h === 'together') out.push(`<div class="ip-duel">${[[1, 'We won'], [0, 'We lost']].map(([v, l]) => `<button type="button" data-act="together" data-v="${v}" aria-pressed="${F.together === !!v}"><b>${l}</b></button>`).join('')}</div>`);
  return out.join('');
}
function standingsHtml() {
  const g = game();
  if (!['final', 'rounds'].includes(howNow())) return '';
  const lead = roster().map((p) => ({ p, v: points(p.key) })).filter((x) => x.v != null).sort((a, b) => (g.score === 'low' ? a.v - b.v : b.v - a.v));
  if (!lead.length) return '';
  const top = Math.max(1, ...lead.map((x) => Math.abs(x.v)));
  return `<h3>Standings</h3>${lead.map((x) => `<div class="ip-st"><span>${1 + lead.filter((y) => (g.score === 'low' ? y.v < x.v : y.v > x.v)).length}</span><b>${esc(x.p.name)}</b><b>${fmtScore(x.v, g.unit)}</b><i><i style="width:${Math.max(5, Math.round((Math.abs(x.v) / top) * 100))}%;background:${esc(x.p.color)}"></i></i></div>`).join('')}`;
}
/** Totals, standings and the Save button, without redrawing the box someone is typing in. */
function refreshScores() {
  const g = game();
  for (const el of document.querySelectorAll('[data-total]')) el.textContent = fmtScore(points(el.dataset.total) ?? 0, g.unit);
  const side = document.getElementById('ipStand');
  if (side) { side.innerHTML = standingsHtml(); side.hidden = !side.innerHTML; }
  const over = document.getElementById('ipOver');
  if (over) {
    const hit = g.endsAt && howNow() === 'rounds' ? roster().find((p) => (points(p.key) ?? 0) >= g.endsAt) : null;
    over.hidden = !hit;
    over.textContent = hit ? `${hit.name} reached ${g.endsAt}, so the game is over once this round is in.` : '';
  }
  const btn = document.getElementById('ipSave');
  if (btn) { const m = missing(); btn.disabled = !!m; btn.textContent = m || (F.edit?.can.settle ? 'Settle it with these scores' : isRanked() ? 'Send for a quick check' : 'Save the game'); }
}
function render() {
  const g = F.step === 'game' ? null : game();
  const at = ['game', 'who', 'score'].indexOf(F.step);
  const title = { game: 'What did you play?', who: 'Ranked or casual?', score: g && { low: 'Lowest score wins', high: g.unit === 'dollars' ? 'Most money wins' : 'Highest score wins', order: 'Who finished where?', winner: 'Who won?', teams: 'Which team won?', together: 'Did you win together?' }[howNow() === 'order' ? 'order' : g.score] }[F.step];
  const draft = F.step === 'game' ? readDraft() : null;
  const body = F.step === 'game' ? gameStep() : F.step === 'who' ? whoStep() : scoreStep();
  const tooFew = F.step === 'who' && g.players.min - F.who.length;
  const need = F.step !== 'who' ? '' : F.game === 'other' && !F.title.trim() ? 'Name the game' : tooFew > 0 ? `Pick ${tooFew} more` : !countOk() ? 'Too many players' : F.when === 'earlier' && !F.date ? 'Pick the day' : '';
  C.show(`<div class="ip ${F.step}">
    <div class="ip-head">${F.step === 'game' ? '' : `<button type="button" class="ip-back" data-act="back" aria-label="Back">${ic('back', 22, 3)}</button>`}<h1>${title}</h1>
      <div class="ip-steps" role="img" aria-label="Step ${at + 1} of 3">${[0, 1, 2].map((i) => `<i class="${i <= at ? 'on' : ''}"></i>`).join('')}</div></div>
    ${F.step === 'game' ? `${draft ? `<div class="ip-draft"><span><b>You were scoring ${esc(draft.game === 'other' ? draft.title || 'a game' : D.games.find((x) => x.id === draft.game)?.name || 'a game')}</b><br><span class="small">Your scores are still here.</span></span><button type="button" class="btn amber sm" data-act="resume">Keep going</button><button type="button" class="btn ghost-light sm" data-act="forget">Start over</button></div>` : ''}
      <input type="search" class="ip-find" data-input="find" aria-label="Find a game" placeholder="Low Tide, or the name on the box" value="${esc(F.find)}">
      <div class="ip-pills slide" role="group" aria-label="Kind of game">${SHELVES.map(([v, l]) => pill('shelf', v, l, F.shelf === v)).join('')}</div>${body}<p style="margin:22px 0 0"><a href="/in-person">See the games your family has logged</a></p>`
    : `<div class="ip-cols"><div class="ip-main">${body}
        <div class="ip-foot">${F.step === 'who' ? `<button type="button" class="btn primary" id="ipNext" data-act="toScore"${need ? ' disabled' : ''}>${need || 'Next: scores'}</button>` : '<button type="button" class="btn primary" id="ipSave" data-act="save"></button>'}</div></div>
      <aside class="card ip-side">${g.cover ? `<span class="ip-cover" style="${esc(coverStyle(g))}"></span>` : ''}<div class="ip-side-b"><div class="ip-h"><div><h2>${esc(g.name)}</h2><span class="muted small">${g.id ? `Plays like ${esc(g.playsLike)}` : 'Not in the launcher'}</span></div><span class="ip-tag ${isRanked() ? 'ink' : ''}">${isRanked() ? 'Ranked' : 'Casual'}</span></div>
        <p style="margin:0"><b>${esc(names(roster().map((p) => p.name)))}</b></p><div id="ipStand" class="ip-stand" hidden></div></div></aside></div>`}</div>`, formHandlers);
  if (F.step === 'score') refreshScores();
}
const toggle = (list, k) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);
const formHandlers = {
  find: (el) => { F.find = el.value; document.getElementById('ipGames').outerHTML = gameStep(); },
  shelf: (el) => { F.shelf = el.dataset.v; render(); },
  pick: (el) => { pickGame(el.dataset.v); step('who'); },
  resume: () => { F = { ...blank(), ...readDraft() }; F.who = F.who.filter((k) => person(k)); step('score'); },
  forget: () => { dropDraft(); render(); },
  back: () => { if (F.edit && F.step === 'who') { C.go(`/in-person/${F.edit.id}`); return; } step(F.step === 'score' ? 'who' : 'game'); },
  title: (el) => { const was = !F.title.trim(); F.title = el.value; saveDraft(); if (was !== !F.title.trim()) { const pos = el.selectionStart; render(); const again = document.querySelector('[data-input="title"]'); again.focus(); again.setSelectionRange(pos, pos); } },
  mode: (el) => { F.ranked = el.dataset.v === 'ranked'; redraw(); },
  who: (el) => {
    const k = el.dataset.v;
    F.who = toggle(F.who, k); F.order = F.order.filter((x) => F.who.includes(x)); F.teams = {}; F.teamWin = null;
    if (!F.who.includes(F.winner)) F.winner = null;
    redraw();
  },
  guest: (f) => {
    const name = String(f.guest || '').replace(/\s+/g, ' ').trim();
    if (!name) return;
    const k = `g:${name}`;
    if (F.guests.some((x) => x.toLowerCase() === k.toLowerCase())) throw new Error(`${name} is already on the list.`);
    F.guests.push(k); F.who.push(k); F.teams = {};
    redraw();
  },
  when: (el) => { F.when = el.dataset.v; redraw(); },
  date: (el) => { F.date = el.value; redraw(); },
  toScore: () => step('score'),
  how: (el) => { F.how = el.dataset.v; redraw(); },
  round: (el) => { F.round = Number(el.dataset.v); redraw(); },
  addRound: () => { F.rounds.push({}); F.round = F.rounds.length - 1; redraw(); document.getElementById('ips0')?.focus(); },
  score: (el) => {
    const v = el.value.replace(/[−–]/g, '-').replace(/[^\d-]/g, '').replace(/(?!^)-/g, '').slice(0, 9);
    if (v !== el.value) el.value = v;
    (howNow() === 'final' ? F.scores : F.rounds[F.round])[el.dataset.k] = v;
    saveDraft(); refreshScores();
  },
  minus: (el) => { const box = el.parentElement.querySelector('input'); box.value = box.value.startsWith('-') ? box.value.slice(1) : `-${box.value}`; formHandlers.score(box); box.focus(); },
  // The keyboard's Next key walks down the list instead of sending.
  next: () => { const xs = [...document.querySelectorAll('.ip-scores input')]; const i = xs.indexOf(document.activeElement); (xs[i + 1] || xs[i])?.[xs[i + 1] ? 'focus' : 'blur'](); },
  order: (el) => { const i = F.order.indexOf(el.dataset.v); F.order = i >= 0 ? F.order.slice(0, i) : [...F.order, el.dataset.v]; redraw(); },
  winner: (el) => { F.winner = el.dataset.v; F.draw = false; redraw(); },
  draw: () => { F.draw = !F.draw; F.winner = null; redraw(); },
  swap: (el) => {
    const all = Object.fromEntries(F.who.map((k) => [k, teamOf(k)]));
    const k = el.dataset.v; const mine = all[k];
    // Even teams stay even: someone from the other side comes back.
    const other = F.who.filter((x) => all[x] !== mine); const size = F.who.length - other.length;
    all[k] = 1 - mine; if (other.length >= size && other.length) all[other[0]] = mine;
    F.teams = all; redraw();
  },
  teamWin: (el) => { F.teamWin = Number(el.dataset.v); redraw(); },
  together: (el) => { F.together = el.dataset.v === '1'; redraw(); },
  save: async (el) => {
    el.disabled = true;
    const ks = F.who; const h = howNow();
    const body = { key: F.key, gameId: F.game === 'other' ? null : F.game, title: F.title.trim(), ranked: isRanked(), when: F.when, date: F.date, how: h,
      players: ks.map((k) => (k[0] === 'g' ? { guest: k.slice(2) } : { id: Number(k.slice(1)) })),
      scores: ks.map((k) => num(F.scores[k])), rounds: filled().map((r) => ks.map((k) => num(r[k]))), order: F.order.map((k) => ks.indexOf(k)),
      winner: h === 'teams' ? F.teamWin : ks.indexOf(F.winner), draw: F.draw, teams: ks.map(teamOf), together: F.together };
    try {
      const { log } = F.edit ? await C.api('PUT', `/in-person/${F.edit.id}`, body) : await C.api('POST', '/in-person', body);
      if (!F.edit) dropDraft();
      C.go(`/in-person/${log.id}`, { replace: !!F.edit });
    } catch (e) { C.toast(esc(e.message), { error: true }); refreshScores(); }
  },
};

// ---------- one logged game ----------
function headline(g) {
  const won = g.players.filter((p) => p.won);
  if (g.input.how === 'together') return g.input.together ? 'You won together' : 'You lost together';
  if (g.input.draw) return 'It’s a draw';
  return `${names(won.map((p) => p.name))} ${won.length > 1 && g.input.how !== 'teams' ? 'tied' : 'won'}`;
}
const byPlace = (g) => [...g.players].sort((a, b) => a.place - b.place || a.seat - b.seat);
const medal = (g, p) => (g.input.how === 'together' ? '' : `<span class="ip-medal m${p.place}">${p.place}</span>`);
const resultRows = (g) => `<div class="card ip-list">${byPlace(g).map((p) => `<div class="ip-sr">${medal(g, p)}${C.av(p, 40)}<b class="ip-pn">${esc(p.name)}${p.id === C.S.me.id ? ' (you)' : ''}</b><b class="ip-big">${p.score != null ? fmtScore(p.score, g.unit) : g.input.how === 'together' || g.input.draw ? '' : p.won ? 'Won' : ''}</b></div>`).join('')}</div>`;

export async function pageInPersonGame(id) {
  const { log: g } = await C.api('GET', `/in-person/${id}`);
  if (location.pathname !== `/in-person/${id}`) return;
  const ago = dayText(g.playedAt);
  const by = g.loggedBy ? (g.loggedBy.id === C.S.me.id ? 'you' : g.loggedBy.name) : 'someone';
  const refresh = () => pageInPersonGame(id);
  const act = (method, path, body) => async (el) => {
    if (el?.disabled !== undefined) el.disabled = true;
    try { await C.api(method, `/in-person/${id}${path}`, body); await loadInPersonNeeds(); C.renderTop(); await refresh(); } catch (e) { C.toast(esc(e.message), { error: true }); if (el) el.disabled = false; }
  };
  const h = {
    yes: act('POST', '/confirm', {}), casual: act('POST', '/casual', {}), settle: act('POST', '/settle', {}), undo: (el) => sure(el, 'Tap again to undo') && act('POST', '/undo', {})(el), restore: act('POST', '/restore', {}),
    off: () => { document.getElementById('ipAsk').hidden = true; document.getElementById('ipOff').hidden = false; window.scrollTo(0, 0); },
    notOff: refresh,
    issue: (el) => act('POST', '/issue', { kind: el.dataset.v })(el),
    pins: () => { document.getElementById('ipPins').hidden = false; document.querySelector('#ipPins input').focus(); },
    pin: async (f) => { await C.api('POST', `/in-person/${id}/confirm`, { userId: Number(f.userId), pin: f.pin }); await loadInPersonNeeds(); C.renderTop(); await refresh(); },
    drop: async (el) => { if (!sure(el, 'Tap again to delete it')) return; try { await C.api('DELETE', `/in-person/${id}`); await loadInPersonNeeds(); C.renderTop(); C.go('/in-person', { replace: true }); } catch (e) { C.toast(esc(e.message), { error: true }); } },
    again: async () => {
      D = await C.api('GET', '/in-person/setup');
      const n = { ...blank(), step: 'score', game: g.gameId || 'other', title: g.gameId ? '' : g.title, who: g.players.map((p) => (p.id ? `u${p.id}` : `g:${p.name}`)), ranked: g.ranked, how: g.input.how, teams: g.input.teams ? Object.fromEntries(g.players.map((p, i) => [p.id ? `u${p.id}` : `g:${p.name}`, g.input.teams[i]])) : {} };
      history.pushState(null, '', '/in-person/new');
      F = n; F.guests = F.who.filter((k) => k[0] === 'g'); F.who = F.who.filter((k) => person(k));
      C.renderTop(); step('score');
    },
  };
  const wrap = (inner) => `<div class="ip ip-one"><a class="back" href="/in-person">&larr; In-person games</a>${inner}</div>`;
  const banner = g.cover ? `<span class="ip-cover ip-banner" style="${esc(coverStyle(g))}"></span>` : '';
  const link = (a, label, cls = '') => `<button type="button" class="btn link ${cls}" data-act="${a}">${label}</button>`;
  const editBtn = `<a class="btn outline" href="/in-person/${id}/edit">${ic('edit')}Fix it</a>`;

  if (g.status === 'waiting' && g.can.confirm) {
    C.show(wrap(`${banner}<div id="ipAsk" class="stack"><h1>Did ${esc(g.loggedBy?.name || 'they')} get this right?</h1><p class="muted ip-note">${esc(g.title)}, played in person ${ago}</p>${resultRows(g)}
        <p class="ip-ink"><b>Ranked game.</b> When you say yes, everyone’s ${esc(g.title)} rank moves.</p>
        <div class="ip-foot"><button type="button" class="btn primary" data-act="yes">${ic('check', 22, 3.2)}Yes, that’s right</button><button type="button" class="btn soft" data-act="off">Something’s off</button></div></div>
      <div id="ipOff" class="stack" hidden><h1>What’s off?</h1>${[['score', 'edit', 'A score is wrong'], ['people', 'people', 'Someone is missing or wasn’t there'], ['casual', 'dice', 'We were playing casual']].map(([v, i, l]) => `<button type="button" class="ip-wide left" data-act="issue" data-v="${v}">${ic(i)}${l}</button>`).join('')}${link('notOff', 'Back')}</div>`), h);
    return;
  }
  if (g.status === 'waiting' || g.status === 'dispute') {
    const dispute = g.status === 'dispute';
    const pins = g.players.filter((p) => p.hasPin && p.id !== g.loggedBy?.id);
    const hours = Math.max(1, Math.round((g.confirmBy - Date.now()) / 36e5));
    C.show(wrap(`${banner}<div class="stack"><h1>${dispute ? 'Players don’t agree yet' : g.can.pin ? 'Almost done' : 'Waiting for a yes'}</h1>
      <p class="ip-note">${dispute ? `<b>${esc(g.issue?.by || 'A player')} says: ${esc(g.issue?.text || 'something’s off')}.</b> No ranks move until it’s sorted out. ${g.can.settle ? 'You can settle it: fix the scores, or keep them as they are.' : g.can.edit ? 'Fix it and send it again. If you can’t agree, a parent who didn’t log it can settle it.' : 'Whoever logged it can fix it, or a parent can settle it.'}`
    : `Ranks move as soon as <b>one other player</b> says the scores are right. If nobody answers in ${hours} hour${hours === 1 ? '' : 's'}, it saves as casual.`}</p>
      <p class="muted ip-note">${esc(g.title)}, played in person ${ago}. Logged by ${esc(by)}.</p>${resultRows(g)}
      ${g.can.pin && pins.length ? `<button type="button" class="btn outline" data-act="pins">${ic('lock')}Confirm on this phone with a PIN</button>
        <form id="ipPins" class="card stack" data-submit="pin" hidden><label class="field">Who’s confirming?<select name="userId">${pins.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
        <label class="field">Their PIN<input class="pin-input" type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required autocomplete="off"></label><p class="form-error" role="alert"></p><button class="btn primary" type="submit">Yes, that’s right</button></form>` : ''}
      ${g.can.edit ? `<div class="row">${editBtn}${g.can.settle ? '<button type="button" class="btn primary" data-act="settle">Keep it as it is</button>' : ''}</div><div class="row">${link('casual', 'Save as casual now')}${link('drop', 'Delete it', 'ip-bad')}</div>` : ''}</div>`), h);
    return;
  }
  if (g.status === 'undone') {
    C.show(wrap(`<div class="stack"><h1>This game was undone</h1><p class="ip-note">${esc(g.undoneBy || 'Someone')} took it out. The rank points and XP it moved were given back.</p><p class="muted ip-note">${esc(g.title)}, played in person ${ago}</p>${resultRows(g)}${g.can.restore ? `<button type="button" class="btn outline" data-act="restore">Put it back</button>` : ''}</div>`), h);
    return;
  }
  const sub = g.ranked ? `Ranked game.${g.confirmedBy ? ` ${esc(g.confirmedBy)} confirmed it.` : ''}` : `Casual game, so ranks stay put.${g.whyCasual ? ` ${esc(g.whyCasual)}.` : ''}`;
  C.show(wrap(`<div class="ip-done"><h1>${esc(headline(g))}</h1><p>${esc(g.title)}, played in person ${ago}. ${sub}</p>
    <div class="ip-out">${byPlace(g).map((p) => { const m = p.move; const d = m?.delta;
    return `<div class="ip-sr">${medal(g, p)}${C.av(p, 38)}<span class="ip-pn"><b>${esc(p.name)}</b><span>${[p.score != null ? fmtScore(p.score, g.unit) : '', p.guest ? 'Guest' : p.xp ? `+${p.xp} XP` : ''].filter(Boolean).join(' · ')}</span></span>
      ${m ? (m.after.placed ? `${rankIcon(m.after, 42)}<span class="ip-rk"><b>${esc(m.after.label)}</b><i><i style="width:${m.after.level ? m.after.points : 100}%;background:${esc(m.after.color)}"></i></i></span><b class="ip-d">${d == null ? '' : d < 0 ? `−${-d}` : `+${d}`}</b>` : `<span class="ip-rk"><b>Placement ${m.after.placement.played} of ${m.after.placement.of}</b></span>`) : ''}</div>`; }).join('')}</div>
    <div class="row ip-acts"><button type="button" class="btn amber" data-act="again">Play again</button><a class="btn ghost-light" href="/in-person/new">Log another</a>${g.can.undo ? `<button type="button" class="btn ghost-light" data-act="undo">${ic('undo', 18)}Undo</button>` : ''}</div></div>`), h);
}

// ---------- the family's list ----------
const STATUS = { waiting: ['Waiting for a yes', 'wait'], dispute: ['Needs settling', 'bad'], saved: ['Counted', 'ok'], undone: ['Undone', ''] };
export async function pageInPerson() {
  const filter = new URLSearchParams(location.search).get('show') || 'all';
  const d = await C.api('GET', `/in-person?filter=${encodeURIComponent(filter)}`);
  if (location.pathname !== '/in-person') return;
  const line = (g) => (g.input.how === 'together' ? `${names(g.players.map((p) => p.name))} ${g.input.together ? 'won' : 'lost'} together`
    : g.players.length === 2 && g.players.every((p) => p.score == null) ? (g.input.draw ? `${names(g.players.map((p) => p.name))} drew` : `${byPlace(g)[0].name} beat ${byPlace(g)[1].name}`)
      : byPlace(g).map((p) => `${p.name}${p.score != null ? ` ${fmtScore(p.score, g.unit)}` : ''}`).join(', '));
  const row = (g) => {
    const [text, cls] = g.needsMe ? ['Needs you', 'bad'] : STATUS[g.status];
    return `<div class="ip-row${g.status === 'undone' ? ' gone' : ''}"><a href="/in-person/${g.id}" class="ip-row-a">${coverBox(g)}<span class="ip-pn"><b class="ip-gn">${esc(g.title)}</b><b>${esc(line(g))}</b>
      <span class="muted small">Played ${dayText(g.playedAt)}${g.loggedBy ? `, logged by ${esc(g.loggedBy.name)}` : ''}${g.status === 'dispute' && g.issue ? `. ${esc(g.issue.by || 'A player')}: ${esc(g.issue.text)}` : g.status === 'saved' && g.confirmedBy ? `. ${esc(g.confirmedBy)} confirmed` : ''}</span></span></a>
      <span class="ip-tag ${g.ranked ? 'ink' : ''}">${g.ranked ? 'Ranked' : 'Casual'}</span><span class="ip-tag ${cls}">${text}</span>
      <span class="ip-row-b">${g.needsMe ? `<a class="btn amber sm" href="/in-person/${g.id}">Take a look</a>` : g.can.undo ? `<button type="button" class="btn soft sm" data-act="undo" data-v="${g.id}">${ic('undo', 17)}Undo</button>` : g.can.restore ? `<button type="button" class="btn soft sm" data-act="restore" data-v="${g.id}">Put back</button>` : ''}</span></div>`;
  };
  const change = (what) => async (el) => { if (what === 'undo' && !sure(el, 'Tap again')) return; el.disabled = true; try { await C.api('POST', `/in-person/${el.dataset.v}/${what}`, {}); } catch (e) { C.toast(esc(e.message), { error: true }); } await pageInPerson(); };
  const empty = { needs: 'Nothing needs you right now.', waiting: 'No games are waiting for a yes.' }[filter] || 'No games logged yet. Played something at the kitchen table? Log it and it counts.';
  C.show(`<div class="ip"><div class="ip-head"><h1>In-person games</h1><a class="btn primary" href="/in-person/new">${ic('edit')}Log a game</a></div>
    <div class="ip-pills slide" role="group" aria-label="Which games">${[['all', 'All'], ['needs', `Needs you${d.needs ? ` (${d.needs})` : ''}`], ['waiting', `Waiting${d.waiting ? ` (${d.waiting})` : ''}`], ['ranked', 'Ranked'], ['casual', 'Casual']].map(([v, l]) => pill('filter', v, l, v === filter)).join('')}</div>
    ${d.games.length ? `<div class="card ip-rows" id="ipRows">${d.games.map(row).join('')}</div>` : `<div class="card"><p class="muted" style="margin:0">${empty}</p></div>`}
    ${d.more ? '<button type="button" class="btn soft" data-act="more" style="align-self:center">Show older games</button>' : ''}
    <p class="muted ip-note">Undo takes a game out of everyone’s history and gives back the rank points and XP it moved. Whoever logged a game can undo it for 24 hours. Parents can any time.</p></div>`, {
    filter: (el) => C.go(el.dataset.v === 'all' ? '/in-person' : `/in-person?show=${el.dataset.v}`, { replace: true }),
    undo: change('undo'), restore: change('restore'),
    more: async (el) => {
      el.disabled = true;
      const next = await C.api('GET', `/in-person?filter=${encodeURIComponent(filter)}&before=${d.games[d.games.length - 1].id}`);
      d.games.push(...next.games);
      document.getElementById('ipRows').insertAdjacentHTML('beforeend', next.games.map(row).join(''));
      el.disabled = false; if (!next.more) el.remove();
    },
  });
}

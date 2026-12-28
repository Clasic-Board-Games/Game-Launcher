// Open brackets (docs/TOURNAMENTS.md): a bracket a grown-up makes for anything (cornhole, a cook-off,
// a spelling bee, a family vote), any size. The builder with its live estimate, the big bracket viewer
// (finished rounds fold away, search, zoom, mini-map), groups, Swiss and heats, the event desk with
// courts and a queue, the scorekeeper page (/k/<token>, no account) and the public page (/b/<code>).
import { K } from './cups.js';

let C = null;
export function initOpen(ctx) {
  C = ctx;
  K.openTvBody = (v) => mainHtml(v, { dark: true, readonly: true });
  K.bowlProgress = bowlProgress;
  document.addEventListener('input', (e) => {
    const f = e.target.closest?.('form.ob-bowlf'); if (f) syncBowl(f);
    if (e.target.matches?.('[data-change=obPins]')) document.getElementById(`pt${e.target.dataset.id}`).textContent = e.target.value === '' ? '' : String(Number(e.target.value) + Number(e.target.dataset.hcp));
  });
}
const esc = (v) => C.esc(v);

export const OPEN_FORMAT = {
  single: 'Single elimination', double: 'Double elimination', robin: 'Round robin', swiss: 'Swiss',
  groups: 'Groups then knockout', heats: 'Heats and final', score: 'Leaderboard',
};
const FORMAT_HELP = {
  single: 'Lose once and you are out. Quickest.',
  double: 'Out after two losses. Fairer, about twice as long.',
  robin: 'Everyone plays everyone. Best for small groups.',
  swiss: 'A set number of rounds, paired by record. Great for big fields.',
  groups: 'Small groups first, then the best go to a bracket.',
  heats: 'Races and contests with more than 2 at once.',
  score: 'Everyone gets a score each round (judges, times, points). Highest total wins.',
};
const WIN = { pick: 'Tap who won', score: 'Scores', sets: 'Best of sets', bowl: 'Bowling', vote: 'Family vote' };
const WIN_HELP = {
  pick: 'Just say who won.', score: 'Type the score, like 21 to 17.', sets: 'Games or sets, like ping pong or volleyball.', bowl: 'Pins plus each bowler’s handicap.', vote: 'Signed-in family vote on each matchup.',
};

const SUBJECT = {
  bag: ['#0F766E', '<rect x="5" y="5" width="14" height="14" rx="3"/><path d="M5 9h14M9 5v14"/>'],
  paddle: ['#1D4ED8', '<circle cx="10" cy="10" r="6.5"/><path d="M14.6 14.6L20 20"/><circle cx="19" cy="5" r="1.8"/>'],
  pot: ['#B45309', '<path d="M4 10h16l-1.5 9a2 2 0 0 1-2 1.7h-9a2 2 0 0 1-2-1.7z"/><path d="M8 6c0-1 1-1.5 1-2.5M12 6c0-1 1-1.5 1-2.5M16 6c0-1 1-1.5 1-2.5M2 10h20"/>'],
  abc: ['#7C3AED', '<path d="M3 17l3-10 3 10M4 14h4M12 7h3a2 2 0 0 1 0 4h-3zM12 11h3.5a2 2 0 0 1 0 4H12zM12 7v8M22 8.5A3.5 3.5 0 1 0 22 14"/>'],
  run: ['#BE185D', '<circle cx="14" cy="4.5" r="2"/><path d="M6 20l4-5 3 2 1-5 4 3M8 11l3-3 3 1"/>'],
  vote: ['#047857', '<path d="M9 12l2 2 4-4"/><rect x="3" y="3" width="18" height="18" rx="3"/>'],
  cards: ['#0E7490', '<rect x="3" y="6" width="11" height="15" rx="2"/><path d="M8 3h11a2 2 0 0 1 2 2v13"/>'],
  ball: ['#C2410C', '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'],
  trophy: ['#B45309', '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>'],
  pin: ['#B91C1C', '<path d="M9 5a3 3 0 0 1 6 0c0 2-1 3-1 4.5 0 2 3 3.5 3 7.5 0 2-1 4.5-2 4.5H9c-1 0-2-2.5-2-4.5 0-4 3-5.5 3-7.5C10 8 9 7 9 5z"/><path d="M10 8.5h4"/>'],
  spark: ['#565B7A', '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6"/>'],
};
const sicon = (k, size = 22, color = '#fff') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">${(SUBJECT[k] || SUBJECT.trophy)[1]}</svg>`;
export function openTile(c, size = 54) {
  const [col] = SUBJECT[c.icon] || SUBJECT.trophy;
  return `<span class="cup-tile" style="width:${size}px;height:${size}px;background:${col}">${sicon(c.icon, Math.round(size / 2))}</span>`;
}

export const OPEN_TEMPLATES = [
  { key: 'bowling', label: 'Bowling', icon: 'pin', subject: 'Bowling', winMode: 'bowl', format: 'score', scoreRounds: 1, seeding: 'random' },
  { key: 'cornhole', label: 'Cornhole', icon: 'bag', subject: 'Cornhole', winMode: 'score', pointsTo: 21, teamSize: 2, format: 'groups' },
  { key: 'pingpong', label: 'Ping pong', icon: 'paddle', subject: 'Ping pong', winMode: 'sets', setsBestOf: 3, format: 'double' },
  { key: 'cookoff', label: 'Cook-off', icon: 'pot', subject: 'Cook-off', winMode: 'pick', format: 'score', scoreRounds: 1 },
  { key: 'spelling', label: 'Spelling bee', icon: 'abc', subject: 'Spelling bee', winMode: 'pick', format: 'single' },
  { key: 'races', label: 'Backyard races', icon: 'run', subject: 'Races', winMode: 'pick', format: 'heats' },
  { key: 'vote', label: 'Family vote', icon: 'vote', subject: 'Family vote', winMode: 'vote', format: 'single' },
  { key: 'cards', label: 'Card or board game', icon: 'cards', subject: 'Card night', winMode: 'pick', format: 'swiss' },
  { key: 'sports', label: 'Sports day', icon: 'ball', subject: 'Sports', winMode: 'score', format: 'robin' },
  { key: 'other', label: 'Anything else', icon: 'spark', subject: '', winMode: 'pick', format: 'single' },
];

// ---- Page state that survives the live refresh ----
const ui = { from: new Map(), zoom: new Map(), side: new Map(), tab: new Map(), round: new Map(), find: '', keeper: { sel: null, a: 0, b: 0, order: [] } };
const groupName = (g) => (g <= 26 ? `Group ${String.fromCharCode(64 + g)}` : `Group ${g}`);
const entryWord = (v, n) => (v.winMode === 'bowl' ? (n === 1 ? 'bowler' : 'bowlers') : v.teamSize > 1 ? (n === 1 ? 'team' : 'teams') : (n === 1 ? 'entry' : 'entries'));
// ---- Bowling: pins plus handicap ----
const isBowl = (v) => v.winMode === 'bowl';
const courtWord = (v, n = 1) => (isBowl(v) ? 'lane' : 'court') + (n === 1 ? '' : 's');
const autoHandicap = (avg, base, pct) => (String(avg ?? '').trim() === '' ? 0 : Math.max(0, Math.floor(((base - Number(avg)) * pct) / 100)));
const hcpRule = (v) => (v.hcpPct ? `${v.hcpPct}% of ${v.hcpBase} minus the average` : 'only what the organizer types in');
/** Live totals while someone types the pins; the roll-off question shows only on a tie. */
function syncBowl(form) {
  const tot = ['a', 'b'].map((k) => {
    const el = form.elements[k];
    const t = el.value === '' ? null : Number(el.value) + Number(el.dataset.hcp);
    form.querySelector(`[data-tot="${k}"]`).textContent = t == null ? '' : `= ${t}`;
    return t;
  });
  const tie = form.querySelector('.ob-roll');
  if (tie) { tie.hidden = tot[0] == null || tot[0] !== tot[1]; form.elements.winner.required = !tie.hidden; }
}
function bowlForm(v, m, act, label) {
  const side = (s, k) => `<label><span>${esc(s?.name)} <b class="ob-hc">+${s?.handicap ?? 0}</b></span><span class="ob-pins"><input id="bw-${act}-${m.id}${k}"${m.status === 'dispute' ? '' : ' data-keep'} data-hcp="${s?.handicap ?? 0}" class="cup-input" name="${k}" type="number" min="0" max="300" step="1" inputmode="numeric" required placeholder="Pins"><output data-tot="${k}"></output></span></label>`;
  return `<form data-submit="${act}" class="ob-scoref ob-bowlf"><input type="hidden" name="mid" value="${m.id}">${side(m.a, 'a')}${side(m.b, 'b')}
    ${drawsOk(v, m) ? '' : `<label class="ob-roll" hidden>Tied with handicap. Who won the roll-off?<select class="cup-input" name="winner"><option value="">Pick one</option>${[m.a, m.b].map((s) => `<option value="${s?.entryId}">${esc(s?.name)}</option>`).join('')}</select></label>`}
    <button class="btn sm primary" type="submit">${label}</button><p class="form-error" role="alert"></p></form>`;
}
/** A bowler's average and handicap, changed in place. */
function bowlerFields(e) {
  return `<span class="ob-bf"><label>Avg<input id="ba${e.entryId}" class="cup-input" type="number" min="0" max="300" inputmode="numeric" value="${e.avg ?? ''}" data-change="obBowler" data-id="${e.entryId}" data-f="avg" aria-label="Average for ${esc(e.name)}"></label>
    <label>Handicap<input id="bh${e.entryId}" class="cup-input" type="number" min="0" max="300" inputmode="numeric" value="${e.typedHandicap ?? ''}" placeholder="auto" data-change="obBowler" data-id="${e.entryId}" data-f="hcp" aria-label="Handicap for ${esc(e.name)}, empty to work it out from the average"></label><b class="ob-hc" id="bt${e.entryId}">+${e.handicap}</b></span>`;
}
const bowlerHandler = (v) => ({
  obBowler: async (el) => {
    const { id, f } = el.dataset;
    try {
      const r = await C.api('POST', `/cups/${v.id}/entries/${id}/bowler`, { [f]: el.value });
      const t = document.getElementById(`bt${id}`); if (t) t.textContent = `+${r.handicap}`;
    } catch (e) { C.toast(esc(e.message)); }
    C.S.cupRefresh?.();
  },
});

// ---- Everyone bowls: all the bowlers in round one on one score sheet, paired up or ranked ----
const EVERYONE = 'Everyone bowls';
const EVERYONE_HELP = 'Every bowler is in round one, nobody sits out. Type the pins and the scores decide.';
const formatName = (v) => (v.everyone ? EVERYONE : OPEN_FORMAT[v.format]);
const isPairs = (v) => v.everyone && v.bowlKeep === 'pairs';
const isCut = (v) => v.bowlKeep === 'half' || v.bowlKeep === 'pairs';
const cutPlan = (n) => { let left = n; let games = 0; let rounds = 0; while (left > 1) { games += left; left = Math.ceil(left / 2); rounds++; } return { games, rounds }; };
/** How many groups each round has when everyone is paired up: 7 -> [3, 1]. An odd one makes a group of 3. */
function pairShape(n) { const out = []; let left = n; do { left = Math.max(1, Math.floor(left / 2)); out.push(left); } while (left > 1); return out; }
/** The same with a losers bracket: every round both sides bowl one game, then the last two meet. */
function losersPlan(n) {
  let w = n; let l = 0; let games = 0; let rounds = 0;
  while (w + l > 2 || rounds === 0) {
    games += (w > 1 ? w : 0) + (l > 1 ? l : 0); rounds++;
    const nw = Math.max(1, Math.floor(w / 2)); const nl = l > 1 ? Math.floor(l / 2) : l;
    l = nl + (w - nw); w = nw;
  }
  return { games: games + 2, rounds: rounds + 1 };
}
function everyonePlan(n, keep, rounds, losers) {
  if (n < 2) return { games: 0, rounds: 0, text: 'Add at least 2 bowlers.' };
  if (keep === 'pairs') {
    const odd = n % 2 ? ' One group has 3 bowlers, so nobody sits out.' : '';
    if (losers) return { ...losersPlan(n), text: `Everyone has an opponent in round one. Lose and you drop to the losers bracket; lose again and you are out.${odd}` };
    const shape = pairShape(n);
    return { games: n + shape.slice(0, -1).reduce((a, b) => a + b, 0), rounds: shape.length, text: `Everyone has an opponent in round one and the higher score moves on.${odd}` };
  }
  if (keep === 'all') return { games: n * rounds, rounds, text: `Everyone bowls ${rounds === 1 ? 'one game. The highest score wins.' : `${rounds} games. The highest total wins.`}` };
  const p = cutPlan(n);
  return { ...p, text: `Everyone bowls round one, then the top half moves on until one is left: ${p.rounds} round${p.rounds === 1 ? '' : 's'}.` };
}
/** The round the score sheet shows: the open one, the one picked, or the first with a score missing. */
function sheetRound(v) {
  if (isCut(v)) return v.bowlRound;
  const picked = ui.round.get(v.id);
  if (picked && picked <= v.scoreRounds) return picked;
  for (let i = 1; i <= v.scoreRounds; i++) if (v.standings.some((s) => s.pins[i] == null)) return i;
  return v.scoreRounds;
}
/** Who bowls in the open round: not out, and (paired up) with an opponent this round. */
const inRound = (v) => {
  const on = isPairs(v) && v.status === 'running' ? new Set(v.matches.filter((m) => m.pair && m.round === v.bowlRound).flatMap((m) => m.pair.rows.map((x) => x.player.entryId))) : null;
  return v.standings.filter((s) => !s.out && (!on || on.has(s.entryId)));
};
const SIDES = ['Winners bracket', 'Losers bracket', 'Final'];
const byGroup = (a, b) => a.group - b.group || a.slot - b.slot;
function bowlProgress(v) {
  const rd = sheetRound(v); const list = inRound(v);
  return `Round ${rd}: ${list.filter((s) => s.pins[rd] != null).length} of ${list.length} scores in`;
}
/** Type everyone's pins, saved as you leave each box. Bowlers without the organizer's rights see their own row. */
function bowlSheet(v) {
  if (v.status !== 'running') return '';
  const rd = sheetRound(v);
  const all = v.canManage || v.keeper;
  const list = inRound(v).filter((s) => all || v.me?.entryId === s.entryId).sort((a, b) => (a.seed ?? 1e9) - (b.seed ?? 1e9) || a.entryId - b.entryId);
  if (!list.length && !(isPairs(v) && all)) return '';
  const chips = !isCut(v) && v.scoreRounds > 1 ? `<div class="ob-chips">${Array.from({ length: v.scoreRounds }, (_, i) => i + 1).map((n) => `<button class="ob-chip${n === rd ? ' on' : ''}" type="button" data-act="obRound" data-r="${n}" aria-pressed="${n === rd}">Round ${n}</button>`).join('')}</div>` : '';
  const line = (s) => `<div class="ob-pinrow">${K.person(s.player, 28)}<label for="pi${s.entryId}"><b>${esc(s.player?.name)}</b> <span class="ob-hc">+${s.player?.handicap ?? 0}</span></label>
    <input id="pi${s.entryId}" class="cup-input" type="number" min="0" max="300" step="1" inputmode="numeric" placeholder="Pins" value="${s.pins[rd] ?? ''}" data-change="obPins" data-id="${s.entryId}" data-r="${rd}" data-hcp="${s.player?.handicap ?? 0}"><output id="pt${s.entryId}">${s.rounds[rd] ?? ''}</output></div>`;
  const pairs = isPairs(v) ? v.matches.filter((m) => m.pair && m.round === rd).sort(byGroup) : [];
  const off = isPairs(v) ? v.standings.filter((s) => !s.out && !pairs.some((m) => m.pair.rows.some((x) => x.player.entryId === s.entryId))) : [];
  const wait = off.map((s) => `<p class="small muted" style="margin:10px 0 0"><b>${esc(s.player?.name)}</b> won the ${s.lost ? 'losers' : 'winners'} side and waits for the final.</p>`).join('');
  const rows = !isPairs(v) ? list.map(line).join('') : pairs.map((m, i) => {
    const mine = m.pair.rows.map((x) => list.find((s) => s.entryId === x.player.entryId)).filter(Boolean);
    if (!mine.length) return '';
    const others = mine.length < m.pair.rows.length ? `<div class="small muted">Against ${m.pair.rows.filter((x) => !mine.some((s) => s.entryId === x.player.entryId)).map((x) => `${esc(x.player.name)} (+${x.player.handicap})${x.score == null ? '' : `, ${x.score}`}`).join(' and ')}</div>` : '';
    const head = v.losers && (i === 0 || pairs[i - 1].group !== m.group) ? `<h3 class="ob-side s${m.group}">${SIDES[m.group]}</h3>` : '';
    return `${head}<section class="ob-pair"><div class="cup-sub">${pairTitle(v, m)}</div>${mine.map(line).join('')}${others}<div id="pg${m.id}">${pairStatus(v, m)}</div></section>`;
  }).join('') + wait;
  const missing = inRound(v).filter((s) => s.pins[rd] == null).length;
  const n = inRound(v).length;
  const manage = !v.canManage ? '' : isCut(v)
    ? `<div class="row" style="gap:8px;justify-content:flex-end;margin-top:12px">${v.bowlRound > 1 ? `<button class="btn sm link" data-act="obReopen">Back to round ${v.bowlRound - 1}</button>` : ''}<button class="btn amber" data-act="obCloseRound">${(isPairs(v) ? pairs.length === 1 && (!v.losers || pairs[0].group === 2) : n === 2) ? 'Crown the winner' : isPairs(v) ? (v.losers ? 'Next round' : 'Next round, winners move on') : `Close round ${rd}, top ${Math.ceil(n / 2)} move on`}</button></div>`
    : `<div class="row" style="gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn soft" data-act="obAddRound">Add a round</button><button class="btn amber" data-act="obFinish">Finish and crown the winner</button></div>`;
  return `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:20px">Round ${rd} scores</h2><span class="small muted" id="bsLeft">${missing ? `${missing} to go` : 'All in'}</span></div>
    <p class="small muted" style="margin:4px 0 8px">Type the pins knocked down. The handicap is added and it saves by itself.</p>${chips}<div class="ob-sheet">${rows}</div>${manage}</div>`;
}
/** "Match 2", or the name of the last match on a side. */
function pairTitle(v, m) {
  const side = v.matches.filter((x) => x.pair && x.round === m.round && x.group === m.group);
  if (m.group === 2 || (!v.losers && side.length === 1)) return 'Final';
  if (m.group === 0 && side.length === 1) return 'Winners final';
  return `Match ${m.slot + 1}`;
}
/** Under a pair on the sheet: who won, or who won the roll-off. */
function pairStatus(v, m) {
  const p = m.pair; const name = (id) => esc(p.rows.find((x) => x.player.entryId === id)?.player.name);
  if (p.tied) {
    return `<div class="ob-tied"><b>Tied at ${p.rows.find((x) => x.player.entryId === p.tied[0]).score}. Have a roll-off.</b>${v.canManage || v.keeper ? `<div class="row" style="gap:6px;margin-top:6px">${p.tied.map((id) => `<button class="btn sm soft" type="button" data-act="obRolloff" data-id="${m.id}" data-w="${id}">${name(id)} won it</button>`).join('')}</div>` : ''}</div>`;
  }
  if (!p.winner) return '';
  const s = p.rows.map((x) => x.score ?? 0).sort((a, b) => b - a);
  return `<div class="ob-pwin">${K.icon('check', 15, '#166534', 3)}${name(p.winner)} wins ${p.rolloff ? 'the roll-off' : `by ${s[0] - s[1]}`}</div>`;
}
const PRH = 38; const PGAP = 26; const PTOP = 34;
const pairH = (k) => k * PRH + 4;
/** One box in the bracket: 2 or 3 bowlers with their totals. m is null for a match still to come. */
function pairBox(v, m, x, cy, k, slot, opts) {
  const p = m?.pair;
  const rows = Array.from({ length: k }, (_, j) => {
    const row = p?.rows[j]; const t = j < k - 1 ? ' top' : '';
    if (!row) return `<div class="cup-m-row tbd${t}">Winner of match ${slot * 2 + j + 1}</div>`;
    const won = p.winner === row.player.entryId; const me = !opts.dark && v.me?.entryId === row.player.entryId;
    return `<div class="cup-m-row${t}${won ? ' won' : ''}${me ? ' me' : ''}">${K.person(row.player, 24)}<span class="nm" title="${esc(row.player.name)}">${esc(row.player.name)}</span><span class="sc">${row.score ?? ''}<small>${row.pins == null ? `+${row.player.handicap}` : `${row.pins}+${row.score - row.pins}`}</small></span>${won ? K.icon('check', 14, opts.dark ? '#22C55E' : '#166534', 3) : '<span style="width:14px"></span>'}</div>`;
  }).join('');
  const st = !p ? '' : p.tied ? '<span class="cup-m-st bad">Roll-off</span>' : `<span class="cup-m-st">${pairTitle(v, m)}${p.rolloff ? ' · roll-off' : ''}</span>`;
  const live = p && m.status !== 'done' && v.status === 'running';
  return `<div class="cup-m ob-pbox${live ? ' live' : ''}" style="left:${x}px;top:${Math.round(cy - pairH(k) / 2)}px;width:${MW}px;height:${pairH(k)}px">${st}${rows}</div>`;
}
const pairCanvas = (key, cols, h, inner, opts) => `<div class="ob-scroll" data-scroll="${key}"><div class="cup-bracket${opts.dark ? ' dark' : ''}" style="width:${(cols - 1) * COL + MW + 8}px;height:${Math.ceil(h)}px">${inner}</div></div>`;
/** Winners side: a tree, with the rounds still to come drawn in. A group of 3 is a taller box. */
function winnersTree(v, opts) {
  const all = v.matches.filter((m) => m.pair && m.group === 0);
  const cols = [all.filter((m) => m.round === 1).map((m) => m.pair.rows.length)];
  while (cols[cols.length - 1].length > 1) {
    const real = all.filter((m) => m.round === cols.length + 1);
    const left = cols[cols.length - 1].length; const n = Math.max(1, Math.floor(left / 2));
    cols.push(real.length ? real.map((m) => m.pair.rows.length) : Array.from({ length: n }, (_, i) => (i === n - 1 ? left - 2 * (n - 1) : 2)));
  }
  let y = PTOP; let out = ''; let bottom = 0;
  const pos = [cols[0].map((k) => { const c = y + pairH(k) / 2; y += pairH(k) + PGAP; return c; })];
  cols.forEach((sizes, ci) => {
    const x = ci * COL;
    out += `<div class="cup-head" style="left:${x}px">${ci === cols.length - 1 && !v.losers ? 'Final' : `Round ${ci + 1}`}</div>`;
    if (ci) {
      // Boxes sit between the ones that feed them; the last one takes what is left over.
      const prev = pos[ci - 1];
      pos[ci] = sizes.map((_, i) => { const from = prev.slice(i * 2, i === sizes.length - 1 ? undefined : i * 2 + 2); return ((from[0] ?? prev[0]) + (from[from.length - 1] ?? prev[0])) / 2; });
      prev.forEach((c, i) => { out += elbow(x - COL + MW, Math.round(c), x, Math.round(pos[ci][Math.min(i >> 1, sizes.length - 1)])); });
    }
    sizes.forEach((k, i) => { bottom = Math.max(bottom, pos[ci][i] + pairH(k) / 2 + 8); out += pairBox(v, all.find((z) => z.round === ci + 1 && z.slot === i), x, pos[ci][i], k, i, opts); });
  });
  return pairCanvas(`p${v.id}`, cols.length, bottom, out, opts);
}
/** Losers side: who drops in depends on the scores, so it is drawn a round at a time. Lines follow the winners. */
function losersBoard(v, opts) {
  const all = v.matches.filter((m) => m.pair && m.group === 1).sort((a, b) => a.round - b.round || a.slot - b.slot);
  if (!all.length) return '<p class="muted" style="margin:0">Bowlers who lose a match show up here next round.</p>';
  const rds = [...new Set(all.map((m) => m.round))];
  const at = new Map(); let out = ''; let bottom = 0;
  rds.forEach((rd, ci) => {
    let y = PTOP;
    out += `<div class="cup-head" style="left:${ci * COL}px">Round ${rd}</div>`;
    for (const m of all.filter((z) => z.round === rd)) {
      const h = pairH(m.pair.rows.length); const c = y + h / 2; y += h + PGAP;
      for (const row of m.pair.rows) { const from = at.get(row.player.entryId); if (from?.ci === ci - 1) out += elbow(from.ci * COL + MW, Math.round(from.c), ci * COL, Math.round(c)); }
      if (m.pair.winner) at.set(m.pair.winner, { ci, c });
      out += pairBox(v, m, ci * COL, c, m.pair.rows.length, m.slot, opts);
    }
    bottom = Math.max(bottom, y);
  });
  return pairCanvas(`l${v.id}`, rds.length, bottom, out, opts);
}
/** Paired up: the whole bracket, with the losers side and the final under it when there is one. */
function pairBracket(v, opts = {}) {
  if (!v.matches.some((m) => m.pair)) return '<p class="muted">The bracket appears here once it starts.</p>';
  const note = opts.dark ? '' : `<p class="tiny muted" style="margin:10px 0 0">Pins plus handicap: the higher score moves on. A tie goes to a roll-off.${v.losers ? ' Lose once and you drop to the losers bracket. Lose again and you are out. The last bowler on each side meets in one final game.' : ''}</p>`;
  if (!v.losers) return winnersTree(v, opts) + note;
  const f = v.matches.find((m) => m.pair && m.group === 2);
  const side = (i, inner) => `<section class="ob-sidebox"><h3 class="ob-side s${i}${opts.dark ? ' dark' : ''}">${SIDES[i]}</h3>${inner}</section>`;
  const final = f ? pairCanvas(`f${v.id}`, 1, pairH(2) + 24, pairBox(v, f, 0, pairH(2) / 2 + 14, 2, 0, opts), opts) : '';
  // On the TV the final goes first, since only the top may fit.
  const parts = [side(0, winnersTree(v, opts)), side(1, losersBoard(v, opts))];
  if (f) parts[opts.dark ? 'unshift' : 'push'](side(2, final));
  return opts.dark ? `<div style="zoom:.68">${parts.join('')}</div>` : parts.join('') + note; // smaller on the TV so both sides show
}
const bowlBoard = (v, opts) => (isPairs(v) ? pairBracket(v, opts) : bowlStandings(v, opts));
const boardTitle = (v) => (isPairs(v) ? 'Bracket' : 'Standings');
function bowlStandings(v, opts = {}) {
  const cut = isCut(v); const last = cut ? v.bowlRound : v.scoreRounds;
  const rds = Array.from({ length: last }, (_, i) => i + 1);
  const cell = (s, n) => (s.pins[n] == null ? '<td class="muted">–</td>' : `<td><b>${s.rounds[n]}</b><small>${s.pins[n]}+${s.rounds[n] - s.pins[n]}</small></td>`);
  const anyIn = v.standings.some((s) => s.played);
  const alive = inRound(v).length; const keep = Math.ceil(alive / 2);
  const showCut = cut && v.status === 'running' && inRound(v).some((s) => s.pins[last] != null);
  const rows = v.standings.map((s, i) => `<tr class="${v.me?.entryId === s.entryId && !opts.dark ? 'me ' : ''}${s.out && v.status === 'running' ? 'out ' : ''}${showCut && i === keep - 1 && alive > 1 ? 'cutline' : ''}"><td>${anyIn ? i + 1 : ''}</td><td><span class="row" style="gap:8px;flex-wrap:nowrap">${K.person(s.player, 26)}<span><b>${esc(s.player?.name)}</b> <span class="ob-hc">+${s.player?.handicap ?? 0}</span>${s.out && v.status === 'running' ? `<span class="tiny muted"> out in round ${s.out}</span>` : ''}</span></span></td>${rds.map((n) => cell(s, n)).join('')}${!cut && last > 1 ? `<td><b class="ob-tot">${K.fmtN(s.total)}</b></td>` : ''}</tr>`).join('');
  return `<div class="cup-table-wrap"><table class="cup-table ob-bowlt${opts.dark ? ' dark' : ''}"><thead><tr><th>#</th><th>Bowler</th>${rds.map((n) => `<th>Round ${n}</th>`).join('')}${!cut && last > 1 ? '<th>Total</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
    ${opts.dark ? '' : `<p class="tiny muted" style="margin:10px 0 0">${cut ? 'Each round is its own score. The top half moves on, and anyone tied at the line goes through too.' : 'Pins plus handicap, highest first. A tie for first is settled with one more round.'}</p>`}`;
}
/** url: where a score is sent (the organizer's and bowlers' route, or a scorekeeper link). */
function bowlHandlers(v, scoreUrl, reload) {
  const refresh = () => C.S.cupRefresh?.();
  const post = async (path, body = {}) => { try { await C.api('POST', `/cups/${v.id}/${path}`, body); await redrawNow(); return true; } catch (e) { C.toast(esc(e.message), { error: true }); return false; } };
  const redrawNow = async () => { document.activeElement?.blur(); refresh(); };
  return {
    obPins: async (el) => {
      try { await C.api('POST', scoreUrl, { entryId: Number(el.dataset.id), round: Number(el.dataset.r), pins: el.value }); }
      catch (e) { C.toast(esc(e.message), { error: true }); return; }
      // The next box may have the cursor, which holds back a full redraw: update the standings alone.
      try {
        const x = await reload();
        const box = document.getElementById('bsStand'); if (box) { const at = new Map([...box.querySelectorAll('[data-scroll]')].map((q) => [q.dataset.scroll, q.scrollLeft])); box.innerHTML = bowlBoard(x); box.querySelectorAll('[data-scroll]').forEach((q) => { q.scrollLeft = at.get(q.dataset.scroll) || 0; }); }
        for (const m of x.matches) { const g = m.pair && document.getElementById(`pg${m.id}`); if (g) g.innerHTML = pairStatus(x, m); }
        const miss = inRound(x).filter((s) => s.pins[Number(el.dataset.r)] == null).length;
        const left = document.getElementById('bsLeft'); if (left) left.textContent = miss ? `${miss} to go` : 'All in';
      } catch { /* the next refresh gets it */ }
    },
    obRolloff: async (el) => {
      try { await C.api('POST', scoreUrl.replace(/scores$/, 'rolloff'), { matchId: Number(el.dataset.id), winner: Number(el.dataset.w) }); refresh(); } catch (e) { C.toast(esc(e.message), { error: true }); }
    },
    obRound: (el) => { ui.round.set(v.id, Number(el.dataset.r)); refresh(); },
    obAddRound: async () => { ui.round.delete(v.id); await post('add-round'); },
    obReopen: async () => { await post('reopen-round'); },
    obCloseRound: async (el) => {
      const x = await reload();
      const miss = inRound(x).filter((s) => s.pins[x.bowlRound] == null).length;
      if (miss && !K.confirmLike(el, `${miss} without a score will be out. Tap again`)) return;
      if (await post('close-round', { skipMissing: miss > 0 })) window.scrollTo({ top: 0 });
    },
    obFinish: async (el) => { if (K.confirmLike(el, 'Tap again to finish') && await post('finish')) window.scrollTo({ top: 0 }); },
  };
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** Show a page, keeping what someone is typing and where the bracket is scrolled. */
function paint(html, handlers, { force = false } = {}) {
  const view = document.getElementById('view') || document.querySelector('main');
  const a = document.activeElement;
  if (!force && a && view?.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'button' && a.type !== 'submit' && !a.closest('[data-live]')) return false;
  const keep = new Map([...document.querySelectorAll('[data-keep]')].map((el) => [el.id, el.value]));
  const scroll = new Map([...document.querySelectorAll('[data-scroll]')].map((el) => [el.dataset.scroll, [el.scrollLeft, el.scrollTop]]));
  C.show(html, handlers);
  for (const [id, val] of keep) { const el = document.getElementById(id); if (el && val && !el.value) el.value = val; }
  document.querySelectorAll('form.ob-bowlf').forEach(syncBowl);
  for (const [k, [l, t]] of scroll) { const el = document.querySelector(`[data-scroll="${k}"]`); if (el) { el.scrollLeft = l; el.scrollTop = t; } }
  return true;
}

// ---- Matches ----
const sideName = (s) => (s?.bye ? 'Bye' : s?.name || '');
function scoreText(m) {
  if (m.sets?.length) return m.sets.map(([a, b]) => `${a}-${b}`).join(', ');
  if (m.aScore != null && m.bScore != null) return `${m.aScore}-${m.bScore}`;
  return '';
}
const MW = 230; const MH = 78; const GAP = 22; const COL = 280;
function box(v, m, x, y, opts) {
  const hit = (s) => ui.find && s?.name && s.name.toLowerCase().includes(ui.find.toLowerCase());
  const row = (s, won, top, sc) => {
    if (!s) return `<div class="cup-m-row tbd${top ? ' top' : ''}">${m.bracket === 'L' || m.bracket === 'GF' ? 'Waiting' : 'Winner of the match before'}</div>`;
    if (s.bye) return `<div class="cup-m-row tbd${top ? ' top' : ''}">Bye</div>`;
    const me = !opts.dark && v.me && s.entryId === v.me.entryId;
    return `<div class="cup-m-row${top ? ' top' : ''}${won ? ' won' : ''}${me ? ' me' : ''}${hit(s) ? ' hit' : ''}"><span class="seed">${s.seed ?? ''}</span>${K.person(s, 24)}<span class="nm" title="${esc(s.members || s.name)}">${esc(s.name)}</span><span class="sc">${sc}${bowlSub(s, top ? m.aPins : m.bPins)}</span>${won ? K.icon('check', 14, opts.dark ? '#22C55E' : '#166534', 3) : '<span style="width:14px"></span>'}</div>`;
  };
  // Bowling: the handicap before the game, then "pins+handicap" under the total.
  const bowlSub = (s, pins) => (!isBowl(v) ? '' : pins == null ? `<small>+${s.handicap}</small>` : `<small>${pins}+${(s === m.a ? m.aScore : m.bScore) - pins}</small>`);
  const aWon = m.status === 'done' && m.winner && m.a && m.winner === m.a.entryId;
  const bWon = m.status === 'done' && m.winner && m.b && m.winner === m.b.entryId;
  const sc = (n, s) => (s?.bye || n == null ? '' : m.sets?.length || m.votes || m.aScore != null ? String(n) : '');
  let st = ''; let cls = '';
  if (m.status === 'done') st = m.note === 'Bye' ? '' : m.draw ? '<span class="cup-m-st">Draw</span>' : m.note === 'Won the roll-off' ? '<span class="cup-m-st">Roll-off</span>' : '<span class="cup-m-st">Done</span>';
  else if (m.status === 'dispute') { st = '<span class="cup-m-st bad">Settle it</span>'; cls = 'bad'; }
  else if (m.status === 'ready') {
    if (m.votes) { st = `<span class="cup-m-st live">Voting${m.deadline ? ` · <span data-until="${m.deadline}">${K.span(m.deadline - K.serverNow())}</span>` : ''}</span>`; cls = 'live'; }
    else if (m.mine && !opts.dark) { st = '<span class="cup-m-st me">Your match</span>'; cls = 'me'; }
    else if (m.table) { st = `<span class="cup-m-st">${esc(m.table)}${m.timerEnds || m.timerLeft != null ? ` · <span ${K.timerAttr(m)}>${K.timerText(m)}</span>` : ''}</span>`; cls = 'live'; }
    else st = `<span class="cup-m-st">${m.wantCourt ? `Next on ${esc(m.wantCourt)}` : 'Up next'}</span>`;
  }
  if ((aWon || bWon || m.status !== 'done') && (hit(m.a) || hit(m.b))) cls += ' hit';
  const a = m.votes ? m.votes.a : m.aScore; const b = m.votes ? m.votes.b : m.bScore;
  return `<div class="cup-m ${cls}" id="ob-m${m.id}" style="left:${x}px;top:${y}px;width:${MW}px;height:${MH}px" title="${esc(scoreText(m))}">${st}${row(m.a, aWon, true, sc(a, m.a))}${row(m.b, bWon, false, sc(b, m.b))}</div>`;
}
function elbow(x0, cy, x1, py) {
  const mid = Math.round((x1 - x0) / 2);
  if (Math.abs(py - cy) < 1) return `<div class="cup-ln flat" style="left:${x0}px;top:${cy - 1}px;width:${x1 - x0}px"></div>`;
  const top = Math.min(cy, py); const h = Math.abs(py - cy);
  return `<div class="cup-ln" style="left:${x0}px;top:${top - 1}px;width:${mid}px;height:${h}px;${cy < py ? 'border-top' : 'border-bottom'}-width:2px;border-right-width:2px"></div><div class="cup-ln flat" style="left:${x0 + mid}px;top:${py - 1}px;width:${x1 - x0 - mid}px"></div>`;
}

/** The big bracket: any size. Rounds before `from` fold into one button; search, zoom and a mini-map. */
function bigBracket(v, opts = {}) {
  const sideKey = v.format === 'double' ? (ui.side.get(v.id) || 'W') : 'W';
  const all = v.matches.filter((m) => m.bracket === sideKey);
  if (!all.length) return '<p class="muted">The bracket appears here once it starts.</p>';
  const R = Math.max(...all.map((m) => m.round));
  const rounds = Array.from({ length: R }, (_, i) => all.filter((m) => m.round === i + 1).sort((a, b) => a.slot - b.slot));
  const firstOpen = rounds.findIndex((ms) => ms.some((m) => m.status !== 'done' && m.note !== 'Bye')) + 1 || R;
  const big = rounds[0].length > 16;
  let from = ui.from.get(v.id);
  if (!from || from > R) from = big ? Math.max(1, Math.min(firstOpen, R - 3)) : 1;
  if (opts.dark) from = Math.max(1, Math.min(firstOpen, R - 2));
  const top = 30;
  const baseCount = rounds[from - 1].length;
  const H = baseCount * (MH + GAP);
  const fold = from > 1 ? 84 : 0;
  const pos = new Map();
  let heads = ''; let lines = ''; let boxes = '';
  for (let r = from; r <= R; r++) {
    const ms = rounds[r - 1];
    const x = fold + (r - from) * COL;
    heads += `<div class="cup-head" style="left:${x}px">${esc(ms[0]?.roundName || `Round ${r}`)}</div>`;
    ms.forEach((m, i) => { const y = top + ((i + 0.5) * H) / ms.length - MH / 2; pos.set(m.id, { x, y }); boxes += box(v, m, x, y, opts); });
  }
  for (let r = from; r < R; r++) {
    const ms = rounds[r - 1]; const next = rounds[r];
    ms.forEach((m, i) => {
      const p = pos.get(m.id); const q = pos.get(next[next.length === ms.length ? i : i >> 1]?.id);
      if (p && q) lines += elbow(p.x + MW, p.y + MH / 2, q.x, q.y + MH / 2);
    });
  }
  let width = fold + (R - from) * COL + MW + 8;
  const GF = sideKey === 'W' ? v.matches.filter((m) => m.bracket === 'GF') : [];
  if (GF.length) {
    const wf = pos.get(rounds[R - 1][0].id);
    GF.forEach((m, i) => {
      const x = fold + (R - from + 1 + i) * COL;
      heads += `<div class="cup-head" style="left:${x}px">${esc(m.roundName)}</div>`;
      if (i === 0) lines += `<div class="cup-ln flat" style="left:${wf.x + MW}px;top:${wf.y + MH / 2 - 1}px;width:${x - wf.x - MW}px"></div>`;
      boxes += box(v, m, x, wf.y, opts);
    });
    width += GF.length * COL;
  }
  const played = rounds.slice(0, from - 1).flat().filter((m) => m.status === 'done' && m.note !== 'Bye').length;
  const foldBtn = from > 1 && !opts.dark ? `<button class="ob-fold" data-act="obFrom" data-r="1" style="height:${H}px;top:${top}px">${K.icon('chev', 16, 'currentColor', 2.6).replace('<svg', '<svg style="transform:rotate(180deg)"')}<span>Round${from > 2 ? `s 1 to ${from - 1}` : ' 1'} · ${K.fmtN(played)} played · show</span></button>` : '';
  const zoom = ui.zoom.get(v.id) || 1;
  const bracket = `<div class="ob-scroll" data-scroll="b${v.id}${sideKey}"><div style="zoom:${zoom}"><div class="cup-bracket${opts.dark ? ' dark' : ''}" style="width:${width}px;height:${top + H}px">${foldBtn}${heads}${lines}${boxes}</div></div></div>`;
  if (opts.dark) return bracket;
  const chips = rounds.map((ms, i) => {
    const done = ms.every((m) => m.status === 'done');
    return `<button class="ob-chip${i + 1 === from ? ' on' : ''}${done ? ' done' : ''}" data-act="obFrom" data-r="${i + 1}" aria-pressed="${i + 1 === from}">${done ? K.icon('check', 13, '#166534', 3) : ''}${esc(ms[0]?.roundName || `Round ${i + 1}`)}</button>`;
  }).join('');
  const sides = v.format === 'double' ? `<div class="ob-seg">${[['W', 'Winners side'], ['L', 'Second chance side']].map(([k, l]) => `<button data-act="obSide" data-s="${k}" aria-pressed="${k === sideKey}" class="${k === sideKey ? 'on' : ''}">${l}</button>`).join('')}</div>` : '';
  const total = v.matches.filter((m) => m.bracket === 'W').length;
  const mini = R >= 4 ? miniMap(v, rounds, from) : '';
  return `<div class="ob-tools"><form data-submit="obFind" class="ob-find" role="search"><label class="sr-only" for="obFind${v.id}">Find a name</label>${K.icon('star', 16, '#565B7A')}<input id="obFind${v.id}" name="q" value="${esc(ui.find)}" placeholder="Find a name" data-live autocomplete="off"><button class="btn sm soft" type="submit">Find</button>${ui.find ? '<button class="btn sm link" type="button" data-act="obClear">Clear</button>' : ''}</form>
    ${sides}<div class="ob-chips">${chips}</div>
    <div class="row" style="gap:6px"><button class="btn sm soft" data-act="obZoom" data-z="-" aria-label="Zoom out">−</button><button class="btn sm soft" data-act="obZoom" data-z="+" aria-label="Zoom in">+</button><button class="btn sm soft" data-act="obZoom" data-z="fit" aria-label="Fit the whole bracket">Fit</button></div></div>
    <div class="ob-bwrap">${bracket}${mini}</div>${total > 64 ? `<p class="tiny muted" style="margin:8px 0 0">${K.fmtN(total)} matches in all. Tap a round to jump to it.</p>` : ''}`;
}
function miniMap(v, rounds, from) {
  const W = 200; const Hh = 96; const n = rounds.length; const cw = W / n;
  let ticks = '';
  rounds.forEach((ms, i) => {
    const c = ms.length; const shown = Math.min(c, 48);
    for (let k = 0; k < shown; k++) {
      const m = ms[Math.floor((k * c) / shown)];
      const y = 4 + ((k + 0.5) * (Hh - 8)) / shown;
      ticks += `<rect x="${(i * cw + 2).toFixed(1)}" y="${(y - 0.8).toFixed(1)}" width="${(cw - 6).toFixed(1)}" height="${c > 24 ? 1.2 : 2.4}" rx="1" fill="${m.status === 'done' ? '#0F766E' : '#C9BFA9'}"/>`;
    }
  });
  const btns = rounds.map((ms, i) => `<button data-act="obFrom" data-r="${i + 1}" style="left:${(i * cw).toFixed(1)}px;width:${cw.toFixed(1)}px" aria-label="Jump to ${esc(ms[0]?.roundName || `round ${i + 1}`)}"></button>`).join('');
  return `<div class="ob-mini"><div class="tiny muted" style="font-weight:800;margin-bottom:6px">Whole bracket · ${K.fmtN(rounds[0].length * 2)} spots</div><div class="ob-mini-map" style="width:${W}px;height:${Hh}px"><svg width="${W}" height="${Hh}" aria-hidden="true">${ticks}<rect x="${((from - 1) * cw).toFixed(1)}" y="1" width="${((n - from + 1) * cw).toFixed(1)}" height="${Hh - 2}" rx="6" fill="#F59E0B14" stroke="#F59E0B" stroke-width="2"/></svg>${btns}</div></div>`;
}

function groupsHtml(v, opts = {}) {
  if (!v.groups?.length) return '<p class="muted">Groups appear when it starts.</p>';
  return `<div class="ob-groups">${v.groups.map((g) => {
    const ms = v.matches.filter((m) => m.bracket === 'G' && m.group === g.group);
    const live = ms.filter((m) => m.status === 'ready' && m.table);
    const done = ms.every((m) => m.status === 'done');
    const chipTxt = done ? K.chip('Done', '', 'check') : live.length ? K.chip(`Playing · ${esc(live[0].table)}`, 'live', 'play') : K.chip(`${ms.filter((m) => m.status === 'done').length} of ${ms.length}`);
    return `<div class="ob-group${opts.dark ? ' dark' : ''}"><div class="ob-group-h"><b>${groupName(g.group)}</b>${chipTxt}</div>
      <table class="ob-gt"><thead><tr><th></th><th>${v.teamSize > 1 ? 'Team' : 'Name'}</th><th>W-L${g.rows.some((r) => r.draws) ? '-D' : ''}</th>${v.winMode === 'score' || v.winMode === 'sets' || isBowl(v) ? '<th>+/-</th>' : ''}</tr></thead><tbody>
      ${g.rows.map((r, i) => `<tr class="${i < v.advance ? 'thru' : ''}${v.me?.entryId === r.entryId ? ' me' : ''}"><td>${i + 1}</td><td><span class="ob-nm">${K.person(r.player, 20)}<span>${esc(r.player?.name)}</span></span></td><td>${r.wins}-${r.losses}${g.rows.some((x) => x.draws) ? `-${r.draws}` : ''}</td>${v.winMode === 'score' || v.winMode === 'sets' || isBowl(v) ? `<td>${r.diff > 0 ? '+' : ''}${r.diff}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
  }).join('')}</div><p class="tiny muted" style="margin:10px 0 0">The top ${v.advance} of each group go to the knockout. Ties: wins, then head to head, then points for minus points against, then seed.</p>`;
}

function standingsHtml(v, opts = {}) {
  const st = v.standings || [];
  const scored = v.winMode === 'score' || v.winMode === 'sets' || isBowl(v);
  const draws = st.some((s) => s.draws);
  const rows = st.map((s, i) => `<tr class="${v.me?.entryId === s.entryId ? 'me' : ''}"><td>${i + 1}</td><td><span class="row" style="gap:8px;flex-wrap:nowrap">${K.person(s.player, 24)}<b>${esc(s.player?.name)}</b></span></td><td>${s.wins}</td><td>${s.losses}</td>${draws ? `<td>${s.draws}</td>` : ''}${scored ? `<td>${s.diff > 0 ? '+' : ''}${s.diff}</td>` : ''}<td><b>${s.points}</b></td></tr>`).join('');
  const byRound = new Map();
  for (const m of v.matches) { if (!byRound.has(m.round)) byRound.set(m.round, []); byRound.get(m.round).push(m); }
  const rounds = [...byRound].sort((a, b) => b[0] - a[0]).slice(0, opts.dark ? 1 : 50).map(([r, list]) => `<div><div class="cup-sub">Round ${r}</div>${list.map((m) => `<div class="cup-rr-m ${m.mine ? 'me' : ''}"><span class="${m.winner && m.a && m.winner === m.a.entryId ? 'won' : ''}">${esc(sideName(m.a))}</span><span class="muted tiny">vs</span><span class="${m.winner && m.b && m.winner === m.b.entryId ? 'won' : ''}">${esc(sideName(m.b))}</span><span class="spacer"></span>${scoreText(m) ? `<b class="small">${esc(scoreText(m))}</b>` : ''}${m.status === 'done' ? (m.b?.bye ? K.chip('Bye') : m.draw ? K.chip('Draw') : K.chip('Done', '', 'check')) : m.status === 'dispute' ? K.chip('Settle it', 'bad') : m.table ? K.chip(esc(m.table), 'live') : K.chip('Ready')}</div>`).join('')}</div>`).join('');
  const swiss = v.format === 'swiss' ? `<p class="small muted" style="margin:0 0 10px">${v.swissRounds} rounds. Each round pairs people with the same record who haven't played each other.</p>` : '';
  return `${swiss}<div class="cup-table-wrap"><table class="cup-table${opts.dark ? ' dark' : ''}"><thead><tr><th>#</th><th>${v.teamSize > 1 ? 'Team' : 'Name'}</th><th>Won</th><th>Lost</th>${draws ? '<th>Draw</th>' : ''}${scored ? '<th>+/-</th>' : ''}<th>Points</th></tr></thead><tbody>${rows}</tbody></table></div><div class="cup-rr">${rounds}</div>`;
}

function heatsHtml(v, opts = {}) {
  const H = v.matches.filter((m) => m.bracket === 'H');
  if (!H.length) return '<p class="muted">Heats appear when it starts.</p>';
  const R = Math.max(...H.map((m) => m.round));
  let out = '';
  for (let r = R; r >= 1; r--) {
    const hs = H.filter((m) => m.round === r);
    out += `<div class="cup-sub">${esc(hs[0].roundName)}</div><div class="ob-heats">${hs.map((m, i) => {
      const order = m.result ? m.result.map((id) => m.heat.find((p) => p.entryId === id)).filter(Boolean) : m.heat;
      return `<div class="ob-heat${m.mine && !opts.dark ? ' me' : ''}${opts.dark ? ' dark' : ''}"><div class="ob-group-h"><b>${hs.length === 1 ? 'Final' : `Heat ${i + 1}`}</b>${m.status === 'done' ? K.chip('Done', '', 'check') : m.table ? K.chip(esc(m.table), 'live', 'play') : K.chip('Up next')}</div>
        <ol class="ob-heat-list">${order.map((p, k) => `<li class="${m.result && k < v.advance && hs.length > 1 ? 'thru' : ''}"><span class="pl">${m.result ? k + 1 : ''}</span>${K.person(p, 22)}<span>${esc(p.name)}</span>${m.result && k < v.advance && hs.length > 1 ? '<span class="tiny muted">through</span>' : ''}</li>`).join('')}</ol></div>`;
    }).join('')}</div>`;
  }
  return `<p class="small muted" style="margin:0 0 6px">Up to ${v.heatSize} at once. The top ${v.advance} of each heat move on until one heat is left: the final.</p>${out}`;
}

/** The main area for a running or finished bracket, by format. */
function mainHtml(v, opts = {}) {
  if (v.format === 'groups') {
    const tab = opts.dark ? (v.stage === 'knockout' ? 'ko' : 'groups') : ui.tab.get(v.id) || (v.stage === 'knockout' ? 'ko' : 'groups');
    const tabs = opts.dark ? '' : `<div class="ob-seg" style="margin-bottom:12px">${[['groups', 'Groups'], ['ko', 'Knockout']].map(([k, l]) => `<button data-act="obTab" data-t="${k}" class="${k === tab ? 'on' : ''}" aria-pressed="${k === tab}">${l}</button>`).join('')}</div>`;
    return tabs + (tab === 'ko' ? (v.stage === 'knockout' ? bigBracket(v, opts) : '<p class="muted">The knockout starts when every group match is done.</p>') : groupsHtml(v, opts));
  }
  if (v.everyone) return bowlBoard(v, opts);
  if (v.format === 'heats') return heatsHtml(v, opts);
  if (v.format === 'robin' || v.format === 'swiss') return standingsHtml(v, opts);
  if (v.format === 'score') return K.bracketHtml(v, opts);
  return bigBracket(v, opts);
}

// ---- Result entry, used by players, the desk and scorekeepers ----
const drawsOk = (v, m) => v.format === 'robin' || v.format === 'swiss' || m.bracket === 'G';
function resultForm(v, m, { who = 'manager', act = 'obRes' } = {}) {
  if (m.heat) {
    return `<form data-submit="${act}Heat" class="ob-places"><input type="hidden" name="mid" value="${m.id}"><div class="tiny muted">Place each runner (1 is first)</div>
      ${m.heat.map((p) => `<label class="ob-place"><select name="p${p.entryId}" class="cup-input" aria-label="Place for ${esc(p.name)}"><option value="">–</option>${m.heat.map((_, k) => `<option>${k + 1}</option>`).join('')}</select>${esc(p.name)}</label>`).join('')}
      <button class="btn sm primary" type="submit">Save places</button><p class="form-error" role="alert"></p></form>`;
  }
  if (v.winMode === 'vote') return who === 'manager' ? `<button class="btn sm soft" data-act="obClose" data-id="${m.id}">Close the vote now (${m.votes?.a ?? 0}-${m.votes?.b ?? 0})</button>` : '';
  const a = esc(m.a?.name); const b = esc(m.b?.name);
  if (isBowl(v)) return bowlForm(v, m, act, who === 'player' ? 'Send score' : 'Save');
  if (v.winMode === 'score') {
    return `<form data-submit="${act}" class="ob-scoref"><input type="hidden" name="mid" value="${m.id}"><label>${a}<input class="cup-input" name="a" type="number" min="0" step="any" inputmode="decimal" required></label><span class="tiny muted">to</span><label>${b}<input class="cup-input" name="b" type="number" min="0" step="any" inputmode="decimal" required></label><button class="btn sm primary" type="submit">${who === 'player' ? 'Send score' : 'Save'}</button><p class="form-error" role="alert"></p></form>`;
  }
  if (v.winMode === 'sets') {
    return `<form data-submit="${act}" class="ob-scoref"><input type="hidden" name="mid" value="${m.id}"><label style="flex:1">Sets, ${a} first (like 11-5, 8-11, 11-9)<input class="cup-input" name="sets" required placeholder="11-5, 8-11, 11-9" autocomplete="off"></label><button class="btn sm primary" type="submit">${who === 'player' ? 'Send' : 'Save'}</button><p class="form-error" role="alert"></p></form>`;
  }
  return `<div class="row" style="gap:6px"><button class="btn sm ${who === 'player' ? 'primary' : 'soft'}" data-act="${act}Pick" data-id="${m.id}" data-w="${m.a?.entryId}">${who === 'player' && v.me?.entryId === m.a?.entryId ? 'We won' : `${a} won`}</button><button class="btn sm ${who === 'player' ? 'primary' : 'soft'}" data-act="${act}Pick" data-id="${m.id}" data-w="${m.b?.entryId}">${who === 'player' && v.me?.entryId === m.b?.entryId ? 'We won' : `${b} won`}</button>${drawsOk(v, m) ? `<button class="btn sm soft" data-act="${act}Pick" data-id="${m.id}" data-w="0">Draw</button>` : ''}</div>`;
}
function bodyFrom(v, f) {
  if (isBowl(v)) return { scores: { a: Number(f.a), b: Number(f.b) }, winner: Number(f.winner) || 0 };
  if (v.winMode === 'score') return { scores: { a: Number(f.a), b: Number(f.b) } };
  if (v.winMode === 'sets') {
    const sets = String(f.sets || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => x.split(/\s*[-–:to ]+\s*/).map(Number));
    if (!sets.length || sets.some((x) => x.length !== 2 || x.some((n) => !Number.isFinite(n)))) throw new Error('Type each set like 11-5.');
    return { sets };
  }
  return {};
}
function placesFrom(m, f) {
  const order = [];
  for (const p of m.heat) {
    const k = Number(f[`p${p.entryId}`]);
    if (!k) throw new Error(`Give ${p.name} a place.`);
    if (order[k - 1]) throw new Error('Two runners have the same place.');
    order[k - 1] = p.entryId;
  }
  return order;
}
function resultHandlers(v, url, after) {
  const find = (id) => v.matches.find((m) => m.id === Number(id));
  const send = async (mid, body) => { const r = await C.api('POST', url(mid), body); after?.(r); return r; };
  return {
    obRes: async (f) => { await send(f.mid, { ...bodyFrom(v, f), asOrganizer: true }); C.toast('Result saved.'); },
    obResPick: async (el) => { await send(el.dataset.id, { winner: Number(el.dataset.w), asOrganizer: true }); C.toast('Result saved.'); },
    obResHeat: async (f) => { await send(f.mid, { places: placesFrom(find(f.mid), f), asOrganizer: true }); C.toast('Places saved.'); },
    obMine: async (f) => { await send(f.mid, bodyFrom(v, f)); C.toast('Sent. The other side confirms it.'); },
    obMinePick: async (el) => { await send(el.dataset.id, { winner: Number(el.dataset.w) }); C.toast('Sent. The other side confirms it.'); },
  };
}

// ---- Shared bits ----
function announceHtml(v) {
  return v.announce?.text ? `<div class="ob-announce">${sicon('spark', 20, '#7A4B00')}<span><b>${esc(v.organizer?.name || 'Organizer')}:</b> ${esc(v.announce.text)}</span><span class="tiny">${esc(timeOf(v.announce.at))}</span></div>` : '';
}
function subLine(v) {
  return [v.gameName && v.gameName !== v.name ? v.gameName : null, formatName(v), v.format === 'heats' || v.format === 'score' || isBowl(v) ? null : WIN[v.winMode], `${K.fmtN(v.count)} ${entryWord(v, v.count)}`,
    v.tables?.length && !v.everyone ? `${v.tables.length} ${courtWord(v, v.tables.length)}` : null, v.placeName, v.organizer ? `by ${v.organizer.name}` : null].filter(Boolean).map(esc).join(' · ');
}
const publicUrl = (v) => (v.publicPath ? `${location.origin}${v.publicPath}` : '');
function shareCard(v, { small = false } = {}) {
  if (!v.publicPath) return '';
  return `<div class="card ob-share"><h2 style="font-size:17px">Anyone can watch</h2>
    <div class="row" style="gap:12px;flex-wrap:nowrap;margin-top:8px"><img src="/api/cups/${v.id}/qr.svg" alt="QR code for the bracket's public page" width="${small ? 78 : 96}" height="${small ? 78 : 96}" class="cup-qr"><div style="min-width:0"><div class="small" style="font-weight:800;word-break:break-all">${esc(location.host)}${esc(v.publicPath)}</div><div class="tiny muted">View only. No account needed.</div>
    <button class="btn sm soft" data-act="obCopy" data-url="${esc(publicUrl(v))}" style="margin-top:6px">Copy link</button></div></div></div>`;
}
function champHtml(v) {
  const ch = v.champion;
  if (!ch) return '';
  const byPlace = (p) => v.entries.filter((e) => e.place === p);
  const pod = (e, place, h) => (e ? `<div class="cup-pod"><span class="${place === 1 ? 'glow' : ''}">${K.person(e, place === 1 ? 96 : 72)}</span><b>${esc(e.name)}</b><div class="cup-pod-step p${place}" style="height:${h}px">${K.cupSvg(place === 1 ? 3 : place === 2 ? 2 : 1, 46)}<span>${place}</span></div></div>` : '');
  const top = v.entries.filter((e) => e.place).sort((a, b) => a.place - b.place);
  return `<section class="cup-champion ob-champ">${Array.from({ length: 8 }, (_, i) => `<span class="cup-conf" style="left:${8 + i * 11}%;animation-delay:${(i * 0.37) % 1.6}s;background:${['#F59E0B', '#5EEAD4', '#F43F5E', '#A78BFA', '#FDE68A', '#38BDF8'][i % 6]}"></span>`).join('')}
    <div class="cup-champ-main"><div class="label gold">${esc(v.name).toUpperCase()}</div><h2 class="cup-pop">${esc(ch.name)} ${v.teamSize > 1 ? 'are' : 'is'} the champion!</h2>
      <div class="cup-champ-sub">${esc(subLine(v))}</div>
      <div class="cup-podium">${pod(byPlace(2)[0], 2, 120)}${pod(ch, 1, 170)}${pod(byPlace(3)[0], 3, 92)}</div></div>
    <div class="cup-champ-side"><div class="label" style="color:#FDE68A">FINAL PLACES</div>
      ${top.slice(0, 8).map((e) => `<div class="cup-reward"><span class="ob-place-n">${e.place}</span>${K.person(e, 32)}<div><b>${esc(e.name)}</b>${e.members ? `<div class="tiny muted">${esc(e.members)}</div>` : ''}</div></div>`).join('')}
      ${v.public ? '' : `<a class="btn soft" href="/api/cups/${v.id}/export.csv" download style="width:100%">Download results</a>`}</div></section>`;
}

// ---- One open bracket ----
export function renderOpenCup(v, { force = false } = {}) {
  const guest = !C.S.me;
  document.body.classList.toggle('cup-guest', guest);
  const btns = [
    v.publicPath ? `<button class="btn sm soft" data-act="obCopy" data-url="${esc(publicUrl(v))}">Share link</button>` : '',
    v.canManage && v.status !== 'cancelled' ? `<a class="btn sm soft" href="/cups/${v.id}/tv">${K.icon('tv', 16)}TV mode</a>` : '',
    v.status !== 'signup' ? '<button class="btn sm soft" data-act="obPrint">Print</button>' : '',
    v.status !== 'signup' ? `<a class="btn sm soft" href="/api/cups/${v.id}/export.csv" download>Export</a>` : '',
    v.canManage && (v.status === 'running' || v.status === 'signup') ? `<a class="btn sm dark" href="/cups/${v.id}/desk">${K.icon('users', 16)}Event desk</a>` : '',
  ].join('');
  const header = `<div class="cup-head-row">${openTile(v, 54)}<div class="spacer" style="min-width:0"><div class="row" style="gap:10px"><h1 style="font-size:30px">${esc(v.name)}</h1>${K.modeChip(v)}${K.statusChip(v)}</div>
    <div class="small muted" style="font-weight:700">${subLine(v)}</div></div><div class="row ob-head-btns" style="gap:8px">${btns}${guest ? '' : '<a class="btn sm soft" href="/cups">All cups</a>'}</div></div>`;
  const body = v.status === 'signup' ? signupHtml(v) : v.status === 'cancelled' ? '<div class="card"><h2>This bracket was cancelled</h2></div>' : runHtml(v);
  paint(`${announceHtml(v)}${header}${v.status === 'done' ? champHtml(v) : ''}${body}`, handlers(v), { force });
  afterPaint(v);
}
function afterPaint(v) {
  if (ui.find && ui.scrollTo) {
    ui.scrollTo = false;
    document.querySelector('.cup-m.hit')?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }
  void v;
}

const bowlerText = (e) => `<span class="small muted">${e.avg == null ? 'No average yet' : `Average ${e.avg}`} · <b class="ob-hc">+${e.handicap}</b></span>`;
/** Bowling: add one bowler at a time (or tap family), and the handicap rule. */
const bowlAddHtml = (v) => `${addBowlerCard(v)}
    <form class="card stack" data-submit="obHcpRule"><h2 style="font-size:18px">Handicap rule</h2>${hcpRuleFields(v.hcpPct, v.hcpBase)}<div class="row" style="justify-content:flex-end"><button class="btn sm soft" type="submit">Save rule</button></div><p class="form-error" role="alert"></p></form>`;
function addBowlerCard(v) {
  const inIds = new Set(v.entries.map((e) => e.userId).filter(Boolean));
  const fam = (familyCache || []).filter((u) => u.role !== 'guest' && !inIds.has(u.id));
  return `<form class="card stack" data-submit="obAddBowler"><h2 style="font-size:18px">Add a bowler</h2>
      <div class="ob-addb"><label class="cup-field">NAME<input id="obBName" class="cup-input" name="name" maxlength="60" required autocomplete="off"></label><label class="cup-field">AVERAGE<input class="cup-input" name="avg" type="number" min="0" max="300" inputmode="numeric" placeholder="160"></label><label class="cup-field">HANDICAP<input class="cup-input" name="hcp" type="number" min="0" max="300" inputmode="numeric" placeholder="auto"></label><button class="btn primary" type="submit">Add</button></div>
      <p class="tiny muted" style="margin:0">Leave the handicap empty and it comes from the average (${esc(hcpRule(v))}). Type one to use that instead.</p>
      ${fam.length ? `<div class="cup-sub">Or tap family to add them</div><div class="ob-fam">${fam.map((u) => `<button class="ob-check" type="button" data-act="obAddFam" data-id="${u.id}">${C.av(u, 24)}${esc(u.name)}</button>`).join('')}</div>` : ''}<p class="form-error" role="alert"></p></form>`;
}
const hcpRuleFields = (pct, base) => `<div class="cup-grid3"><label class="cup-field">HANDICAP<select class="cup-input" name="hcpPct">${[...new Set([0, 70, 80, 90, 100, pct])].sort((a, b) => a - b).map((n) => `<option value="${n}"${n === pct ? ' selected' : ''}>${n ? `${n}% of the difference` : 'Only what I type in'}</option>`).join('')}</select></label>
  <label class="cup-field">FROM A BASE AVERAGE OF<input class="cup-input" type="number" name="hcpBase" min="100" max="300" value="${base}" required></label></div>`;
function loadFamily() {
  if (!familyCache) C.api('GET', '/family').then((d) => { familyCache = d.members || []; C.S.cupRefresh?.(); }).catch(() => { familyCache = []; });
}

function signupHtml(v) {
  if (isBowl(v) && v.canManage) loadFamily();
  const ins = v.entries.filter((e) => e.status === 'in');
  const pend = v.entries.filter((e) => e.status === 'pending');
  const manual = v.canManage && v.seeding === 'manual';
  const shown = ins.slice(0, 300);
  const list = shown.map((e, i) => `<div class="cup-entry">${manual ? `<span class="seed">${i + 1}</span>` : ''}${K.person(e, 30)}<span class="spacer" style="min-width:0"><b>${esc(e.name)}</b>${e.members ? `<span class="tiny muted"> · ${esc(e.members)}</span>` : ''}</span>${isBowl(v) ? (v.canManage ? bowlerFields(e) : bowlerText(e)) : ''}
    ${manual && i > 0 ? `<button class="btn sm soft" data-act="up" data-id="${e.entryId}" aria-label="Move ${esc(e.name)} up">Up</button>` : ''}${v.canManage ? `<button class="btn sm link danger" data-act="remove" data-id="${e.entryId}">Remove</button>` : ''}</div>`).join('');
  const est = estimate(v.format, ins.length, Math.max(1, v.tables.length), { groupSize: v.groupSize, heatSize: v.heatSize, advance: v.advance, minutes: v.matchMinutes || 15 });
  if (v.everyone) est.text = everyonePlan(ins.length, v.bowlKeep, v.scoreRounds, v.losers).text;
  return `<div class="cup-cols"><div class="cup-main stack">
    <div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:21px">In the bracket · ${K.fmtN(ins.length)}</h2>${v.canJoin ? `<button class="btn primary" data-act="join">${K.icon('check', 18, '#fff', 3)}Add me</button>` : ''}</div>
      ${pend.length && v.canManage ? `<div class="cup-sub" style="margin-top:12px">Signed up from the link · let them in?</div>${pend.map((e) => `<div class="cup-entry">${K.person(e, 28)}<b class="spacer">${esc(e.name)}${e.members ? ` <span class="tiny muted">${esc(e.members)}</span>` : ''}${isBowl(v) ? ` ${bowlerText(e)}` : ''}</b><button class="btn sm primary" data-act="approve" data-id="${e.entryId}">Let in</button><button class="btn sm link danger" data-act="reject" data-id="${e.entryId}">No</button></div>`).join('')}` : ''}
      <div class="stack" style="gap:0;margin-top:10px">${list || '<p class="muted">Nobody yet. Add names below.</p>'}</div>${ins.length > shown.length ? `<p class="small muted">And ${K.fmtN(ins.length - shown.length)} more.</p>` : ''}</div>
    ${v.canManage ? `${isBowl(v) ? bowlAddHtml(v) : ''}<form class="card stack" data-submit="obAdd"><h2 style="font-size:18px">${isBowl(v) ? 'Paste a list' : 'Add more'}</h2><label class="cup-field">${isBowl(v) ? 'ONE PER LINE: NAME, AVERAGE, HANDICAP (LIKE "Ray, 165")' : 'ONE PER LINE. TEAMS: "Team name: Ray, Mia"'}<textarea id="obAddNames" data-keep class="cup-input" name="names" rows="5"></textarea></label>
      <div class="row" style="gap:8px"><label class="btn sm soft">Import a spreadsheet<input type="file" accept=".csv,.txt,text/csv,text/plain" data-change="obImport" data-target="obAddNames"${isBowl(v) ? ' data-cols="3"' : ''} hidden></label><span class="spacer"></span><button class="btn primary" type="submit">Add</button></div><p class="form-error" role="alert"></p></form>
      <div class="card row" style="justify-content:space-between"><div><b>Ready?</b><div class="small muted">${esc(est.text)}</div></div><div class="row"><button class="btn link danger" data-act="cancel">Cancel</button><button class="btn amber" data-act="start">${K.icon('play', 18)}Start the bracket</button></div></div>` : ''}
  </div><aside class="cup-side stack">${shareCard(v)}
    ${v.canManage ? `<div class="card"><h2 style="font-size:17px">Sign up from the link</h2><p class="small muted" style="margin:6px 0 10px">${v.signupOpen ? 'On: people can add their name on the public page. You let each one in.' : 'Off: only you add names.'}</p><button class="btn sm soft" data-act="obSignup" data-on="${v.signupOpen ? 0 : 1}">${v.signupOpen ? 'Turn off' : 'Turn on'}</button></div>` : ''}
    ${aboutCard(v)}</aside></div>`;
}
function aboutCard(v) {
  const lines = [
    ['map', v.everyone ? `${EVERYONE}: ${isPairs(v) ? `all in round one, each with an opponent. The higher score moves on.${v.losers ? ' Lose once and you drop to the losers bracket, lose again and you are out. The last bowler on each side meets in the final.' : ''} An odd bowler makes a group of 3, so nobody sits out.` : isCut(v) ? 'all in round one, then the top half moves on each round until one is left.' : `all in round one, ${v.scoreRounds === 1 ? 'one game' : `${v.scoreRounds} games`} each. Highest total wins.`}` : `${OPEN_FORMAT[v.format]}: ${FORMAT_HELP[v.format]}`],
    v.format === 'heats' || v.format === 'score' ? null : ['check', `${WIN[v.winMode]}${v.pointsTo ? `, first to ${v.pointsTo}` : ''}${v.winMode === 'sets' ? `, best of ${v.setsBestOf}` : ''}. ${v.winMode === 'vote' ? `Each round is open for ${v.matchHours >= 24 ? `${Math.round(v.matchHours / 24)} day${v.matchHours >= 48 ? 's' : ''}` : `${v.matchHours} hours`}; a tie goes to the higher seed.` : 'Both sides, a scorekeeper or the organizer enter it. If they disagree, the organizer settles it.'}`],
    isBowl(v) ? ['trophy', `Handicap: ${hcpRule(v)}. Type the pins knocked down and the handicap is added.${v.everyone ? '' : ' Highest total wins; a tie goes to a roll-off.'}`] : null,
    v.tables?.length && !v.everyone ? ['clock', `${v.tables.length} ${courtWord(v, v.tables.length)}${v.matchMinutes ? `, ${v.matchMinutes} minutes a match` : ''}. A free ${courtWord(v)} gets the next match.`] : null,
    ['star', 'No trophies or Moon Points: just bragging rights and the champion screen.'],
  ].filter(Boolean);
  return `<div class="card"><h2 style="font-size:17px">How it works</h2><div class="stack" style="gap:10px;margin-top:10px">${lines.map(([ic, t]) => `<div class="row small" style="gap:10px;flex-wrap:nowrap;align-items:flex-start">${K.icon(ic, 18, '#0F766E')}<span>${esc(t)}</span></div>`).join('')}</div></div>`;
}

function myHtml(v) {
  if (!v.me || v.status !== 'running' || v.everyone) return '';
  const mine = v.matches.filter((m) => m.mine && m.status !== 'done' && !(m.a?.bye || m.b?.bye));
  const m = mine.find((x) => x.status !== 'pending') || mine[0];
  if (!m) return `<div class="ob-mine"><b>${v.format === 'heats' || v.format === 'swiss' ? 'Waiting for the next round.' : 'No match for you right now.'}</b></div>`;
  if (m.status === 'pending') return `<div class="ob-mine"><b>Your next match:</b> waiting for the match before to finish.</div>`;
  const opp = m.heat ? `${m.heat.length - 1} others` : esc((m.a?.entryId === v.me.entryId ? m.b : m.a)?.name);
  const where = m.table ? ` · ${esc(m.table)}` : m.wantCourt ? ` · next on ${esc(m.wantCourt)}` : '';
  const said = m.reports?.[v.me.entryId];
  let act = '';
  if (m.status === 'dispute') act = '<span class="small">Different results came in. The organizer will settle it.</span>';
  else if (said !== undefined) act = `<span class="small">You sent your result. Waiting for the other side (it stands after 3 minutes).</span>`;
  else if (!m.heat && v.winMode !== 'vote') act = resultForm(v, m, { who: 'player', act: 'obMine' });
  return `<div class="ob-mine">${K.icon('bell', 20, '#7A4B00')}<div style="flex:1;min-width:0"><b>Your match: ${m.heat ? esc(m.roundName) : `you vs ${opp}`}${where}</b><div class="small">${esc(m.roundName)}${m.heat ? ` with ${opp}` : ''}</div></div>${act}</div>`;
}
function voteHtml(v) {
  if (v.winMode !== 'vote' || v.status !== 'running' || !C.S.me) return '';
  const open = v.matches.filter((m) => m.status === 'ready' && m.votes);
  if (!open.length) return '';
  const card = (m) => {
    const opt = (s, k) => `<button class="ob-vote${m.votes.mine === k ? ' on' : ''}" data-act="obVote" data-id="${m.id}" data-s="${k}" aria-pressed="${m.votes.mine === k}">${K.person(s, 36)}<b>${esc(s?.name)}</b><span class="tiny">${m.votes[k]} vote${m.votes[k] === 1 ? '' : 's'}</span></button>`;
    return `<div class="ob-votecard"><div class="tiny muted" style="font-weight:800">${esc(m.roundName)}${m.deadline ? ` · closes ${esc(K.whenShort(m.deadline))}` : ''}</div><div class="ob-vote-row">${opt(m.a, 'a')}<span class="tv-vs" style="color:var(--muted)">vs</span>${opt(m.b, 'b')}</div></div>`;
  };
  return `<div class="card"><h2 style="font-size:19px">Vote now</h2><p class="small muted" style="margin:4px 0 12px">Tap your pick. You can change it until the round closes.</p><div class="ob-votes">${open.slice(0, 32).map(card).join('')}</div></div>`;
}
function runHtml(v) {
  const main = v.everyone ? `${bowlSheet(v)}<div class="card"><h2 style="font-size:20px;margin-bottom:8px">${boardTitle(v)}</h2><div id="bsStand">${mainHtml(v)}</div></div>` : `<div class="card cup-bracket-card">${mainHtml(v)}</div>`;
  const cancel = v.canManage && v.status === 'running' ? '<div class="card row" style="justify-content:space-between"><span class="small muted">Called off?</span><button class="btn sm link danger" data-act="cancel">Cancel bracket</button></div>' : '';
  const late = v.everyone && v.canManage && v.status === 'running' && !(isCut(v) && v.bowlRound > 1);
  if (late) loadFamily();
  return `${myHtml(v)}${voteHtml(v)}<div class="cup-cols"><div class="cup-main stack">${main}${late ? addBowlerCard(v) : ''}</div>
    <aside class="cup-side stack">${shareCard(v, { small: true })}${aboutCard(v)}${cancel}</aside></div>`;
}

function handlers(v) {
  const refresh = () => C.S.cupRefresh?.();
  const post = async (url, body = {}) => { const r = await C.api('POST', url, body); await refresh(); return r; };
  return {
    ...K.handlersFor(v),
    ...resultHandlers(v, (mid) => `/cups/${v.id}/matches/${mid}/report`, refresh),
    ...viewHandlers(v, () => renderOpenCup(v, { force: true })),
    ...bowlerHandler(v),
    ...(v.everyone ? bowlHandlers(v, `/cups/${v.id}/scores`, () => C.api('GET', `/cups/${v.id}`)) : {}),
    obAddBowler: async (f, form) => {
      await C.api('POST', `/cups/${v.id}/entries`, { bowlers: [{ name: f.name, avg: f.avg, hcp: f.hcp }] }).then((r) => { if (!r.added) throw new Error(`${f.name} is already in.`); });
      form.reset();
      renderOpenCup(await C.api('GET', `/cups/${v.id}`), { force: true });
      document.getElementById('obBName')?.focus(); // ready for the next one
    },
    obAddFam: async (el) => { await post(`/cups/${v.id}/entries`, { bowlers: [{ userId: Number(el.dataset.id) }] }); },
    obHcpRule: async (f) => { await post(`/cups/${v.id}/handicap`, { base: f.hcpBase, pct: f.hcpPct }); C.toast('Handicaps updated.'); },
    obVote: async (el) => { await post(`/cups/${v.id}/matches/${el.dataset.id}/vote`, { side: el.dataset.s }); },
    obClose: async (el) => { if (K.confirmLike(el, 'Tap again to close it')) await post(`/cups/${v.id}/matches/${el.dataset.id}/close`); },
    obAdd: async (f, form) => { const r = await post(`/cups/${v.id}/entries`, { names: f.names }); form.reset(); document.getElementById('obAddNames').value = ''; C.toast(`Added ${r.added}.`); },
    obSignup: async (el) => { await post(`/cups/${v.id}/signup-open`, { open: el.dataset.on === '1' }); },
  };
}
/** Bracket viewer controls and other things every open page shares. */
function viewHandlers(v, redraw) {
  return {
    obFrom: (el) => { ui.from.set(v.id, Number(el.dataset.r)); redraw(); },
    obSide: (el) => { ui.side.set(v.id, el.dataset.s); ui.from.delete(v.id); redraw(); },
    obTab: (el) => { ui.tab.set(v.id, el.dataset.t); redraw(); },
    obZoom: (el) => {
      const z = ui.zoom.get(v.id) || 1;
      let next = el.dataset.z === '+' ? z * 1.2 : el.dataset.z === '-' ? z / 1.2 : 1;
      if (el.dataset.z === 'fit') {
        const box = document.querySelector('.ob-scroll'); const inner = box?.querySelector('.cup-bracket');
        if (box && inner) next = Math.min(1, (box.clientWidth - 8) / inner.offsetWidth, Math.max(0.25, 700 / inner.offsetHeight));
        ui.from.set(v.id, 1);
      }
      ui.zoom.set(v.id, Math.max(0.25, Math.min(2, next)));
      redraw();
    },
    obFind: (f) => {
      ui.find = String(f.q || '').trim();
      if (ui.find) {
        const q = ui.find.toLowerCase();
        const m = v.matches.filter((x) => [x.a, x.b].some((s) => s?.name?.toLowerCase().includes(q))).sort((a, b) => b.round - a.round)[0];
        if (m && m.bracket === 'W') ui.from.set(v.id, Math.min(ui.from.get(v.id) || m.round, m.round));
        if (!m) C.toast('Nobody by that name.');
      }
      ui.scrollTo = true;
      document.activeElement?.blur();
      redraw();
    },
    obClear: () => { ui.find = ''; redraw(); },
    obPrint: () => window.print(),
    obCopy: async (el) => {
      try { await navigator.clipboard.writeText(el.dataset.url); C.toast('Link copied.'); } catch { C.toast(esc(el.dataset.url), { ms: 12000 }); }
    },
    obImport: (el) => {
      const file = el.files?.[0];
      if (!file) return;
      const rd = new FileReader();
      rd.onload = () => {
        const cols = Number(el.dataset.cols) || 1; // bowling reads name, average, handicap
        const rows = String(rd.result || '').split(/\r?\n/).map((r) => r.split(/,|\t/).slice(0, cols).map((x) => x.replace(/^"|"$/g, '').trim()).join(', ').replace(/(, )+$/, '')).filter(Boolean);
        if (rows.length && /^(name|team|player|entry|bowler)s?$/i.test(rows[0].split(',')[0])) rows.shift();
        const t = document.getElementById(el.dataset.target);
        if (t) { t.value = (t.value ? `${t.value.trim()}\n` : '') + rows.join('\n'); t.dispatchEvent(new Event('input', { bubbles: true })); }
        C.toast(`Read ${rows.length} names.`);
      };
      rd.readAsText(file);
    },
  };
}

// ---- Event desk: courts, the queue, disputes, helpers ----
let familyCache = null;
export function renderOpenDesk(v) {
  loadFamily();
  const busy = v.matches.filter((m) => (m.status === 'ready' || m.status === 'dispute') && m.table);
  const waiting = v.matches.filter((m) => m.status === 'ready' && !m.table);
  const disputes = v.matches.filter((m) => m.status === 'dispute');
  const nameOfEntry = (id) => v.entries.find((e) => e.entryId === Number(id))?.name || (id === 'k' ? 'Scorekeeper' : 'Someone');
  const said = (m) => Object.entries(m.reports || {}).map(([k, w]) => `${esc(nameOfEntry(k))} says ${w ? esc(nameOfEntry(w)) : 'draw'}`).join('; ');
  const names = (m) => (m.heat ? esc(m.heat.map((p) => p.name).join(', ')) : `<b>${esc(sideName(m.a))}</b> <span class="tiny muted">vs</span> <b>${esc(sideName(m.b))}</b>`);
  const courts = v.tables.map((t) => {
    const m = busy.find((x) => x.table === t);
    const next = waiting.find((x) => x.wantCourt === t);
    if (!m) return `<div class="cup-tbl done"><div class="cup-tbl-name">${esc(t)}</div><div class="tiny muted">${v.status === 'running' ? 'Free' : 'Waiting for the start'}</div>${next ? `<div class="tiny">Next: ${names(next)}</div>` : ''}</div>`;
    return `<div class="cup-tbl ${m.status === 'dispute' ? 'bad' : ''}"><div class="row" style="justify-content:space-between"><div class="cup-tbl-name">${esc(t)}</div>${m.timerEnds || m.timerLeft != null ? `<span class="cup-chip" ${K.timerAttr(m)}>${K.timerText(m)}</span>` : ''}</div>
      <div class="small">${names(m)}</div><div class="tiny muted">${esc(m.roundName)}${m.group ? ` · ${groupName(m.group)}` : ''}</div>
      ${m.status === 'dispute' ? `<div class="cup-tbl-bad">${K.icon('shield', 16, '#9F1239')}${said(m)}</div>` : ''}
      ${resultForm(v, m)}${m.timerEnds || m.timerLeft != null ? `<button class="btn sm link" data-act="time" data-id="${m.id}" data-min="5">+5 min</button>` : ''}
      ${next ? `<div class="tiny muted" style="border-top:1px dashed var(--line);padding-top:6px">Next: ${names(next)}</div>` : ''}</div>`;
  }).join('');
  const per = Math.max(1, v.tables.length); const mins = v.matchMinutes || 15;
  const queue = waiting.slice(0, 60).map((m, i) => `<div class="ob-q"><div style="flex:1;min-width:0"><div class="small">${names(m)}</div><div class="tiny muted">${esc(m.roundName)}${m.group ? ` · ${groupName(m.group)}` : ''}${v.tables.length ? ` · about ${esc(timeOf(K.serverNow() + (Math.floor(i / per) + 1) * mins * 60e3))}` : ''}</div></div>
    ${v.tables.length ? `<label class="sr-only" for="obc${m.id}">Court for this match</label><select id="obc${m.id}" class="cup-input" data-change="obCourt" data-id="${m.id}" style="width:auto"><option value="">Next free ${courtWord(v)}</option>${v.tables.map((t) => `<option${m.wantCourt === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>` : resultForm(v, m)}</div>`).join('');
  const fam = (familyCache || []).filter((u) => u.role !== 'kid' && u.role !== 'guest' && !(v.helpers || []).some((h) => h.userId === u.id) && u.id !== v.organizer?.id);
  const helpers = `<div class="card"><h2 style="font-size:18px">Helpers</h2><p class="small muted" style="margin:4px 0 10px">Co-organizers can do anything here. Scorekeepers only enter scores, from a link, with no account.</p>
    <div class="stack" style="gap:8px">${(v.helpers || []).map((h) => `<div class="cup-entry" style="padding:6px 0">${K.icon(h.role === 'co' ? 'shield' : 'check', 18, '#0F766E')}<span class="spacer small"><b>${esc(h.name)}</b> · ${h.role === 'co' ? 'co-organizer' : `scores ${h.courts.length ? esc(h.courts.join(', ')) : `every ${courtWord(v)}`}`}</span>
      ${h.link ? `<button class="btn sm soft" data-act="obCopy" data-url="${esc(location.origin + h.link)}">Copy link</button>` : ''}<button class="btn sm link danger" data-act="obUnhelp" data-id="${h.id}">Remove</button></div>`).join('') || '<span class="small muted">None yet.</span>'}</div>
    <form data-submit="obScorer" class="stack" style="gap:6px;margin-top:12px"><div class="cup-sub">New scorekeeper link</div><label class="sr-only" for="obScName">Scorekeeper's name</label><input id="obScName" data-keep class="cup-input" name="name" maxlength="30" placeholder="Name, like Coach Kim">
      ${v.tables.length && !v.everyone ? `<div class="row" style="gap:6px">${v.tables.map((t, i) => `<label class="ob-check"><input type="checkbox" name="court${i}" value="${esc(t)}">${esc(t)}</label>`).join('')}</div><span class="tiny muted">No ${courtWord(v, 2)} ticked: every ${courtWord(v)}.</span>` : ''}
      <button class="btn sm soft" type="submit">Make link</button><p class="form-error" role="alert"></p></form>
    ${fam.length ? `<form data-submit="obCo" class="row" style="gap:6px;margin-top:12px"><label class="sr-only" for="obCoPick">Co-organizer</label><select id="obCoPick" name="userId" class="cup-input" style="flex:1">${fam.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select><button class="btn sm soft" type="submit">Add co-organizer</button></form>` : ''}</div>`;
  const bowlers = isBowl(v) && v.status === 'running' ? `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:18px">Handicaps</h2><button class="btn sm soft" data-act="obHcps" aria-expanded="${!!ui.hcps}">${ui.hcps ? 'Hide' : 'Change'}</button></div>
    ${ui.hcps ? `<p class="small muted" style="margin:4px 0 6px">${v.everyone ? 'A change counts right away, except in rounds that are closed.' : 'Finished games keep the handicap they were bowled with.'}</p>${v.entries.filter((e) => e.status === 'in').map((e) => `<div class="cup-entry"><b class="spacer">${esc(e.name)}</b>${bowlerFields(e)}</div>`).join('')}` : ''}</div>` : '';
  const html = `<div class="cup-head-row">${openTile(v, 54)}<div class="spacer"><div class="row" style="gap:10px"><h1 style="font-size:28px">Event desk</h1>${K.statusChip(v)}${v.paused ? K.chip('Paused', 'warn', 'pause') : ''}</div>
      <div class="small muted" style="font-weight:700">${esc(v.name)} · ${v.everyone ? bowlProgress(v) : `${v.matches.filter((m) => m.status === 'done' && m.note !== 'Bye').length} of ${v.matches.filter((m) => m.note !== 'Bye').length} matches played`}</div></div>
      <a class="btn sm dark" href="/cups/${v.id}/tv">${K.icon('tv', 16)}TV mode</a><a class="btn sm soft" href="/cups/${v.id}">Bracket</a></div>
    ${announceHtml(v)}
    <div class="ob-desk"><div class="stack" style="min-width:0">
      ${v.status === 'signup' ? `<div class="card row" style="justify-content:space-between"><div><b>${K.fmtN(v.count)} ${entryWord(v, v.count)} in</b><div class="small muted">${v.everyone ? 'Round one opens for everyone when you start.' : `${isBowl(v) ? 'Lanes' : 'Courts'} fill up as soon as you start.`}</div></div><button class="btn amber" data-act="start">${K.icon('play', 18)}Start the bracket</button></div>` : ''}
      ${v.everyone ? `${bowlSheet(v)}${v.status === 'signup' ? '' : `<div class="card"><h2 style="font-size:20px;margin-bottom:8px">${boardTitle(v)}</h2><div id="bsStand">${mainHtml(v)}</div></div>`}` : `${v.tables.length ? `<div class="cup-tbls">${courts}</div>` : ''}
      <div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:18px">${v.tables.length ? `Waiting for a ${courtWord(v)}` : 'Ready to play'} · ${waiting.length}</h2>${v.tables.length ? `<span class="small muted">Pick a ${courtWord(v)} to move one. Only that match moves.</span>` : ''}</div>${queue || '<p class="small muted">Nothing waiting.</p>'}</div>`}
    </div><aside class="stack">
      ${disputes.length ? `<div class="card ob-needs"><h2 style="font-size:18px">Needs you</h2>${disputes.map((m) => `<div class="ob-q" style="display:block"><div class="small"><b>Results don't match</b> · ${names(m)}</div><div class="tiny muted">${said(m)}</div>${resultForm(v, m)}</div>`).join('')}</div>` : ''}
      <form class="card stack" data-submit="obAnnounce" style="gap:8px"><h2 style="font-size:18px">Message everyone</h2><label class="sr-only" for="obAnn">Message</label><input id="obAnn" data-keep class="cup-input" name="text" maxlength="200" placeholder="Final starts at 6:30 on ${isBowl(v) ? 'Lane 1' : 'Court 1'}"><div class="row" style="gap:6px"><button class="btn sm soft" type="submit">Show it</button>${v.announce ? '<button class="btn sm link" type="button" data-act="obUnannounce">Clear</button>' : ''}</div><span class="tiny muted">Shows on the bracket, the public page and phones.</span></form>
      ${bowlers}${helpers}
      <div class="card stack" style="gap:8px">${v.status === 'running' && v.tables.length && v.matchMinutes && !v.everyone ? `<button class="btn soft" data-act="pause">${K.icon(v.paused ? 'play' : 'pause', 16)}${v.paused ? 'Resume timers' : 'Pause all timers'}</button>` : ''}${v.status === 'running' && v.format === 'score' && !v.everyone ? '<button class="btn amber" data-act="finish">Finish now</button>' : ''}${['signup', 'running'].includes(v.status) ? '<button class="btn link danger" data-act="cancel">Cancel bracket</button>' : ''}</div>
    </aside></div>`;
  const refresh = () => C.S.cupRefresh?.();
  const post = async (url, body = {}) => { const r = await C.api('POST', url, body); await refresh(); return r; };
  paint(html, {
    ...K.handlersFor(v),
    ...resultHandlers(v, (mid) => `/cups/${v.id}/matches/${mid}/report`, refresh),
    ...viewHandlers(v, refresh),
    ...bowlerHandler(v),
    ...(v.everyone ? bowlHandlers(v, `/cups/${v.id}/scores`, () => C.api('GET', `/cups/${v.id}`)) : {}),
    obHcps: () => { ui.hcps = !ui.hcps; renderOpenDesk(v); },
    obClose: async (el) => { if (K.confirmLike(el, 'Tap again to close it')) await post(`/cups/${v.id}/matches/${el.dataset.id}/close`); },
    obCourt: async (el) => { await post(`/cups/${v.id}/matches/${el.dataset.id}/court`, { court: el.value || null }); },
    obAnnounce: async (f, form) => { await post(`/cups/${v.id}/announce`, { text: f.text }); form.reset(); C.toast('Everyone can see it.'); },
    obUnannounce: async () => { await post(`/cups/${v.id}/announce`, { text: '' }); },
    obScorer: async (f, form) => {
      const courts = Object.entries(f).filter(([k]) => k.startsWith('court')).map(([, val]) => val);
      await post(`/cups/${v.id}/helpers`, { role: 'scorer', name: f.name, courts });
      form.reset();
      C.toast('Scorekeeper link made. Copy it and send it to them.');
    },
    obCo: async (f) => { await post(`/cups/${v.id}/helpers`, { role: 'co', userId: Number(f.userId) }); C.toast('Added.'); },
    obUnhelp: async (el) => { if (K.confirmLike(el)) await post(`/cups/${v.id}/helpers/${el.dataset.id}/remove`); },
    pause: async () => { await post(`/cups/${v.id}/pause`, { paused: !v.paused }); },
  });
}

// ---- The builder ----
export function estimate(format, n, courts = 1, { groupSize = 4, heatSize = 6, advance = 2, minutes = 15 } = {}) {
  n = Math.max(0, Math.floor(n));
  if (n < 2) return { matches: 0, rounds: 0, text: 'Add at least 2 to make a bracket.', warn: '' };
  const lg = Math.ceil(Math.log2(n)); const fmt = K.fmtN;
  let m = 0; let r = 0; let extra = ''; let warn = '';
  if (format === 'single') { m = n - 1; r = lg; const b = 2 ** lg - n; extra = b ? `${fmt(b)} top seed${b === 1 ? '' : 's'} skip round 1.` : 'A full bracket, no byes.'; }
  else if (format === 'double') { m = 2 * n - 1; r = lg + 2 * (lg - 1) + 1; extra = 'Nobody is out until they lose twice.'; }
  else if (format === 'robin') { m = (n * (n - 1)) / 2; r = n % 2 ? n : n - 1; extra = `Everyone plays ${fmt(n - 1)} matches.`; if (n > 16) warn = `That's ${fmt(m)} matches. Groups then knockout keeps it shorter.`; }
  else if (format === 'swiss') { r = lg; m = Math.floor(n / 2) * r + (n % 2 ? r : 0); extra = `Everyone plays all ${r} rounds.`; }
  else if (format === 'groups') {
    const g = Math.ceil(n / groupSize); const sizes = Array.from({ length: g }, (_, i) => Math.floor(n / g) + (i < n % g ? 1 : 0));
    const adv = Math.min(n, advance * g); m = sizes.reduce((a, k) => a + (k * (k - 1)) / 2, 0) + Math.max(0, adv - 1); r = Math.max(...sizes) - 1 + Math.ceil(Math.log2(Math.max(2, adv)));
    extra = `${fmt(g)} group${g === 1 ? '' : 's'} of ${sizes[g - 1]}${sizes[0] !== sizes[g - 1] ? ` or ${sizes[0]}` : ''}. The top ${advance} of each (${fmt(adv)}) go to a knockout.`;
  } else if (format === 'heats') {
    let left = n; let heats = 0; r = 0;
    while (left > heatSize) { const h = Math.ceil(left / heatSize); heats += h; left = h * advance; r++; }
    heats += 1; r += 1; m = heats; extra = `Up to ${heatSize} at once. The top ${advance} of each heat move on.`;
  } else { m = 0; r = 1; extra = 'Everyone gets a score each round; highest total wins.'; }
  const total = Math.ceil(m / Math.max(1, courts)) * minutes;
  const time = total >= 60 ? `${Math.floor(total / 60)} h${total % 60 ? ` ${total % 60} min` : ''}` : `${total} min`;
  if (!warn && total > 600) warn = 'That runs longer than a day. Spread it over a weekend, or add courts.';
  return { matches: m, rounds: r, extra, time, warn, text: `${fmt(m)} matches, ${r} rounds. ${extra}` };
}

export async function pageOpenNew() {
  K.stopLive();
  const q = new URLSearchParams(location.search);
  const t = OPEN_TEMPLATES.find((x) => x.key === q.get('t')) || OPEN_TEMPLATES[OPEN_TEMPLATES.length - 1];
  const [d, fam] = await Promise.all([C.api('GET', '/cups'), C.api('GET', '/family').catch(() => ({ members: [] }))]);
  if (!d.canCreate) { C.show('<div class="card"><h2>Only grown-ups can make a bracket</h2><p class="muted">Ask a parent or an admin to set one up.</p><a class="btn primary" href="/cups">Back</a></div>'); return; }
  const opt = (name, value, title, sub, on, ic) => `<label class="cup-opt"><input type="radio" name="${name}" value="${value}"${on ? ' checked' : ''}><span><b>${ic ? K.icon(ic, 18) : ''}${title}</b>${sub ? `<span class="tiny muted">${sub}</span>` : ''}</span></label>`;
  const sec = (n, title, sub, inner) => `<section class="cup-sec"><h2><span class="cup-num">${n}</span>${title}</h2>${sub ? `<p class="small muted" style="margin:-4px 0 10px">${sub}</p>` : ''}${inner}</section>`;
  const fld = (label, inner, extra = '') => `<label class="cup-field" ${extra}>${label}${inner}</label>`;
  const members = (fam.members || []).filter((u) => u.role !== 'guest');
  C.show(`<div class="row" style="gap:10px;margin-bottom:18px"><a href="/cups?tab=open" style="font-weight:800">Cups and brackets</a>${K.icon('chev', 16, '#565B7A')}<h1 style="font-size:32px">New open bracket</h1></div>
  <form data-submit="obCreate" class="cup-create" id="obForm">
    <div class="cup-create-main">
      ${sec(1, 'What is it?', 'Anything at all. The name and picture show on the bracket, the public link and the TV.', `<div class="cup-grid3">
        ${fld('NAME', `<input class="cup-input" name="name" maxlength="60" required placeholder="Thanksgiving Cornhole Classic" value="">`)}
        ${fld('WHAT ARE YOU PLAYING', `<input class="cup-input" name="subject" maxlength="40" value="${esc(t.subject)}" placeholder="Cornhole, chili, spelling…">`)}
        ${fld('WHERE (OPTIONAL)', '<input class="cup-input" name="placeName" maxlength="60" placeholder="Grandma’s backyard">')}</div>
        <div class="ob-icons" role="radiogroup" aria-label="Picture">${Object.keys(SUBJECT).map((k) => `<label class="ob-icon"><input type="radio" name="icon" value="${k}"${k === t.icon ? ' checked' : ''}><span>${openTile({ icon: k }, 40)}</span><span class="sr-only">${k}</span></label>`).join('')}</div>
        <div class="cup-sub" style="margin-top:14px" data-hide-for="heats score">How is a match won?</div>
        <div class="cup-grid4" data-hide-for="heats score">${Object.entries(WIN).map(([k, l]) => opt('winMode', k, l, WIN_HELP[k], k === t.winMode)).join('')}</div>
        <div class="cup-grid3" style="margin-top:10px"><span data-win="score">${fld('FIRST TO (OPTIONAL)', `<input class="cup-input" type="number" name="pointsTo" min="1" max="10000" value="${t.pointsTo || ''}" placeholder="21">`)}</span>
          <span data-win="sets">${fld('SETS', `<select class="cup-input" name="setsBestOf">${[3, 5, 7].map((n) => `<option value="${n}"${n === (t.setsBestOf || 3) ? ' selected' : ''}>Best of ${n}</option>`).join('')}</select>`)}</span>
          <span data-win="bowl" style="grid-column:1/-1">${hcpRuleFields(90, 220)}<p class="small muted" id="obHcpEg" style="margin:8px 0 0"></p></span>
          <span data-win="vote">${fld('EACH ROUND IS OPEN FOR', `<select class="cup-input" name="matchHours">${[[2, '2 hours'], [12, '12 hours'], [24, '1 day'], [48, '2 days'], [72, '3 days']].map(([h, l]) => `<option value="${h}"${h === 24 ? ' selected' : ''}>${l}</option>`).join('')}</select>`)}</span></div>`)}
      ${sec(2, 'Who is playing?', 'No limit. Family members show with their picture; anyone else plays by name, no account needed.', `<div class="ob-who">
        <div class="stack" style="gap:8px;flex:1;min-width:260px"><div data-only="bowl" class="stack" style="gap:8px"><div class="cup-sub">Bowlers</div><div id="obRows" class="stack" style="gap:8px"></div><div><button class="btn sm soft" type="button" data-act="obRowAdd">Add another bowler</button></div></div>
          <div data-only="other">${fld('PLAYERS OR TEAMS', `<select class="cup-input" name="teamSize"><option value="1"${(t.teamSize || 1) === 1 ? ' selected' : ''}>Players</option>${[2, 3, 4].map((n) => `<option value="${n}"${t.teamSize === n ? ' selected' : ''}>Teams of ${n}</option>`).join('')}<option value="10">Teams, any size</option></select>`)}</div>
          ${fld('<span id="obNamesL"></span>', '<textarea id="obNames" class="cup-input" name="names" rows="9" placeholder="Cade + Jenna&#10;Porch Pounders: Ray, Mia&#10;Bags of Fury"></textarea>')}</div>
        <div class="stack" style="gap:8px;width:280px;max-width:100%">
          ${members.length ? `<div class="cup-sub">Add from the family</div><div class="ob-fam">${members.map((u) => `<label class="ob-check">${C.av(u, 24)}<input type="checkbox" name="family" value="${u.id}">${esc(u.name)}</label>`).join('')}</div>` : ''}
          <label class="btn sm soft">Import a spreadsheet<input type="file" accept=".csv,.txt,text/csv,text/plain" data-change="obImport" data-target="obNames" hidden></label>
          <label class="ob-check"><input type="checkbox" name="signupOpen" value="1">Let people add their name from the public link</label>
          ${fld('SEEDING', `<select class="cup-input" name="seeding"><option value="manual" id="obSeedM">As typed (first is the top seed)</option><option value="random"${t.seeding === 'random' ? ' selected' : ''}>Random</option><option value="average" data-only="bowl">By average (highest first)</option></select>`)}</div></div>`)}
      ${sec(3, 'Pick a format', 'The numbers on the right change as you pick.', `<div class="cup-grid3">${Object.entries(OPEN_FORMAT).map(([k, l]) => opt('format', k, l, FORMAT_HELP[k], k === t.format)).join('')}</div>
        <div class="cup-grid4" style="margin-top:10px"><span data-fmt="groups">${fld('GROUP SIZE', `<select class="cup-input" name="groupSize">${[3, 4, 5, 6, 8].map((n) => `<option${n === 4 ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}</span>
          <span data-fmt="heats">${fld('IN EACH HEAT', `<select class="cup-input" name="heatSize">${[3, 4, 5, 6, 8, 10, 12].map((n) => `<option${n === 6 ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}</span>
          <span data-fmt="groups heats">${fld('MOVE ON FROM EACH', `<select class="cup-input" name="advance">${[1, 2, 3, 4].map((n) => `<option${n === 2 ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}</span>
          <span data-only="bowlall">${fld('WHAT THE SCORES DECIDE', '<select class="cup-input" name="bowlKeep"><option value="pairs">Paired up in a bracket</option><option value="all">No pairs, highest total wins</option><option value="half">No pairs, top half moves on</option></select>')}</span>
          <span data-only="pairs">${fld('LOSERS BRACKET', '<select class="cup-input" name="losers"><option value="1">Yes, a second chance</option><option value="0">No, one loss and out</option></select>')}</span>
          <span data-fmt="score">${fld('ROUNDS', `<select class="cup-input" name="scoreRounds">${[1, 2, 3, 4, 5, 6, 8, 10].map((n) => `<option${n === (t.scoreRounds || 3) ? ' selected' : ''}>${n}</option>`).join('')}</select>`)}</span></div>`)}
      ${sec(4, '<span id="obCourtT"></span>', 'Optional. Each free one gets the next match and its timer, and the event desk shows the queue.', `<div class="cup-grid3" data-not-vote>
        <label class="cup-field" style="grid-column: span 2"><span id="obCourtL"></span><input class="cup-input" name="courts" maxlength="800" placeholder="Court 1, Court 2, Court 3"></label>
        ${fld('MINUTES A MATCH', `<select class="cup-input" name="matchMinutes">${[[0, 'No timer'], [5, '5'], [10, '10'], [15, '15'], [20, '20'], [30, '30'], [45, '45'], [60, '60']].map(([n, l]) => `<option value="${n}"${n === 15 ? ' selected' : ''}>${l}</option>`).join('')}</select>`)}</div><p class="small muted" data-vote-only hidden>A family vote happens on phones, so it has no courts.</p>`)}
    </div>
    <aside class="cup-create-side"><div class="ob-est">
      <div class="label" style="color:#F5C46B">WHAT THIS MAKES</div>
      <div class="ob-est-n"><span id="obCount">0</span> <span id="obCountWord">entries</span></div>
      <div class="ob-est-fmt" id="obFmt"></div>
      <div class="ob-est-grid"><div><b id="obM">0</b><span id="obMWord">matches</span></div><div><b id="obR">0</b><span>rounds</span></div></div>
      <p id="obExtra" class="small" style="margin:0"></p>
      <p class="small" style="margin:0" id="obTime"></p>
      <p class="ob-warn" id="obWarn" hidden></p>
      <p class="form-error" role="alert"></p>
      <button class="btn amber cup-big" type="submit" style="width:100%">Make the bracket</button>
      <p class="tiny" style="margin:0;color:#C9CCE3">You can add names, helpers and scorekeeper links before it starts. Open brackets give no trophies or Moon Points.</p></div></aside>
  </form>`, {
    obImport: viewHandlers({ id: 0, matches: [] }, () => {}).obImport,
    obRowAdd: () => { addRow().querySelector('input').focus(); sync(); },
    obRowDel: (el) => {
      const row = el.closest('.ob-br');
      const box = row.dataset.uid && form.querySelector(`input[name=family][value="${row.dataset.uid}"]`);
      if (box) box.checked = false;
      row.remove(); sync();
    },
    obCreate: async (f, form) => {
      const bowl = f.winMode === 'bowl';
      const body = {
        mode: 'open', name: f.name, subject: f.subject, placeName: f.placeName, icon: f.icon, winMode: f.winMode, format: f.format,
        pointsTo: f.pointsTo ? Number(f.pointsTo) : null, setsBestOf: Number(f.setsBestOf), matchHours: Number(f.matchHours), teamSize: Number(f.teamSize),
        names: f.names, family: bowl ? [] : [...form.querySelectorAll('input[name=family]:checked')].map((i) => Number(i.value)), signupOpen: !!f.signupOpen, seeding: f.seeding,
        groupSize: Number(f.groupSize), heatSize: Number(f.heatSize), advance: Number(f.advance), scoreRounds: Number(f.scoreRounds),
        courts: f.courts, matchMinutes: Number(f.matchMinutes),
        ...(bowl ? { bowlers: rowsNow(), hcpBase: f.hcpBase, hcpPct: f.hcpPct, bowlKeep: f.bowlKeep, losers: f.losers === '1' } : {}),
      };
      const r = await C.api('POST', '/cups', body);
      C.toast('Your bracket is ready. Start it when everyone is in.');
      C.go(`/cups/${r.id}`);
    },
  });
  const form = document.getElementById('obForm');
  // Bowling: one row a bowler (family you tick gets a row too).
  const rowsBox = document.getElementById('obRows');
  function addRow(u = null) {
    const div = document.createElement('div');
    div.className = 'ob-br';
    if (u) div.dataset.uid = u.id;
    div.innerHTML = `<input class="cup-input" data-r="name" maxlength="60" placeholder="Name" aria-label="Bowler's name" autocomplete="off" value="${u ? esc(u.name) : ''}"${u ? ' readonly' : ''}><input class="cup-input" data-r="avg" type="number" min="0" max="300" inputmode="numeric" placeholder="Average" aria-label="Average"><input class="cup-input" data-r="hcp" type="number" min="0" max="300" inputmode="numeric" placeholder="Handicap" aria-label="Handicap, empty to work it out"><button class="btn sm link danger" type="button" data-act="obRowDel" aria-label="Remove this bowler">Remove</button>`;
    const blank = u && [...rowsBox.children].find((x) => !x.dataset.uid && !x.querySelector('[data-r=name]').value.trim());
    if (blank) blank.replaceWith(div); else rowsBox.append(div);
    return div;
  }
  function rowsNow() {
    return [...rowsBox.children].map((x) => ({ userId: x.dataset.uid ? Number(x.dataset.uid) : null, ...Object.fromEntries([...x.querySelectorAll('[data-r]')].map((i) => [i.dataset.r, i.value.trim()])) })).filter((x) => x.name);
  }
  for (let i = 0; i < 4; i++) addRow();
  rowsBox.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    e.preventDefault(); // Enter goes to the next bowler, it doesn't make the bracket
    const next = e.target.closest('.ob-br').nextElementSibling || addRow();
    next.querySelector('input').focus();
  });
  const sync = () => {
    const win = form.winMode.value; const bowl = win === 'bowl';
    // Bowling has no heats, and its leaderboard is "Everyone bowls", shown first.
    form.querySelectorAll('input[name=format]').forEach((i) => { i.closest('.cup-opt').hidden = bowl && i.value === 'heats'; });
    if (bowl && form.format.value === 'heats') form.format.value = 'score';
    const fmt = form.format.value;
    const all = bowl && fmt === 'score'; const cut = all && form.bowlKeep.value !== 'all';
    const lead = form.querySelector('input[name=format][value=score]').closest('.cup-opt');
    lead.style.order = bowl ? -1 : '';
    lead.querySelector('b').textContent = bowl ? EVERYONE : OPEN_FORMAT.score;
    lead.querySelector('span span').textContent = bowl ? EVERYONE_HELP : FORMAT_HELP.score;
    document.getElementById('obSeedM').textContent = all && form.bowlKeep.value === 'pairs' ? 'As typed (1st plays 2nd, 3rd plays 4th)' : 'As typed (first is the top seed)';
    form.seeding.closest('label').firstChild.textContent = all && form.bowlKeep.value === 'pairs' ? 'WHO PLAYS WHO' : 'SEEDING';
    document.getElementById('obCourtT').closest('.cup-sec').hidden = all;
    form.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only === 'pairs' ? !all || form.bowlKeep.value !== 'pairs' : el.dataset.only === 'bowlall' ? !all : (el.dataset.only === 'bowl') !== bowl; });
    if (!bowl && form.seeding.value === 'average') form.seeding.value = 'manual';
    document.getElementById('obNamesL').textContent = bowl ? 'OR PASTE A LIST: NAME, AVERAGE, HANDICAP' : 'PASTE NAMES, ONE PER LINE. TEAMS: "Porch Pounders: Ray, Mia"';
    form.names.placeholder = bowl ? 'Ray, 165\nMia, 142\nGrandpa Joe, 120, 80' : 'Cade + Jenna\nPorch Pounders: Ray, Mia\nBags of Fury';
    form.names.rows = bowl ? 4 : 9;
    form.querySelector('[data-target=obNames]').dataset.cols = bowl ? 3 : 1;
    document.getElementById('obCourtT').textContent = bowl ? 'Lanes' : 'Courts or tables';
    document.getElementById('obCourtL').textContent = `${bowl ? 'LANES' : 'COURTS'} (ONE PER LINE OR COMMA)`;
    form.courts.placeholder = bowl ? 'Lane 1, Lane 2' : 'Court 1, Court 2, Court 3';
    const picked = [...form.querySelectorAll('input[name=family]:checked')].map((i) => Number(i.value));
    for (const x of [...rowsBox.children]) if (x.dataset.uid && !picked.includes(Number(x.dataset.uid))) x.remove();
    for (const id of picked) if (!rowsBox.querySelector(`[data-uid="${id}"]`)) addRow(members.find((u) => u.id === id));
    const base = Number(form.hcpBase.value) || 0; const pct = Number(form.hcpPct.value);
    document.getElementById('obHcpEg').textContent = pct ? `A 160 bowler gets ${autoHandicap(160, base, pct)} extra pins a game. You can type a different handicap for anyone.` : 'Type each bowler’s handicap yourself, or leave it empty for none.';
    for (const x of rowsBox.children) { const a = x.querySelector('[data-r=avg]').value; x.querySelector('[data-r=hcp]').placeholder = a === '' ? 'Handicap' : `auto +${autoHandicap(a, base, pct)}`; }
    const lines = String(form.names.value || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    const n = new Set([...lines.map((x) => x.split(bowl ? /[,\t]/ : ':')[0]), ...(bowl ? rowsNow().filter((x) => !x.userId).map((x) => x.name) : [])].map((x) => x.trim().toLowerCase())).size + picked.length;
    form.querySelectorAll('[data-fmt]').forEach((el) => { el.hidden = !el.dataset.fmt.split(' ').includes(fmt) || (cut && el.dataset.fmt === 'score'); });
    form.querySelectorAll('[data-hide-for]').forEach((el) => { el.hidden = !bowl && el.dataset.hideFor.split(' ').includes(fmt); });
    form.querySelectorAll('[data-win]').forEach((el) => { el.hidden = el.dataset.win !== win || (!bowl && ['heats', 'score'].includes(fmt)); });
    const vote = win === 'vote' && !['heats', 'score'].includes(fmt);
    form.querySelector('[data-not-vote]').hidden = vote;
    form.querySelector('[data-vote-only]').hidden = !vote;
    const courts = vote ? 1 : Math.max(1, String(form.courts.value || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean).length);
    const e = estimate(fmt, n, courts, { groupSize: Number(form.groupSize.value), heatSize: Number(form.heatSize.value), advance: Number(form.advance.value), minutes: Number(form.matchMinutes.value) || 15 });
    if (all) { const p = everyonePlan(n, form.bowlKeep.value, Number(form.scoreRounds.value), form.losers.value === '1'); e.matches = p.games; e.rounds = p.rounds; e.extra = p.text; }
    document.getElementById('obMWord').textContent = all ? 'games' : 'matches';
    const teams = !bowl && Number(form.teamSize.value) > 1;
    document.getElementById('obCount').textContent = K.fmtN(n);
    document.getElementById('obCountWord').textContent = bowl ? (n === 1 ? 'bowler' : 'bowlers') : teams ? (n === 1 ? 'team' : 'teams') : (n === 1 ? 'entry' : 'entries');
    document.getElementById('obFmt').textContent = all ? EVERYONE : OPEN_FORMAT[fmt];
    document.getElementById('obM').textContent = K.fmtN(e.matches);
    document.getElementById('obR').textContent = K.fmtN(e.rounds);
    document.getElementById('obExtra').textContent = n < 2 ? e.text : e.extra;
    document.getElementById('obTime').textContent = n < 2 || vote || fmt === 'score' ? '' : `About ${e.time} with ${courts} ${courtWord({ winMode: win }, courts)}${Number(form.matchMinutes.value) ? ` at ${form.matchMinutes.value} minutes a match` : ''}.`;
    const w = document.getElementById('obWarn'); w.hidden = !e.warn; w.textContent = e.warn;
  };
  form.addEventListener('input', sync);
  form.addEventListener('change', sync);
  sync();
}

// ---- /k/<token>: a scorekeeper's phone ----
export async function pageKeeper(token) {
  K.stopLive();
  const load = () => C.api('GET', `/cups/keeper/${encodeURIComponent(token)}`);
  let v;
  try { v = await load(); } catch (e) { C.show(`<div class="cup-phone-wrap"><div class="card"><h2>Scorekeeper link</h2><p class="muted">${esc(e.message)}</p></div></div>`); return; }
  document.body.classList.add('cup-guest');
  const draw = (x, opts) => { v = x; K.setOffset(v.serverNow - Date.now()); renderKeeper(v, token, opts); };
  draw(v);
  // A refresh waits while someone is typing a score.
  K.live(v.id, async () => { try { draw(await load(), { force: false }); } catch { /* keep */ } }, 4000);
}
function renderKeeper(v, token, { force = true } = {}) {
  const k = ui.keeper;
  const courts = v.keeper.courts;
  const mineM = v.matches.filter((m) => (m.status === 'ready' || m.status === 'dispute') && (!courts.length || courts.includes(m.table)) && (!v.tables.length || m.table || !courts.length));
  let m = mineM.find((x) => x.id === k.sel);
  if (!m && k.sel) { k.sel = null; k.a = 0; k.b = 0; k.order = []; }
  const head = `<header class="ob-khead">${openTile(v, 36)}<div style="flex:1;min-width:0"><b>Scoring ${v.everyone ? 'everyone' : courts.length ? esc(courts.join(', ')) : `every ${courtWord(v)}`}</b><div class="tiny">${esc(v.name)} · no account needed</div></div></header>`;
  let body;
  if (v.status !== 'running') body = `<div class="card"><b>${v.status === 'done' ? `${esc(v.champion?.name || '')} won. Thanks for keeping score!` : 'It hasn’t started yet.'}</b><p class="small muted">This page updates by itself.</p></div>`;
  else if (v.everyone) body = `${bowlSheet(v)}<div class="card"><h2 style="font-size:18px;margin-bottom:8px">${boardTitle(v)}</h2><div id="bsStand">${bowlBoard(v)}</div></div>`;
  else if (!m) {
    body = mineM.length ? `<div class="cup-sub">Pick a match to score</div>${mineM.map((x) => `<button class="ob-kpick" data-act="kSel" data-id="${x.id}"><span class="cup-chip ${x.table ? 'live' : ''}">${esc(x.table || `No ${courtWord(v)}`)}</span><b>${x.heat ? esc(x.heat.map((p) => p.name).join(', ')) : `${esc(sideName(x.a))} vs ${esc(sideName(x.b))}`}</b><span class="tiny muted">${esc(x.roundName)}${x.status === 'dispute' ? ' · the organizer is settling it' : ''}</span></button>`).join('')}`
      : `<div class="card"><b>Nothing to score right now.</b><p class="small muted">When a match starts on your ${courtWord(v)} it shows up here.</p></div>`;
  } else if (m.heat) {
    const left = m.heat.filter((p) => !k.order.includes(p.entryId));
    body = `<div class="cup-sub">${esc(m.roundName)} · ${esc(m.table || '')} · tap them in finishing order</div><ol class="ob-korder">${k.order.map((id) => `<li>${esc(m.heat.find((p) => p.entryId === id)?.name)}</li>`).join('')}</ol>
      <div class="ob-kgrid">${left.map((p) => `<button class="ob-kbig" data-act="kPlace" data-id="${p.entryId}">${K.person(p, 28)}${esc(p.name)}</button>`).join('')}</div>
      <div class="row" style="gap:8px;margin-top:10px"><button class="btn soft" data-act="kUndo"${k.order.length ? '' : ' disabled'}>Undo</button><button class="btn amber spacer" data-act="kSend"${left.length ? ' disabled' : ''}>Send places</button></div>`;
  } else if (isBowl(v)) {
    body = `<div class="small" style="font-weight:800">${esc(m.roundName)}${m.table ? ` · ${esc(m.table)}` : ''}</div><div class="card">${bowlForm(v, m, 'kBowl', 'Send final score')}<p class="tiny muted" style="margin:10px 0 0">Type the pins knocked down. The handicap is added for you.</p></div>`;
  } else if (v.winMode === 'score') {
    const side = (s, key) => `<div class="ob-kside">${K.person(s, 44)}<b>${esc(s?.name)}</b><div class="ob-kscore">${k[key]}</div><div class="ob-kbtns">${[1, 2, 3].map((n) => `<button data-act="kAdd" data-k="${key}" data-n="${n}">+${n}</button>`).join('')}</div><button class="btn soft" data-act="kAdd" data-k="${key}" data-n="-1" style="width:100%">Take 1 back</button></div>`;
    const reached = v.pointsTo && (k.a >= v.pointsTo || k.b >= v.pointsTo);
    body = `<div class="small" style="font-weight:800">${esc(m.roundName)}${m.table ? ` · ${esc(m.table)}` : ''}${v.pointsTo ? ` · first to ${v.pointsTo}` : ''}</div><div class="ob-ksides">${side(m.a, 'a')}${side(m.b, 'b')}</div>
      ${reached ? `<div class="ob-kdone"><b>${esc((k.a > k.b ? m.a : m.b)?.name)} got to ${v.pointsTo}!</b></div>` : ''}
      <button class="btn amber cup-big" data-act="kSend" style="width:100%"${k.a === k.b ? ' disabled' : ''}>Send final score ${k.a}-${k.b}</button>`;
  } else if (v.winMode === 'sets') {
    body = `<div class="small" style="font-weight:800">${esc(m.roundName)}${m.table ? ` · ${esc(m.table)}` : ''} · best of ${v.setsBestOf}</div><form data-submit="kSets" class="stack" style="gap:8px">${Array.from({ length: v.setsBestOf }, (_, i) => `<div class="row" style="gap:8px;flex-wrap:nowrap"><span class="small" style="width:46px">Set ${i + 1}</span><label class="sr-only" for="ks${i}a">${esc(m.a?.name)}</label><input id="ks${i}a" data-keep class="cup-input" name="a${i}" type="number" min="0" inputmode="numeric" placeholder="${esc(m.a?.name)}"><label class="sr-only" for="ks${i}b">${esc(m.b?.name)}</label><input id="ks${i}b" data-keep class="cup-input" name="b${i}" type="number" min="0" inputmode="numeric" placeholder="${esc(m.b?.name)}"></div>`).join('')}<button class="btn amber cup-big" type="submit">Send</button><p class="form-error" role="alert"></p></form>`;
  } else {
    body = `<div class="small" style="font-weight:800">${esc(m.roundName)}${m.table ? ` · ${esc(m.table)}` : ''}</div><div class="ob-kgrid">${[m.a, m.b].map((s) => `<button class="ob-kbig" data-act="kWin" data-w="${s?.entryId}">${K.person(s, 36)}${esc(s?.name)} won</button>`).join('')}</div>${drawsOk(v, m) ? '<button class="btn soft" data-act="kWin" data-w="0" style="width:100%;margin-top:8px">Draw</button>' : ''}`;
  }
  const back = m ? '<button class="btn link" data-act="kBack">Back to the list</button>' : '';
  const send = async (body2) => {
    const r = await C.api('POST', `/cups/keeper/${encodeURIComponent(token)}/matches/${m.id}/report`, body2);
    k.sel = null; k.a = 0; k.b = 0; k.order = [];
    C.toast('Sent. The bracket is updated.');
    v = r; renderKeeper(r, token);
  };
  paint(`<div class="cup-phone-wrap ob-keeper">${head}${announceHtml(v)}<div class="stack" style="gap:12px">${body}${back}</div></div>`, {
    ...(v.everyone ? bowlHandlers(v, `/cups/keeper/${encodeURIComponent(token)}/scores`, () => C.api('GET', `/cups/keeper/${encodeURIComponent(token)}`)) : {}),
    kSel: (el) => { k.sel = Number(el.dataset.id); k.a = 0; k.b = 0; k.order = []; renderKeeper(v, token); },
    kBack: () => { k.sel = null; renderKeeper(v, token); },
    kAdd: (el) => { k[el.dataset.k] = Math.max(0, k[el.dataset.k] + Number(el.dataset.n)); if (v.pointsTo) k[el.dataset.k] = Math.min(v.pointsTo, k[el.dataset.k]); renderKeeper(v, token); },
    kPlace: (el) => { k.order.push(Number(el.dataset.id)); renderKeeper(v, token); },
    kUndo: () => { k.order.pop(); renderKeeper(v, token); },
    kWin: (el) => send({ winner: Number(el.dataset.w) }),
    kSets: (f) => send({ sets: Array.from({ length: v.setsBestOf }, (_, i) => [f[`a${i}`], f[`b${i}`]]).filter(([a, b]) => a !== '' && b !== '').map(([a, b]) => [Number(a), Number(b)]) }),
    kBowl: (f) => send(bodyFrom(v, f)),
    kSend: () => (m.heat ? send({ places: k.order }) : send({ scores: { a: k.a, b: k.b } })),
  }, { force });
}

// ---- /b/<code>: the public page ----
export async function pageOpenPublic(code) {
  K.stopLive();
  const load = () => C.api('GET', `/cups/public/${encodeURIComponent(code)}`);
  let v;
  try { v = await load(); } catch (e) { C.show(`<div class="cup-phone-wrap"><div class="card"><h2>No bracket here</h2><p class="muted">${esc(e.message)}</p></div></div>`); return; }
  if (!C.S.me) document.body.classList.add('cup-guest');
  const draw = (x) => { v = x; K.setOffset(v.serverNow - Date.now()); renderPublic(v, code); };
  draw(v);
  K.live(v.id, async () => { try { draw(await load()); } catch { /* keep */ } }, v.status === 'running' ? 5000 : 20000);
}
const followKey = (v) => `ob-follow-${v.id}`;
const following = (v) => { try { return JSON.parse(localStorage.getItem(followKey(v)) || '[]'); } catch { return []; } };
const pinged = new Set();
function pingFollowed(v, follow) {
  if (!follow.length || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  for (const m of v.matches.filter((x) => x.status === 'ready' && x.table)) {
    const ids = m.heat ? m.heat.map((p) => p.entryId) : [m.a?.entryId, m.b?.entryId];
    const who = ids.filter((id) => follow.includes(id));
    const key = `${m.id}:${m.table}`;
    if (!who.length || pinged.has(key)) continue;
    pinged.add(key);
    const n = v.entries.find((e) => e.entryId === who[0])?.name;
    try { new Notification(`${n} is up on ${m.table}`, { body: v.name, tag: key }); } catch { /* not allowed here */ }
  }
}
function bowlFollow(v, e) {
  const i = v.standings.findIndex((s) => s.entryId === e.entryId); const s = v.standings[i];
  if (!s) return 'Not in this one';
  if (s.out) return `Out in round ${s.out}`;
  const rd = sheetRound(v);
  if (isPairs(v)) {
    const m = v.matches.find((x) => x.pair && x.round === v.bowlRound && x.pair.rows.some((y) => y.player.entryId === e.entryId));
    const own = m?.pair.rows.find((y) => y.player.entryId === e.entryId);
    return m ? `${m.group === 2 ? 'In the final' : `${m.group ? 'Losers bracket, round' : 'Round'} ${v.bowlRound}`} vs ${m.pair.rows.filter((y) => y !== own).map((y) => esc(y.player.name)).join(' and ')}${own.score == null ? '' : ` · ${own.score}`}` : 'Waiting for the final';
  }
  return s.played ? `Number ${i + 1} right now with ${isCut(v) ? (s.rounds[rd] ?? 'no score yet this round') : s.total}` : 'No score yet';
}
function renderPublic(v, code) {
  const follow = following(v);
  pingFollowed(v, follow);
  const tab = ui.tab.get(`p${v.id}`) || (v.status === 'signup' ? 'teams' : 'live');
  const fol = follow.map((id) => v.entries.find((e) => e.entryId === id)).filter(Boolean).map((e) => {
    const ms = v.matches.filter((m) => m.status !== 'done' && (m.heat ? m.heat.some((p) => p.entryId === e.entryId) : m.a?.entryId === e.entryId || m.b?.entryId === e.entryId) && !(m.a?.bye || m.b?.bye));
    const m = ms.find((x) => x.status !== 'pending') || ms[0];
    const opp = m && !m.heat ? (m.a?.entryId === e.entryId ? m.b : m.a) : null;
    const line = e.place ? `Finished ${e.place === 1 ? '1st' : e.place === 2 ? '2nd' : e.place === 3 ? '3rd' : `${e.place}th`}` : v.everyone && v.status === 'running' ? bowlFollow(v, e) : !m ? (v.status === 'running' ? 'No match right now' : 'Waiting for the start')
      : m.status === 'pending' ? 'Waiting for the match before' : `${m.table ? `On ${esc(m.table)} now` : m.wantCourt ? `Next on ${esc(m.wantCourt)}` : 'Up next'}${opp ? ` vs ${esc(opp.name)}` : m.heat ? ` · ${esc(m.roundName)}` : ''}`;
    return `<div class="ob-fol">${K.person(e, 36)}<div style="flex:1;min-width:0"><b>${esc(e.name)}</b><div class="small">${line}</div></div><button class="btn sm ghost-light" data-act="pFollow" data-id="${e.entryId}" aria-label="Stop following ${esc(e.name)}">${K.icon('star', 16, '#F5C46B', 2.4)}</button></div>`;
  }).join('');
  const canPing = typeof Notification !== 'undefined' && Notification.permission !== 'granted' && Notification.permission !== 'denied';
  const folCard = fol ? `<div class="ob-folcard"><div class="label" style="color:#F5C46B">YOU FOLLOW</div>${fol}${canPing ? `<button class="btn amber" data-act="pPing" style="width:100%">${K.icon('bell', 16)}Ping this phone when they play</button>` : ''}</div>` : '';
  const liveM = v.matches.filter((m) => (m.status === 'ready' || m.status === 'dispute') && m.table);
  const nextM = v.matches.filter((m) => m.status === 'ready' && !m.table).slice(0, 8);
  const doneM = v.matches.filter((m) => m.status === 'done' && m.note !== 'Bye').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 8);
  const pinsText = (m, k) => (m[`${k}Pins`] != null ? `<span class="tiny muted">${m[`${k}Pins`]}+${m[`${k}Score`] - m[`${k}Pins`]} </span>` : isBowl(v) && m[k]?.handicap ? `<span class="tiny muted">+${m[k].handicap}</span>` : '');
  const mrow = (m, extra = '') => `<div class="ob-prow"><span class="ob-pcourt">${esc(m.table || '')}</span><div style="flex:1;min-width:0">${m.heat ? `<div>${esc((m.result || m.heat.map((p) => p.entryId)).map((id) => m.heat.find((p) => p.entryId === id)?.name).join(', '))}</div>` : `<div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="${m.winner && m.winner === m.a?.entryId ? 'won' : ''}">${esc(sideName(m.a))}</span><b>${pinsText(m, 'a')}${m.aScore ?? ''}</b></div><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="${m.winner && m.winner === m.b?.entryId ? 'won' : ''}">${esc(sideName(m.b))}</span><b>${pinsText(m, 'b')}${m.bScore ?? ''}</b></div>`}<div class="tiny muted">${esc(m.roundName)}${extra}</div></div></div>`;
  const live = v.everyone && v.status !== 'signup' ? `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px"><h2 style="font-size:17px">${boardTitle(v)}</h2>${v.status === 'running' ? K.chip(bowlProgress(v), 'live', 'play') : ''}</div>${bowlBoard(v)}</div>` : `${liveM.length ? `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="font-size:17px">On the ${courtWord(v, 2)} now</h2>${K.chip('Live', 'live', 'play')}</div>${liveM.map((m) => mrow(m)).join('')}</div>` : ''}
    ${nextM.length ? `<div class="card"><h2 style="font-size:17px">Up next</h2>${nextM.map((m) => mrow(m, m.wantCourt ? ` · ${esc(m.wantCourt)}` : '')).join('')}</div>` : ''}
    ${doneM.length ? `<div class="card"><h2 style="font-size:17px">Latest results</h2>${doneM.map((m) => mrow(m)).join('')}</div>` : ''}
    ${!liveM.length && !nextM.length && !doneM.length ? `<div class="card"><p class="muted" style="margin:0">${v.status === 'signup' ? 'It hasn’t started yet.' : 'Nothing on right now.'}</p></div>` : ''}`;
  const teams = `<div class="card"><h2 style="font-size:17px">${v.teamSize > 1 ? 'Teams' : 'Everyone'} · ${K.fmtN(v.count)}</h2><p class="small muted" style="margin:4px 0 8px">Tap the star to follow. It shows at the top and can ping this phone.</p>
    ${v.entries.filter((e) => e.status === 'in').slice(0, 500).map((e) => `<div class="cup-entry">${K.person(e, 28)}<span class="spacer" style="min-width:0"><b>${esc(e.name)}</b>${e.members ? `<span class="tiny muted"> · ${esc(e.members)}</span>` : ''}${isBowl(v) ? ` ${bowlerText(e)}` : ''}</span><button class="btn sm ${follow.includes(e.entryId) ? 'amber' : 'soft'}" data-act="pFollow" data-id="${e.entryId}" aria-pressed="${follow.includes(e.entryId)}">${K.icon('star', 14)}${follow.includes(e.entryId) ? 'Following' : 'Follow'}</button></div>`).join('')}</div>`;
  const signup = v.status === 'signup' && v.signupOpen ? `<form class="card stack" data-submit="pSignup"><h2 style="font-size:18px">Sign up</h2><p class="small muted" style="margin:0">The organizer lets each name in.</p>
    <label class="cup-field">${v.teamSize > 1 ? 'TEAM NAME' : 'YOUR NAME'}<input class="cup-input" name="name" maxlength="60" required data-keep id="pName"></label>${v.teamSize > 1 ? '<label class="cup-field">WHO IS ON IT<input class="cup-input" name="members" maxlength="200" data-keep id="pMembers"></label>' : ''}${isBowl(v) ? '<label class="cup-field">YOUR AVERAGE (IF YOU KNOW IT)<input class="cup-input" name="avg" type="number" min="0" max="300" inputmode="numeric" data-keep id="pAvg"></label>' : ''}<button class="btn primary" type="submit">Sign up</button><p class="form-error" role="alert"></p></form>` : '';
  const tabs = `<nav class="ob-ptabs" aria-label="Sections">${[['live', 'Live'], ['bracket', v.format === 'groups' ? 'Groups' : v.format === 'heats' ? 'Heats' : v.format === 'robin' || v.format === 'swiss' || v.format === 'score' ? 'Standings' : 'Bracket'], ['teams', v.teamSize > 1 ? 'Teams' : 'Everyone']].filter(([k]) => !(v.everyone && k === 'bracket')).map(([k, l]) => `<button data-act="pTab" data-t="${k}" class="${k === tab ? 'on' : ''}" aria-pressed="${k === tab}">${l}</button>`).join('')}</nav>`;
  const main = tab === 'live' ? live : tab === 'teams' ? teams : `<div class="card cup-bracket-card">${v.status === 'signup' ? '<p class="muted">The bracket appears when it starts.</p>' : mainHtml(v, { readonly: true })}</div>`;
  const redraw = () => renderPublic(v, code);
  paint(`<div class="ob-public"><header class="ob-phead">${openTile(v, 44)}<div style="flex:1;min-width:0"><div class="ob-ptitle">${esc(v.name)}</div><div class="tiny">${esc(location.host)}${esc(v.publicPath || '')} · view only</div></div>${C.S.me ? `<a class="btn sm ghost-light" href="/cups/${v.id}">Open in the launcher</a>` : ''}</header>
    ${announceHtml(v)}${v.status === 'done' ? champHtml(v) : ''}${folCard}${signup}${tabs}${main}
    <p class="tiny muted" style="text-align:center">No sign-up needed to watch.</p></div>`, {
    ...viewHandlers(v, redraw),
    pTab: (el) => { ui.tab.set(`p${v.id}`, el.dataset.t); redraw(); },
    pFollow: (el) => {
      const id = Number(el.dataset.id); const f = following(v);
      localStorage.setItem(followKey(v), JSON.stringify(f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));
      redraw();
    },
    pPing: async () => { const p = await Notification.requestPermission(); C.toast(p === 'granted' ? 'This phone will buzz when they’re up. Keep this page open.' : 'Pings are off for this browser.'); redraw(); },
    pSignup: async (f, form) => { await C.api('POST', `/cups/public/${encodeURIComponent(code)}/signup`, { name: f.name, members: f.members, avg: f.avg }); form.reset(); C.toast('Thanks! The organizer will let you in.'); },
  });
}

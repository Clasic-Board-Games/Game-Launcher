'use strict';
// Bracket shapes for tournaments (docs/TOURNAMENTS.md). Pure functions, no database:
// build() turns a format and a player count into match specs that point at each other.
//
// A spec: { key, bracket, round, slot, a, b, win, lose, reset? }
//   a / b   { seed: n } for a seeded player, { empty: true } for a bye, or null (filled by a feeder match)
//   win     { key, side } where the winner goes next, or null (the final)
//   lose    { key, side } where the loser goes next (double elimination), or null
// Brackets: 'W' winners, 'L' losers, 'GF' grand final, 'R' round robin, 'G' group stage, 'S' Swiss, 'H' heats.
// Swiss, groups and heats are for open brackets (any subject, any size): their later rounds depend on
// results, so the helpers below plan one stage at a time and tournaments.js calls them as rounds finish.

const FORMATS = ['single', 'double', 'robin', 'score'];
const OPEN_FORMATS = ['single', 'double', 'robin', 'swiss', 'groups', 'heats', 'score'];

/** Standard seed order for a bracket of size P (1 v P, 2 v P-1, ... spread so 1 and 2 meet last). */
function seedOrder(P) {
  let order = [1];
  while (order.length < P) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

const pow2 = (n) => { let p = 2; while (p < n) p *= 2; return p; };

function single(n) {
  const P = pow2(n);
  const R = Math.log2(P);
  const order = seedOrder(P);
  const specs = [];
  for (let r = 1; r <= R; r++) {
    const count = P / 2 ** r;
    for (let i = 0; i < count; i++) {
      const s = { key: `W${r}-${i}`, bracket: 'W', round: r, slot: i, a: null, b: null, win: r < R ? { key: `W${r + 1}-${i >> 1}`, side: i % 2 ? 'b' : 'a' } : null, lose: null };
      if (r === 1) {
        const sa = order[2 * i]; const sb = order[2 * i + 1];
        s.a = sa <= n ? { seed: sa } : { empty: true };
        s.b = sb <= n ? { seed: sb } : { empty: true };
      }
      specs.push(s);
    }
  }
  return specs;
}

function double(n) {
  const specs = single(n);
  const P = pow2(n);
  const R = Math.log2(P);
  const by = new Map(specs.map((s) => [s.key, s]));
  const gf = { key: 'GF1', bracket: 'GF', round: 1, slot: 0, a: null, b: null, win: null, lose: null, reset: true };
  by.get(`W${R}-0`).win = { key: 'GF1', side: 'a' };
  if (R === 1) {
    by.get('W1-0').lose = { key: 'GF1', side: 'b' };
    return [...specs, gf];
  }
  const lb = [];
  const L = 2 * (R - 1);
  for (let l = 1; l <= L; l++) {
    const j = Math.floor(l / 2);
    const count = l === 1 ? P / 4 : l % 2 === 0 ? P / 2 ** (j + 1) : P / 2 ** (j + 2);
    for (let i = 0; i < count; i++) lb.push({ key: `L${l}-${i}`, bracket: 'L', round: l, slot: i, a: null, b: null, win: null, lose: null });
  }
  const lby = new Map(lb.map((s) => [s.key, s]));
  // Winners round 1 losers pair up in losers round 1.
  for (let i = 0; i < P / 2; i++) by.get(`W1-${i}`).lose = { key: `L1-${i >> 1}`, side: i % 2 ? 'b' : 'a' };
  for (let l = 1; l <= L; l++) {
    const count = lb.filter((s) => s.round === l).length;
    for (let i = 0; i < count; i++) {
      const s = lby.get(`L${l}-${i}`);
      if (l === L) { s.win = { key: 'GF1', side: 'b' }; continue; }
      const next = l + 1;
      if (next % 2 === 0) s.win = { key: `L${next}-${i}`, side: 'a' }; // straight on, meets a winners-bracket loser
      else s.win = { key: `L${next}-${i >> 1}`, side: i % 2 ? 'b' : 'a' };
    }
    if (l % 2 === 0) {
      // Losers of winners round j+1 drop in here; every other round in reverse so early rematches are less likely.
      const j = l / 2;
      const wCount = P / 2 ** (j + 1);
      for (let m = 0; m < wCount; m++) {
        const target = j % 2 ? wCount - 1 - m : m;
        by.get(`W${j + 1}-${m}`).lose = { key: `L${l}-${target}`, side: 'b' };
      }
    }
  }
  return [...specs, ...lb, gf];
}

/** Round robin by the circle method: everyone plays everyone once. */
function robin(n) {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  if (ids.length % 2) ids.push(0); // 0 = sits out that round
  const m = ids.length;
  const specs = [];
  let list = ids.slice();
  for (let r = 1; r < m; r++) {
    let slot = 0;
    for (let i = 0; i < m / 2; i++) {
      const x = list[i]; const y = list[m - 1 - i];
      if (x && y) specs.push({ key: `R${r}-${slot}`, bracket: 'R', round: r, slot: slot++, a: { seed: Math.min(x, y) }, b: { seed: Math.max(x, y) }, win: null, lose: null });
    }
    list = [list[0], list[m - 1], ...list.slice(1, m - 1)];
  }
  return specs;
}

/** Snake-seed n players into groups of about `size`: group g gets seeds g+1, 2G-g, 2G+g+1, ... */
function groupSplit(n, size = 4) {
  const G = Math.max(1, Math.ceil(n / Math.max(2, size)));
  const groups = Array.from({ length: G }, () => []);
  for (let s = 1; s <= n; s++) {
    const lap = Math.floor((s - 1) / G); const i = (s - 1) % G;
    groups[lap % 2 ? G - 1 - i : i].push(s);
  }
  return groups;
}

/** Round robin inside each group. Keys G<g>-<round>-<slot>; a and b are seeds. */
function groupStage(n, size = 4) {
  const specs = [];
  groupSplit(n, size).forEach((seeds, g) => {
    for (const s of robin(seeds.length)) {
      specs.push({ ...s, key: `G${g + 1}-${s.round}-${s.slot}`, bracket: 'G', grp: g + 1, a: { seed: seeds[s.a.seed - 1] }, b: { seed: seeds[s.b.seed - 1] } });
    }
  });
  return specs;
}

/** Swiss rounds: enough that one player can finish unbeaten (log2 n, at least 1). */
const swissRounds = (n) => Math.max(1, Math.ceil(Math.log2(Math.max(2, n))));

/**
 * Pair the next Swiss round. table: [{ id, points, seed }] in standings order (best first).
 * played: Set of "x:y" pairs already played. Returns { pairs: [[a, b]], bye: id | null }.
 * The lowest player who hasn't had a bye sits out on an odd count; everyone else plays someone
 * close to them in the table they haven't met (a rematch only when there is no other way).
 */
function swissPair(table, played = new Set(), hadBye = new Set()) {
  let list = table.slice();
  let bye = null;
  if (list.length % 2) {
    const i = [...list.keys()].reverse().find((k) => !hadBye.has(list[k].id));
    bye = list[i ?? list.length - 1].id;
    list = list.filter((p) => p.id !== bye);
  }
  const met = (x, y) => played.has(`${x}:${y}`) || played.has(`${y}:${x}`);
  // Depth-first: take the top player, try opponents in table order, back up if the rest can't pair.
  const solve = (rest, strict) => {
    if (!rest.length) return [];
    const [p, ...others] = rest;
    for (let j = 0; j < others.length; j++) {
      if (strict && met(p.id, others[j].id)) continue;
      const left = others.filter((_, k) => k !== j);
      const sub = left.length > 12 && j > 3 ? null : solve(left, strict);
      if (sub) return [[p.id, others[j].id], ...sub];
    }
    return null;
  };
  const pairs = solve(list, true) || list.reduce((acc, p, i) => (i % 2 ? acc : [...acc, [p.id, list[i + 1].id]]), []);
  return { pairs, bye };
}

/** Split ids (best first) into heats of at most `size`, snake order so each heat is even. */
function heatSplit(ids, size = 6) {
  const H = Math.max(1, Math.ceil(ids.length / Math.max(2, size)));
  const heats = Array.from({ length: H }, () => []);
  ids.forEach((id, k) => { const lap = Math.floor(k / H); const i = k % H; heats[lap % 2 ? H - 1 - i : i].push(id); });
  return heats;
}

function build(format, n) {
  if (n < 2) throw new Error('A tournament needs at least 2 players.');
  if (format === 'single') return single(n);
  if (format === 'double') return double(n);
  if (format === 'robin') return robin(n);
  if (format === 'score') return [];
  if (format === 'groups') return groupStage(n);
  if (format === 'swiss' || format === 'heats') return []; // made one round at a time
  throw new Error('Unknown format.');
}

/** Rounds a bracket has, for labels: winners rounds, losers rounds, robin rounds. */
function roundName(format, bracket, round, totalW) {
  if (bracket === 'GF') return round > 1 ? 'Grand final, deciding match' : 'Grand final';
  if (bracket === 'L') return `Losers round ${round}`;
  if (bracket === 'R' || bracket === 'S') return `Round ${round}`;
  if (bracket === 'G') return `Group round ${round}`;
  if (bracket === 'H') return round === 0 ? 'Final' : `Heats round ${round}`;
  const left = totalW - round;
  if (format === 'single' || format === 'double') {
    const prefix = format === 'double' ? 'Winners ' : '';
    if (left === 0) return format === 'double' ? 'Winners final' : 'Final';
    if (left === 1) return `${prefix}Semifinals`;
    if (left === 2) return `${prefix}Quarterfinals`;
  }
  return `Round ${round}`;
}

module.exports = { FORMATS, OPEN_FORMATS, build, seedOrder, roundName, pow2, groupSplit, groupStage, swissRounds, swissPair, heatSplit };

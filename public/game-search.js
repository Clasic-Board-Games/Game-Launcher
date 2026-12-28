// Game search shared by the library and the in-person log: finds a game by its own name, by the
// real game it plays like ("Uno" finds Last Card) and by its manifest's searchNames ("Cluedo",
// "Connect 4"). Case, spaces and punctuation don't matter, numbers match their words, and every
// word typed has to be found somewhere ("texas holdem", "magic the gathering").
const NUMBERS = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten' };

export function normalize(text) {
  return String(text ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z])(\d)|(\d)([a-z])/g, '$1$3 $2$4').replace(/&/g, ' and ').replace(/['’`.]/g, '').replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(10|[1-9])\b/g, (n) => NUMBERS[n]).trim();
}

/** Everything a game can be found by, normalized once. */
export function searchText(g) {
  return normalize([g.name, g.playsLike, ...(g.searchNames || []), g.category, g.tagline].filter(Boolean).join(' | '));
}

/** True when the search box text finds this game. An empty search finds everything. */
export function gameMatches(g, query) {
  const q = normalize(query);
  if (!q) return true;
  const hay = searchText(g);
  if (hay.replace(/ /g, '').includes(q.replace(/ /g, ''))) return true; // "candyland", "connect4"
  return q.split(' ').every((w) => hay.includes(w));
}

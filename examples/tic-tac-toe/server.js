'use strict';
// Tic-Tac-Toe: a second example plug-in. Ranks by XP and levels (ranking.type "stat").
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

function freshRound(state) {
  state.board = Array(9).fill(null);
  state.moves = 0;
  // Alternate who starts each round.
  state.current = (state.round - 1) % 2;
}

function setup({ players, options }) {
  const state = {
    order: players.map((p) => p.id),
    names: Object.fromEntries(players.map((p) => [p.id, p.name])),
    bestOf: Number(options.bestOf) || 1,
    round: 1,
    roundWins: Object.fromEntries(players.map((p) => [p.id, 0])),
    draws: 0,
    fastest: Object.fromEntries(players.map((p) => [p.id, null])),
    lastRound: null,
    done: false,
  };
  freshRound(state);
  return state;
}

const turn = (s) => (s.done ? null : s.order[s.current]);

function view(state, playerId) {
  return {
    board: state.board, order: state.order, turn: turn(state), round: state.round, bestOf: state.bestOf,
    roundWins: state.roundWins, draws: state.draws, lastRound: state.lastRound, done: state.done,
    marks: { [state.order[0]]: 'X', [state.order[1]]: 'O' },
    yourTurn: playerId != null && turn(state) === playerId,
  };
}

function winnerOf(board) {
  for (const [a, b, c] of LINES) if (board[a] && board[a] === board[b] && board[a] === board[c]) return { mark: board[a], line: [a, b, c] };
  return null;
}

function move(state, playerId, mv) {
  if (state.done) throw new Error('The match is over.');
  if (turn(state) !== playerId) throw new Error('It is not your turn.');
  const i = Number(mv?.cell);
  if (!(i >= 0 && i < 9) || state.board[i]) throw new Error('Pick an empty square.');
  // X is always seat 0 for the whole match, so the mark follows the player, not who started.
  const myMark = state.order[0] === playerId ? 'X' : 'O';
  state.board[i] = myMark;
  state.moves += 1;
  const win = winnerOf(state.board);
  if (win || state.moves === 9) {
    if (win) {
      state.roundWins[playerId] += 1;
      const myMoves = Math.ceil(state.moves / 2);
      state.fastest[playerId] = state.fastest[playerId] == null ? myMoves : Math.min(state.fastest[playerId], myMoves);
      state.lastRound = { winner: playerId, line: win.line, board: state.board.slice() };
    } else {
      state.draws += 1;
      state.lastRound = { winner: null, line: null, board: state.board.slice() };
    }
    const need = Math.ceil(state.bestOf / 2);
    const leader = Math.max(...Object.values(state.roundWins));
    if (leader >= need || state.round >= state.bestOf) state.done = true;
    else { state.round += 1; freshRound(state); }
    return state;
  }
  state.current = 1 - state.current;
  return state;
}

function result(state) {
  if (!state.done) return null;
  const [a, b] = state.order;
  const wa = state.roundWins[a]; const wb = state.roundWins[b];
  const placeOf = (me, them) => (me > them ? 1 : me === them ? 1 : 2);
  const xpFor = (me, them) => (me > them ? 30 : me === them ? 15 : 5) + me * 5;
  const row = (id, me, them) => ({
    id, place: placeOf(me, them),
    stats: { xp: xpFor(me, them), roundsWon: me, draws: state.draws, ...(state.fastest[id] != null ? { fastestWin: state.fastest[id] } : {}) },
  });
  const text = wa === wb ? 'It was a draw.' : `${state.names[wa > wb ? a : b]} won ${Math.max(wa, wb)}–${Math.min(wa, wb)}.`;
  return { summary: { text }, players: [row(a, wa, wb), row(b, wb, wa)] };
}

module.exports = { setup, turn, view, move, result };

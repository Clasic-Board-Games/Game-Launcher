'use strict';
// Dice Dash: the launcher's sample game plug-in.
// The launcher calls these functions; the game never touches the database,
// sockets or accounts. See docs/GAME_PLUGINS.md.

const rollDie = (random) => 1 + Math.floor(random() * 6);

/** Start a new game. players: [{ id, name, color, seat }] in seat order. */
function setup({ players, options }) {
  return {
    target: Number(options.target) || 50,
    doubleSix: !!options.doubleSix,
    order: players.map((p) => p.id),
    current: 0,
    turnTotal: 0,
    lastRoll: null,
    log: [],
    winner: null,
    players: Object.fromEntries(players.map((p) => [p.id, { name: p.name, score: 0, bestTurn: 0, busts: 0, rolls: 0 }])),
  };
}

/** Whose turn it is, so the launcher can show it. */
function turn(state) {
  return state.winner ? null : state.order[state.current];
}

/** What one player may see. Dice Dash has no secrets, so everyone sees everything. */
function view(state, playerId) {
  return {
    target: state.target,
    doubleSix: state.doubleSix,
    order: state.order,
    turn: turn(state),
    turnTotal: state.turnTotal,
    lastRoll: state.lastRoll,
    log: state.log.slice(-8),
    winner: state.winner,
    players: state.players,
    yourTurn: playerId != null && turn(state) === playerId,
  };
}

function nextPlayer(state) {
  state.current = (state.current + 1) % state.order.length;
  state.turnTotal = 0;
}

/** Apply a move. Throw an Error with a friendly message to reject it. */
function move(state, playerId, mv, { random }) {
  if (state.winner) throw new Error('The game is over.');
  if (turn(state) !== playerId) throw new Error('It is not your turn.');
  const me = state.players[playerId];
  if (mv?.type === 'roll') {
    const n = rollDie(random);
    me.rolls += 1;
    state.lastRoll = { by: playerId, value: n };
    if (n === 1) {
      me.busts += 1;
      state.log.push(`${me.name} rolled a 1 and lost ${state.turnTotal}.`);
      nextPlayer(state);
    } else {
      const points = n === 6 && state.doubleSix ? 12 : n;
      state.turnTotal += points;
      state.log.push(`${me.name} rolled a ${n}${points !== n ? ' (worth 12!)' : ''}.`);
    }
    return state;
  }
  if (mv?.type === 'bank') {
    if (state.turnTotal === 0) throw new Error('Roll at least once before you bank.');
    me.score += state.turnTotal;
    me.bestTurn = Math.max(me.bestTurn, state.turnTotal);
    state.log.push(`${me.name} banked ${state.turnTotal} (now ${me.score}).`);
    if (me.score >= state.target) {
      state.winner = playerId;
      state.log.push(`${me.name} wins!`);
    } else {
      nextPlayer(state);
    }
    return state;
  }
  throw new Error('Unknown move.');
}

/** null while playing; once over, the match result the launcher stores. */
function result(state) {
  if (!state.winner) return null;
  const ranked = state.order
    .map((id) => ({ id, ...state.players[id] }))
    .sort((a, b) => (b.id === state.winner) - (a.id === state.winner) || b.score - a.score);
  let place = 0; let prev = null;
  return {
    summary: { text: `${state.players[state.winner].name} reached ${state.players[state.winner].score} points.` },
    players: ranked.map((p, i) => {
      if (i === 0 || p.score !== prev) place = i + 1;
      prev = p.score;
      return { id: p.id, place, stats: { points: p.score, bestTurn: p.bestTurn, busts: p.busts, rolls: p.rolls } };
    }),
  };
}

module.exports = { setup, turn, view, move, result };

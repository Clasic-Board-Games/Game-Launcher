/* Dice Dash client. Draws the view the server sends and sends moves back. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  var lastRollKey = null;

  function drawDie(n) {
    var die = $('die');
    die.innerHTML = '';
    for (var i = 0; i < 9; i++) {
      var cell = document.createElement('span');
      if (n && PIPS[n].indexOf(i) >= 0) cell.className = 'pip';
      die.appendChild(cell);
    }
    die.setAttribute('aria-label', n ? 'Die showing ' + n : 'Die');
    die.classList.toggle('bust', n === 1);
  }

  function render(view, ctx) {
    if (!view) return;
    $('target').textContent = view.target;
    $('turnTotal').textContent = view.turnTotal;
    var key = view.lastRoll ? view.log.length + ':' + view.lastRoll.value : null;
    drawDie(view.lastRoll ? view.lastRoll.value : null);
    if (key && key !== lastRollKey) {
      var die = $('die');
      die.classList.remove('rolling'); void die.offsetWidth; die.classList.add('rolling');
    }
    lastRollKey = key;

    var names = {};
    ctx.players.forEach(function (p) { names[p.id] = p; });
    var turnName = view.turn ? names[view.turn].name : '';
    $('status').textContent = view.winner ? names[view.winner].name + ' wins!'
      : ctx.spectator ? 'Watching: ' + turnName + "'s turn"
      : view.yourTurn ? 'Your turn. Roll, or bank what you have.' : turnName + ' is rolling…';

    var canAct = view.yourTurn && !view.winner;
    $('roll').disabled = !canAct;
    $('bank').disabled = !canAct || view.turnTotal === 0;

    var scores = $('scores');
    scores.innerHTML = '';
    view.order.forEach(function (id) {
      var p = view.players[id], info = names[id] || { color: '#334155' };
      var li = document.createElement('li');
      if (id === view.turn) li.className = 'turn';
      var dot = document.createElement('span');
      dot.className = 'dot'; dot.style.background = info.color; dot.textContent = p.name.charAt(0);
      var label = document.createElement('strong'); label.textContent = p.name;
      var bar = document.createElement('span'); bar.className = 'bar';
      var fill = document.createElement('i'); fill.style.width = Math.min(100, p.score / view.target * 100) + '%';
      bar.appendChild(fill);
      var score = document.createElement('strong'); score.textContent = p.score;
      li.append(dot, label, bar, score);
      scores.appendChild(li);
    });

    var log = $('log');
    log.innerHTML = '';
    view.log.slice().reverse().forEach(function (line) {
      var li = document.createElement('li'); li.textContent = line; log.appendChild(li);
    });
  }

  var game = Launcher.connect({
    onState: function (view, ctx) { $('error').textContent = ''; render(view, ctx); },
    onError: function (msg) { $('error').textContent = msg; },
    // Lets you open this page directly in a browser to work on the look.
    devState: {
      view: { target: 50, turnTotal: 9, lastRoll: { value: 5 }, log: ['Dad rolled a 4.', 'Dad rolled a 5.'], order: [1, 2], turn: 1, yourTurn: true, winner: null,
        players: { 1: { name: 'Dad', score: 21 }, 2: { name: 'Kiddo', score: 34 } } },
      ctx: { players: [{ id: 1, name: 'Dad', color: '#1D4ED8' }, { id: 2, name: 'Kiddo', color: '#0F766E' }], spectator: false },
    },
  });

  $('roll').addEventListener('click', function () { game.move({ type: 'roll' }).catch(function () {}); });
  $('bank').addEventListener('click', function () { game.move({ type: 'bank' }).catch(function () {}); });
  drawDie(null);
})();

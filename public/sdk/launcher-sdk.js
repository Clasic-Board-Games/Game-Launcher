/*
 * Launcher SDK for game clients.
 *
 * A game's client page runs inside a full-screen frame in the launcher. Load
 * this script in that page and call Launcher.connect():
 *
 *   <script src="/sdk/launcher-sdk.js"></script>
 *   <script>
 *     const game = Launcher.connect({
 *       onState(view, ctx) { draw(view, ctx); },   // called on every change
 *       onError(message) { toast(message); },      // a move was rejected
 *     });
 *     rollButton.onclick = () => game.move({ type: 'roll' });
 *   </script>
 *
 * `view` is whatever your server module's view(state, playerId) returned for
 * this player. `ctx` is set by the launcher:
 *   { you, spectator, room, options, ranked, players: [{id,name,color}],
 *     turn, over, result, seq }   (seq counts moves; it only goes up)
 *
 * The page can also be opened on its own (not in a frame) for quick UI work:
 * then connect() calls onState with `devState` if you pass one.
 */
(function () {
  'use strict';
  var nextId = 1;
  var pending = {};

  function connect(opts) {
    opts = opts || {};
    var api = {
      ctx: null,
      view: null,
      /** Send a move. Resolves when the launcher accepts it, rejects with the game's error message. */
      move: function (move) {
        var id = nextId++;
        return new Promise(function (resolve, reject) {
          pending[id] = { resolve: resolve, reject: reject };
          parent.postMessage({ fgl: 1, type: 'move', id: id, move: move }, location.origin);
        }).catch(function (err) {
          if (opts.onError) opts.onError(err.message || String(err));
          throw err;
        });
      },
    };

    if (window.parent === window) {
      // Opened directly, outside the launcher.
      if (opts.devState && opts.onState) setTimeout(function () { opts.onState(opts.devState.view, opts.devState.ctx); });
      return api;
    }

    window.addEventListener('message', function (e) {
      if (e.origin !== location.origin || e.source !== parent) return;
      var msg = e.data;
      if (!msg || msg.fgl !== 1) return;
      if (msg.type === 'state') {
        api.view = msg.view;
        api.ctx = msg.ctx;
        if (opts.onState) opts.onState(msg.view, msg.ctx);
      } else if (msg.type === 'move-result' && pending[msg.id]) {
        var p = pending[msg.id];
        delete pending[msg.id];
        if (msg.ok) p.resolve(); else p.reject(new Error(msg.error || 'That move is not allowed.'));
      }
    });
    parent.postMessage({ fgl: 1, type: 'ready' }, location.origin);
    return api;
  }

  window.Launcher = { connect: connect, version: 1 };
})();

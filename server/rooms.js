'use strict';
// Real-time rooms: lobby with a room code and seats, then a running game.
// The launcher is the referee: it holds the game state, asks the game's server
// module to apply moves, and sends each player only what that game says they
// can see. When the game reports a result, the launcher stores it.
const { randomCode, userFromCookieHeader, publicUser } = require('./auth');
const stats = require('./stats');

const ROOM_IDLE_MS = 6 * 60 * 60 * 1000;

function createRoomManager({ io, db, games, log = console, progress = null, onUsers = () => {}, getFriends = () => null }) {
  // Host's choice per table (Cade, 2026-12-13): 'open' (anyone signed in can sit down, the default)
  // or 'friends' (the host's friends, including family and linked relatives, plus anyone invited).
  function mayJoin(room, user) {
    if (room.access !== 'friends' || room.hostId === user.id) return true;
    const f = getFriends();
    if (!f) return true;
    const host = db.prepare('SELECT * FROM users WHERE id = ?').get(room.hostId);
    return f.isFriend(user, host) || f.invitedTo(user.id, room.code);
  }
  const rooms = new Map();

  function defaultOptions(manifest) {
    const out = {};
    for (const o of manifest.options) out[o.key] = o.default ?? (o.type === 'boolean' ? false : o.choices?.[0]?.value);
    return out;
  }

  function cleanOptions(manifest, input) {
    const out = defaultOptions(manifest);
    for (const o of manifest.options) {
      if (!(o.key in (input || {}))) continue;
      const v = input[o.key];
      if (o.type === 'boolean') out[o.key] = !!v;
      else if (o.type === 'select' && o.choices.some((c) => c.value === v)) out[o.key] = v;
    }
    return out;
  }

  function publicRoom(room) {
    const g = games.get(room.gameId);
    return {
      code: room.code, gameId: room.gameId, gameName: g?.manifest.name, hostId: room.hostId,
      status: room.status, options: room.options, ranked: room.ranked, access: room.access === 'friends' ? 'friends' : 'open',
      seats: room.seats.map((s) => ({ ...s, online: isOnline(room, s.userId) })),
      maxPlayers: g?.manifest.players.max, minPlayers: g?.manifest.players.min,
      result: room.result || null,
    };
  }

  function isOnline(room, userId) {
    const set = io.sockets.adapter.rooms.get(`room:${room.code}`);
    if (!set) return false;
    for (const sid of set) if (io.sockets.sockets.get(sid)?.data.user?.id === userId) return true;
    return false;
  }

  function broadcastRoom(room) {
    room.lastActivity = Date.now();
    io.to(`room:${room.code}`).emit('room:update', publicRoom(room));
    // Friends see lobby / playing / watching, so tell presence who this touched.
    const ids = new Set(room.seats.map((s) => s.userId));
    for (const sid of io.sockets.adapter.rooms.get(`room:${room.code}`) || []) ids.add(io.sockets.sockets.get(sid)?.data.user?.id);
    onUsers([...ids]);
  }

  function turnOf(room, game) {
    try { return game.server.turn ? game.server.turn(room.state) : null; } catch { return null; }
  }

  function sendState(room, socket) {
    if (room.state == null) return;
    const game = games.get(room.gameId);
    const targets = socket ? [socket] : [...(io.sockets.adapter.rooms.get(`room:${room.code}`) || [])].map((id) => io.sockets.sockets.get(id)).filter(Boolean);
    const turn = turnOf(room, game);
    for (const s of targets) {
      const me = s.data.user;
      const seated = room.seats.some((x) => x.userId === me.id);
      let view;
      try { view = game.server.view(room.state, seated ? me.id : null); } catch (e) { log.error(e); view = null; }
      s.emit('game:state', {
        view,
        ctx: {
          you: seated ? publicUser(me) : null, spectator: !seated, room: room.code, options: room.options, ranked: room.ranked,
          players: room.seats.map((x) => ({ id: x.userId, name: x.name, color: x.color })), turn,
          over: room.status === 'finished', result: room.result || null, seq: room.seq || 0,
        },
      });
    }
  }

  function finish(room, game, result) {
    room.status = 'finished';
    try {
      const stored = stats.recordMatch(db, {
        manifest: game.manifest, familyId: room.familyId, roomCode: room.code, ranked: room.ranked,
        options: room.options, startedAt: room.startedAt, result,
      });
      const names = new Map(room.seats.map((s) => [s.userId, s]));
      room.result = {
        matchId: stored.matchId, summary: result.summary || null,
        players: stored.players.map((p) => ({ ...p, name: names.get(p.userId)?.name, color: names.get(p.userId)?.color })),
      };
    } catch (e) {
      log.error('[rooms] could not store result', e);
      room.result = { error: 'The result could not be saved.', players: [] };
      return;
    }
    // Site-wide XP and rewards (docs/PROGRESS.md). Never let it break the game's result.
    if (progress) {
      try {
        progress.recordMatch({
          gameId: game.manifest.id, ref: `local:${room.result.matchId}`, startedAt: room.startedAt, endedAt: Date.now(),
          players: room.result.players.map((p) => ({ userId: p.userId, place: p.place })),
        });
      } catch (e) { log.error('[rooms] could not record XP', e); }
    }
  }

  function validateResult(room, result) {
    if (!result || !Array.isArray(result.players)) throw new Error('result() must return { players: [...] }');
    const seated = new Set(room.seats.map((s) => s.userId));
    for (const p of result.players) if (!seated.has(p.id)) throw new Error(`result names player ${p.id} who is not seated`);
  }

  function checkOver(room, game) {
    const result = game.server.result(room.state);
    if (result) {
      validateResult(room, result);
      finish(room, game, result);
    }
  }

  // Forget rooms nobody has touched for a while.
  const sweeper = setInterval(() => {
    const cutoff = Date.now() - ROOM_IDLE_MS;
    for (const [code, room] of rooms) if (room.lastActivity < cutoff) rooms.delete(code);
  }, 10 * 60 * 1000);
  sweeper.unref();

  io.use((socket, next) => {
    const user = userFromCookieHeader(db, socket.handshake.headers.cookie);
    if (!user) return next(new Error('Please sign in.'));
    socket.data.user = user;
    next();
  });

  io.on('connection', (socket) => {
    const me = socket.data.user;
    socket.join(`user:${me.id}`);
    const ok = (ack, data) => typeof ack === 'function' && ack({ ok: true, ...data });
    const err = (ack, message) => typeof ack === 'function' && ack({ ok: false, error: message });
    const currentRoom = () => rooms.get(socket.data.roomCode);
    const hostOnly = (room, ack) => {
      if (!room) return err(ack, 'You are not in a room.'), false;
      if (room.hostId !== me.id) return err(ack, 'Only the host can do that.'), false;
      return true;
    };

    function enter(room) {
      if (socket.data.roomCode && socket.data.roomCode !== room.code) socket.leave(`room:${socket.data.roomCode}`);
      socket.data.roomCode = room.code;
      socket.join(`room:${room.code}`);
    }

    socket.on('room:create', ({ gameId } = {}, ack) => {
      const game = games.get(gameId);
      if (!game || !game.manifest.playable) return err(ack, 'That game is not ready to play yet.');
      if (game.manifest.kind === 'external') return err(ack, 'This game has its own lobby. Use Play to open it.');
      let code;
      do code = randomCode(6); while (rooms.has(code));
      const room = {
        code, gameId, familyId: me.family_id /* the host's family; anyone can join */, hostId: me.id, status: 'lobby',
        seats: [{ userId: me.id, name: me.name, color: me.color }],
        options: defaultOptions(game.manifest), ranked: true, access: 'open', state: null, lastActivity: Date.now(),
      };
      rooms.set(code, room);
      enter(room);
      broadcastRoom(room);
      ok(ack, { room: publicRoom(room) });
    });

    socket.on('room:join', ({ code } = {}, ack) => {
      const room = rooms.get(String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
      if (!room) return err(ack, 'No room with that code. Check the code and try again.');
      const game = games.get(room.gameId);
      const seated = room.seats.some((s) => s.userId === me.id);
      if (!seated && !mayJoin(room, me)) {
        const host = room.seats.find((x) => x.userId === room.hostId);
        return err(ack, `This table is friends only. Ask ${host?.name || 'the host'} for an invite.`);
      }
      if (!seated && room.status === 'lobby') {
        if (room.seats.length >= game.manifest.players.max) return err(ack, 'This table is full.');
        room.seats.push({ userId: me.id, name: me.name, color: me.color });
      }
      enter(room);
      broadcastRoom(room);
      sendState(room, socket);
      ok(ack, { room: publicRoom(room) });
    });

    socket.on('room:leave', (_ = {}, ack) => {
      const room = currentRoom();
      if (!room) return ok(ack);
      socket.leave(`room:${room.code}`);
      socket.data.roomCode = null;
      if (room.status === 'lobby') {
        room.seats = room.seats.filter((s) => s.userId !== me.id);
        if (!room.seats.length) rooms.delete(room.code);
        else if (room.hostId === me.id) room.hostId = room.seats[0].userId;
      }
      if (rooms.has(room.code)) broadcastRoom(room);
      onUsers([me.id]);
      ok(ack);
    });

    socket.on('room:kick', ({ userId } = {}, ack) => {
      const room = currentRoom();
      if (!hostOnly(room, ack)) return;
      if (room.status !== 'lobby') return err(ack, 'You can only change seats before the game starts.');
      room.seats = room.seats.filter((s) => s.userId !== userId || s.userId === room.hostId);
      broadcastRoom(room);
      ok(ack);
    });

    socket.on('room:settings', ({ options, ranked, access } = {}, ack) => {
      const room = currentRoom();
      if (!hostOnly(room, ack)) return;
      if (room.status === 'playing') return err(ack, 'The game has already started.');
      room.options = cleanOptions(games.get(room.gameId).manifest, { ...room.options, ...options });
      if (typeof ranked === 'boolean') room.ranked = ranked;
      if (access === 'open' || access === 'friends') room.access = access;
      broadcastRoom(room);
      ok(ack);
    });

    socket.on('room:start', (_ = {}, ack) => {
      const room = currentRoom();
      if (!hostOnly(room, ack)) return;
      const game = games.get(room.gameId);
      const { min, max } = game.manifest.players;
      if (room.status === 'playing') return err(ack, 'Already playing.');
      if (room.seats.length < min || room.seats.length > max) return err(ack, `This game needs ${min}–${max} players.`);
      try {
        room.state = game.server.setup({
          players: room.seats.map((s, seat) => ({ id: s.userId, name: s.name, color: s.color, seat })),
          options: room.options, random: Math.random,
        });
      } catch (e) {
        log.error(e);
        return err(ack, `The game could not start: ${e.message}`);
      }
      room.status = 'playing';
      room.seq = 0;
      room.result = null;
      room.startedAt = Date.now();
      broadcastRoom(room);
      io.to(`room:${room.code}`).emit('game:started', { code: room.code });
      sendState(room);
      ok(ack);
    });

    socket.on('game:move', ({ move } = {}, ack) => {
      const room = currentRoom();
      if (!room || room.status !== 'playing') return err(ack, 'There is no game running.');
      if (!room.seats.some((s) => s.userId === me.id)) return err(ack, 'Spectators cannot move.');
      const game = games.get(room.gameId);
      try {
        // Work on a copy so a move that throws halfway leaves the real state untouched.
        const draft = structuredClone(room.state);
        const next = game.server.move(draft, me.id, move, { random: Math.random });
        room.state = next === undefined ? draft : next;
        room.seq = (room.seq || 0) + 1;
        checkOver(room, game);
      } catch (e) {
        return err(ack, e.message || 'That move is not allowed.');
      }
      room.lastActivity = Date.now();
      sendState(room);
      if (room.status === 'finished') broadcastRoom(room);
      ok(ack);
    });

    socket.on('room:end', (_ = {}, ack) => {
      // Host stops the game early: nothing is recorded, everyone returns to the lobby.
      const room = currentRoom();
      if (!hostOnly(room, ack)) return;
      room.status = 'lobby';
      room.state = null;
      room.result = null;
      broadcastRoom(room);
      io.to(`room:${room.code}`).emit('game:ended', { code: room.code });
      ok(ack);
    });

    socket.on('room:reset', (_ = {}, ack) => {
      // After a finished game: back to the lobby for a rematch.
      const room = currentRoom();
      if (!hostOnly(room, ack)) return;
      if (room.status !== 'finished') return err(ack, 'The game is not over.');
      room.status = 'lobby';
      room.state = null;
      room.result = null;
      broadcastRoom(room);
      ok(ack);
    });

    socket.on('disconnect', () => {
      const room = currentRoom();
      if (room) broadcastRoom(room);
    });
  });

  return { rooms, publicRoom };
}

module.exports = { createRoomManager };

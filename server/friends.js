'use strict';
// Friends: who's online, what they're playing, and game invites between them.
//
// Everyone in your family is your friend (people join a family by invite link or
// family code, with a parent approving kids). Admins can make more families; each
// is its own group, and friends never cross between families.
// Presence is live over the Socket.IO connection every signed-in page keeps
// open. Each socket reports where it is (the site, or an external game's page)
// and whether its player has gone idle; rooms add lobby / playing / watching.
//
// Events (client -> server, each with an ack):
//   friends:get                      -> { friends, invites: { incoming, outgoing }, privacy }
//   presence:update { where, gameId, idle, table? }
//                                    table = { id, name?, status: 'waiting'|'playing', openSeats? }: the table
//                                    the player sits at in an external game (the game frame reports it)
//   friends:privacy { visible, showGame, invites } -> { privacy }
//   friends:invite { userId, gameId, roomCode?, tableId?, note? } -> { invite }
//                                    an external game invite goes to the inviter's current table in that
//                                    game unless tableId says otherwise
//   friends:respond { id, answer: 'join' | 'later' | 'decline' } -> { invite }
// Server -> client:
//   friends:presence { userId, ...presence }   to everyone in the family
//   friends:invite   invite                    to the invited player
//   friends:invite-update invite               to both players
//   table:lobby { gameId, tableId, members, invites }
//                                    to everyone sitting at that external table: the family's avatars and
//                                    who has been invited, so the game's lobby can show them
const { randomToken, publicUser } = require('./auth');
const { lobbyPerson } = require('./avatar');

const INVITE_MS = 5 * 60 * 1000;
const LATER_MS = 90 * 60 * 1000;
const DEFAULT_PRIVACY = { visible: true, showGame: true, invites: true };

function createFriends({ io, db, games, rooms, log = console }) {
  db.exec(`CREATE TABLE IF NOT EXISTS last_seen (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    at INTEGER NOT NULL
  )`);
  const invites = new Map();

  const clean = (s, max) => String(s ?? '').trim().slice(0, max);
  const gameName = (id) => games.get(id)?.manifest.name || id;

  function privacyOf(userId) {
    const row = db.prepare(`SELECT data FROM user_settings WHERE user_id = ? AND scope = 'friends'`).get(userId);
    let data = {};
    try { data = row ? JSON.parse(row.data) : {}; } catch { data = {}; }
    return { ...DEFAULT_PRIVACY, ...pickPrivacy(data) };
  }
  function pickPrivacy(p) {
    const out = {};
    for (const k of Object.keys(DEFAULT_PRIVACY)) if (typeof p?.[k] === 'boolean') out[k] = p[k];
    return out;
  }

  function socketsOf(userId) {
    const ids = io.sockets.adapter.rooms.get(`user:${userId}`);
    return ids ? [...ids].map((id) => io.sockets.sockets.get(id)).filter(Boolean) : [];
  }

  function lastSeen(userId) {
    return db.prepare('SELECT at FROM last_seen WHERE user_id = ?').get(userId)?.at || null;
  }

  /** Where a player really is, before privacy settings. */
  function rawPresence(userId) {
    const sockets = socketsOf(userId);
    if (!sockets.length) return { status: 'offline', lastSeen: lastSeen(userId) };
    const rank = { playing: 5, watching: 4, lobby: 3, online: 2, away: 1 };
    let best = null;
    const take = (p) => { if (!best || rank[p.status] > rank[best.status]) best = p; };
    for (const s of sockets) {
      const room = s.data.roomCode ? rooms.get(s.data.roomCode) : null;
      if (room) {
        const seated = room.seats.some((x) => x.userId === userId);
        const g = games.get(room.gameId);
        const max = g?.manifest.players.max || room.seats.length;
        if (room.status === 'playing') {
          take(seated
            ? { status: 'playing', gameId: room.gameId, roomCode: room.code, canWatch: true, players: room.seats.length }
            : { status: 'watching', gameId: room.gameId, roomCode: room.code, canWatch: true });
        } else {
          take({ status: 'lobby', gameId: room.gameId, roomCode: room.code, openSeats: room.status === 'lobby' ? Math.max(0, max - room.seats.length) : 0 });
        }
      }
      const p = s.data.presence || {};
      if (p.where === 'game' && games.get(p.gameId)?.manifest.kind === 'external') {
        const t = p.table;
        if (t && t.status === 'waiting') take({ status: 'lobby', gameId: p.gameId, tableId: t.id, openSeats: t.openSeats ?? 1 });
        else take({ status: 'playing', gameId: p.gameId, canWatch: false, ...(t ? { tableId: t.id } : {}) });
      }
      take({ status: p.idle ? 'away' : 'online' });
    }
    return best;
  }

  /** What friends get to see. */
  function publicPresence(userId) {
    const raw = rawPresence(userId);
    const privacy = privacyOf(userId);
    if (!privacy.visible) return { userId, status: 'offline', lastSeen: null, invites: false };
    let p = raw;
    if (!privacy.showGame && ['playing', 'watching', 'lobby'].includes(raw.status)) p = { status: 'online' };
    const out = { userId, status: p.status, invites: privacy.invites };
    if (p.gameId) { out.gameId = p.gameId; out.gameName = gameName(p.gameId); }
    for (const k of ['roomCode', 'tableId', 'canWatch', 'openSeats', 'players', 'lastSeen']) if (p[k] !== undefined) out[k] = p[k];
    return out;
  }

  function familyMembers(familyId) {
    return db.prepare(`SELECT * FROM users WHERE family_id = ? AND status = 'active' ORDER BY name COLLATE NOCASE`).all(familyId);
  }

  function friendsFor(user) {
    return familyMembers(user.family_id).filter((u) => u.id !== user.id)
      .map((u) => ({ ...publicUser(u), presence: publicPresence(u.id) }));
  }

  // Batch presence pushes: one room change can touch several players at once.
  const dirty = new Set();
  let flushing = false;
  function touch(userIds) {
    for (const id of userIds) if (id) dirty.add(id);
    if (flushing) return;
    flushing = true;
    setImmediate(() => {
      flushing = false;
      const ids = [...dirty];
      dirty.clear();
      for (const id of ids) {
        const u = db.prepare('SELECT id, family_id FROM users WHERE id = ?').get(id);
        if (u) io.to(`family:${u.family_id}`).emit('friends:presence', publicPresence(id));
      }
    });
  }

  function publicInvite(inv) {
    return {
      id: inv.id, status: inv.status, gameId: inv.gameId, gameName: gameName(inv.gameId), roomCode: inv.roomCode || null, tableId: inv.tableId || null,
      note: inv.note || '', createdAt: inv.createdAt, expiresAt: inv.expiresAt,
      from: inv.from, to: inv.to,
    };
  }

  function sendInviteUpdate(inv) {
    const data = publicInvite(inv);
    io.to(`user:${inv.from.id}`).to(`user:${inv.to.id}`).emit('friends:invite-update', data);
    if (inv.tableId) pushTable(inv.familyId, inv.gameId, inv.tableId);
  }

  // ---- External game tables: who's invited, for the game's own lobby ----------
  const TABLE_STATUSES = ['sent', 'later', 'joined', 'declined'];
  const tableKey = (gameId, tableId) => `${gameId}\n${tableId}`;
  const socketTable = (s) => {
    const p = s.data.presence;
    return p?.where === 'game' && p.table ? tableKey(p.gameId, p.table.id) : null;
  };
  function tableLobby(familyId, gameId, tableId) {
    const now = Date.now();
    const list = [];
    for (const inv of invites.values()) {
      if (inv.familyId !== familyId || inv.gameId !== gameId || inv.tableId !== tableId) continue;
      if (inv.expiresAt < now || !TABLE_STATUSES.includes(inv.status)) continue;
      const to = db.prepare('SELECT * FROM users WHERE id = ?').get(inv.to.id);
      if (!to) continue;
      list.push({ ...lobbyPerson(to), inviteId: inv.id, status: inv.status, invitedBy: { id: String(inv.from.id), name: inv.from.name }, expiresAt: inv.expiresAt });
    }
    return { gameId, tableId, members: familyMembers(familyId).map(lobbyPerson), invites: list };
  }
  function familySockets(familyId) {
    const ids = io.sockets.adapter.rooms.get(`family:${familyId}`);
    return ids ? [...ids].map((id) => io.sockets.sockets.get(id)).filter(Boolean) : [];
  }
  /** Send the table's lobby (avatars + invites) to everyone at that table. */
  function pushTable(familyId, gameId, tableId) {
    const key = tableKey(gameId, tableId);
    const targets = familySockets(familyId).filter((s) => socketTable(s) === key);
    if (!targets.length) return;
    const data = tableLobby(familyId, gameId, tableId);
    for (const s of targets) s.emit('table:lobby', data);
  }
  /** The table a player sits at in an external game, from any of their tabs. */
  function tableOf(userId, gameId) {
    for (const s of socketsOf(userId)) {
      const p = s.data.presence;
      if (p?.where === 'game' && p.gameId === gameId && p.table) return p.table;
    }
    return null;
  }
  function cleanTable(t, gameId) {
    if (!t || typeof t !== 'object' || !gameId || games.get(gameId)?.manifest.kind !== 'external') return null;
    const id = clean(t.id, 80);
    if (!id) return null;
    const out = { id, name: clean(t.name, 60), status: t.status === 'playing' ? 'playing' : 'waiting' };
    if (Number.isFinite(Number(t.openSeats))) out.openSeats = Math.max(0, Math.min(20, Math.floor(Number(t.openSeats))));
    return out;
  }

  function invitesFor(userId) {
    const now = Date.now();
    const incoming = []; const outgoing = [];
    for (const inv of invites.values()) {
      if (inv.expiresAt < now) continue;
      if (inv.to.id === userId && ['sent', 'later'].includes(inv.status)) incoming.push(publicInvite(inv));
      if (inv.from.id === userId) outgoing.push(publicInvite(inv));
    }
    return { incoming, outgoing };
  }

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, inv] of invites) {
      if (inv.expiresAt >= now) continue;
      if (inv.status === 'sent' || inv.status === 'later') { inv.status = 'expired'; sendInviteUpdate(inv); }
      if (inv.expiresAt < now - 10 * 60 * 1000) invites.delete(id);
    }
  }, 15 * 1000);
  sweeper.unref();

  io.on('connection', (socket) => {
    const me = socket.data.user;
    if (!me) return;
    socket.join(`family:${me.family_id}`);
    socket.data.presence = { where: 'site', gameId: null, idle: false };
    touch([me.id]);
    const ok = (ack, data) => typeof ack === 'function' && ack({ ok: true, ...data });
    const err = (ack, message) => typeof ack === 'function' && ack({ ok: false, error: message });

    socket.on('friends:get', (_ = {}, ack) => {
      ok(ack, { friends: friendsFor(me), invites: invitesFor(me.id), privacy: privacyOf(me.id) });
    });

    socket.on('presence:update', ({ where, gameId, idle, table } = {}, ack) => {
      const before = socketTable(socket);
      const g = where === 'game' && games.has(gameId) ? gameId : null;
      socket.data.presence = {
        where: where === 'game' ? 'game' : 'site',
        gameId: g,
        idle: !!idle,
        table: cleanTable(table, g),
      };
      touch([me.id]);
      ok(ack);
      // Sitting down at a table: send its lobby straight away.
      const now = socketTable(socket);
      if (now && now !== before) {
        const { gameId: g2, table: t2 } = socket.data.presence;
        // Anyone who was invited here and has now sat down is no longer "invited".
        let changed = false;
        for (const inv of invites.values()) {
          if (inv.to.id === me.id && inv.gameId === g2 && inv.tableId === t2.id && TABLE_STATUSES.includes(inv.status)) {
            inv.status = 'seated'; changed = true;
            io.to(`user:${inv.from.id}`).to(`user:${inv.to.id}`).emit('friends:invite-update', publicInvite(inv));
          }
        }
        if (changed) pushTable(me.family_id, g2, t2.id);
        socket.emit('table:lobby', tableLobby(me.family_id, g2, t2.id));
      }
    });

    socket.on('friends:privacy', (input = {}, ack) => {
      const next = { ...privacyOf(me.id), ...pickPrivacy(input) };
      db.prepare(`INSERT INTO user_settings (user_id, scope, data, updated_at) VALUES (?, 'friends', ?, ?)
        ON CONFLICT(user_id, scope) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(me.id, JSON.stringify(next), Date.now());
      touch([me.id]);
      ok(ack, { privacy: next });
    });

    socket.on('friends:invite', ({ userId, gameId, roomCode, tableId, note } = {}, ack) => {
      const target = db.prepare(`SELECT * FROM users WHERE id = ? AND family_id = ? AND status = 'active'`).get(Number(userId), me.family_id);
      if (!target || target.id === me.id) return err(ack, 'That person is not one of your friends.');
      let code = null;
      if (roomCode) {
        const room = rooms.get(String(roomCode).toUpperCase());
        if (!room || room.familyId !== me.family_id) return err(ack, 'That room is closed.');
        code = room.code;
        gameId = room.gameId;
      }
      const game = games.get(gameId);
      if (!game || !game.manifest.playable) return err(ack, 'That game is not ready to play yet.');
      // External games: invite to a table in the game's own lobby (the one the inviter sits at).
      let table = null;
      if (!code && game.manifest.kind === 'external') table = clean(tableId, 80) || tableOf(me.id, gameId)?.id || null;
      const presence = publicPresence(target.id);
      if (presence.status === 'offline') return err(ack, `${target.name} is offline right now.`);
      if (!presence.invites) return err(ack, `${target.name} isn't taking invites right now.`);
      // One live invite per pair: a new one replaces the old.
      for (const inv of invites.values()) {
        if (inv.from.id === me.id && inv.to.id === target.id && ['sent', 'later'].includes(inv.status)) { inv.status = 'replaced'; sendInviteUpdate(inv); }
      }
      const now = Date.now();
      const inv = {
        id: randomToken(9), status: 'sent', gameId, roomCode: code, tableId: table, familyId: me.family_id, note: clean(note, 80),
        from: { id: me.id, name: me.name, color: me.color }, to: { id: target.id, name: target.name, color: target.color },
        createdAt: now, expiresAt: now + INVITE_MS,
      };
      invites.set(inv.id, inv);
      io.to(`user:${target.id}`).emit('friends:invite', publicInvite(inv));
      sendInviteUpdate(inv);
      ok(ack, { invite: publicInvite(inv) });
    });

    socket.on('friends:respond', ({ id, answer } = {}, ack) => {
      const inv = invites.get(String(id || ''));
      if (!inv || inv.to.id !== me.id) return err(ack, 'That invite is gone.');
      if (inv.expiresAt < Date.now() || !['sent', 'later'].includes(inv.status)) return err(ack, 'That invite has expired.');
      if (answer === 'join') inv.status = 'joined';
      else if (answer === 'later') { inv.status = 'later'; inv.expiresAt = Date.now() + LATER_MS; }
      else inv.status = 'declined';
      if (inv.status === 'joined' && inv.roomCode && !rooms.has(inv.roomCode)) {
        sendInviteUpdate(inv);
        return err(ack, `${inv.from.name}'s room has closed.`);
      }
      sendInviteUpdate(inv);
      ok(ack, { invite: publicInvite(inv) });
    });

    socket.on('disconnect', () => {
      if (!socketsOf(me.id).length) {
        db.prepare(`INSERT INTO last_seen (user_id, at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET at = excluded.at`).run(me.id, Date.now());
      }
      touch([me.id]);
    });
  });

  return { touch, publicPresence, rawPresence, friendsFor, invites, tableLobby };
}

module.exports = { createFriends };

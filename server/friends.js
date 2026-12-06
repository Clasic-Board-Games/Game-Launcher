'use strict';
// Friends: who's online, what they're playing, and game invites between them.
//
// Everyone in your family is your friend automatically (people join a family by invite
// link or family code, with a parent approving kids). Players in OTHER families become
// friends by friend request: one sends, the other accepts (table friendships). Kid and
// guest accounts can't send or accept requests from other families.
// Presence is live over the Socket.IO connection every signed-in page keeps
// open. Each socket reports where it is (the site, or an external game's page)
// and whether its player has gone idle; rooms add lobby / playing / watching.
//
// Events (client -> server, each with an ack):
//   friends:get                      -> { friends, invites: { incoming, outgoing }, privacy }
//   presence:update { where, gameId, idle }
//   friends:privacy { visible, showGame, invites } -> { privacy }
//   friends:invite { userId, gameId, roomCode?, note? } -> { invite }
//   friends:respond { id, answer: 'join' | 'later' | 'decline' } -> { invite }
//   friends:search { q }             -> { players }  (other families, by name or family name)
//   friends:request { userId }       -> { request }  (accepts at once if they already asked you)
//   friends:accept { userId }        -> {}
//   friends:remove { userId }        -> {}  (decline, cancel, or unfriend)
// Server -> client:
//   friends:presence { userId, ...presence }   to everyone who has this player as a friend
//   friends:changed                            friend list or requests changed: reload
//   friends:invite   invite                    to the invited player
//   friends:invite-update invite               to both players
const { randomToken, publicUser } = require('./auth');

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
        take({ status: 'playing', gameId: p.gameId, canWatch: false });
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
    for (const k of ['roomCode', 'canWatch', 'openSeats', 'players', 'lastSeen']) if (p[k] !== undefined) out[k] = p[k];
    return out;
  }

  const pair = (a, b) => (a < b ? [a, b] : [b, a]);
  const canFriendAcross = (u) => u && (u.role === 'parent' || u.role === 'player');

  /** Everyone this player counts as a friend: their family plus accepted friends from other families. */
  function friendRows(user) {
    return db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
      WHERE u.status = 'active' AND u.disabled = 0 AND u.id != ? AND (u.family_id = ? OR u.id IN (
        SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END FROM friendships
        WHERE status = 'accepted' AND (user_a = ? OR user_b = ?)))
      ORDER BY u.name COLLATE NOCASE`).all(user.id, user.family_id, user.id, user.id, user.id);
  }
  function friendIds(userId) {
    const u = db.prepare('SELECT id, family_id FROM users WHERE id = ?').get(userId);
    return u ? friendRows(u).map((r) => r.id) : [];
  }
  function isFriend(me, other) {
    if (!other || other.id === me.id) return false;
    if (other.family_id === me.family_id) return true;
    const [a, b] = pair(me.id, other.id);
    return !!db.prepare(`SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ? AND status = 'accepted'`).get(a, b);
  }

  function friendsFor(user) {
    return friendRows(user).map((u) => ({
      ...publicUser(u), familyName: u.family_name, sameFamily: u.family_id === user.family_id,
      presence: publicPresence(u.id),
    }));
  }

  /** Pending requests to and from this player. */
  function requestsFor(user) {
    const rows = db.prepare(`SELECT fr.*, u.id AS other_id, u.name, u.color, u.role, u.family_id, f.name AS family_name FROM friendships fr
      JOIN users u ON u.id = CASE WHEN fr.user_a = ? THEN fr.user_b ELSE fr.user_a END JOIN families f ON f.id = u.family_id
      WHERE fr.status = 'pending' AND (fr.user_a = ? OR fr.user_b = ?) AND u.status = 'active' AND u.disabled = 0
      ORDER BY fr.created_at DESC`).all(user.id, user.id, user.id);
    const shape = (r) => ({ user: { id: r.other_id, name: r.name, color: r.color, role: r.role, familyId: r.family_id, familyName: r.family_name }, at: r.created_at });
    return {
      incoming: rows.filter((r) => r.requested_by !== user.id).map(shape),
      outgoing: rows.filter((r) => r.requested_by === user.id).map(shape),
    };
  }
  const changed = (...ids) => { for (const id of ids) io.to(`user:${id}`).emit('friends:changed'); };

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
        const to = friendIds(id);
        if (!to.length) continue;
        const p = publicPresence(id);
        let out = io;
        for (const fid of to) out = out.to(`user:${fid}`);
        out.emit('friends:presence', p);
      }
    });
  }

  function publicInvite(inv) {
    return {
      id: inv.id, status: inv.status, gameId: inv.gameId, gameName: gameName(inv.gameId), roomCode: inv.roomCode || null,
      note: inv.note || '', createdAt: inv.createdAt, expiresAt: inv.expiresAt,
      from: inv.from, to: inv.to,
    };
  }

  function sendInviteUpdate(inv) {
    const data = publicInvite(inv);
    io.to(`user:${inv.from.id}`).to(`user:${inv.to.id}`).emit('friends:invite-update', data);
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
    socket.data.presence = { where: 'site', gameId: null, idle: false };
    touch([me.id]);
    const ok = (ack, data) => typeof ack === 'function' && ack({ ok: true, ...data });
    const err = (ack, message) => typeof ack === 'function' && ack({ ok: false, error: message });

    socket.on('friends:get', (_ = {}, ack) => {
      ok(ack, { friends: friendsFor(me), requests: requestsFor(me), invites: invitesFor(me.id), privacy: privacyOf(me.id), canAddAcross: canFriendAcross(me) });
    });

    socket.on('friends:search', ({ q } = {}, ack) => {
      const term = clean(q, 40).toLowerCase();
      if (term.length < 2) return ok(ack, { players: [] });
      const rows = db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
        WHERE u.status = 'active' AND u.disabled = 0 AND u.family_id != ? AND u.role IN ('parent','player')
          AND (instr(lower(u.name), ?) > 0 OR instr(lower(f.name), ?) > 0)
        ORDER BY u.name COLLATE NOCASE LIMIT 20`).all(me.family_id, term, term);
      const state = (otherId) => {
        const [a, b] = pair(me.id, otherId);
        const r = db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?').get(a, b);
        if (!r) return 'none';
        if (r.status === 'accepted') return 'friends';
        return r.requested_by === me.id ? 'sent' : 'incoming';
      };
      ok(ack, { players: rows.map((u) => ({ ...publicUser(u), familyName: u.family_name, state: state(u.id) })) });
    });

    socket.on('friends:request', ({ userId } = {}, ack) => {
      if (!canFriendAcross(me)) return err(ack, 'Kid and guest accounts can only be friends with their own family.');
      const other = db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0`).get(Number(userId));
      if (!other || other.id === me.id) return err(ack, 'No such player.');
      if (other.family_id === me.family_id) return err(ack, `${other.name} is in your family, so you're already friends.`);
      if (!canFriendAcross(other)) return err(ack, `${other.name} can't take friend requests.`);
      const [a, b] = pair(me.id, other.id);
      const row = db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?').get(a, b);
      if (row?.status === 'accepted') return ok(ack, { request: { status: 'accepted' } });
      if (row && row.requested_by !== me.id) {
        // They already asked: sending one back accepts it.
        db.prepare(`UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE user_a = ? AND user_b = ?`).run(Date.now(), a, b);
        changed(me.id, other.id); touch([me.id, other.id]);
        return ok(ack, { request: { status: 'accepted' } });
      }
      if (!row) {
        db.prepare(`INSERT INTO friendships (user_a, user_b, requested_by, status, created_at) VALUES (?, ?, ?, 'pending', ?)`).run(a, b, me.id, Date.now());
        io.to(`user:${other.id}`).emit('friends:request', { from: { id: me.id, name: me.name, color: me.color } });
      }
      changed(me.id, other.id);
      ok(ack, { request: { status: 'pending' } });
    });

    socket.on('friends:accept', ({ userId } = {}, ack) => {
      if (!canFriendAcross(me)) return err(ack, 'Kid and guest accounts can only be friends with their own family.');
      const [a, b] = pair(me.id, Number(userId));
      const row = db.prepare(`SELECT * FROM friendships WHERE user_a = ? AND user_b = ? AND status = 'pending'`).get(a, b);
      if (!row || row.requested_by === me.id) return err(ack, 'That friend request is gone.');
      db.prepare(`UPDATE friendships SET status = 'accepted', accepted_at = ? WHERE user_a = ? AND user_b = ?`).run(Date.now(), a, b);
      changed(me.id, Number(userId)); touch([me.id, Number(userId)]);
      ok(ack);
    });

    socket.on('friends:remove', ({ userId } = {}, ack) => {
      const [a, b] = pair(me.id, Number(userId));
      const r = db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(a, b);
      if (r.changes) changed(me.id, Number(userId));
      ok(ack);
    });

    socket.on('presence:update', ({ where, gameId, idle } = {}, ack) => {
      socket.data.presence = {
        where: where === 'game' ? 'game' : 'site',
        gameId: where === 'game' && games.has(gameId) ? gameId : null,
        idle: !!idle,
      };
      touch([me.id]);
      ok(ack);
    });

    socket.on('friends:privacy', (input = {}, ack) => {
      const next = { ...privacyOf(me.id), ...pickPrivacy(input) };
      db.prepare(`INSERT INTO user_settings (user_id, scope, data, updated_at) VALUES (?, 'friends', ?, ?)
        ON CONFLICT(user_id, scope) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(me.id, JSON.stringify(next), Date.now());
      touch([me.id]);
      ok(ack, { privacy: next });
    });

    socket.on('friends:invite', ({ userId, gameId, roomCode, note } = {}, ack) => {
      const target = db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0`).get(Number(userId));
      if (!isFriend(me, target)) return err(ack, 'That person is not one of your friends.');
      let code = null;
      if (roomCode) {
        const room = rooms.get(String(roomCode).toUpperCase());
        if (!room) return err(ack, 'That room is closed.');
        code = room.code;
        gameId = room.gameId;
      }
      const game = games.get(gameId);
      if (!game || !game.manifest.playable) return err(ack, 'That game is not ready to play yet.');
      const presence = publicPresence(target.id);
      if (presence.status === 'offline') return err(ack, `${target.name} is offline right now.`);
      if (!presence.invites) return err(ack, `${target.name} isn't taking invites right now.`);
      // One live invite per pair: a new one replaces the old.
      for (const inv of invites.values()) {
        if (inv.from.id === me.id && inv.to.id === target.id && ['sent', 'later'].includes(inv.status)) { inv.status = 'replaced'; sendInviteUpdate(inv); }
      }
      const now = Date.now();
      const inv = {
        id: randomToken(9), status: 'sent', gameId, roomCode: code, note: clean(note, 80),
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

  return { touch, publicPresence, rawPresence, friendsFor, friendIds, isFriend, requestsFor, invites };
}

module.exports = { createFriends };

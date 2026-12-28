'use strict';
// Friends: who's online, what they're playing, and game invites between them.
//
// Everyone in your family is your friend automatically (people join a family by invite
// link or family code, with a parent approving kids), and so is everyone in a family linked
// to yours as relatives (server/relatives.js: cousins, grandparents...). Players in OTHER families become
// friends by friend request: one sends, the other accepts (table friendships). Kids can
// too (Cade, 2026-12-06: no parent approval); guest accounts can't.
// Presence is live over the Socket.IO connection every signed-in page keeps
// open. Each socket reports where it is (the site, or an external game's page)
// and whether its player has gone idle; rooms add lobby / playing / watching.
//
// Events (client -> server, each with an ack):
//   friends:get                      -> { friends, invites: { incoming, outgoing }, privacy, notices }
//   friends:notices-seen { ids }     -> {}  (notices an admin's change left for me: show once)
//   presence:update { where, gameId, idle, table? }
//                                    table = { id, name?, status: 'waiting'|'playing', openSeats? }: the table
//                                    the player sits at in an external game (the game frame reports it)
//   friends:privacy { visible, showGame, invites } -> { privacy }
//   friends:invite { userId, gameId, roomCode?, tableId?, note? } -> { invite }
//                                    an external game invite goes to the inviter's current table in that
//                                    game unless tableId says otherwise
//   friends:respond { id, answer: 'join' | 'later' | 'decline' } -> { invite }
//   friends:search { q }             -> { players }  (other families, by name or family name)
//   friends:suggest                  -> { table, recent }  people from other families you could add: the ones
//                                    sitting at your table right now, and the ones you played with lately
//   friends:request { userId }       -> { request }  (accepts at once if they already asked you)
//   friends:accept { userId }        -> {}
//   friends:remove { userId }        -> {}  (decline, cancel, or unfriend)
// Server -> client:
//   friends:presence { userId, ...presence }   to everyone who has this player as a friend
//   friends:changed                            friend list or requests changed: reload
//   friends:invite   invite                    to the invited player
//   friends:invite-update invite               to both players
//   table:lobby { gameId, tableId, members, invites }
//                                    to everyone sitting at that external table: the family's avatars and
//                                    who has been invited, so the game's lobby can show them
const { randomToken, publicUser } = require('./auth');
const { lobbyPerson } = require('./avatar');
const { linkBetween, linkedUsers, tagFor, LINKED_SQL, linkedParams } = require('./relatives');

const INVITE_MS = 5 * 60 * 1000;
const LATER_MS = 90 * 60 * 1000;
// watch: who may watch your games from another home (Cade, 2026-12-17): 'friends' | 'family' | 'nobody'.
// Kids' games can only be watched by their own family, whatever the setting says.
const WATCH_LEVELS = ['friends', 'family', 'nobody'];
const DEFAULT_PRIVACY = { visible: true, showGame: true, invites: true, watch: 'friends' };

function createFriends({ io, db, games, rooms, onPresence = null, onTable = null, log = console }) {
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
    for (const k of Object.keys(DEFAULT_PRIVACY)) if (k !== 'watch' && typeof p?.[k] === 'boolean') out[k] = p[k];
    if (WATCH_LEVELS.includes(p?.watch)) out.watch = p.watch;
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
          take({ status: 'lobby', gameId: room.gameId, roomCode: room.code, openSeats: room.status === 'lobby' ? Math.max(0, max - room.seats.length) : 0, ...(room.access === 'friends' ? { friendsOnly: true } : {}) });
        }
      }
      const p = s.data.presence || {};
      if (p.where === 'game' && games.get(p.gameId)?.manifest.kind === 'external') {
        const t = p.table;
        if (t && t.status === 'waiting') take({ status: 'lobby', gameId: p.gameId, tableId: t.id, openSeats: t.openSeats ?? 1 });
        else take({ status: 'playing', gameId: p.gameId, canWatch: !!(t && games.get(p.gameId)?.manifest.watch), ...(t ? { tableId: t.id } : {}) });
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
    for (const k of ['roomCode', 'tableId', 'canWatch', 'openSeats', 'players', 'lastSeen', 'friendsOnly']) if (p[k] !== undefined) out[k] = p[k];
    return out;
  }

  const pair = (a, b) => (a < b ? [a, b] : [b, a]);
  const canFriendAcross = (u) => !!u && ['parent', 'player', 'kid'].includes(u.role);
  /** 'none' | 'sent' | 'incoming' | 'friends' between me and another player (other family). */
  function requestState(meId, otherId) {
    const u1 = db.prepare('SELECT id, family_id, role FROM users WHERE id = ?').get(meId);
    const u2 = db.prepare('SELECT id, family_id, role FROM users WHERE id = ?').get(otherId);
    if (linkedUsers(db, u1, u2)) return 'friends';
    const [a, b] = pair(meId, otherId);
    const r = db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?').get(a, b);
    if (!r) return 'none';
    if (r.status === 'accepted') return 'friends';
    return r.requested_by === meId ? 'sent' : 'incoming';
  }
  const suggestion = (me, u, extra = {}) => ({ ...publicUser(u), familyName: u.family_name, state: requestState(me.id, u.id), canAdd: canFriendAcross(u), ...extra });
  const userWithFamily = db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
    WHERE u.id = ? AND u.status = 'active' AND u.disabled = 0`);

  /** People from other families sitting with this player right now (external tables and launcher rooms). */
  function tableMates(me) {
    const ids = new Set();
    const mine = socketsOf(me.id);
    const keys = new Set(mine.map(socketTable).filter(Boolean));
    if (keys.size) for (const s of io.sockets.sockets.values()) if (keys.has(socketTable(s))) ids.add(s.data.user.id);
    for (const s of mine) {
      const room = s.data.roomCode ? rooms.get(s.data.roomCode) : null;
      if (room) for (const seat of room.seats) ids.add(seat.userId);
    }
    ids.delete(me.id);
    const out = [];
    for (const id of ids) {
      const u = userWithFamily.get(id);
      if (u && u.family_id !== me.family_id) out.push(suggestion(me, u));
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }
  /** People from other families this player shared a finished game with in the last 30 days, newest first. */
  function recentMates(me, limit = 12) {
    const rows = db.prepare(`SELECT mp2.user_id AS id, MAX(m.ended_at) AS at, COUNT(*) AS games,
        (SELECT m2.game_id FROM matches m2 JOIN match_players a ON a.match_id = m2.id AND a.user_id = ?
          JOIN match_players b ON b.match_id = m2.id AND b.user_id = mp2.user_id ORDER BY m2.ended_at DESC LIMIT 1) AS game_id
      FROM match_players mp1 JOIN matches m ON m.id = mp1.match_id
      JOIN match_players mp2 ON mp2.match_id = m.id AND mp2.user_id != mp1.user_id
      JOIN users u ON u.id = mp2.user_id
      WHERE mp1.user_id = ? AND m.ended_at > ? AND u.family_id != ? AND u.status = 'active' AND u.disabled = 0
      GROUP BY mp2.user_id ORDER BY at DESC LIMIT ?`).all(me.id, me.id, Date.now() - 30 * 864e5, me.family_id, limit);
    return rows.map((r) => {
      const u = userWithFamily.get(r.id);
      return u && suggestion(me, u, { lastPlayed: { at: r.at, gameId: r.game_id, game: gameName(r.game_id), games: r.games } });
    }).filter(Boolean);
  }

  /**
   * Everyone this player counts as a friend: their family, everyone in families linked to theirs
   * (relatives), and accepted friends from other families.
   */
  function friendRows(user) {
    return db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
      WHERE u.status = 'active' AND u.disabled = 0 AND u.id != ? AND (u.family_id = ? OR u.id IN (
        SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END FROM friendships
        WHERE status = 'accepted' AND (user_a = ? OR user_b = ?)) OR ${LINKED_SQL})
      ORDER BY u.name COLLATE NOCASE`).all(user.id, user.family_id, user.id, user.id, user.id, ...linkedParams(user));
  }
  function friendIds(userId) {
    const u = db.prepare('SELECT id, family_id, role FROM users WHERE id = ?').get(userId);
    return u ? friendRows(u).map((r) => r.id) : [];
  }
  function isFriend(me, other) {
    if (!other || other.id === me.id) return false;
    if (other.family_id === me.family_id) return true;
    if (linkedUsers(db, me, other)) return true;
    const [a, b] = pair(me.id, other.id);
    return !!db.prepare(`SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ? AND status = 'accepted'`).get(a, b);
  }

  /**
   * How another player relates to me: { relation: 'me'|'family'|'relative'|'friend'|'none', tag, state }.
   * tag is what to show next to them: "Your family", the link's word ("Cousins"), or "Friend".
   */
  function relationOf(me, u) {
    if (u.id === me.id) return { relation: 'me', tag: '', state: 'me' };
    if (u.family_id === me.family_id) return { relation: 'family', tag: 'Your family', state: 'friends' };
    if (linkedUsers(db, me, u)) return { relation: 'relative', tag: tagFor(linkBetween(db, me.family_id, u.family_id), me.family_id) || 'Relatives', state: 'friends' };
    const state = requestState(me.id, u.id);
    return state === 'friends' ? { relation: 'friend', tag: 'Friend', state } : { relation: 'none', tag: '', state };
  }

  function friendsFor(user) {
    return friendRows(user).map((u) => {
      const r = relationOf(user, u);
      return {
        ...publicUser(u), familyName: u.family_name, sameFamily: u.family_id === user.family_id,
        relation: r.relation, relationTag: r.tag, presence: publicPresence(u.id),
      };
    });
  }

  /** Two families were linked, unlinked or retagged: everyone in them reloads friends and presence. */
  function familiesChanged(familyIds) {
    const ids = [];
    for (const fid of familyIds) for (const r of db.prepare(`SELECT id FROM users WHERE family_id = ?`).all(fid)) ids.push(r.id);
    if (!ids.length) return;
    changed(...ids);
    touch(ids);
  }

  /** These players' own friendships changed (an admin made or ended them): reload friends and presence. */
  function friendsChanged(userIds) {
    changed(...userIds);
    touch(userIds);
  }

  /** True when this player has a live invite to that launcher room (friends-only tables let them in). */
  function invitedTo(userId, roomCode) {
    const now = Date.now();
    for (const inv of invites.values()) {
      if (inv.to.id === userId && inv.roomCode === roomCode && inv.expiresAt > now && ['sent', 'later', 'joined'].includes(inv.status)) return true;
    }
    return false;
  }

  /**
   * Every table people are sitting at right now, for the library and game pages: launcher rooms
   * (with the host's Open / Friends only choice) and tables in external games (from what each game
   * frame reports). A friends-only room is listed only for the host's friends, players already
   * seated, and anyone invited. Players who hide their game don't show at external tables.
   */
  function lobbies(me, gameId = null) {
    const out = [];
    const person = (u) => ({ id: u.id, name: u.name, color: u.color, role: u.role, familyId: u.family_id, familyName: u.family_name, ...relationOf(me, u) });
    for (const room of rooms.values()) {
      if ((gameId && room.gameId !== gameId) || room.status === 'finished') continue;
      const g = games.get(room.gameId);
      if (!g) continue;
      const host = userWithFamily.get(room.hostId);
      const access = room.access === 'friends' ? 'friends' : 'open';
      const seated = room.seats.some((x) => x.userId === me.id);
      if (access === 'friends' && !seated && !(host && (host.id === me.id || isFriend(me, host))) && !invitedTo(me.id, room.code)) continue;
      const seats = room.seats.map((x) => userWithFamily.get(x.userId)).filter(Boolean).map(person);
      out.push({
        kind: 'room', gameId: room.gameId, gameName: g.manifest.name, code: room.code,
        status: room.status === 'playing' ? 'playing' : 'waiting', access, host: host ? person(host) : null, seats,
        maxPlayers: g.manifest.players.max, openSeats: room.status === 'lobby' ? Math.max(0, g.manifest.players.max - room.seats.length) : 0,
        seated, canWatch: room.status === 'playing',
      });
    }
    const tables = new Map();
    for (const s of io.sockets.sockets.values()) {
      const p = s.data.presence;
      if (!(p?.where === 'game' && p.table) || (gameId && p.gameId !== gameId)) continue;
      const u = s.data.user;
      const priv = privacyOf(u.id);
      if (u.id !== me.id && (!priv.visible || !priv.showGame)) continue;
      const key = tableKey(p.gameId, p.table.id);
      let t = tables.get(key);
      if (!t) {
        t = { kind: 'table', gameId: p.gameId, gameName: gameName(p.gameId), tableId: p.table.id, name: p.table.name || '', status: 'waiting', access: 'open', openSeats: null, ids: [] };
        tables.set(key, t);
      }
      if (!t.ids.includes(u.id)) t.ids.push(u.id);
      if (p.table.status !== 'waiting') t.status = 'playing';
      if (p.table.openSeats != null) t.openSeats = p.table.openSeats;
    }
    for (const { ids, ...t } of tables.values()) {
      const seats = ids.map((id) => userWithFamily.get(id)).filter(Boolean).map(person);
      if (!seats.length) continue;
      out.push({ ...t, host: seats[0], seats, openSeats: t.status === 'waiting' ? (t.openSeats ?? 1) : 0, seated: ids.includes(me.id),
        canWatch: t.status === 'playing' && !ids.includes(me.id) && canWatchTable(me, t.gameId, t.tableId) });
    }
    const rank = (t) => (t.status === 'waiting' ? (t.openSeats ? 0 : 1) : 2);
    return out.sort((a, b) => rank(a) - rank(b) || a.gameName.localeCompare(b.gameName));
  }

  /** Pending requests to and from this player. */
  function requestsFor(user) {
    const rows = db.prepare(`SELECT fr.*, u.id AS other_id, u.name, u.color, u.role, u.family_id, f.name AS family_name FROM friendships fr
      JOIN users u ON u.id = CASE WHEN fr.user_a = ? THEN fr.user_b ELSE fr.user_a END JOIN families f ON f.id = u.family_id
      WHERE fr.status = 'pending' AND (fr.user_a = ? OR fr.user_b = ?) AND u.status = 'active' AND u.disabled = 0
      ORDER BY fr.created_at DESC`).all(user.id, user.id, user.id)
      // Their families were linked since: they're friends already, so there's nothing left to accept.
      .filter((r) => !linkedUsers(db, user, { id: r.other_id, family_id: r.family_id, role: r.role }));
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
      if (onPresence) { try { onPresence(ids); } catch (e) { log.error?.(e); } }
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
      id: inv.id, status: inv.status, gameId: inv.gameId, gameName: gameName(inv.gameId), roomCode: inv.roomCode || null, tableId: inv.tableId || null,
      note: inv.note || '', createdAt: inv.createdAt, expiresAt: inv.expiresAt,
      from: inv.from, to: inv.to,
    };
  }

  function sendInviteUpdate(inv) {
    const data = publicInvite(inv);
    io.to(`user:${inv.from.id}`).to(`user:${inv.to.id}`).emit('friends:invite-update', data);
    if (inv.tableId) pushTable(inv.gameId, inv.tableId);
  }

  // ---- External game tables: who's invited, for the game's own lobby ----------
  const TABLE_STATUSES = ['sent', 'later', 'joined', 'declined'];
  const tableKey = (gameId, tableId) => `${gameId}\n${tableId}`;
  const socketTable = (s) => {
    const p = s.data.presence;
    return p?.where === 'game' && p.table ? tableKey(p.gameId, p.table.id) : null;
  };
  // Tables can mix families, so a table's lobby covers everyone sitting at it (from any family),
  // their friends (so the game has avatars for whoever sits down next) and everyone invited.
  function tableLobby(gameId, tableId) {
    const now = Date.now();
    const list = [];
    for (const inv of invites.values()) {
      if (inv.gameId !== gameId || inv.tableId !== tableId) continue;
      if (inv.expiresAt < now || !TABLE_STATUSES.includes(inv.status)) continue;
      const to = db.prepare('SELECT * FROM users WHERE id = ?').get(inv.to.id);
      if (!to) continue;
      list.push({ ...lobbyPerson(to), inviteId: inv.id, status: inv.status, invitedBy: { id: String(inv.from.id), name: inv.from.name }, expiresAt: inv.expiresAt });
    }
    const key = tableKey(gameId, tableId);
    const people = new Map();
    for (const s of tableSockets(key)) {
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(s.data.user.id);
      if (!u || people.has(u.id)) continue;
      people.set(u.id, u);
      for (const f of friendRows(u)) if (!people.has(f.id)) people.set(f.id, f);
    }
    const members = [...people.values()].sort((a, b) => a.name.localeCompare(b.name)).map(lobbyPerson);
    return { gameId, tableId, members, invites: list };
  }
  function tableSockets(key) {
    return [...io.sockets.sockets.values()].filter((s) => socketTable(s) === key);
  }
  /** Send the table's lobby (avatars + invites) to everyone at that table. */
  function pushTable(gameId, tableId) {
    const targets = tableSockets(tableKey(gameId, tableId));
    if (!targets.length) return;
    const data = tableLobby(gameId, tableId);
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
    const out = { id, name: clean(t.name, 60), status: ['playing', 'over'].includes(t.status) ? t.status : 'waiting' };
    if (t.host === true) out.host = true;
    if (t.mode) out.mode = clean(t.mode, 40);
    if (t.ladder) out.ladder = clean(t.ladder, 40);
    if (Number.isFinite(Number(t.openSeats))) out.openSeats = Math.max(0, Math.min(20, Math.floor(Number(t.openSeats))));
    return out;
  }


  /** Invite a friend to a launcher room or to an external game table. Returns { invite } or { error }. */
  function sendInvite(me, userId, { gameId, roomCode, tableId, note } = {}) {
    const target = db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0`).get(Number(userId));
    if (!isFriend(me, target)) return { error: 'That person is not one of your friends.' };
    let code = null;
    if (roomCode) {
      const room = rooms.get(String(roomCode).toUpperCase());
      if (!room) return { error: 'That room is closed.' };
      code = room.code;
      gameId = room.gameId;
    }
    const game = games.get(gameId);
    if (!game || !game.manifest.playable) return { error: 'That game is not ready to play yet.' };
    // External games: invite to a table in the game's own lobby (the one the inviter sits at).
    let table = null;
    if (!code && game.manifest.kind === 'external') table = clean(tableId, 80) || tableOf(me.id, gameId)?.id || null;
    const presence = publicPresence(target.id);
    if (presence.status === 'offline') return { error: `${target.name} is offline right now.` };
    if (!presence.invites) return { error: `${target.name} isn't taking invites right now.` };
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
    return { invite: publicInvite(inv) };
  }

  /** Launcher players sitting at an external table right now: [{ user, host, status }]. */
  function peopleAt(gameId, tableId) {
    const out = new Map();
    for (const s of tableSockets(tableKey(gameId, tableId))) {
      const u = s.data.user;
      const t = s.data.presence.table;
      const prev = out.get(u.id);
      out.set(u.id, { user: u, host: !!(t.host || prev?.host), status: t.status });
    }
    return [...out.values()];
  }

  /** May this player watch that external table? Everyone at it must allow them (their watch setting). */
  function canWatchTable(viewer, gameId, tableId) {
    const g = games.get(gameId);
    if (!viewer || !g?.manifest.watch) return false;
    const at = peopleAt(gameId, tableId);
    if (!at.length || at.some((p) => p.user.id === viewer.id)) return false;
    for (const { user } of at) {
      if (user.role === 'guest') continue;
      const level = user.role === 'kid' ? 'family' : privacyOf(user.id).watch;
      if (level === 'nobody') return false;
      const sameFamily = user.family_id === viewer.family_id;
      if (level === 'family' && !sameFamily) return false;
      if (level === 'friends' && !sameFamily && !isFriend(viewer, user)) return false;
    }
    return true;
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
      ok(ack, { friends: friendsFor(me), requests: requestsFor(me), invites: invitesFor(me.id), privacy: privacyOf(me.id), canAddAcross: canFriendAcross(me),
        notices: db.prepare('SELECT id, text FROM friend_notices WHERE user_id = ? ORDER BY id').all(me.id) });
    });

    socket.on('friends:notices-seen', ({ ids } = {}, ack) => {
      const del = db.prepare('DELETE FROM friend_notices WHERE id = ? AND user_id = ?');
      for (const id of Array.isArray(ids) ? ids.slice(0, 200) : []) del.run(Number(id), me.id);
      ok(ack);
    });

    socket.on('friends:suggest', (_ = {}, ack) => {
      ok(ack, { table: tableMates(me), recent: recentMates(me) });
    });

    socket.on('friends:search', ({ q } = {}, ack) => {
      const term = clean(q, 40).toLowerCase();
      if (term.length < 2) return ok(ack, { players: [] });
      const rows = db.prepare(`SELECT u.*, f.name AS family_name FROM users u JOIN families f ON f.id = u.family_id
        WHERE u.status = 'active' AND u.disabled = 0 AND u.family_id != ? AND u.role IN ('parent','player','kid')
          AND (instr(lower(u.name), ?) > 0 OR instr(lower(f.name), ?) > 0)
        ORDER BY u.name COLLATE NOCASE LIMIT 20`).all(me.family_id, term, term);
      ok(ack, { players: rows.map((u) => ({ ...publicUser(u), familyName: u.family_name, state: requestState(me.id, u.id) })) });
    });

    socket.on('friends:request', ({ userId } = {}, ack) => {
      if (!canFriendAcross(me)) return err(ack, 'Guest accounts can only be friends with their own family.');
      const other = db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0`).get(Number(userId));
      if (!other || other.id === me.id) return err(ack, 'No such player.');
      if (other.family_id === me.family_id) return err(ack, `${other.name} is in your family, so you're already friends.`);
      if (linkedUsers(db, me, other)) return ok(ack, { request: { status: 'accepted' } });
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
        const fam = db.prepare('SELECT name FROM families WHERE id = ?').get(me.family_id);
        io.to(`user:${other.id}`).emit('friends:request', { from: { id: me.id, name: me.name, color: me.color, familyName: fam?.name || '' } });
      }
      changed(me.id, other.id);
      ok(ack, { request: { status: 'pending' } });
    });

    socket.on('friends:accept', ({ userId } = {}, ack) => {
      if (!canFriendAcross(me)) return err(ack, 'Guest accounts can only be friends with their own family.');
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

    socket.on('presence:update', ({ where, gameId, idle, table } = {}, ack) => {
      const before = socketTable(socket);
      const prevTable = socket.data.presence?.table ? { ...socket.data.presence.table, gameId: socket.data.presence.gameId } : null;
      const g = where === 'game' && games.has(gameId) ? gameId : null;
      socket.data.presence = {
        where: where === 'game' ? 'game' : 'site',
        gameId: g,
        idle: !!idle,
        table: cleanTable(table, g),
      };
      touch([me.id]);
      ok(ack);
      const was = before ? prevTable : null;
      const nowT = socket.data.presence.table;
      if (onTable && (nowT || was)) {
        try { onTable({ user: me, gameId: g, before: was, table: nowT }); } catch (e) { log.warn(`[friends] table hook: ${e.message}`); }
      }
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
        // Everyone already at the table gets the newcomer's avatar too.
        pushTable(g2, t2.id);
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
      const r = sendInvite(me, userId, { gameId, roomCode, tableId, note });
      if (r.error) return err(ack, r.error);
      ok(ack, { invite: r.invite });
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

  return { touch, publicPresence, rawPresence, friendsFor, friendIds, isFriend, requestsFor, invites, tableLobby, relationOf, familiesChanged, friendsChanged, invitedTo, lobbies, sendInvite, peopleAt, canWatchTable, tableOf, privacyOf };
}

module.exports = { createFriends };

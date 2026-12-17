'use strict';
// Party voice: a voice call that belongs to the launcher, not to a game. A player starts a party,
// invites friends, and the call keeps going while everyone moves around the site and switches games
// (the launcher is a one-page app and games run in a frame under it, so the call on the launcher
// page never stops). Each game keeps its own table voice; while a player is in a party the game
// leaves their mic to the party (launcher-av.ts / voice.ts in each game repo). See docs/PARTY.md.
//
// Decisions (Cade, 2026-12-16): party voice stays on at a game table and the game's mic is off;
// invite only by default, the host can let friends join without an invite; bringing the party to
// a game gives everyone a Join button with their seat saved for 60 seconds; voice only, no cameras.
//
// Parties live in memory, like rooms and invites (the launcher runs as one instance).
// Voice runs on the LiveKit server the games already use: LIVEKIT_API_KEY / LIVEKIT_API_SECRET,
// at LIVEKIT_URL (default wss://VOICE_ADDRESS).
//
// Events (client -> server, each with an ack):
//   party:get                         -> { party, invites, canStart }   my party (or null) and invites to me
//   party:candidates                  -> { people }   friends I can invite, with presence
//   party:create { name, access, invite: [userId] } -> { party }
//   party:invite { userId }           -> {}          any member can invite their friends
//   party:respond { partyId, answer: 'join' | 'decline' } -> { party }
//   party:join { partyId }            -> { party }   a party open to friends, without an invite
//   party:leave                       -> {}
//   party:settings { name?, access? } -> { party }   host only
//   party:state { muted, deaf, tableVoice } -> {}    shown to the others (mute and deafen icons)
//   party:token                       -> { url, token, room, identity }   LiveKit join token
//   party:bring { gameId }            -> { party }   host: take the party to a game
//   party:trip { answer: 'join' | 'later' | 'skip' } -> { target }   a member answering "bring"
// Server -> client:
//   party:update  party | null        to every member whenever anything changes
//   party:invite  invite              to the invited player
//   party:invite-gone { partyId }     the invite expired, or the party ended
const crypto = require('node:crypto');
const { randomToken } = require('./auth');

const MAX_MEMBERS = 8;
const INVITE_MS = 5 * 60 * 1000;
const GRACE_MS = 45 * 1000; // a reload or a dropped connection keeps your place this long
const TRIP_MS = 60 * 1000; // "bring the party": seats are saved this long
const LATER_MS = 90 * 60 * 1000; // "after this game"

/** A LiveKit access token (a JWT signed with the API secret). Voice only: the mic is the only thing it can publish. */
function livekitToken({ apiKey, apiSecret, room, identity, name, ttlSec = 6 * 3600 }) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const body = b64({
    iss: apiKey, sub: identity, name, nbf: now - 10, exp: now + ttlSec, jti: identity + '-' + now,
    video: { room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false, canPublishSources: ['microphone'] },
  });
  const sig = crypto.createHmac('sha256', apiSecret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

function voiceConfig(env = process.env) {
  const apiSecret = env.LIVEKIT_API_SECRET || '';
  const url = env.LIVEKIT_URL || (env.VOICE_ADDRESS ? `wss://${env.VOICE_ADDRESS}` : '');
  return { apiKey: env.LIVEKIT_API_KEY || 'family', apiSecret, url };
}

function createParty({ io, db, games, rooms, friends, voice = voiceConfig(), log = console }) {
  const parties = new Map(); // id -> party
  const partyOf = new Map(); // userId -> party id
  const invites = new Map(); // `${partyId}:${userId}` -> invite
  const grace = new Map(); // userId -> timeout (disconnected, place kept)

  const clean = (s, max) => String(s ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  const userRow = (id) => db.prepare(`SELECT * FROM users WHERE id = ? AND status = 'active' AND disabled = 0`).get(Number(id));
  const gameName = (id) => games.get(id)?.manifest.name || id;
  const canStart = (u) => !!u && u.role !== 'guest';
  const socketsOf = (userId) => io.sockets.adapter.rooms.get(`user:${userId}`)?.size || 0;
  const person = (u) => ({ id: u.id, name: u.name, color: u.color, role: u.role });

  /** Where a member is, for the panel ("Library", "Playing Tessera"...), going by their privacy settings. */
  function whereOf(userId) {
    const p = friends.publicPresence(userId);
    if (!socketsOf(userId)) return { status: 'away', label: 'Reconnecting…' };
    const g = p.gameName ? ` ${p.gameName}` : '';
    const label = { playing: `Playing${g}`, watching: `Watching${g}`, lobby: `In a${g} lobby`, online: 'On the site', away: 'Away', offline: 'On the site' }[p.status] || 'On the site';
    return { status: p.status, label, gameId: p.gameId || null };
  }

  function view(party, forId) {
    const members = [...party.members.values()].sort((a, b) => a.joinedAt - b.joinedAt).map((m) => {
      const u = userRow(m.id);
      return u && { ...person(u), host: m.id === party.hostId, joinedAt: m.joinedAt, muted: m.muted, deaf: m.deaf, tableVoice: m.tableVoice, where: whereOf(m.id) };
    }).filter(Boolean);
    const pending = [];
    for (const inv of invites.values()) if (inv.partyId === party.id && inv.expiresAt > Date.now()) pending.push({ to: inv.to, from: inv.from, expiresAt: inv.expiresAt });
    let trip = null;
    if (party.trip && party.trip.expiresAt > Date.now()) {
      const t = party.trip;
      trip = { gameId: t.gameId, gameName: gameName(t.gameId), startedAt: t.startedAt, expiresAt: t.expiresAt, target: t.target, answers: t.answers, mine: t.answers[forId] || null };
    }
    return {
      id: party.id, name: party.name, access: party.access, hostId: party.hostId, createdAt: party.createdAt,
      max: MAX_MEMBERS, members, pending, trip, room: `party-${party.id}`, voiceReady: !!(voice.apiSecret && voice.url),
    };
  }

  function push(party) {
    if (!party) return;
    for (const id of party.members.keys()) io.to(`user:${id}`).emit('party:update', view(party, id));
  }

  function invitesFor(userId) {
    const out = [];
    for (const inv of invites.values()) {
      if (inv.to.id !== userId || inv.expiresAt < Date.now()) continue;
      const party = parties.get(inv.partyId);
      if (party) out.push(publicInvite(inv, party));
    }
    return out;
  }
  function publicInvite(inv, party) {
    const talking = [...party.members.keys()].map(userRow).filter(Boolean).map(person);
    return { partyId: party.id, name: party.name, from: inv.from, people: talking, count: party.members.size, expiresAt: inv.expiresAt };
  }

  function dropInvite(partyId, userId, tell = true) {
    const key = `${partyId}:${userId}`;
    if (!invites.has(key)) return;
    invites.delete(key);
    if (tell) io.to(`user:${userId}`).emit('party:invite-gone', { partyId });
  }

  function addMember(party, u) {
    const old = partyOf.get(u.id);
    if (old && old !== party.id) removeMember(parties.get(old), u.id);
    party.members.set(u.id, { id: u.id, joinedAt: Date.now(), muted: false, deaf: false, tableVoice: false });
    partyOf.set(u.id, party.id);
    dropInvite(party.id, u.id, false);
  }

  function removeMember(party, userId) {
    if (!party || !party.members.has(userId)) return;
    party.members.delete(userId);
    partyOf.delete(userId);
    clearTimeout(grace.get(userId)); grace.delete(userId);
    io.to(`user:${userId}`).emit('party:update', null);
    if (!party.members.size) return endParty(party);
    if (party.hostId === userId) {
      // The person who has been in the longest takes over.
      party.hostId = [...party.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0].id;
    }
    if (party.trip) delete party.trip.answers[userId];
    push(party);
  }

  function endParty(party) {
    parties.delete(party.id);
    for (const id of party.members.keys()) { partyOf.delete(id); io.to(`user:${id}`).emit('party:update', null); }
    for (const inv of [...invites.values()]) if (inv.partyId === party.id) dropInvite(party.id, inv.to.id);
  }

  function invite(party, from, target) {
    if (!target || target.id === from.id) throw new Error('No such player.');
    if (!friends.isFriend(from, target)) throw new Error(`${target.name} isn't one of your friends.`);
    if (party.members.has(target.id)) throw new Error(`${target.name} is already in the party.`);
    if (party.members.size >= MAX_MEMBERS) throw new Error(`A party holds ${MAX_MEMBERS} people.`);
    const p = friends.publicPresence(target.id);
    if (p.status === 'offline') throw new Error(`${target.name} is offline right now.`);
    const inv = { partyId: party.id, from: person(from), to: person(target), expiresAt: Date.now() + INVITE_MS };
    invites.set(`${party.id}:${target.id}`, inv);
    io.to(`user:${target.id}`).emit('party:invite', publicInvite(inv, party));
  }

  /** Where "bring the party" sends people: the host's launcher room, or their table in the game's own lobby. */
  function tripTarget(party) {
    const t = party.trip;
    if (!t) return null;
    const raw = friends.rawPresence(party.hostId);
    if (raw.gameId !== t.gameId) return t.target;
    if (raw.roomCode) return { roomCode: raw.roomCode };
    if (raw.tableId) return { tableId: raw.tableId };
    return t.target;
  }

  /** Someone's presence changed (friends.js): refresh the panels of the parties they're in. */
  function presenceChanged(ids) {
    const touched = new Set();
    for (const id of ids) { const pid = partyOf.get(id); if (pid) touched.add(pid); }
    for (const pid of touched) {
      const party = parties.get(pid);
      if (!party) continue;
      if (party.trip) {
        const next = tripTarget(party);
        if (JSON.stringify(next) !== JSON.stringify(party.trip.target)) party.trip.target = next;
      }
      push(party);
    }
  }

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, inv] of invites) if (inv.expiresAt < now) { invites.delete(key); io.to(`user:${inv.to.id}`).emit('party:invite-gone', { partyId: inv.partyId }); }
    for (const party of parties.values()) {
      if (party.trip && party.trip.expiresAt < now) { party.trip = null; push(party); }
    }
  }, 10 * 1000);
  sweeper.unref();

  io.on('connection', (socket) => {
    const me = socket.data.user;
    if (!me) return;
    const ok = (ack, data) => typeof ack === 'function' && ack({ ok: true, ...data });
    const err = (ack, message) => typeof ack === 'function' && ack({ ok: false, error: message });
    const mine = () => parties.get(partyOf.get(me.id)) || null;
    // Back within the grace period (a reload): keep the place.
    if (grace.has(me.id)) { clearTimeout(grace.get(me.id)); grace.delete(me.id); }
    const run = (fn) => (data = {}, ack) => { try { fn(data || {}, ack); } catch (e) { err(ack, e.message); } };

    socket.on('party:get', run((_, ack) => {
      const party = mine();
      ok(ack, { party: party ? view(party, me.id) : null, invites: invitesFor(me.id), canStart: canStart(me) });
    }));

    socket.on('party:candidates', run((_, ack) => {
      const party = mine();
      const people = friends.friendsFor(me).map((f) => ({
        id: f.id, name: f.name, color: f.color, role: f.role, relationTag: f.relationTag, presence: f.presence,
        inParty: !!party?.members.has(f.id), invited: !!(party && invites.has(`${party.id}:${f.id}`)),
      }));
      ok(ack, { people });
    }));

    socket.on('party:create', run(({ name, access, invite: ids } = {}, ack) => {
      if (!canStart(me)) return err(ack, 'Guest accounts can join a party but not start one.');
      const old = mine();
      if (old) removeMember(old, me.id);
      const party = {
        id: randomToken(8), name: clean(name, 40) || `${me.name}'s party`, access: access === 'friends' ? 'friends' : 'invite',
        hostId: me.id, createdAt: Date.now(), members: new Map(), trip: null,
      };
      parties.set(party.id, party);
      addMember(party, me);
      const problems = [];
      for (const id of (Array.isArray(ids) ? ids : []).slice(0, MAX_MEMBERS - 1)) {
        try { invite(party, me, userRow(id)); } catch (e) { problems.push(e.message); }
      }
      push(party);
      ok(ack, { party: view(party, me.id), problems });
    }));

    socket.on('party:invite', run(({ userId } = {}, ack) => {
      const party = mine();
      if (!party) return err(ack, "You're not in a party.");
      invite(party, me, userRow(userId));
      push(party);
      ok(ack);
    }));

    socket.on('party:respond', run(({ partyId, answer } = {}, ack) => {
      const party = parties.get(String(partyId || ''));
      const inv = invites.get(`${partyId}:${me.id}`);
      if (!party || !inv || inv.expiresAt < Date.now()) { dropInvite(partyId, me.id); return err(ack, 'That party invite has ended.'); }
      if (answer !== 'join') { dropInvite(party.id, me.id); push(party); return ok(ack, { party: null }); }
      if (party.members.size >= MAX_MEMBERS) return err(ack, `That party is full (${MAX_MEMBERS} people).`);
      addMember(party, me);
      push(party);
      ok(ack, { party: view(party, me.id) });
    }));

    socket.on('party:join', run(({ partyId } = {}, ack) => {
      const party = parties.get(String(partyId || ''));
      if (!party) return err(ack, 'That party has ended.');
      if (party.members.has(me.id)) return ok(ack, { party: view(party, me.id) });
      const host = userRow(party.hostId);
      const invited = invites.has(`${party.id}:${me.id}`);
      if (!invited && !(party.access === 'friends' && friends.isFriend(me, host))) return err(ack, 'That party is invite only.');
      if (party.members.size >= MAX_MEMBERS) return err(ack, `That party is full (${MAX_MEMBERS} people).`);
      addMember(party, me);
      push(party);
      ok(ack, { party: view(party, me.id) });
    }));

    socket.on('party:leave', run((_, ack) => {
      const party = mine();
      if (party) removeMember(party, me.id);
      ok(ack);
    }));

    socket.on('party:settings', run(({ name, access } = {}, ack) => {
      const party = mine();
      if (!party) return err(ack, "You're not in a party.");
      if (party.hostId !== me.id) return err(ack, 'Only the party leader can change that.');
      if (name !== undefined) party.name = clean(name, 40) || party.name;
      if (access !== undefined) party.access = access === 'friends' ? 'friends' : 'invite';
      push(party);
      ok(ack, { party: view(party, me.id) });
    }));

    socket.on('party:state', run(({ muted, deaf, tableVoice } = {}, ack) => {
      const party = mine();
      const m = party?.members.get(me.id);
      if (!m) return ok(ack);
      const next = { muted: !!muted, deaf: !!deaf, tableVoice: !!tableVoice };
      if (next.muted !== m.muted || next.deaf !== m.deaf || next.tableVoice !== m.tableVoice) { Object.assign(m, next); push(party); }
      ok(ack);
    }));

    socket.on('party:token', run((_, ack) => {
      const party = mine();
      if (!party) return err(ack, "You're not in a party.");
      if (!voice.apiSecret || !voice.url) return err(ack, 'Voice is not set up on this server (LIVEKIT_API_SECRET and VOICE_ADDRESS in .env).');
      const identity = `u${me.id}`;
      ok(ack, { url: voice.url, room: `party-${party.id}`, identity, token: livekitToken({ ...voice, room: `party-${party.id}`, identity, name: me.name }) });
    }));

    socket.on('party:bring', run(({ gameId } = {}, ack) => {
      const party = mine();
      if (!party) return err(ack, "You're not in a party.");
      if (party.hostId !== me.id) return err(ack, 'Only the party leader can bring everyone to a game.');
      const g = games.get(String(gameId || ''));
      if (!g || !g.manifest.playable) return err(ack, 'That game is not ready to play yet.');
      const now = Date.now();
      party.trip = { gameId: g.manifest.id, startedAt: now, expiresAt: now + TRIP_MS, target: null, answers: { [me.id]: 'join' } };
      party.trip.target = tripTarget(party);
      push(party);
      ok(ack, { party: view(party, me.id) });
    }));

    socket.on('party:trip', run(({ answer } = {}, ack) => {
      const party = mine();
      if (!party?.trip || party.trip.expiresAt < Date.now()) return err(ack, 'That game invite has ended.');
      const a = ['join', 'later', 'skip'].includes(answer) ? answer : 'skip';
      party.trip.answers[me.id] = a;
      // Someone finishing another game first: keep the trip open for them a while longer.
      if (a === 'later') party.trip.expiresAt = Math.max(party.trip.expiresAt, Date.now() + LATER_MS);
      push(party);
      ok(ack, { target: party.trip.target, gameId: party.trip.gameId });
    }));

    socket.on('disconnect', () => {
      if (socketsOf(me.id)) return;
      const party = mine();
      if (!party) return;
      push(party);
      clearTimeout(grace.get(me.id));
      const t = setTimeout(() => {
        grace.delete(me.id);
        if (!socketsOf(me.id)) removeMember(parties.get(partyOf.get(me.id)), me.id);
      }, GRACE_MS);
      t.unref?.();
      grace.set(me.id, t);
    });
  });

  return { parties, partyOf, presenceChanged, view: (id, forId) => (parties.get(id) ? view(parties.get(id), forId) : null) };
}

module.exports = { createParty, livekitToken, voiceConfig, MAX_MEMBERS };

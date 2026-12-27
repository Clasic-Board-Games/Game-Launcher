'use strict';
// Family feed (docs/TOURNAMENTS.md, "Family feed"). The good news from every game, posted by itself:
// cup results, level-ups, new rank tiers, gold badges, family records, win streaks and first wins in a game.
// Never losses, never chip counts. People answer with six fixed reactions and nothing else:
// no comments, no typing. Parents can hide a kid's posts or switch off a kid's reactions.
const express = require('express');
const auth = require('./auth');
const { linkedFamilyIds } = require('./relatives');

const REACTIONS = ['love', 'cheer', 'fire', 'ha', 'wow', 'gg'];
const KINDS = ['cup', 'table-cup', 'cup-open', 'level', 'rank', 'badge', 'record', 'streak', 'first-win'];
// Which kinds each filter shows.
const FILTERS = {
  all: KINDS,
  cups: ['cup', 'table-cup', 'cup-open'],
  levels: ['level'],
  ranks: ['rank'],
  badges: ['badge'],
  records: ['record'],
  wins: ['streak', 'first-win'],
};
const LEVEL_EVERY = 5;
const STREAKS = [3, 5, 10, 15, 20];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS feed_posts (
  id INTEGER PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL DEFAULT '{}',
  hidden INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feed_family ON feed_posts(family_id, id);
CREATE TABLE IF NOT EXISTS feed_reactions (
  post_id INTEGER NOT NULL REFERENCES feed_posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id, reaction)
);
CREATE TABLE IF NOT EXISTS feed_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  posts_off INTEGER NOT NULL DEFAULT 0,
  reactions_off INTEGER NOT NULL DEFAULT 0,
  seen_id INTEGER NOT NULL DEFAULT 0
);
`;

/** The headline score a game reports, for family records: its first "max" stat that is a score. */
function scoreStat(manifest) {
  const list = Array.isArray(manifest?.stats) ? manifest.stats : [];
  const s = list.find((x) => x && x.aggregate === 'max' && /score|points/i.test(String(x.label || '')));
  return s ? { key: s.key, label: s.label } : null;
}

function createFeed({ db, games = new Map(), now = () => Date.now(), log = console }) {
  db.exec(SCHEMA);
  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const prefs = (id) => db.prepare('SELECT * FROM feed_prefs WHERE user_id = ?').get(id) || { posts_off: 0, reactions_off: 0, seen_id: 0 };
  const gameName = (id) => games.get(id)?.manifest.name || id;

  /**
   * Add a post. ref keeps it to one post per event (a retry changes nothing). Returns the post id or null.
   * Never call it for bad news: the feed only celebrates.
   */
  function post({ userId = null, familyId = null, kind, ref, data = {}, at = now() }) {
    if (!KINDS.includes(kind)) throw new Error(`Unknown feed kind ${kind}`);
    let fam = familyId;
    if (userId) {
      const u = user(userId);
      if (!u || u.role === 'guest' || u.status !== 'active') return null;
      fam = fam ?? u.family_id;
      if (prefs(userId).posts_off) return null;
    }
    if (!fam) return null;
    const r = db.prepare('INSERT OR IGNORE INTO feed_posts (family_id, user_id, kind, ref, data, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(fam, userId, kind, ref, JSON.stringify(data), at);
    return r.changes ? Number(r.lastInsertRowid) : null;
  }

  /** Called after every finished game (progress.onMatch). Posts level-ups, gold badges, records, streaks, first wins. */
  function onMatch(match, reply = {}) {
    const { gameId, ref, players = [] } = match;
    const manifest = games.get(gameId)?.manifest;
    if (!manifest) return;
    const name = manifest.name;
    const humans = players.filter((p) => p.userId);
    const best = Math.min(...humans.map((p) => (p.leftEarly ? 99 : Number(p.place) || 1)));
    const stats = statsFor(ref);
    const stat = scoreStat(manifest);
    for (const p of humans) {
      const uid = p.userId;
      const r = reply[uid] || {};
      for (const lv of r.levelsReached || []) {
        if (lv % LEVEL_EVERY === 0) post({ userId: uid, kind: 'level', ref: `level:${uid}:${lv}`, data: { level: lv } });
      }
      for (const rw of r.rewards || []) {
        if (rw.kind === 'badge' && rw.tier === 3 && rw.id) post({ userId: uid, kind: 'badge', ref: `badge:${uid}:${rw.id}`, data: { badge: rw.id, name: rw.name || rw.text } });
      }
      const won = p.won ?? (!p.leftEarly && (Number(p.place) || 1) === best && humans.length + (p.bots || 0) > 1);
      if (won) {
        // Wins in this game, newest first: a run of wins, and the very first win.
        const rows = db.prepare(`SELECT mp.is_winner AS w FROM match_players mp JOIN matches m ON m.id = mp.match_id
          WHERE mp.user_id = ? AND m.game_id = ? ORDER BY m.ended_at DESC, m.id DESC LIMIT 40`).all(uid, gameId);
        let run = 0;
        for (const x of rows) { if (x.w) run++; else break; }
        const total = rows.filter((x) => x.w).length;
        if (total === 1 && rows.length >= 1) post({ userId: uid, kind: 'first-win', ref: `first:${uid}:${gameId}`, data: { gameId, game: name } });
        if (STREAKS.includes(run)) post({ userId: uid, kind: 'streak', ref: `streak:${uid}:${gameId}:${run}:${ref}`, data: { gameId, game: name, run } });
      }
      // Family record: the best score anyone in the family (and linked families) has posted in this game.
      if (stat && stats) {
        const mine = Number(stats.get(uid)?.[stat.key]);
        if (Number.isFinite(mine) && mine > 0) {
          const u = user(uid);
          const fams = [u.family_id, ...linkedFamilyIds(db, u.family_id)];
          const rows = db.prepare(`SELECT mp.user_id, mp.stats, m.id AS mid FROM match_players mp JOIN matches m ON m.id = mp.match_id JOIN users uu ON uu.id = mp.user_id
            WHERE m.game_id = ? AND uu.family_id IN (${fams.map(() => '?').join(',')})`).all(gameId, ...fams);
          let prev = null; let prevBy = null;
          const thisMatch = stats.matchId;
          for (const x of rows) {
            if (x.mid === thisMatch) continue;
            let v; try { v = Number(JSON.parse(x.stats)[stat.key]); } catch { v = NaN; }
            if (Number.isFinite(v) && (prev === null || v > prev)) { prev = v; prevBy = x.user_id; }
          }
          if (prev !== null && mine > prev) {
            post({ userId: uid, kind: 'record', ref: `record:${gameId}:${ref}:${uid}`, data: { gameId, game: name, score: mine, label: stat.label, old: prev, oldBy: user(prevBy)?.name || null } });
          }
        }
      }
    }
  }

  /** The stats each player reported for a finished game, by the ref progress uses. */
  function statsFor(ref) {
    let matchId = null;
    const s = String(ref || '');
    if (s.startsWith('local:')) matchId = Number(s.slice(6));
    else matchId = db.prepare('SELECT local_match_id AS id FROM external_results WHERE match_key = ?').get(s)?.id ?? null;
    if (!matchId) return null;
    const map = new Map();
    for (const r of db.prepare('SELECT user_id, stats FROM match_players WHERE match_id = ?').all(matchId)) {
      try { map.set(r.user_id, JSON.parse(r.stats)); } catch { map.set(r.user_id, {}); }
    }
    map.matchId = matchId;
    return map;
  }

  function visibleFamilies(u, scope) {
    if (scope === 'family') return [u.family_id];
    return [u.family_id, ...linkedFamilyIds(db, u.family_id)];
  }

  function list(u, { kind = 'all', scope = 'all', before = null, limit = 30 } = {}) {
    const fams = visibleFamilies(u, scope);
    let kinds = FILTERS[kind] || FILTERS.all;
    let rows = db.prepare(`SELECT p.*, uu.name, uu.color FROM feed_posts p LEFT JOIN users uu ON uu.id = p.user_id
      WHERE p.hidden = 0 AND p.family_id IN (${fams.map(() => '?').join(',')}) AND p.kind IN (${kinds.map(() => '?').join(',')})
      ${before ? 'AND p.id < ?' : ''} ORDER BY p.id DESC LIMIT ?`).all(...fams, ...kinds, ...(before ? [Number(before)] : []), Math.min(60, Number(limit) || 30));
    if (scope === 'relatives') rows = rows.filter((r) => r.family_id !== u.family_id);
    const ids = rows.map((r) => r.id);
    const reacts = ids.length ? db.prepare(`SELECT post_id, user_id, reaction FROM feed_reactions WHERE post_id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
    const posts = rows.map((r) => {
      const counts = Object.fromEntries(REACTIONS.map((x) => [x, 0]));
      const mine = [];
      const who = [];
      for (const x of reacts) {
        if (x.post_id !== r.id) continue;
        counts[x.reaction] = (counts[x.reaction] || 0) + 1;
        if (x.user_id === u.id) mine.push(x.reaction);
        if (!who.includes(x.user_id)) who.push(x.user_id);
      }
      return {
        id: r.id, kind: r.kind, at: r.at, data: JSON.parse(r.data), familyId: r.family_id, relative: r.family_id !== u.family_id,
        user: r.user_id ? { id: r.user_id, name: r.name, color: r.color } : null,
        counts, mine, reactors: who.length,
        canHide: (r.user_id === u.id) || (u.role === 'parent' && r.family_id === u.family_id) || !!u.site_admin,
      };
    });
    const counts = {};
    for (const [k, ks] of Object.entries(FILTERS)) {
      counts[k] = db.prepare(`SELECT COUNT(*) AS n FROM feed_posts WHERE hidden = 0 AND family_id IN (${fams.map(() => '?').join(',')}) AND kind IN (${ks.map(() => '?').join(',')})`).get(...fams, ...ks).n;
    }
    return { posts, counts, reactions: REACTIONS, canReact: !prefs(u.id).reactions_off && u.role !== 'guest' };
  }

  function unread(u) {
    const fams = visibleFamilies(u, 'all');
    const seen = prefs(u.id).seen_id;
    return db.prepare(`SELECT COUNT(*) AS n FROM feed_posts WHERE hidden = 0 AND id > ? AND family_id IN (${fams.map(() => '?').join(',')}) AND (user_id IS NULL OR user_id != ?)`).get(seen, ...fams, u.id).n;
  }

  const router = express.Router();
  router.get('/feed', auth.requireUser, (req, res) => {
    const out = list(req.user, req.query);
    if (!req.query.before && out.posts.length) {
      db.prepare(`INSERT INTO feed_prefs (user_id, seen_id) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET seen_id = MAX(seen_id, excluded.seen_id)`).run(req.user.id, out.posts[0].id);
    }
    res.json(out);
  });
  router.get('/feed/unread', auth.requireUser, (req, res) => res.json({ unread: unread(req.user) }));
  router.post('/feed/:id/react', auth.requireUser, (req, res) => {
    const reaction = String(req.body?.reaction || '');
    if (!REACTIONS.includes(reaction)) return res.status(422).json({ error: 'Pick one of the reactions.' });
    if (req.user.role === 'guest' || prefs(req.user.id).reactions_off) return res.status(403).json({ error: 'Reactions are switched off for you.' });
    const p = db.prepare('SELECT * FROM feed_posts WHERE id = ? AND hidden = 0').get(Number(req.params.id));
    if (!p || !visibleFamilies(req.user, 'all').includes(p.family_id)) return res.status(404).json({ error: 'That post is gone.' });
    const had = db.prepare('DELETE FROM feed_reactions WHERE post_id = ? AND user_id = ? AND reaction = ?').run(p.id, req.user.id, reaction).changes;
    if (!had) db.prepare('INSERT INTO feed_reactions (post_id, user_id, reaction, at) VALUES (?, ?, ?, ?)').run(p.id, req.user.id, reaction, now());
    const counts = Object.fromEntries(REACTIONS.map((x) => [x, 0]));
    for (const r of db.prepare('SELECT reaction, COUNT(*) AS n FROM feed_reactions WHERE post_id = ? GROUP BY reaction').all(p.id)) counts[r.reaction] = r.n;
    const mine = db.prepare('SELECT reaction FROM feed_reactions WHERE post_id = ? AND user_id = ?').all(p.id, req.user.id).map((r) => r.reaction);
    res.json({ ok: true, counts, mine });
  });
  router.post('/feed/:id/hide', auth.requireUser, (req, res) => {
    const p = db.prepare('SELECT * FROM feed_posts WHERE id = ?').get(Number(req.params.id));
    const u = req.user;
    if (!p) return res.status(404).json({ error: 'That post is gone.' });
    const ok = p.user_id === u.id || (u.role === 'parent' && p.family_id === u.family_id) || u.site_admin;
    if (!ok) return res.status(403).json({ error: 'Only the player or a parent can hide this.' });
    db.prepare('UPDATE feed_posts SET hidden = 1 WHERE id = ?').run(p.id);
    res.json({ ok: true });
  });
  // Parents: a kid's posts and reactions.
  router.get('/feed/kids', auth.requireUser, (req, res) => {
    const kids = db.prepare(`SELECT u.id, u.name, u.color, COALESCE(f.posts_off, 0) AS posts_off, COALESCE(f.reactions_off, 0) AS reactions_off
      FROM users u LEFT JOIN feed_prefs f ON f.user_id = u.id WHERE u.family_id = ? AND u.role = 'kid' AND u.status = 'active' ORDER BY u.name`).all(req.user.family_id);
    res.json({ kids: kids.map((k) => ({ id: k.id, name: k.name, color: k.color, posts: !k.posts_off, reactions: !k.reactions_off })), canEdit: req.user.role === 'parent' });
  });
  router.post('/feed/kids/:id', auth.requireParent, (req, res) => {
    const k = user(Number(req.params.id));
    if (!k || k.family_id !== req.user.family_id || k.role !== 'kid') return res.status(404).json({ error: 'No such kid in your family.' });
    const cur = prefs(k.id);
    const postsOff = req.body?.posts === undefined ? cur.posts_off : (req.body.posts ? 0 : 1);
    const reactOff = req.body?.reactions === undefined ? cur.reactions_off : (req.body.reactions ? 0 : 1);
    db.prepare(`INSERT INTO feed_prefs (user_id, posts_off, reactions_off) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET posts_off = excluded.posts_off, reactions_off = excluded.reactions_off`).run(k.id, postsOff, reactOff);
    if (postsOff) db.prepare('UPDATE feed_posts SET hidden = 1 WHERE user_id = ?').run(k.id);
    res.json({ ok: true, posts: !postsOff, reactions: !reactOff });
  });

  return { router, post, onMatch, list, unread, REACTIONS, log, gameName };
}

module.exports = { createFeed, REACTIONS, scoreStat };

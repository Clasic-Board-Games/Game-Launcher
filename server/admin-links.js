'use strict';
// Admin panel: link families and make players friends with nobody approving it (Cade, 2026-12-27).
// It writes the same tables as the parent invites (family_links) and friend requests (friendships),
// so everything else on the site treats the result the same way.
//
// REST (all under /api/admin, behind the admin lock):
//   GET    /connections            { links, asks, friendships, log, tags, reverse }
//   POST   /links                  { familyId, links: [{ familyId, tag }], kids?, tell? }
//   PATCH  /links/:a/:b            { tag, tagBack, kids }  tag: what a calls b; tagBack: what b calls a
//   DELETE /links/:a/:b            unlink
//   POST   /friends                { userIds: [...], tell? }  everyone listed becomes friends with everyone else
//   DELETE /friends/:a/:b          end one friendship
//   POST   /connections/:id/undo   undo the newest change that isn't undone yet
//
// Every change is a row in admin_changes with what it takes to put it back. tell (default true)
// leaves each person a notice (friend_notices) that shows once, the next time they're on the site.
const { tx } = require('./db');
const { link, linkBetween, linkedUsers, tagFor, reverseTag, TAGS, REVERSE } = require('./relatives');

const MAX_PICK = 40;
const pair = (a, b) => (a < b ? [a, b] : [b, a]);
const listNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

function adminLinkRoutes(api, { db, friends }) {
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const cleanTag = (t) => String(t ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
  const family = (id) => db.prepare('SELECT * FROM families WHERE id = ?').get(Number(id));
  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  const friendship = (a, b) => db.prepare('SELECT * FROM friendships WHERE user_a = ? AND user_b = ?').get(...pair(a, b));

  /** Requests between two families that a parent hasn't answered, either way round. */
  const openAsks = (a, b) => db.prepare(`SELECT * FROM relative_invites WHERE used_at IS NULL AND expires_at > ?
    AND ((family_id = ? AND target_family = ?) OR (family_id = ? AND target_family = ?))`).all(Date.now(), a, b, b, a);

  function record(req, kind, text, undo) {
    const r = db.prepare('INSERT INTO admin_changes (admin_id, kind, text, undo, at) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, kind, text, JSON.stringify(undo), Date.now());
    return Number(r.lastInsertRowid);
  }
  const notify = (userId, changeId, text) => db.prepare('INSERT INTO friend_notices (user_id, change_id, text, at) VALUES (?, ?, ?, ?)')
    .run(userId, changeId, text, Date.now());
  /** Everyone a link makes friends: signed-up, not switched off, never guests. */
  const linkable = (familyId, kids) => db.prepare(`SELECT id FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0
    AND role != 'guest' AND (? = 1 OR role != 'kid')`).all(familyId, kids ? 1 : 0).map((u) => u.id);

  /** The newest change still in place: the only one that can be undone, so undos never cross. */
  const undoable = () => db.prepare('SELECT * FROM admin_changes WHERE undone_at IS NULL ORDER BY id DESC LIMIT 1').get();

  api.get('/connections', (_req, res) => {
    const top = undoable()?.id;
    res.json({
      links: db.prepare('SELECT * FROM family_links ORDER BY created_at').all()
        .map((l) => ({ a: l.family_a, b: l.family_b, tagA: l.tag_a, tagB: l.tag_b, kids: !!l.kids })),
      asks: db.prepare(`SELECT * FROM relative_invites WHERE used_at IS NULL AND target_family IS NOT NULL AND expires_at > ? ORDER BY created_at`).all(Date.now())
        .filter((r) => !linkBetween(db, r.family_id, r.target_family))
        .map((r) => ({ from: r.family_id, to: r.target_family, tag: r.tag, tagBack: reverseTag(r.tag), kids: !!r.kids })),
      friendships: db.prepare('SELECT user_a AS a, user_b AS b, status FROM friendships').all(),
      log: db.prepare(`SELECT c.id, c.text, c.at, c.undone_at, u.name AS admin FROM admin_changes c LEFT JOIN users u ON u.id = c.admin_id
        ORDER BY c.id DESC LIMIT 20`).all().map((c) => ({ id: c.id, text: c.text, at: c.at, undone: !!c.undone_at, canUndo: c.id === top, admin: c.admin || null })),
      tags: TAGS, reverse: REVERSE,
    });
  });

  api.post('/links', (req, res) => {
    const from = family(req.body?.familyId);
    if (!from) return bad(res, 'Pick a family.');
    const picks = Array.isArray(req.body.links) ? req.body.links : [];
    if (!picks.length) return bad(res, 'Pick at least one family to link.');
    const kids = req.body.kids !== false;
    const targets = [];
    for (const p of picks) {
      const to = family(p?.familyId);
      const tag = cleanTag(p?.tag);
      if (!to || to.id === from.id || targets.some((t) => t.to.id === to.id)) return bad(res, 'Pick another family.');
      if (!tag) return bad(res, `Pick how ${to.name} is related, like Cousins.`);
      if (linkBetween(db, from.id, to.id)) return bad(res, `${from.name} and ${to.name} are already linked.`);
      targets.push({ to, tag });
    }
    tx(db, () => {
      const asks = [];
      for (const { to, tag } of targets) {
        link(db, { from: from.id, to: to.id, tagFrom: tag, tagTo: reverseTag(tag), kids, by: req.user.id });
        for (const a of openAsks(from.id, to.id)) {
          db.prepare('UPDATE relative_invites SET used_at = ?, used_family = ? WHERE token = ?').run(Date.now(), a.target_family, a.token);
          asks.push(a.token);
        }
      }
      const id = record(req, 'link', `Linked ${from.name} with ${listNames(targets.map((t) => t.to.name))}`,
        { unlink: targets.map((t) => [from.id, t.to.id]), asks });
      if (req.body.tell === false) return;
      const note = (name, tag) => `An admin linked your family with ${name} (${tag}). You're all friends now.`;
      for (const uid of linkable(from.id, kids)) for (const t of targets) notify(uid, id, note(t.to.name, t.tag));
      for (const t of targets) for (const uid of linkable(t.to.id, kids)) notify(uid, id, note(from.name, reverseTag(t.tag)));
    });
    friends?.familiesChanged([from.id, ...targets.map((t) => t.to.id)]);
    res.json({ ok: true });
  });

  /** The link named in the address, or null after answering 404. */
  function linkFrom(req, res) {
    const a = family(req.params.a); const b = family(req.params.b);
    const l = a && b && linkBetween(db, a.id, b.id);
    if (!l) { bad(res, 'Those families are not linked.', 404); return null; }
    return { a, b, l };
  }

  api.patch('/links/:a/:b', (req, res) => {
    const hit = linkFrom(req, res);
    if (!hit) return;
    const { a, b, l } = hit;
    const tag = cleanTag(req.body?.tag ?? tagFor(l, a.id));
    const back = cleanTag(req.body?.tagBack ?? tagFor(l, b.id));
    if (!tag || !back) return bad(res, 'Pick a word, like Cousins.');
    const kids = req.body?.kids === undefined ? !!l.kids : !!req.body.kids;
    if (tag === tagFor(l, a.id) && back === tagFor(l, b.id) && kids === !!l.kids) return res.json({ ok: true, changed: false });
    tx(db, () => {
      link(db, { from: a.id, to: b.id, tagFrom: tag, tagTo: back, kids, by: req.user.id });
      record(req, 'relink', `Changed the link between ${a.name} and ${b.name}`, { links: [l] });
    });
    friends?.familiesChanged([a.id, b.id]);
    res.json({ ok: true, changed: true });
  });

  api.delete('/links/:a/:b', (req, res) => {
    const hit = linkFrom(req, res);
    if (!hit) return;
    const { a, b, l } = hit;
    tx(db, () => {
      db.prepare('DELETE FROM family_links WHERE family_a = ? AND family_b = ?').run(l.family_a, l.family_b);
      record(req, 'unlink', `Unlinked ${a.name} and ${b.name}`, { links: [l] });
    });
    friends?.familiesChanged([a.id, b.id]);
    res.json({ ok: true });
  });

  api.post('/friends', (req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.userIds) ? req.body.userIds : []).map(Number))];
    if (ids.length < 2) return bad(res, 'Pick at least two people.');
    if (ids.length > MAX_PICK) return bad(res, `Pick ${MAX_PICK} people or fewer at a time.`);
    const people = ids.map(user);
    for (const u of people) {
      if (!u) return bad(res, 'One of those accounts is gone. Reload and try again.', 404);
      if (u.status !== 'active' || u.disabled) return bad(res, `${u.name}'s account is switched off or waiting for approval.`);
      if (u.role === 'guest') return bad(res, `${u.name} is a guest, and guests can only be friends with their own family.`);
    }
    const fresh = [];
    people.forEach((u, i) => people.slice(i + 1).forEach((v) => {
      if (u.family_id === v.family_id || linkedUsers(db, u, v)) return;
      const before = friendship(u.id, v.id) || null;
      if (before?.status !== 'accepted') fresh.push({ u, v, before });
    }));
    if (!fresh.length) return bad(res, 'They’re all friends already.');
    const touched = people.filter((p) => fresh.some((f) => f.u === p || f.v === p));
    tx(db, () => {
      const now = Date.now();
      for (const { u, v } of fresh) {
        const [a, b] = pair(u.id, v.id);
        db.prepare(`INSERT INTO friendships (user_a, user_b, requested_by, status, created_at, accepted_at) VALUES (?, ?, ?, 'accepted', ?, ?)
          ON CONFLICT (user_a, user_b) DO UPDATE SET status = 'accepted', accepted_at = excluded.accepted_at`).run(a, b, a, now, now);
      }
      const id = record(req, 'friend', `Made ${listNames(touched.map((p) => p.name))} friends`,
        { pairs: fresh.map(({ u, v, before }) => ({ ids: pair(u.id, v.id), before })) });
      if (req.body.tell === false) return;
      for (const p of touched) {
        const others = fresh.filter((f) => f.u === p || f.v === p).map((f) => (f.u === p ? f.v : f.u).name);
        notify(p.id, id, `An admin made you friends with ${listNames(others)}.`);
      }
    });
    friends?.friendsChanged(touched.map((p) => p.id));
    res.json({ ok: true, added: fresh.length });
  });

  api.delete('/friends/:a/:b', (req, res) => {
    const u = user(req.params.a); const v = user(req.params.b);
    const row = u && v && friendship(u.id, v.id);
    if (!row || row.status !== 'accepted') return bad(res, 'Those two aren’t friends on their own. A family or a family link makes them friends.', 404);
    tx(db, () => {
      db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(row.user_a, row.user_b);
      record(req, 'unfriend', `Ended the friendship between ${u.name} and ${v.name}`, { pairs: [{ ids: [row.user_a, row.user_b], before: row }] });
    });
    friends?.friendsChanged([u.id, v.id]);
    res.json({ ok: true });
  });

  api.post('/connections/:id/undo', (req, res) => {
    const c = undoable();
    if (!c || c.id !== Number(req.params.id)) return bad(res, 'Only the latest change can be undone.');
    const { unlink = [], asks = [], links = [], pairs = [] } = JSON.parse(c.undo);
    const fams = new Set(); const people = new Set();
    tx(db, () => {
      for (const [x, y] of unlink) {
        db.prepare('DELETE FROM family_links WHERE family_a = ? AND family_b = ?').run(...pair(x, y));
        fams.add(x); fams.add(y);
      }
      for (const token of asks) db.prepare('UPDATE relative_invites SET used_at = NULL, used_family = NULL WHERE token = ?').run(token);
      for (const l of links) {
        if (!family(l.family_a) || !family(l.family_b)) continue; // a family deleted since then
        const by = l.created_by && user(l.created_by) ? l.created_by : null;
        db.prepare(`INSERT OR REPLACE INTO family_links (family_a, family_b, tag_a, tag_b, kids, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(l.family_a, l.family_b, l.tag_a, l.tag_b, l.kids, by, l.created_at);
        fams.add(l.family_a); fams.add(l.family_b);
      }
      for (const { ids: [a, b], before } of pairs) {
        if (!user(a) || !user(b)) continue; // an account deleted since then
        db.prepare('DELETE FROM friendships WHERE user_a = ? AND user_b = ?').run(a, b);
        if (before) db.prepare(`INSERT INTO friendships (user_a, user_b, requested_by, status, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(a, b, before.requested_by, before.status, before.created_at, before.accepted_at);
        people.add(a); people.add(b);
      }
      db.prepare('DELETE FROM friend_notices WHERE change_id = ?').run(c.id); // anyone who hasn't seen it yet never does
      db.prepare('UPDATE admin_changes SET undone_at = ? WHERE id = ?').run(Date.now(), c.id);
    });
    if (fams.size) friends?.familiesChanged([...fams]);
    if (people.size) friends?.friendsChanged([...people]);
    res.json({ ok: true });
  });
}

module.exports = { adminLinkRoutes };

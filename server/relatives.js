'use strict';
// Relatives: a parent invites cousins, grandparents, aunts and uncles... and tags them
// ("Cousins"). The invite link lets them start their own family on the site, with no admin
// needed (Cade, 2026-12-13), or link a family they already have here. Two linked families are
// friends: everyone in both, and anyone either family adds later (Cade picked that). Unlinking
// leaves friendships people made by hand (the friendships table) alone.
//
// REST (all under /api):
//   GET    /family/relatives                  linked families, my pending invites, link requests to my family
//   POST   /family/relatives/invites          parent: { name, contact?, tag, kids?, targetFamilyId? } -> { token, path }
//   DELETE /family/relatives/invites/:token   parent: cancel mine, or decline one sent to my family
//   PATCH  /family/relatives/:familyId        parent: { tag } what my family calls them
//   DELETE /family/relatives/:familyId        parent: unlink
//   GET    /relatives/:token                  anyone with the link: who invited you
//   POST   /relatives/:token/new-family       start your own family from the invite (signs you in)
//   POST   /relatives/:token/link             parent of an existing family: link it
const express = require('express');
const auth = require('./auth');
const { tx } = require('./db');

const INVITE_DAYS = 14;
const TAGS = ['Cousins', 'Grandparents', 'Grandkids', 'Aunts & uncles', 'Nieces & nephews', 'In-laws', 'Family friends'];
const REVERSE = {
  Cousins: 'Cousins', Grandparents: 'Grandkids', Grandkids: 'Grandparents', 'Aunts & uncles': 'Nieces & nephews',
  'Nieces & nephews': 'Aunts & uncles', 'In-laws': 'In-laws', 'Family friends': 'Family friends',
};
/** What the other family calls you back, when they don't pick: Grandparents <-> Grandkids and so on. */
const reverseTag = (tag) => REVERSE[tag] || 'Relatives';

const pair = (a, b) => (a < b ? [a, b] : [b, a]);

function linkBetween(db, f1, f2) {
  if (!f1 || !f2 || f1 === f2) return null;
  const [a, b] = pair(f1, f2);
  return db.prepare('SELECT * FROM family_links WHERE family_a = ? AND family_b = ?').get(a, b) || null;
}
/** What familyId calls the family on the other side of this link. */
const tagFor = (link, familyId) => (link.family_a === familyId ? link.tag_a : link.tag_b);

/** Ids of every family linked to this one. */
function linkedFamilyIds(db, familyId) {
  return db.prepare(`SELECT CASE WHEN family_a = ? THEN family_b ELSE family_a END AS id FROM family_links
    WHERE family_a = ? OR family_b = ?`).all(familyId, familyId, familyId).map((r) => r.id);
}

/** True when two players are friends because their families are linked. Guests never are. */
function linkedUsers(db, u1, u2) {
  if (!u1 || !u2 || u1.id === u2.id || u1.family_id === u2.family_id) return false;
  if (u1.role === 'guest' || u2.role === 'guest') return false;
  const link = linkBetween(db, u1.family_id, u2.family_id);
  if (!link) return false;
  return !!link.kids || (u1.role !== 'kid' && u2.role !== 'kid');
}

/**
 * SQL for "user u is a linked relative of the player ?": append to a WHERE with u as the users
 * alias. Takes the parameters [me.family_id, me.family_id, me.family_id, me.role, me.role].
 */
const LINKED_SQL = `(u.role != 'guest' AND ? != 'guest' AND EXISTS (SELECT 1 FROM family_links l
  WHERE ((l.family_a = ? AND l.family_b = u.family_id) OR (l.family_b = ? AND l.family_a = u.family_id))
    AND (l.kids = 1 OR (u.role != 'kid' AND ? != 'kid'))))`;
const linkedParams = (me) => [me.role, me.family_id, me.family_id, me.role];

function link(db, { from, to, tagFrom, tagTo, kids, by }) {
  const [a, b] = pair(from, to);
  const tagA = a === from ? tagFrom : tagTo;
  const tagB = a === from ? tagTo : tagFrom;
  db.prepare(`INSERT INTO family_links (family_a, family_b, tag_a, tag_b, kids, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (family_a, family_b) DO UPDATE SET tag_a = excluded.tag_a, tag_b = excluded.tag_b, kids = excluded.kids`)
    .run(a, b, tagA, tagB, kids ? 1 : 0, by || null, Date.now());
}

function createRelatives({ db, colors, secureCookies = false, onChange = () => {} }) {
  const api = express.Router();
  api.use(express.json({ limit: '50kb' }));
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
  const clean = (s, max = 60) => String(s ?? '').trim().slice(0, max);
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const cleanTag = (t) => clean(t, 30).replace(/\s+/g, ' ');
  const family = (id) => db.prepare('SELECT * FROM families WHERE id = ?').get(id);
  const members = (familyId) => db.prepare(`SELECT id, name, color, role FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0
    ORDER BY CASE role WHEN 'parent' THEN 0 WHEN 'player' THEN 1 WHEN 'kid' THEN 2 ELSE 3 END, created_at`).all(familyId);
  const liveInvite = (token) => {
    const inv = db.prepare('SELECT * FROM relative_invites WHERE token = ?').get(String(token || ''));
    return inv && !inv.used_at && inv.expires_at > Date.now() ? inv : null;
  };

  function makeFamilyCode(name) {
    const word = (name.replace(/^the\s+/i, '').split(/\s+/)[0] || 'FAMILY').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 8) || 'FAMILY';
    let code;
    do code = `${word}-${auth.randomCode(4)}`; while (db.prepare('SELECT 1 FROM families WHERE code = ?').get(code));
    return code;
  }

  // ---- My family's relatives -------------------------------------------------
  api.get('/family/relatives', auth.requireUser, (req, res) => {
    const me = req.user;
    const parent = me.role === 'parent';
    const links = db.prepare(`SELECT l.*, u.name AS by_name FROM family_links l LEFT JOIN users u ON u.id = l.created_by
      WHERE l.family_a = ? OR l.family_b = ? ORDER BY l.created_at`).all(me.family_id, me.family_id).map((l) => {
      const other = l.family_a === me.family_id ? l.family_b : l.family_a;
      const f = family(other);
      return { familyId: other, name: f.name, tag: tagFor(l, me.family_id), theirTag: tagFor(l, other), kids: !!l.kids,
        createdAt: l.created_at, createdBy: l.by_name || null, members: members(other) };
    });
    const now = Date.now();
    const invites = parent ? db.prepare(`SELECT r.*, u.name AS by_name, f.name AS target_name FROM relative_invites r
      LEFT JOIN users u ON u.id = r.invited_by LEFT JOIN families f ON f.id = r.target_family
      WHERE r.family_id = ? AND r.used_at IS NULL AND r.expires_at > ? ORDER BY r.created_at DESC`).all(me.family_id, now).map((r) => ({
      token: r.token, name: r.name, contact: r.contact, tag: r.tag, kids: !!r.kids, createdAt: r.created_at, expiresAt: r.expires_at,
      invitedBy: r.by_name || null, targetFamily: r.target_family ? { id: r.target_family, name: r.target_name } : null,
    })) : [];
    const requests = db.prepare(`SELECT r.*, u.name AS by_name, f.name AS from_name FROM relative_invites r
      JOIN families f ON f.id = r.family_id LEFT JOIN users u ON u.id = r.invited_by
      WHERE r.target_family = ? AND r.used_at IS NULL AND r.expires_at > ? ORDER BY r.created_at DESC`).all(me.family_id, now).map((r) => ({
      token: r.token, tag: reverseTag(r.tag), theirTag: r.tag, kids: !!r.kids, createdAt: r.created_at, invitedBy: r.by_name || null,
      fromFamily: { id: r.family_id, name: r.from_name, members: members(r.family_id) },
    }));
    const linked = new Set(links.map((l) => l.familyId));
    const families = parent ? db.prepare(`SELECT f.id, f.name, COUNT(u.id) AS n FROM families f
      LEFT JOIN users u ON u.family_id = f.id AND u.status = 'active' AND u.disabled = 0
      WHERE f.id != ? GROUP BY f.id ORDER BY f.name COLLATE NOCASE`).all(me.family_id)
      .filter((f) => !linked.has(f.id)).map((f) => ({ id: f.id, name: f.name, members: f.n })) : [];
    res.json({ links, invites, requests, families, tags: TAGS });
  });

  api.post('/family/relatives/invites', auth.requireParent, (req, res) => {
    const me = req.user;
    const name = clean(req.body.name, 40);
    const tag = cleanTag(req.body.tag);
    if (!name) return bad(res, 'Who are you inviting?');
    if (!tag) return bad(res, 'Pick how they are related, like Cousins.');
    let target = null;
    if (req.body.targetFamilyId) {
      target = family(Number(req.body.targetFamilyId));
      if (!target || target.id === me.family_id) return bad(res, 'Pick another family.');
      if (linkBetween(db, me.family_id, target.id)) return bad(res, `You're already linked with the ${target.name} family.`);
    }
    const token = auth.randomToken(18);
    const now = Date.now();
    db.prepare(`INSERT INTO relative_invites (token, family_id, invited_by, name, contact, tag, kids, target_family, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(token, me.family_id, me.id, name, clean(req.body.contact, 120) || null, tag,
      req.body.kids === false ? 0 : 1, target ? target.id : null, now, now + INVITE_DAYS * 864e5);
    if (target) onChange([target.id], { linkRequest: true });
    res.json({ token, path: `/relatives/${token}`, expiresAt: now + INVITE_DAYS * 864e5 });
  });

  api.delete('/family/relatives/invites/:token', auth.requireParent, (req, res) => {
    db.prepare('DELETE FROM relative_invites WHERE token = ? AND used_at IS NULL AND (family_id = ? OR target_family = ?)')
      .run(req.params.token, req.user.family_id, req.user.family_id);
    res.json({ ok: true });
  });

  api.patch('/family/relatives/:familyId', auth.requireParent, (req, res) => {
    const me = req.user;
    const other = Number(req.params.familyId);
    const l = linkBetween(db, me.family_id, other);
    if (!l) return bad(res, 'Those families are not linked.', 404);
    const tag = cleanTag(req.body.tag);
    if (!tag) return bad(res, 'Pick a word, like Cousins.');
    db.prepare(`UPDATE family_links SET ${l.family_a === me.family_id ? 'tag_a' : 'tag_b'} = ? WHERE family_a = ? AND family_b = ?`).run(tag, l.family_a, l.family_b);
    onChange([me.family_id, other]);
    res.json({ ok: true, tag });
  });

  api.delete('/family/relatives/:familyId', auth.requireParent, (req, res) => {
    const other = Number(req.params.familyId);
    const [a, b] = pair(req.user.family_id, other);
    const r = db.prepare('DELETE FROM family_links WHERE family_a = ? AND family_b = ?').run(a, b);
    if (r.changes) onChange([a, b]);
    res.json({ ok: true });
  });

  // ---- The invite link ----------------------------------------------------------
  api.get('/relatives/:token', (req, res) => {
    const inv = liveInvite(req.params.token);
    if (!inv) return bad(res, 'This invite has expired or was already used. Ask for a new one.', 404);
    const from = family(inv.family_id);
    const by = inv.invited_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(inv.invited_by) : null;
    const target = inv.target_family ? family(inv.target_family) : null;
    res.json({
      name: inv.name, tag: inv.tag, tagBack: reverseTag(inv.tag), kids: !!inv.kids, invitedBy: by?.name || null,
      fromFamily: { id: from.id, name: from.name, members: members(from.id).map((m) => ({ name: m.name, color: m.color, role: m.role })) },
      targetFamily: target ? { id: target.id, name: target.name } : null,
      expiresAt: inv.expires_at,
    });
  });

  api.post('/relatives/:token/new-family', (req, res) => {
    const inv = liveInvite(req.params.token);
    if (!inv) return bad(res, 'This invite has expired or was already used. Ask for a new one.', 404);
    if (inv.target_family) return bad(res, 'This invite is for a family that already plays here. Sign in as one of its parents to link it.');
    const familyName = clean(req.body.familyName);
    const name = clean(req.body.name, 30);
    const email = clean(req.body.email, 120).toLowerCase();
    const password = String(req.body.password || '');
    if (!familyName || !name) return bad(res, 'Family name and your name are required.');
    if (!validEmail(email)) return bad(res, 'Enter a valid email.');
    if (password.length < 8) return bad(res, 'Password must be at least 8 characters.');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return bad(res, 'That email already has an account. Choose "We already play here" and sign in.');
    const color = colors.includes(req.body.color) ? req.body.color : colors[0];
    const tagBack = cleanTag(req.body.tagBack) || reverseTag(inv.tag);
    const user = tx(db, () => {
      const f = db.prepare('INSERT INTO families (name, code, created_at) VALUES (?, ?, ?)').run(familyName, makeFamilyCode(familyName), Date.now());
      const fid = Number(f.lastInsertRowid);
      const u = db.prepare(`INSERT INTO users (family_id, name, color, role, email, password_hash, created_at)
        VALUES (?, ?, ?, 'parent', ?, ?, ?)`).run(fid, name, color, email, auth.hashSecret(password), Date.now());
      const uid = Number(u.lastInsertRowid);
      link(db, { from: inv.family_id, to: fid, tagFrom: inv.tag, tagTo: tagBack, kids: !!inv.kids, by: inv.invited_by });
      db.prepare('UPDATE relative_invites SET used_at = ?, used_family = ? WHERE token = ?').run(Date.now(), fid, inv.token);
      return db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    });
    auth.setSessionCookie(res, auth.createSession(db, user.id), secureCookies);
    onChange([inv.family_id, user.family_id]);
    const f = family(user.family_id);
    res.json({ user: { ...auth.publicUser(user), admin: !!user.site_admin }, family: { id: f.id, name: f.name, code: f.code } });
  });

  api.post('/relatives/:token/link', auth.requireUser, (req, res) => {
    const me = req.user;
    const inv = liveInvite(req.params.token);
    if (!inv) return bad(res, 'This invite has expired or was already used. Ask for a new one.', 404);
    if (me.role !== 'parent') return bad(res, 'Ask a parent in your family to accept this. Only parents can link families.', 403);
    if (me.family_id === inv.family_id) return bad(res, 'That invite came from your own family. Send the link to your relatives.');
    if (inv.target_family && inv.target_family !== me.family_id) return bad(res, 'This invite is for a different family.', 403);
    const tagBack = cleanTag(req.body.tagBack) || reverseTag(inv.tag);
    tx(db, () => {
      link(db, { from: inv.family_id, to: me.family_id, tagFrom: inv.tag, tagTo: tagBack, kids: !!inv.kids, by: inv.invited_by });
      db.prepare('UPDATE relative_invites SET used_at = ?, used_family = ? WHERE token = ?').run(Date.now(), me.family_id, inv.token);
    });
    onChange([inv.family_id, me.family_id]);
    res.json({ ok: true, family: { id: inv.family_id, name: family(inv.family_id).name } });
  });

  return api;
}

module.exports = { createRelatives, link, REVERSE, linkBetween, linkedFamilyIds, linkedUsers, tagFor, reverseTag, LINKED_SQL, linkedParams, TAGS };

'use strict';
const crypto = require('node:crypto');

const SESSION_DAYS = 60;
const COOKIE = 'fgl_session';

function hashSecret(secret) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(secret), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function checkSecret(secret, stored) {
  if (!stored) return false;
  const [kind, saltHex, hashHex] = stored.split('$');
  if (kind !== 'scrypt') return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(String(secret), Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Short human-friendly code from an alphabet without look-alike characters. */
function randomCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createSession(db, userId) {
  const token = randomToken();
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, now, now + SESSION_DAYS * 864e5);
  return token;
}

function setSessionCookie(res, token, secure) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function userFromToken(db, token) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ? AND u.status = 'active' AND u.disabled = 0`).get(token, Date.now());
  return row || null;
}

function userFromCookieHeader(db, header) {
  return userFromToken(db, parseCookies(header)[COOKIE]);
}

/** Public shape of a user, safe to send to any family member. */
function publicUser(u) {
  if (!u) return null;
  return { id: u.id, name: u.name, color: u.color, role: u.role, status: u.status, createdAt: u.created_at, familyId: u.family_id, casinoEnabled: u.role !== 'kid' || !!u.casino_enabled };
}

function middleware(db) {
  return (req, _res, next) => {
    req.user = userFromCookieHeader(db, req.headers.cookie);
    next();
  };
}

function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  if (!req.user.site_admin) return res.status(403).json({ error: 'Only a site admin can do that.' });
  next();
}

function requireParent(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
  if (req.user.role !== 'parent') return res.status(403).json({ error: 'Only a parent can do that.' });
  next();
}

module.exports = {
  COOKIE, hashSecret, checkSecret, randomToken, randomCode, parseCookies,
  createSession, setSessionCookie, clearSessionCookie, userFromToken, userFromCookieHeader,
  publicUser, middleware, requireUser, requireParent, requireAdmin,
};

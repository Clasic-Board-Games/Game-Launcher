'use strict';
// A player's launcher avatar as a small SVG picture: their colour with their initial.
// Games show it with <img src="..."> so they don't have to draw it themselves.
// When a player has picked an animated avatar or frame (docs/PROGRESS.md), the picture is that
// animated SVG instead (its CSS animation runs inside the <img>).
const LvAvatars = require('../public/avatars.js');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function initialOf(name) {
  const ch = [...String(name || '?').trim()][0] || '?';
  return ch.toUpperCase();
}

/** Readable text colour for a background (dark text on light colours). */
function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return '#FFFFFF';
  const n = parseInt(m[1], 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return (r * 299 + g * 587 + b * 114) / 1000 > 170 ? '#1F2340' : '#FFFFFF';
}

function avatarSvg(user) {
  const color = /^#[0-9a-f]{3,8}$/i.test(String(user?.color || '')) ? user.color : '#1D4ED8';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="32" fill="${color}"/>`
    + `<text x="32" y="33" text-anchor="middle" dominant-baseline="central" font-family="Fredoka,Nunito,system-ui,sans-serif" font-size="30" font-weight="700" fill="${textOn(color)}">${esc(initialOf(user?.name))}</text></svg>`;
}

/** Looks up a player's chosen avatar and frame (set by server/index.js once progress exists). */
let lookFor = () => null;
function setLookSource(fn) { lookFor = typeof fn === 'function' ? fn : () => null; }

/** data: address of the avatar picture. */
function avatarUrl(user) {
  let look = null;
  try { look = user?.id != null ? lookFor(user.id) : null; } catch { look = null; }
  if (look && (look.avatar !== 'letter' || look.frame)) return LvAvatars.dataUrl(user, look);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(avatarSvg(user))}`;
}

/** What a game needs to show someone: id (as a string, like player tokens), name, colour and picture. */
function lobbyPerson(user) {
  return { id: String(user.id), name: user.name, color: user.color, initial: initialOf(user.name), avatar: avatarUrl(user) };
}

module.exports = { avatarSvg, avatarUrl, lobbyPerson, initialOf, setLookSource };

'use strict';
// Player tokens for external games (games that run on their own server, such as
// Skyline Syndicate). The launcher signs a short-lived ES256 JWT carrying the
// player's id; the game checks it against the public keys at /api/v1/jwks.json.
// No dependencies: Node's crypto does ES256 and exports JWKs.
const crypto = require('node:crypto');

const TOKEN_SECONDS = 60 * 60;
const b64url = (buf) => Buffer.from(buf).toString('base64url');
const b64json = (obj) => b64url(JSON.stringify(obj));

function createTokens(db, { issuer = process.env.LAUNCHER_ISSUER || 'family-game-launcher', ttlSeconds = TOKEN_SECONDS } = {}) {
  let current = db.prepare('SELECT * FROM signing_keys ORDER BY created_at DESC LIMIT 1').get();
  if (!current) {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const kid = crypto.randomBytes(8).toString('hex');
    db.prepare('INSERT INTO signing_keys (kid, private_pem, created_at) VALUES (?, ?, ?)').run(kid, pem, Date.now());
    current = { kid, private_pem: pem };
  }
  const keys = new Map(db.prepare('SELECT * FROM signing_keys').all().map((k) => [k.kid, crypto.createPrivateKey(k.private_pem)]));
  const signingKey = keys.get(current.kid);

  /** Sign a player token for one game. `user` is a users row. */
  function issue(user, gameId) {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'ES256', typ: 'JWT', kid: current.kid };
    const claims = { iss: issuer, aud: gameId, sub: String(user.id), name: user.name, fam: user.family_id, role: user.role, iat: now, exp: now + ttlSeconds };
    const input = `${b64json(header)}.${b64json(claims)}`;
    const sig = crypto.sign('sha256', Buffer.from(input), { key: signingKey, dsaEncoding: 'ieee-p1363' });
    return `${input}.${b64url(sig)}`;
  }

  /** Check a token this launcher issued. Returns its claims, or throws. */
  function verify(token, { audience } = {}) {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) throw new Error('bad token');
    let header; let claims;
    try {
      header = JSON.parse(Buffer.from(parts[0], 'base64url'));
      claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
    } catch { throw new Error('bad token'); }
    const key = header.alg === 'ES256' && keys.get(header.kid);
    if (!key) throw new Error('unknown key');
    const ok = crypto.verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
    if (!ok) throw new Error('bad signature');
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer) throw new Error('wrong issuer');
    if (!(claims.exp > now - 30)) throw new Error('expired');
    if (audience && claims.aud !== audience) throw new Error('wrong audience');
    return claims;
  }

  function jwks() {
    return {
      keys: [...keys.entries()].map(([kid, priv]) => ({
        ...crypto.createPublicKey(priv).export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig',
      })),
    };
  }

  return { issue, verify, jwks, issuer, ttlSeconds };
}

module.exports = { createTokens };

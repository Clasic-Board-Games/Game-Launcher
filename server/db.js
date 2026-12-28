'use strict';
// SQLite storage using Node's built-in driver (no native build step).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS families (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id),
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('parent','player','kid','guest')),
  email TEXT UNIQUE,
  password_hash TEXT,
  pin_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending')),
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  token TEXT PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id),
  name TEXT NOT NULL,
  contact TEXT,
  role TEXT NOT NULL,
  invited_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by INTEGER REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id),
  game_id TEXT NOT NULL,
  room_code TEXT,
  ranked INTEGER NOT NULL DEFAULT 1,
  options TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL DEFAULT '{}',
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS match_players (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  place INTEGER NOT NULL,
  is_winner INTEGER NOT NULL DEFAULT 0,
  stats TEXT NOT NULL DEFAULT '{}',
  score_before REAL,
  score_after REAL,
  PRIMARY KEY (match_id, user_id)
);
CREATE TABLE IF NOT EXISTS ratings (
  game_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, user_id)
);
-- OpenSkill ratings. key is "<game>:<ladder>" (for example "skyline-syndicate:classic")
-- or "overall" for the one family-wide rank across every game.
-- Ladder positions (server/ranks.js): key is a game id or 'overall'. points is null during placement games.
CREATE TABLE IF NOT EXISTS rank_points (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  points INTEGER,
  peak INTEGER,
  games INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
-- One row per ladder a player was placed on and played in a finished season: their best points in it, and
-- their seat among the Masters when it ended.
CREATE TABLE IF NOT EXISTS rank_seasons (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  season INTEGER NOT NULL,
  points INTEGER NOT NULL,
  seat INTEGER,
  PRIMARY KEY (user_id, key, season)
);
CREATE TABLE IF NOT EXISTS rank_season_now (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  season INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skill_ratings (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  mu REAL NOT NULL,
  sigma REAL NOT NULL,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
-- Wins and losses from unranked (casual) matches of external games.
CREATE TABLE IF NOT EXISTS casual_records (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, game_id)
);
-- Settings a game reads and writes through the sync API. scope is 'shared'
-- (mic, camera and volume, used by every game) or a game id.
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, scope)
);
-- Results posted by external game servers, keyed by the game's match id, so a
-- retried delivery returns the first reply instead of counting twice.
CREATE TABLE IF NOT EXISTS external_results (
  match_key TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  local_match_id INTEGER REFERENCES matches(id) ON DELETE SET NULL,
  reply TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  game_id TEXT NOT NULL,
  family_id INTEGER REFERENCES families(id),
  from_user INTEGER,
  about_user INTEGER,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
-- ES256 keys that sign player tokens for external games (public half at /api/v1/jwks.json).
CREATE TABLE IF NOT EXISTS signing_keys (
  kid TEXT PRIMARY KEY,
  private_pem TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- One row per player per day they used the site (admin panel's daily active players).
CREATE TABLE IF NOT EXISTS user_activity (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
);
-- Each time someone opens an external game (those report results, not plays started).
CREATE TABLE IF NOT EXISTS game_launches (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  game_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- Friends from other families (your own family are always your friends). One row per pair,
-- user_a < user_b. status 'pending' until the other person accepts.
CREATE TABLE IF NOT EXISTS friendships (
  user_a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted')),
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
-- Linked families (relatives: cousins, grandparents...). One row per pair, family_a < family_b.
-- Everyone in two linked families counts as friends, members added later too (server/relatives.js).
-- tag_a is what family_a calls family_b ("Cousins"); tag_b the other way round.
-- kids = 0 leaves kid accounts out of the automatic friendships.
CREATE TABLE IF NOT EXISTS family_links (
  family_a INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  family_b INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  tag_a TEXT NOT NULL DEFAULT '',
  tag_b TEXT NOT NULL DEFAULT '',
  kids INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (family_a, family_b),
  CHECK (family_a < family_b)
);
-- A parent's invite to relatives. target_family NULL: the link lets them start their own family
-- here. Set: a link request to a family already on the site (one of its parents accepts).
CREATE TABLE IF NOT EXISTS relative_invites (
  token TEXT PRIMARY KEY,
  family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  contact TEXT,
  tag TEXT NOT NULL,
  kids INTEGER NOT NULL DEFAULT 1,
  target_family INTEGER REFERENCES families(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_family INTEGER
);
-- Family links and friendships a site admin made or ended (server/admin-links.js). undo is JSON:
-- what it takes to put things back the way they were.
CREATE TABLE IF NOT EXISTS admin_changes (
  id INTEGER PRIMARY KEY,
  admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  undo TEXT NOT NULL,
  at INTEGER NOT NULL,
  undone_at INTEGER
);
-- "An admin made you friends with...": shown once, the next time the player is on the site.
CREATE TABLE IF NOT EXISTS friend_notices (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  change_id INTEGER NOT NULL REFERENCES admin_changes(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_friend_notices_user ON friend_notices(user_id);
-- Paper Moon Casino chip bank (server/casino.js). Play money: never sold or cashed out.
CREATE TABLE IF NOT EXISTS casino_wallets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  chips INTEGER NOT NULL,
  streak INTEGER NOT NULL DEFAULT 0,
  last_checkin TEXT,
  last_topup TEXT,
  last_rescue TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS casino_ledger (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  ref TEXT,
  at INTEGER NOT NULL
);
-- Table results already paid, keyed by the casino server's round id, so a retry never pays twice.
CREATE TABLE IF NOT EXISTS casino_settlements (
  ref TEXT PRIMARY KEY,
  reply TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- Paper Moon Bank: every borrow and repayment (by hand or 10% auto-repay from wins).
CREATE TABLE IF NOT EXISTS casino_loan_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  amount INTEGER NOT NULL,
  owed_after INTEGER NOT NULL,
  note TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_casino_loan_log_user ON casino_loan_log(user_id, id);
-- Chips a site admin added to a wallet, with the reason. Never edited or deleted.
CREATE TABLE IF NOT EXISTS casino_grants (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  before_chips INTEGER NOT NULL,
  after_chips INTEGER NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_casino_ledger_user ON casino_ledger(user_id, id);
CREATE INDEX IF NOT EXISTS idx_casino_ledger_at ON casino_ledger(reason, at);
-- Library (server/library.js): games a player starred, and the game a parent pinned as the
-- family pick of the week.
CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game_id)
);
CREATE TABLE IF NOT EXISTS family_picks (
  family_id INTEGER PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  set_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  set_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_launch_user ON game_launches(user_id, at);
CREATE INDEX IF NOT EXISTS idx_friend_b ON friendships(user_b);
CREATE INDEX IF NOT EXISTS idx_launch_at ON game_launches(at);
CREATE INDEX IF NOT EXISTS idx_mp_user ON match_players(user_id);
CREATE INDEX IF NOT EXISTS idx_matches_game ON matches(family_id, game_id);
`;

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  ensureAdmin(db);
  return db;
}

function addColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

function migrate(db) {
  // Site admins see the admin panel at /admin (every family, live load, accounts).
  addColumn(db, 'users', 'site_admin', 'site_admin INTEGER NOT NULL DEFAULT 0');
  // An admin can switch an account off: it can't sign in and its sessions end.
  addColumn(db, 'users', 'disabled', 'disabled INTEGER NOT NULL DEFAULT 0');
  // Kid accounts can't see the casino until a parent switches this on (server/casino.js).
  addColumn(db, 'users', 'casino_enabled', 'casino_enabled INTEGER NOT NULL DEFAULT 0');
  // Paper Moon Bank loans (server/casino.js): what is owed (with the 5%), borrowed and paid on the open loan.
  addColumn(db, 'casino_wallets', 'loan_owed', 'loan_owed INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'casino_wallets', 'loan_borrowed', 'loan_borrowed INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'casino_wallets', 'loan_paid', 'loan_paid INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'casino_wallets', 'loan_since', 'loan_since INTEGER');
}

/**
 * Make sure the site has an admin: everyone in ADMIN_EMAILS (comma-separated), and,
 * when there is still none, the first parent account ever made (whoever set the site up).
 */
function ensureAdmin(db, emails = process.env.ADMIN_EMAILS || '') {
  for (const e of emails.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    db.prepare('UPDATE users SET site_admin = 1 WHERE email = ?').run(e);
  }
  if (db.prepare('SELECT 1 FROM users WHERE site_admin = 1 LIMIT 1').get()) return;
  const first = db.prepare(`SELECT id FROM users WHERE role = 'parent' AND email IS NOT NULL ORDER BY created_at, id LIMIT 1`).get();
  if (first) db.prepare('UPDATE users SET site_admin = 1 WHERE id = ?').run(first.id);
}

/** Run fn inside a transaction. */
function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, tx, ensureAdmin };

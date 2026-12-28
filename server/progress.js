'use strict';
// Player levels and rewards (docs/PROGRESS.md). One site-wide level per player, earned just by playing:
// XP for every finished game in any game, plus a little for casino rounds. Levels pay Moon Points, which
// are spent only at the Prize Counter (chips for Paper Moon Casino, or cosmetics). Avatars, frames, titles,
// badges and cosmetics unlock by level, quests, streaks, family goals and seasonal events.
// Each game keeps its own ranks: none of this changes them. No real money, no random prizes.
const express = require('express');
const auth = require('./auth');
const { tx } = require('./db');
const { linkedFamilyIds } = require('./relatives');
const { casinoAllowed, isCasinoGame } = require('./casino');
const K = require('./rewards-catalog');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS player_progress (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  xp_in INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  stats TEXT NOT NULL DEFAULT '{}',
  equipped TEXT NOT NULL DEFAULT '{}',
  pinned TEXT NOT NULL DEFAULT '[]',
  streak INTEGER NOT NULL DEFAULT 0,
  streak_last TEXT,
  skip_week TEXT,
  prize_off INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS xp_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  ref TEXT,
  day TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_xp_ref ON xp_log(user_id, ref);
CREATE INDEX IF NOT EXISTS idx_xp_day ON xp_log(user_id, reason, day);
CREATE TABLE IF NOT EXISTS points_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  reason TEXT NOT NULL,
  note TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_points_user ON points_log(user_id, id);
CREATE TABLE IF NOT EXISTS owned_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  source TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_id)
);
CREATE TABLE IF NOT EXISTS user_badges (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_id TEXT NOT NULL,
  tier INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, badge_id)
);
CREATE TABLE IF NOT EXISTS quest_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  quest_id TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  seen TEXT NOT NULL DEFAULT '[]',
  done_at INTEGER,
  PRIMARY KEY (user_id, period, quest_id)
);
CREATE TABLE IF NOT EXISTS family_goals (
  family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  week TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  target INTEGER NOT NULL,
  done_at INTEGER,
  PRIMARY KEY (family_id, week)
);
CREATE TABLE IF NOT EXISTS progress_flags (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  flag TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, flag)
);
`;

const CATEGORY = (manifest) => {
  if (!manifest) return 'other';
  if (isCasinoGame(manifest)) return 'dice';
  const c = String(manifest.category || '').toLowerCase();
  if (c.includes('card')) return 'card';
  if (c.includes('dice') || c.includes('casino')) return 'dice';
  if (c.includes('board') || c.includes('kids')) return 'board';
  return 'other';
};

/** Stable small hash for picking a player's quests for a day or week. */
function hash(s) {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function pick(pool, n, seed, skip = new Set()) {
  const list = pool.filter((q) => !skip.has(q.id));
  const out = [];
  let h = hash(seed);
  while (out.length < n && list.length) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    out.push(list.splice(h % list.length, 1)[0]);
  }
  return out;
}

function createProgress({ db, games = new Map(), casino = null, timeZone = process.env.CASINO_TIME_ZONE || process.env.TZ || 'America/Denver', now = () => Date.now(), log = console }) {
  db.exec(SCHEMA);
  let io = null;
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' }); }
  catch { fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' }); }
  /** Local calendar facts for a time: day 'YYYY-MM-DD', hour, weekday 0-6 (Sunday 0), ISO week 'YYYY-Www'. */
  function local(ms = now()) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    const day = `${p.year}-${p.month}-${p.day}`;
    const d = new Date(`${day}T12:00:00Z`);
    const wd = d.getUTCDay();
    const thursday = new Date(d); thursday.setUTCDate(d.getUTCDate() + 3 - ((wd + 6) % 7));
    const y = thursday.getUTCFullYear();
    const week = 1 + Math.round((thursday - Date.UTC(y, 0, 4)) / 864e5 / 7 - 3 / 7 + ((new Date(Date.UTC(y, 0, 4)).getUTCDay() + 6) % 7) / 7);
    return { day, hour: Number(p.hour) % 24, weekday: wd, week: `${y}-W${String(week).padStart(2, '0')}`, month: Number(p.month), date: Number(p.day), year: Number(p.year) };
  }
  const dayBefore = (day, n = 1) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

  /** The seasonal event running at a time, with its year, or null. */
  function activeEvent(ms = now()) {
    const L = local(ms);
    const md = `${String(L.month).padStart(2, '0')}-${String(L.date).padStart(2, '0')}`;
    for (const ev of K.EVENTS) {
      const wraps = ev.start > ev.end;
      const inside = wraps ? (md >= ev.start || md <= ev.end) : (md >= ev.start && md <= ev.end);
      if (!inside) continue;
      const year = wraps && md <= ev.end ? L.year - 1 : L.year;
      const endYear = wraps ? year + 1 : year;
      return { ...ev, year, key: `${ev.id}-${year}`, endsOn: `${endYear}-${ev.end}`, doubleXp: L.weekday === 0 || L.weekday === 6 };
    }
    return null;
  }

  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  function row(userId) {
    let r = db.prepare('SELECT * FROM player_progress WHERE user_id = ?').get(userId);
    if (!r) {
      db.prepare('INSERT OR IGNORE INTO player_progress (user_id, updated_at) VALUES (?, ?)').run(userId, now());
      r = db.prepare('SELECT * FROM player_progress WHERE user_id = ?').get(userId);
    }
    return { ...r, stats: JSON.parse(r.stats), equipped: JSON.parse(r.equipped), pinned: JSON.parse(r.pinned) };
  }
  const saveStats = (userId, stats) => db.prepare('UPDATE player_progress SET stats = ?, updated_at = ? WHERE user_id = ?').run(JSON.stringify(stats), now(), userId);
  const flag = (userId, f) => !!db.prepare('SELECT 1 FROM progress_flags WHERE user_id = ? AND flag = ?').get(userId, f);
  const setFlag = (userId, f) => db.prepare('INSERT OR IGNORE INTO progress_flags (user_id, flag, at) VALUES (?, ?, ?)').run(userId, f, now()).changes > 0;
  const badgesOf = (userId) => new Map(db.prepare('SELECT badge_id, tier FROM user_badges WHERE user_id = ?').all(userId).map((b) => [b.badge_id, b.tier]));
  const ownedRows = (userId) => new Set(db.prepare('SELECT item_id FROM owned_items WHERE user_id = ?').all(userId).map((r) => r.item_id));

  /** Does the player own this item? Level, streak and badge unlocks are worked out; the rest are stored. */
  function owns(ctx, item) {
    const u = item.unlock || {};
    if (u.free) return true;
    if (u.level) return ctx.level >= u.level;
    if (u.badge) return (ctx.badges.get(u.badge) || 0) >= (u.tier || 1);
    return ctx.owned.has(item.id);
  }
  const ctxOf = (userId, r = row(userId)) => ({ level: r.level, badges: badgesOf(userId), owned: ownedRows(userId) });
  function giveItem(userId, itemId, source, rewards) {
    const item = K.ITEM.get(itemId);
    if (!item) return false;
    const added = db.prepare('INSERT OR IGNORE INTO owned_items (user_id, item_id, source, at) VALUES (?, ?, ?, ?)').run(userId, itemId, source, now()).changes > 0;
    if (added && rewards) rewards.push({ kind: 'item', id: itemId, text: `${slotName(item.slot)}: ${item.name}` });
    return added;
  }
  function addPoints(userId, delta, reason, note) {
    const r = db.prepare('SELECT points FROM player_progress WHERE user_id = ?').get(userId);
    const balance = Math.max(0, (r?.points || 0) + delta);
    db.prepare('UPDATE player_progress SET points = ?, updated_at = ? WHERE user_id = ?').run(balance, now(), userId);
    db.prepare('INSERT INTO points_log (user_id, delta, balance, reason, note, at) VALUES (?, ?, ?, ?, ?, ?)').run(userId, delta, balance, reason, note || null, now());
    return balance;
  }

  /** Add XP (inside a transaction). Pays Moon Points for every level reached. */
  function addXp(userId, amount, reason, note, ref, out) {
    if (amount <= 0) return true;
    const ins = db.prepare('INSERT OR IGNORE INTO xp_log (user_id, amount, reason, note, ref, day, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, amount, reason, note || null, ref || null, local().day, now());
    if (!ins.changes) return false;
    const r = row(userId);
    let { level, xp_in: xpIn } = r;
    xpIn += amount;
    while (xpIn >= K.xpToNext(level)) {
      xpIn -= K.xpToNext(level);
      level += 1;
      const pts = K.levelPoints(level);
      out.levels.push(level);
      out.rewards.push({ kind: 'points', points: pts, text: `+${pts.toLocaleString('en-US')} Moon Points (level ${level})` });
      db.prepare('UPDATE player_progress SET level = ? WHERE user_id = ?').run(level, userId);
      addPoints(userId, pts, 'level', `Level ${level}`);
      for (const it of K.ALL_ITEMS) if (it.unlock?.level === level) out.rewards.push({ kind: 'item', id: it.id, text: `${slotName(it.slot)}: ${it.name}` });
    }
    db.prepare('UPDATE player_progress SET xp = xp + ?, xp_in = ?, level = ?, updated_at = ? WHERE user_id = ?').run(amount, xpIn, level, now(), userId);
    out.gained += amount;
    return true;
  }

  // ---- Quests ----
  function questsFor(userId, L = local()) {
    const u = user(userId);
    const canCasino = casinoAllowed(u);
    const build = (pool, n, period) => {
      const rows = db.prepare('SELECT * FROM quest_progress WHERE user_id = ? AND period = ?').all(userId, period);
      const swapped = rows.find((r) => r.quest_id === '_swap');
      let list = rows.filter((r) => r.quest_id !== '_swap' && r.quest_id !== '_gone').map((r) => r.quest_id);
      const gone = new Set(rows.filter((r) => r.quest_id === '_gone').flatMap((r) => JSON.parse(r.seen)));
      if (!list.length) {
        const usable = pool.filter((q) => canCasino || !q.casino);
        list = pick(usable, n, `${userId}:${period}`).map((q) => q.id);
        const ins = db.prepare('INSERT OR IGNORE INTO quest_progress (user_id, period, quest_id) VALUES (?, ?, ?)');
        for (const id of list) ins.run(userId, period, id);
      }
      const byId = new Map(rows.map((r) => [r.quest_id, r]));
      return {
        period, swapUsed: !!swapped,
        quests: list.filter((id) => !gone.has(id)).map((id) => {
          const q = pool.find((x) => x.id === id);
          const r = byId.get(id) || { progress: 0, done_at: null };
          return q && { ...q, progress: Math.min(q.n, r.progress), done: !!r.done_at };
        }).filter(Boolean),
      };
    };
    return { daily: build(K.DAILY_QUESTS, K.DAILY_COUNT, `d:${L.day}`), weekly: build(K.WEEKLY_QUESTS, K.WEEKLY_COUNT, `w:${L.week}`) };
  }

  /** One free swap a day: trade an unfinished daily quest for another. */
  function swapQuest(userId, questId) {
    return tx(db, () => {
      const L = local();
      const { daily } = questsFor(userId, L);
      if (daily.swapUsed) return { ok: false, error: 'You already swapped a quest today.' };
      const q = daily.quests.find((x) => x.id === questId);
      if (!q || q.done) return { ok: false, error: 'Pick a quest you haven’t finished.' };
      const canCasino = casinoAllowed(user(userId));
      const skip = new Set(daily.quests.map((x) => x.id));
      const next = pick(K.DAILY_QUESTS.filter((x) => canCasino || !x.casino), 1, `${userId}:${L.day}:swap`, skip)[0];
      if (!next) return { ok: false, error: 'No other quests to swap in.' };
      db.prepare('INSERT INTO quest_progress (user_id, period, quest_id, seen) VALUES (?, ?, ?, ?)').run(userId, `d:${L.day}`, '_swap', '[]');
      db.prepare('INSERT INTO quest_progress (user_id, period, quest_id, seen) VALUES (?, ?, ?, ?)').run(userId, `d:${L.day}`, '_gone', JSON.stringify([questId]));
      db.prepare('INSERT OR IGNORE INTO quest_progress (user_id, period, quest_id) VALUES (?, ?, ?)').run(userId, `d:${L.day}`, next.id);
      return { ok: true, quest: next };
    });
  }

  function questTick(userId, ev, out, L) {
    const { daily, weekly } = questsFor(userId, L);
    const bump = (set, pool) => {
      for (const q of set.quests) {
        if (q.done) continue;
        const r = db.prepare('SELECT * FROM quest_progress WHERE user_id = ? AND period = ? AND quest_id = ?').get(userId, set.period, q.id);
        let progress = r.progress;
        let seen = JSON.parse(r.seen);
        switch (q.type) {
          case 'play': if (ev.match) progress += 1; break;
          case 'category': if (ev.match && ev.category === q.cat) progress += 1; break;
          case 'family': if (ev.match && ev.family) progress += 1; break;
          case 'relative': if (ev.match && ev.relative) progress += 1; break;
          case 'win': if (ev.match && ev.win) progress += 1; break;
          case 'minutes': if (ev.match) progress += ev.minutes; break;
          case 'casino': progress += ev.casinoRounds || 0; break;
          case 'newGame': if (ev.match && ev.newGame) progress += 1; break;
          case 'teach': if (ev.match && ev.taught) progress += 1; break;
          case 'distinct': if (ev.match && !seen.includes(ev.gameId)) { seen = [...seen, ev.gameId]; progress = seen.length; } break;
          default: break;
        }
        if (progress === r.progress && seen.length === JSON.parse(r.seen).length) continue;
        const done = progress >= q.n;
        db.prepare('UPDATE quest_progress SET progress = ?, seen = ?, done_at = ? WHERE user_id = ? AND period = ? AND quest_id = ?')
          .run(progress, JSON.stringify(seen), done ? now() : null, userId, set.period, q.id);
        if (done) {
          addXp(userId, q.xp, 'quest', q.text, `quest:${set.period}:${q.id}`, out);
          out.rewards.push({ kind: 'quest', text: `Quest done: ${q.text} (+${q.xp} XP)` });
          out.stats.quests = (out.stats.quests || 0) + 1;
        }
      }
      void pool;
    };
    bump(daily, K.DAILY_QUESTS);
    bump(weekly, K.WEEKLY_QUESTS);
    // Both weekly quests done: the next "quest set" cosmetic you don't own yet.
    const w = questsFor(userId, L).weekly;
    if (w.quests.length && w.quests.every((q) => q.done) && setFlag(userId, `weekly:${w.period}`)) {
      const owned = ownedRows(userId);
      const next = K.ALL_ITEMS.find((it) => it.unlock?.quest && !owned.has(it.id));
      if (next) giveItem(userId, next.id, 'quest', out.rewards);
    }
  }

  // ---- Streak ----
  function streakTick(userId, L, out) {
    const r = row(userId);
    if (r.streak_last === L.day) return;
    let streak;
    let skip = r.skip_week;
    if (r.streak_last === dayBefore(L.day)) streak = r.streak + 1;
    else if (r.streak_last === dayBefore(L.day, 2) && r.skip_week !== L.week) { streak = r.streak + 1; skip = L.week; out.rewards.push({ kind: 'streak', text: 'Your free skip day kept your streak going' }); }
    else {
      const floor = [...K.STREAK_MILESTONES].reverse().find((m) => r.streak >= m.days);
      streak = (r.streak_last ? (floor?.days || 0) : 0) + 1;
    }
    db.prepare('UPDATE player_progress SET streak = ?, streak_last = ?, skip_week = ? WHERE user_id = ?').run(streak, L.day, skip, userId);
    out.stats.bestStreak = Math.max(out.stats.bestStreak || 0, streak);
    for (const m of K.STREAK_MILESTONES) {
      if (streak !== m.days || !setFlag(userId, `streak:${m.days}`)) continue;
      out.rewards.push({ kind: 'streak', text: `${m.days}-day streak: ${m.text}` });
      if (m.xp) addXp(userId, m.xp, 'streak', `${m.days}-day streak`, `streak:${m.days}`, out);
      if (m.points) addPoints(userId, m.points, 'streak', `${m.days}-day streak`);
      if (m.item) giveItem(userId, m.item, 'streak', null);
    }
  }

  // ---- Seasonal event ----
  function eventTick(userId, ev, out) {
    if (!ev) return;
    const period = `e:${ev.key}`;
    db.prepare('INSERT OR IGNORE INTO quest_progress (user_id, period, quest_id) VALUES (?, ?, ?)').run(userId, period, 'games');
    db.prepare('UPDATE quest_progress SET progress = progress + 1 WHERE user_id = ? AND period = ? AND quest_id = ?').run(userId, period, 'games');
    const p = db.prepare('SELECT progress FROM quest_progress WHERE user_id = ? AND period = ? AND quest_id = ?').get(userId, period, 'games').progress;
    if (p >= ev.goal && setFlag(userId, `event:${ev.key}`)) {
      out.rewards.push({ kind: 'event', text: `${ev.name} complete!` });
      for (const it of K.ALL_ITEMS) if (it.unlock?.event === ev.id) giveItem(userId, it.id, 'event', out.rewards);
      db.prepare('INSERT OR REPLACE INTO user_badges (user_id, badge_id, tier, at) VALUES (?, ?, 3, ?)').run(userId, ev.key, now());
      out.rewards.push({ kind: 'badge', text: `Badge: ${ev.name} ${ev.year}` });
    }
  }

  // ---- Badges ----
  function badgeTick(userId, stats, rewards) {
    const have = badgesOf(userId);
    for (const b of K.BADGES) {
      const v = Number(stats[b.metric] || 0);
      const tier = b.tiers.filter((t) => v >= t).length;
      if (tier > (have.get(b.id) || 0)) {
        db.prepare('INSERT OR REPLACE INTO user_badges (user_id, badge_id, tier, at) VALUES (?, ?, ?, ?)').run(userId, b.id, tier, now());
        rewards.push({ kind: 'badge', id: b.id, name: b.name, tier, text: `Badge: ${b.name} (${['', 'bronze', 'silver', 'gold'][tier]})` });
      }
    }
  }

  // ---- Family goal ----
  function familyGoal(familyId, week) {
    const members = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0 AND role != 'guest'`).get(familyId).n;
    db.prepare('INSERT OR IGNORE INTO family_goals (family_id, week, count, target) VALUES (?, ?, 0, ?)').run(familyId, week, K.familyGoalTarget(members));
    return db.prepare('SELECT * FROM family_goals WHERE family_id = ? AND week = ?').get(familyId, week);
  }

  const outFor = (map, userId) => {
    if (!map.has(userId)) map.set(userId, { gained: 0, breakdown: [], levels: [], rewards: [], stats: null });
    return map.get(userId);
  };

  // The running counts one finished game adds to (undoMatch takes them off again).
  const COUNTED = ['games', 'wins', 'familyGames', 'relativeGames', 'cardGames', 'diceGames', 'taught', 'lateGames'];

  /**
   * A finished game. players: the people (not bots) at the table: [{ userId, place, leftEarly }].
   * ref makes it safe to call twice for the same match. Returns { <userId>: summary }.
   */
  // Others that want to know about every finished game (tournaments, the family feed).
  const matchListeners = [];
  function recordMatch(match) {
    const reply = recordMatchXp(match);
    for (const fn of matchListeners) {
      try { fn(match, reply); } catch (e) { log.error('[progress] match listener failed', e); }
    }
    return reply;
  }
  // Games logged by hand (server/in-person.js) also send: `title` (a game the launcher doesn't have), `won` and `noXp`
  // on a player, and `old` for a game from days ago, which earns XP but no quests, streaks or first-game bonus.
  function recordMatchXp({ gameId, ref, startedAt, endedAt, players, title = null, old = false }) {
    const manifest = games.get(gameId)?.manifest || null;
    if (isCasinoGame(manifest)) return {};
    const ppl = (players || []).map((p) => ({ ...p, user: user(p.userId) })).filter((p) => p.user && p.user.status === 'active');
    if (!ppl.length) return {};
    const gameTitle = manifest?.name || title || gameId;
    const end = Number(endedAt) || now();
    const start = Math.min(end, Number(startedAt) || end);
    const minutes = Math.max(0, Math.min(K.XP.maxMinutes, Math.round((end - start) / 60000)));
    const L = local(end);
    const ev = activeEvent(end);
    const category = CATEGORY(manifest);
    const best = Math.min(...ppl.map((p) => Number(p.place) || 1));
    const humans = ppl.length;
    const results = new Map();
    const announce = [];
    tx(db, () => {
      // Who is new to this game: their only match_players row for it is this one.
      const playedCount = (uid) => db.prepare(`SELECT COUNT(*) AS n FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE m.game_id = ? AND mp.user_id = ?`).get(gameId, uid).n;
      const newcomers = new Set(title ? [] : ppl.filter((p) => playedCount(p.userId) <= 1).map((p) => p.userId));
      const linked = new Map();
      const linksOf = (fid) => { if (!linked.has(fid)) linked.set(fid, new Set(linkedFamilyIds(db, fid))); return linked.get(fid); };
      // Family goal: every family with 2 or more people at this table.
      const famCount = new Map();
      for (const p of ppl) if (p.user.role !== 'guest') famCount.set(p.user.family_id, (famCount.get(p.user.family_id) || 0) + 1);
      for (const p of ppl) {
        if (p.noXp) continue;
        const out = outFor(results, p.userId);
        const r = row(p.userId);
        out.stats = { ...r.stats };
        const xpRef = `match:${ref}`;
        if (db.prepare('SELECT 1 FROM xp_log WHERE user_id = ? AND ref = ?').get(p.userId, xpRef)) { results.delete(p.userId); continue; }
        const family = ppl.some((o) => o !== p && o.user.family_id === p.user.family_id);
        const relative = ppl.some((o) => o !== p && o.user.family_id !== p.user.family_id && linksOf(p.user.family_id).has(o.user.family_id));
        const win = p.won ?? (!p.leftEarly && (Number(p.place) || 1) === best && humans + (p.bots || 0) > 1);
        const taught = ppl.some((o) => o !== p && newcomers.has(o.userId)) && !newcomers.has(p.userId);
        const firstToday = !old && !db.prepare(`SELECT 1 FROM xp_log WHERE user_id = ? AND reason = 'match' AND day = ?`).get(p.userId, L.day);
        const lines = [];
        if (p.leftEarly) lines.push(['Left before the end', 0]);
        else {
          if (minutes < 1) lines.push(['Finished a quick game', K.XP.shortGame]);
          else {
            lines.push(['Finished a game', K.XP.finish]);
            lines.push([`${minutes} min played`, minutes * K.XP.perMinute]);
          }
          if (firstToday) lines.push(['First game today', K.XP.firstOfDay]);
          if (family || relative) lines.push([relative && !family ? 'Played with relatives' : 'Played with family', K.XP.withFamily]);
          if (taught) lines.push(['Someone new to the game (teacher)', K.XP.teacher]);
          if (win) {
            const beaten = Math.max(0, humans - 1);
            lines.push(['You won', Math.min(K.XP.winMax, K.XP.winBase + K.XP.winPerBeaten * beaten)]);
          }
        }
        let total = lines.reduce((a, [, n]) => a + n, 0);
        if (ev?.doubleXp && !old && total > 0) { lines.push([`${ev.name} weekend: double XP`, total]); total *= 2; }
        out.breakdown = lines.filter(([, n]) => n > 0 || p.leftEarly).map(([text, xp]) => ({ text, xp }));
        // Log even 0 XP (left early) so the ref is used and a retry changes nothing.
        if (total > 0) addXp(p.userId, total, 'match', gameTitle, xpRef, out);
        else db.prepare('INSERT OR IGNORE INTO xp_log (user_id, amount, reason, note, ref, day, at) VALUES (?, 0, ?, ?, ?, ?, ?)').run(p.userId, 'left', manifest?.name || gameId, xpRef, L.day, now());
        if (p.leftEarly) continue;
        // Counters behind badges.
        const s = out.stats;
        s.games = (s.games || 0) + 1;
        if (win) s.wins = (s.wins || 0) + 1;
        if (family) s.familyGames = (s.familyGames || 0) + 1;
        if (relative) s.relativeGames = (s.relativeGames || 0) + 1;
        if (category === 'card') s.cardGames = (s.cardGames || 0) + 1;
        if (category === 'dice') s.diceGames = (s.diceGames || 0) + 1;
        if (taught) s.taught = (s.taught || 0) + 1;
        if (!old && (L.hour >= 23 || L.hour < 4)) s.lateGames = (s.lateGames || 0) + 1;
        s.distinctGames = db.prepare(`SELECT COUNT(DISTINCT m.game_id) AS n FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = ?`).get(p.userId).n;
        out.counts = Object.fromEntries(COUNTED.map((k) => [k, (s[k] || 0) - (r.stats[k] || 0)]).filter(([, n]) => n));
        if (old) continue;
        questTick(p.userId, { match: true, gameId, category, family, relative, win, minutes, newGame: newcomers.has(p.userId), taught }, out, L);
        streakTick(p.userId, L, out);
        eventTick(p.userId, ev, out);
      }
      for (const [fid, n] of famCount) {
        if (n < 2 || old) continue;
        const g = familyGoal(fid, L.week);
        if (g.done_at) continue;
        // Every family member at the table gets the flag (it powers the per-member counts); count the game once.
        const fresh = ppl.filter((p) => p.user.family_id === fid && p.user.role !== 'guest').map((p) => setFlag(p.userId, `goal:${ref}`));
        if (!fresh.some(Boolean)) continue;
        db.prepare('UPDATE family_goals SET count = count + 1 WHERE family_id = ? AND week = ?').run(fid, L.week);
        if (g.count + 1 >= g.target) {
          db.prepare('UPDATE family_goals SET done_at = ? WHERE family_id = ? AND week = ?').run(now(), fid, L.week);
          const members = db.prepare(`SELECT id FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0 AND role != 'guest'`).all(fid);
          for (const m of members) {
            row(m.id);
            const out = outFor(results, m.id);
            addPoints(m.id, K.FAMILY_GOAL_REWARD.points, 'goal', `Family goal ${L.week}`);
            out.rewards.push({ kind: 'goal', text: `Family goal reached: +${K.FAMILY_GOAL_REWARD.points.toLocaleString('en-US')} Moon Points` });
            giveItem(m.id, K.FAMILY_GOAL_REWARD.item, 'goal', out.rewards);
            const next = K.ALL_ITEMS.find((it) => it.unlock?.goal && !ownedRows(m.id).has(it.id));
            if (next) giveItem(m.id, next.id, 'goal', out.rewards);
          }
        }
      }
      for (const [uid, out] of results) {
        if (!out.stats) continue;
        const r = row(uid);
        out.stats.level = r.level;
        out.stats.bestStreak = Math.max(out.stats.bestStreak || 0, r.streak);
        saveStats(uid, out.stats);
        badgeTick(uid, out.stats, out.rewards);
      }
    });
    const reply = {};
    for (const [uid, out] of results) {
      const s = summary(uid);
      reply[uid] = { gained: out.gained, breakdown: out.breakdown, levelsReached: out.levels, rewards: out.rewards, ...(out.counts ? { counts: out.counts } : {}), ...s };
      if (out.levels.length) announce.push({ userId: uid, name: user(uid)?.name, level: s.level });
    }
    emit(reply, { game: gameTitle, gameId }, announce, ppl.map((p) => p.userId));
    return reply;
  }

  /**
   * Take a finished game's XP back (a game logged by hand that was undone). counts is { <userId>: reply.counts }.
   * A level that only this game reached goes too, with its Moon Points. Quests, streaks and badges stay.
   */
  function undoMatch(ref, counts = {}) {
    const gone = db.prepare('SELECT * FROM xp_log WHERE ref = ?').all(`match:${ref}`);
    for (const x of gone) {
      const r = row(x.user_id);
      let { level, xp_in: xpIn } = r;
      xpIn -= x.amount;
      while (xpIn < 0 && level > 1) {
        addPoints(x.user_id, -K.levelPoints(level), 'undo', `Level ${level} taken back`);
        level -= 1;
        xpIn += K.xpToNext(level);
      }
      db.prepare('UPDATE player_progress SET xp = MAX(0, xp - ?), xp_in = ?, level = ? WHERE user_id = ?').run(x.amount, Math.max(0, xpIn), level, x.user_id);
      const stats = { ...r.stats, level };
      for (const [k, n] of Object.entries(counts[x.user_id] || {})) stats[k] = Math.max(0, (stats[k] || 0) - n);
      saveStats(x.user_id, stats);
      db.prepare('DELETE FROM xp_log WHERE id = ?').run(x.id);
      io?.to(`user:${x.user_id}`).emit('progress:update', { ...summary(x.user_id), rewards: [], quiet: true });
    }
  }

  /** Casino rounds: 5 XP a round, at most 300 a day, never by bet size. */
  function recordCasinoRound(ref, userIds) {
    const reply = {};
    const L = local();
    const ev = activeEvent();
    tx(db, () => {
      for (const uid of new Set(userIds.map(Number))) {
        const u = user(uid);
        if (!u) continue;
        row(uid);
        const out = { gained: 0, levels: [], rewards: [], stats: row(uid).stats };
        const used = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM xp_log WHERE user_id = ? AND reason = 'casino' AND day = ?`).get(uid, L.day).n;
        const amount = Math.max(0, Math.min(K.XP.casinoRound, K.XP.casinoDailyMax - used));
        const xpRef = `casino:${ref}`;
        if (db.prepare('SELECT 1 FROM xp_log WHERE user_id = ? AND ref = ?').get(uid, xpRef)) continue;
        if (amount > 0) addXp(uid, amount, 'casino', 'Casino round', xpRef, out);
        else db.prepare('INSERT OR IGNORE INTO xp_log (user_id, amount, reason, note, ref, day, at) VALUES (?, 0, ?, ?, ?, ?, ?)').run(uid, 'casino-cap', 'Casino round', xpRef, L.day, now());
        out.stats.casinoRounds = (out.stats.casinoRounds || 0) + 1;
        questTick(uid, { casinoRounds: 1 }, out, L);
        streakTick(uid, L, out);
        void ev;
        const r = row(uid);
        out.stats.level = r.level;
        saveStats(uid, out.stats);
        badgeTick(uid, out.stats, out.rewards);
        reply[uid] = { gained: out.gained, levelsReached: out.levels, rewards: out.rewards, quiet: !out.levels.length && !out.rewards.length };
      }
    });
    for (const uid of Object.keys(reply)) Object.assign(reply[uid], summary(Number(uid)));
    emit(reply, { game: 'Paper Moon Casino', gameId: 'paper-moon' }, Object.entries(reply).filter(([, v]) => v.levelsReached.length).map(([uid, v]) => ({ userId: Number(uid), name: user(uid)?.name, level: v.level })), Object.keys(reply).map(Number));
    return reply;
  }

  function emit(reply, game, announce, tableIds) {
    if (!io) return;
    for (const [uid, r] of Object.entries(reply)) io.to(`user:${uid}`).emit('progress:update', { ...r, ...game });
    for (const a of announce) {
      for (const other of tableIds) if (other !== a.userId) io.to(`user:${other}`).emit('progress:announce', { userId: a.userId, name: a.name, level: a.level, ...game });
    }
  }

  // ---- What the browser shows ----
  function look(userId, r = row(userId)) {
    const eq = r.equipped;
    const av = K.ITEM.get(eq.avatar) || K.AVATARS[0];
    const fr = K.ITEM.get(eq.frame) || K.FRAMES[0];
    const ti = K.ITEM.get(eq.title);
    return { avatar: av.kind, frame: fr.kind || null, frameColor: fr.color || null, level: r.level, title: ti && ti.id !== 'title:none' ? ti.name : null, pinned: r.pinned };
  }
  function summary(userId) {
    const r = row(userId);
    return { level: r.level, xpIn: r.xp_in, xpNeed: K.xpToNext(r.level), xpTotal: r.xp, points: r.points, streak: r.streak, look: look(userId, r) };
  }
  function full(userId) {
    const r = row(userId);
    const ctx = ctxOf(userId, r);
    const L = local();
    const u = user(userId);
    const goal = u.role !== 'guest' ? familyGoal(u.family_id, L.week) : null;
    const ev = activeEvent();
    const evProgress = ev ? (db.prepare('SELECT progress FROM quest_progress WHERE user_id = ? AND period = ? AND quest_id = ?').get(userId, `e:${ev.key}`, 'games')?.progress || 0) : 0;
    const weekDays = [];
    for (let i = 6; i >= 0; i -= 1) weekDays.push(dayBefore(L.day, i));
    const playedDays = new Set(db.prepare(`SELECT DISTINCT day FROM xp_log WHERE user_id = ? AND day >= ?`).all(userId, weekDays[0]).map((x) => x.day));
    return {
      ...summary(userId),
      stats: r.stats,
      equipped: r.equipped,
      owned: K.ALL_ITEMS.filter((it) => owns(ctx, it)).map((it) => it.id),
      badges: Object.fromEntries(ctx.badges),
      quests: questsFor(userId, L),
      streakInfo: { days: r.streak, last: r.streak_last, skipFree: r.skip_week !== L.week, week: weekDays.map((d) => ({ day: d, played: playedDays.has(d), today: d === L.day })) },
      familyGoal: goal && { count: goal.count, target: goal.target, done: !!goal.done_at, week: L.week, reward: K.FAMILY_GOAL_REWARD, members: familyGoalMembers(u.family_id, L.week) },
      event: ev && { id: ev.id, key: ev.key, name: ev.name, blurb: ev.blurb, icon: ev.icon, color: ev.color, goal: ev.goal, progress: Math.min(ev.goal, evProgress), done: flag(userId, `event:${ev.key}`), endsOn: ev.endsOn, doubleXpNow: ev.doubleXp },
      prizeOff: !!r.prize_off,
      casinoAllowed: casinoAllowed(u),
      recentXp: db.prepare('SELECT amount, reason, note, at FROM xp_log WHERE user_id = ? AND amount > 0 ORDER BY id DESC LIMIT 12').all(userId),
      recentPoints: db.prepare('SELECT delta, balance, reason, note, at FROM points_log WHERE user_id = ? ORDER BY id DESC LIMIT 12').all(userId),
    };
  }
  function familyGoalMembers(familyId, week) {
    // Games each member played this week with 2+ of the family (from the xp log of family matches).
    const members = db.prepare(`SELECT id, name, color FROM users WHERE family_id = ? AND status = 'active' AND disabled = 0 AND role != 'guest' ORDER BY name`).all(familyId);
    return members.map((m) => ({ id: m.id, name: m.name, color: m.color, games: db.prepare(`SELECT COUNT(*) AS n FROM progress_flags WHERE user_id = ? AND flag LIKE 'goal:%' AND at >= ?`).get(m.id, weekStart(week)).n }));
  }
  function weekStart(week) {
    const [y, w] = week.split('-W').map(Number);
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const monday = new Date(jan4); monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7);
    return monday.getTime() - 864e5; // a day early covers time zones
  }
  /** Someone else's profile: level, look, badges, titles (no points or quests). */
  function publicProfile(userId) {
    const r = row(userId);
    return { level: r.level, xpIn: r.xp_in, xpNeed: K.xpToNext(r.level), xpTotal: r.xp, look: look(userId, r), badges: Object.fromEntries(badgesOf(userId)), stats: { games: r.stats.games || 0, bestStreak: r.stats.bestStreak || 0, quests: r.stats.quests || 0 } };
  }
  /** Every active player's look, for drawing avatars everywhere. */
  function looks() {
    const out = {};
    for (const r of db.prepare(`SELECT p.* FROM player_progress p JOIN users u ON u.id = p.user_id WHERE u.status = 'active'`).all()) {
      const l = look(r.user_id, { ...r, equipped: JSON.parse(r.equipped), pinned: JSON.parse(r.pinned) });
      out[r.user_id] = l;
    }
    return out;
  }
  /** The item a player has on in a slot: what they picked, else the slot's free item. */
  function equippedIn(eq, slot) {
    const it = K.ITEM.get(eq[slot]);
    if (it && it.slot === slot) return it;
    return K.ALL_ITEMS.find((x) => x.slot === slot && x.unlock?.free) || null;
  }
  /**
   * What a game is told about a player (sync API GET /me): level, title, pinned badges and the cosmetics
   * they have on. Games may draw these; a game that doesn't know an item just keeps its normal look.
   */
  function gameLook(userId, gameId) {
    const r = row(userId);
    const l = look(userId, r);
    const brief = (it) => it && { id: it.id, name: it.name, art: it.art, free: !!it.unlock?.free };
    const slots = ['table-theme', 'card-back', 'dice', 'pawn', 'casino-felt', 'casino-chips', 'casino-dice', 'casino-back'];
    const cosmetics = {};
    for (const slot of slots) cosmetics[slot] = brief(equippedIn(r.equipped, slot));
    if (gameId && K.GAME_ITEMS[gameId]) cosmetics.game = brief(equippedIn(r.equipped, `game-${gameId}`));
    const owned = ownedRows(userId);
    const ctx = { level: r.level, badges: badgesOf(userId), owned };
    const emotes = K.COSMETICS.filter((it) => it.slot === 'emotes' && owns(ctx, it)).flatMap((it) => it.art.lines.map(([icon, text]) => ({ icon, text })));
    return {
      level: r.level, title: l.title, pinnedBadges: l.pinned,
      look: { avatar: l.avatar, frame: l.frame, frameColor: l.frameColor },
      cosmetics, emotes,
    };
  }
  /** Look for the avatar picture games draw (server/avatar.js). */
  const lookFor = (userId) => (db.prepare('SELECT 1 FROM player_progress WHERE user_id = ?').get(userId) ? look(userId) : null);

  function equip(userId, itemId) {
    const it = K.ITEM.get(itemId);
    if (!it || it.pack) return { ok: false, error: 'You can’t use that.' };
    const r = row(userId);
    if (!owns(ctxOf(userId, r), it)) return { ok: false, error: 'You haven’t unlocked that yet.' };
    const eq = { ...r.equipped, [it.slot]: it.id };
    db.prepare('UPDATE player_progress SET equipped = ?, updated_at = ? WHERE user_id = ?').run(JSON.stringify(eq), now(), userId);
    return { ok: true, equipped: eq };
  }
  function pin(userId, badgeIds) {
    const have = badgesOf(userId);
    const list = [...new Set((Array.isArray(badgeIds) ? badgeIds : []).map(String))].filter((b) => have.has(b)).slice(0, 3);
    db.prepare('UPDATE player_progress SET pinned = ?, updated_at = ? WHERE user_id = ?').run(JSON.stringify(list), now(), userId);
    return { ok: true, pinned: list };
  }

  /** Prize Counter: spend Moon Points on a cosmetic or a chip bundle. */
  function buy(userId, itemId) {
    const u = user(userId);
    return tx(db, () => {
      const r = row(userId);
      if (r.prize_off) return { ok: false, error: 'A parent switched the Prize Counter off for you.' };
      const bundle = K.CHIP_BUNDLES.find((b) => b.id === itemId);
      if (bundle) {
        if (!casino || !casinoAllowed(u)) return { ok: false, error: 'Chips are for the casino, which isn’t switched on for you.' };
        if (r.points < bundle.points) return { ok: false, error: 'Not enough Moon Points yet.' };
        const points = addPoints(userId, -bundle.points, 'prize', bundle.name);
        const chips = casino.creditPrize(userId, bundle.chips, `Prize Counter: ${bundle.name}`);
        return { ok: true, points, chips };
      }
      const it = K.ITEM.get(itemId);
      if (!it || !it.unlock?.points) return { ok: false, error: 'That isn’t at the Prize Counter.' };
      if (ownedRows(userId).has(it.id)) return { ok: false, error: 'You already have it.' };
      if (r.points < it.unlock.points) return { ok: false, error: 'Not enough Moon Points yet.' };
      const points = addPoints(userId, -it.unlock.points, 'prize', it.name);
      giveItem(userId, it.id, 'prize', null);
      return { ok: true, points, item: it.id };
    });
  }

  // ---- HTTP: /api/progress ----
  const router = express.Router();
  router.use(express.json({ limit: '20kb' }));
  router.get('/progress/catalog', auth.requireUser, (_req, res) => {
    res.json({
      avatars: K.AVATARS, frames: K.FRAMES, titles: K.TITLES, badges: K.BADGES, cosmetics: K.COSMETICS, chipBundles: K.CHIP_BUNDLES,
      events: K.EVENTS, streakMilestones: K.STREAK_MILESTONES, xp: K.XP,
      track: Array.from({ length: 60 }, (_, i) => {
        const level = i + 1;
        return { level, need: K.xpToNext(level), points: level === 1 ? 0 : K.levelPoints(level), items: K.ALL_ITEMS.filter((it) => it.unlock?.level === level).map((it) => it.id) };
      }),
    });
  });
  router.get('/progress/me', auth.requireUser, (req, res) => res.json(full(req.user.id)));
  router.get('/progress/looks', auth.requireUser, (_req, res) => res.json({ looks: looks() }));
  router.get('/progress/players/:id', auth.requireUser, (req, res) => {
    const u = user(req.params.id);
    if (!u || u.status !== 'active') return res.status(404).json({ error: 'No such player.' });
    res.json(publicProfile(u.id));
  });
  router.post('/progress/equip', auth.requireUser, (req, res) => {
    const r = equip(req.user.id, String(req.body?.item || ''));
    res.status(r.ok ? 200 : 400).json(r.ok ? { ...r, look: look(req.user.id) } : r);
  });
  router.post('/progress/pin', auth.requireUser, (req, res) => res.json({ ...pin(req.user.id, req.body?.badges), look: look(req.user.id) }));
  router.post('/progress/buy', auth.requireUser, (req, res) => {
    const r = buy(req.user.id, String(req.body?.item || ''));
    res.status(r.ok ? 200 : 400).json(r);
  });
  router.post('/progress/swap', auth.requireUser, (req, res) => {
    const r = swapQuest(req.user.id, String(req.body?.quest || ''));
    res.status(r.ok ? 200 : 400).json(r);
  });
  // A parent can switch the Prize Counter off (or back on) for a kid in their family.
  router.patch('/progress/kids/:id', auth.requireParent, (req, res) => {
    const k = user(req.params.id);
    if (!k || k.family_id !== req.user.family_id || k.role !== 'kid') return res.status(404).json({ error: 'No such kid in your family.' });
    row(k.id);
    db.prepare('UPDATE player_progress SET prize_off = ? WHERE user_id = ?').run(req.body?.prizeCounter === false ? 1 : 0, k.id);
    res.json({ ok: true, prizeCounter: req.body?.prizeCounter !== false });
  });
  router.get('/progress/family', auth.requireUser, (req, res) => {
    const kids = db.prepare(`SELECT u.id, COALESCE(p.prize_off, 0) AS off FROM users u LEFT JOIN player_progress p ON p.user_id = u.id WHERE u.family_id = ? AND u.role = 'kid'`).all(req.user.family_id);
    res.json({ prizeOff: Object.fromEntries(kids.map((k) => [k.id, !!k.off])) });
  });

  /**
   * Prizes from outside a game (tournaments): XP, Moon Points and an item, once per ref.
   * Returns the summary sent to the player, or null when that ref was already paid.
   */
  function award(userId, { xp = 0, points = 0, item = null, note = '', ref }) {
    const u = user(userId);
    if (!u || !ref) return null;
    const out = { gained: 0, levels: [], rewards: [] };
    const paid = tx(db, () => {
      row(userId);
      if (!setFlag(userId, `award:${ref}`)) return false;
      if (points > 0) { addPoints(userId, points, 'prize', note); out.rewards.push({ kind: 'points', points, text: `+${points.toLocaleString('en-US')} Moon Points (${note})` }); }
      if (xp > 0) addXp(userId, xp, 'prize', note, `award:${ref}`, out);
      if (item) giveItem(userId, item, 'prize', out.rewards);
      return true;
    });
    if (!paid) return null;
    const reply = { [userId]: { gained: out.gained, breakdown: xp ? [{ text: note, xp }] : [], levelsReached: out.levels, rewards: out.rewards, ...summary(userId) } };
    emit(reply, { game: note, gameId: 'cups' }, [], [userId]);
    return reply[userId];
  }

  /**
   * Ranked tiers (docs/RANKS.md): pays each tier in the list once per player, ever, whichever game it came from.
   * Returns { points, frame } for what was new (the best new tier's frame), or null. The rank screen shows it.
   */
  function awardTiers(userId, tiers) {
    if (!tiers.length || !user(userId)) return null;
    const won = tx(db, () => {
      row(userId);
      const fresh = K.RANK_REWARDS.filter((r) => tiers.includes(r.tier) && setFlag(userId, `rank-tier:${r.tier}`));
      for (const r of fresh) {
        addPoints(userId, r.points, 'rank', `Reached ${r.name}`);
        giveItem(userId, r.item, 'rank', null);
      }
      return fresh;
    });
    if (!won.length) return null;
    if (io) io.to(`user:${userId}`).emit('progress:update', { ...summary(userId), rewards: [], quiet: true });
    const top = won[won.length - 1];
    return { points: won.reduce((a, r) => a + r.points, 0), frame: { id: top.item, name: top.name, color: top.color }, frames: won.length };
  }

  return {
    router, recordMatch, undoMatch, awardTiers, recordCasinoRound, award, onMatch: (fn) => matchListeners.push(fn), summary, full, look, looks, lookFor, gameLook, publicProfile, equip, pin, buy, swapQuest, activeEvent, local,
    setIo: (x) => { io = x; },
    log,
  };
}

const SLOT_NAMES = { avatar: 'Avatar', frame: 'Frame', title: 'Title', 'table-theme': 'Table theme', 'card-back': 'Card back', dice: 'Dice', pawn: 'Pawn',
  'casino-felt': 'Casino felt', 'casino-chips': 'Chip style', 'casino-dice': 'Shooter dice', 'casino-back': 'Casino card back', emotes: 'Emotes' };
function slotName(slot) {
  if (SLOT_NAMES[slot]) return SLOT_NAMES[slot];
  if (slot.startsWith('game-')) return 'Game look';
  return 'Item';
}

module.exports = { createProgress, CATEGORY };

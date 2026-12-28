'use strict';
// Paper Moon Casino chip bank. Play money only: chips are never sold, bought or cashed out.
//
// The launcher owns every wallet, so chips follow a player across every casino table and the
// launcher can pay chip bonuses for wins in its other games. The casino's game server reads and
// moves chips through the signed calls in sync.js (docs/LAUNCHER_SYNC.md "Casino chip bank").
//
//   first visit            10,000 chips
//   daily streak           days 1-7: +100 +150 +200 +300 +400 +500 +1,000 (day 7 repeats while the streak lasts)
//   daily top-up           once a day, back up to 5,000 when you are under it
//   rescue grant           once a day, +1,000 when you are at zero
//   launcher wins          +250 for a ranked win in any other game, +50 for beating bots
//
// Kid accounts can't see or open the casino until a parent switches it on for them (users.casino_enabled).
const { tx } = require('./db');

const START_CHIPS = 10000;
const TOP_UP_TO = 5000;
const RESCUE = 1000;
const STREAK = [100, 150, 200, 300, 400, 500, 1000];
const WIN_RANKED = 250;
const WIN_VS_BOTS = 50;
const MAX_DELTA = 10_000_000;
const LOAN_LIMIT = 100000;
const LOAN_RATE = 0.05;
const LOAN_MIN = 100;
const AUTO_REPAY = 0.1;
const GRANT_MAX = 1_000_000;

const fmtN = (n) => Math.round(n).toLocaleString('en-US');
/** Chips still borrowed (without the interest) behind what someone owes. */
const principalOf = (owed) => Math.ceil(owed / (1 + LOAN_RATE));
const interestOn = (amount) => Math.round(amount * LOAN_RATE);
/** The most someone owing `owed` can still borrow. */
const loanRoom = (owed) => Math.max(0, LOAN_LIMIT - principalOf(owed));

/** Kids need a parent's switch; every grown-up and guest account can play. */
const casinoAllowed = (user) => !!user && (user.role !== 'kid' || !!user.casino_enabled);
/** The casino game(s): manifest "casino": { ... }. */
const isCasinoGame = (manifest) => !!(manifest && manifest.casino);

function createCasino({ db, timeZone = process.env.CASINO_TIME_ZONE || process.env.TZ || 'America/Denver', now = () => Date.now() }) {
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }); }
  catch { fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }); }
  // The casino day, in the site's time zone (CASINO_TIME_ZONE), as YYYY-MM-DD.
  const today = () => fmt.format(new Date(now()));
  const yesterday = () => fmt.format(new Date(now() - 864e5));

  const user = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
  const row = (userId) => db.prepare('SELECT * FROM casino_wallets WHERE user_id = ?').get(userId);

  function addLedger(userId, delta, balance, reason, note = null, ref = null) {
    db.prepare('INSERT INTO casino_ledger (user_id, delta, balance, reason, note, ref, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(userId, delta, balance, reason, note, ref, now());
  }

  /** The wallet row, made with the 10,000 starting chips on first use. Call inside a transaction. */
  function ensure(userId) {
    let w = row(userId);
    if (w) return w;
    db.prepare(`INSERT INTO casino_wallets (user_id, chips, streak, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`)
      .run(userId, START_CHIPS, now(), now());
    addLedger(userId, START_CHIPS, START_CHIPS, 'welcome', 'First time in the casino');
    w = row(userId);
    return w;
  }

  function move(userId, delta, reason, note, ref, { silent = false } = {}) {
    const w = ensure(userId);
    const chips = Math.max(0, w.chips + delta);
    const real = chips - w.chips;
    db.prepare('UPDATE casino_wallets SET chips = ?, updated_at = ? WHERE user_id = ?').run(chips, now(), userId);
    if (real !== 0 && !silent) addLedger(userId, real, chips, reason, note, ref);
    return { chips, delta: real };
  }

  const streakBonus = (day) => STREAK[Math.min(STREAK.length, Math.max(1, day)) - 1];

  /** What the hub shows about one wallet. */
  function summary(userId) {
    const w = ensure(userId);
    const t = today();
    const streak = w.last_checkin === t || w.last_checkin === yesterday() ? w.streak : 0;
    const nextDay = w.last_checkin === t ? streak + 1 : streak + 1;
    return {
      chips: w.chips,
      streak,
      checkedInToday: w.last_checkin === t,
      nextStreakBonus: streakBonus(nextDay),
      streakTable: STREAK,
      canTopUp: w.last_topup !== t && w.chips < TOP_UP_TO,
      topUpTo: TOP_UP_TO,
      toppedUpToday: w.last_topup === t,
      canRescue: w.last_rescue !== t && w.chips === 0,
      rescue: RESCUE,
      rescuedToday: w.last_rescue === t,
      loan: loanView(w),
    };
  }

  function loanView(w) {
    const owed = w.loan_owed || 0;
    return { owed, borrowed: owed ? w.loan_borrowed || 0 : 0, paid: owed ? w.loan_paid || 0 : 0, since: owed && w.loan_since ? new Date(w.loan_since).toISOString() : null,
      room: loanRoom(owed), limit: LOAN_LIMIT, rate: LOAN_RATE, autoRepay: AUTO_REPAY, min: LOAN_MIN };
  }

  function loanLog(userId, kind, amount, owedAfter, note) {
    db.prepare('INSERT INTO casino_loan_log (user_id, kind, amount, owed_after, note, at) VALUES (?, ?, ?, ?, ?, ?)').run(userId, kind, amount, owedAfter, note, now());
  }

  /** Pay `amount` off a loan (no chip movement here). Returns what was paid. Call inside a transaction. */
  function payLoan(userId, amount, kind, note) {
    const w = ensure(userId);
    const pay = Math.min(Math.max(0, Math.trunc(amount)), w.loan_owed || 0);
    if (!pay) return 0;
    const owed = w.loan_owed - pay;
    if (owed > 0) db.prepare('UPDATE casino_wallets SET loan_owed = ?, loan_paid = loan_paid + ? WHERE user_id = ?').run(owed, pay, userId);
    else db.prepare('UPDATE casino_wallets SET loan_owed = 0, loan_borrowed = 0, loan_paid = 0, loan_since = NULL WHERE user_id = ?').run(userId);
    loanLog(userId, kind, pay, owed, owed > 0 ? note : `${note} · paid off`);
    return pay;
  }

  /**
   * Take a loan: amount goes to the bank, amount + 5% is added to what you owe.
   * { ok, borrowed, owed } or { ok: false, error }.
   */
  function borrow(userId, amount) {
    const a = Math.trunc(Number(amount));
    return tx(db, () => {
      const w = ensure(userId);
      const room = loanRoom(w.loan_owed || 0);
      if (!Number.isFinite(a) || a < LOAN_MIN) return { ok: false, error: `Borrow at least ${fmtN(LOAN_MIN)} chips.` };
      if (a > room) return { ok: false, error: room ? `You can borrow up to ${fmtN(room)} more right now (limit ${fmtN(LOAN_LIMIT)}).` : `You are at the ${fmtN(LOAN_LIMIT)} loan limit. Pay some back first.` };
      const fee = interestOn(a);
      const owed = (w.loan_owed || 0) + a + fee;
      db.prepare('UPDATE casino_wallets SET loan_owed = ?, loan_borrowed = ?, loan_since = COALESCE(loan_since, ?) WHERE user_id = ?')
        .run(owed, (w.loan_owed ? w.loan_borrowed || 0 : 0) + a, now(), userId);
      if (!w.loan_owed) db.prepare('UPDATE casino_wallets SET loan_paid = 0 WHERE user_id = ?').run(userId);
      move(userId, a, 'loan', `Borrowed from the bank · owe ${fmtN(a + fee)}`);
      loanLog(userId, 'borrow', a + fee, owed, `Borrowed ${fmtN(a)} (+${fmtN(fee)} interest)`);
      return { ok: true, borrowed: a, interest: fee, owed };
    });
  }

  /** Pay back by hand from the bank. { ok, paid, owed } or { ok: false, error }. */
  function repay(userId, amount) {
    const a = Math.trunc(Number(amount));
    return tx(db, () => {
      const w = ensure(userId);
      if (!w.loan_owed) return { ok: false, error: 'You don’t owe the bank anything.' };
      if (!Number.isFinite(a) || a < 1) return { ok: false, error: 'Pick how much to pay back.' };
      const pay = Math.min(a, w.loan_owed);
      if (pay > w.chips) return { ok: false, error: `You only have ${fmtN(w.chips)} chips in your bank.` };
      move(userId, -pay, 'repay', 'Paid back to the bank');
      payLoan(userId, pay, 'repay', 'Repaid by hand');
      return { ok: true, paid: pay, owed: ensure(userId).loan_owed };
    });
  }

  /** Everyone with a loan out (site-wide, casino players only), biggest first. */
  function loanBoard(limit = 100) {
    return db.prepare(`SELECT u.id, u.name, u.color, f.name AS familyName, w.loan_owed AS owed, w.loan_borrowed AS borrowed, w.loan_paid AS paid, w.loan_since AS since
      FROM casino_wallets w JOIN users u ON u.id = w.user_id JOIN families f ON f.id = u.family_id
      WHERE w.loan_owed > 0 AND u.status = 'active' AND u.disabled = 0 AND (u.role <> 'kid' OR u.casino_enabled = 1)
      ORDER BY w.loan_owed DESC, u.name LIMIT ?`).all(limit)
      .map((r) => ({ playerId: String(r.id), displayName: r.name, color: r.color, familyName: r.familyName, owed: r.owed, borrowed: r.borrowed, paid: r.paid, since: r.since ? new Date(r.since).toISOString() : null }));
  }

  function loanHistory(userId, limit = 25) {
    return db.prepare('SELECT kind, amount, owed_after AS owedAfter, note, at FROM casino_loan_log WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit).map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
  }

  /** What each listed player owes (0 when nothing), for seat cards and boards. */
  function owedBy(userIds) {
    const out = {};
    for (const id of userIds) out[String(id)] = db.prepare('SELECT loan_owed FROM casino_wallets WHERE user_id = ?').get(Number(id))?.loan_owed || 0;
    return out;
  }

  /**
   * A site admin adds chips to a wallet. Reason required; kept in casino_grants. Silent: no chip history
   * line, toast or board entry for anyone, the player included. Only admins see it (audit log).
   */
  function grant(adminId, userId, amount, reason) {
    const a = Math.trunc(Number(amount));
    const why = String(reason ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
    if (!Number.isFinite(a) || a < 1) return { ok: false, error: 'Enter how many chips to add.' };
    if (a > GRANT_MAX) return { ok: false, error: `One grant can be at most ${fmtN(GRANT_MAX)} chips.` };
    if (!why) return { ok: false, error: 'Add a reason. It goes in the audit log.' };
    return tx(db, () => {
      const before = ensure(userId).chips;
      const r = move(userId, a, 'gift', null, null, { silent: true });
      db.prepare('INSERT INTO casino_grants (user_id, admin_id, amount, reason, before_chips, after_chips, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(userId, adminId, a, why, before, r.chips, now());
      return { ok: true, amount: a, before, after: r.chips };
    });
  }

  function grants(limit = 100) {
    return db.prepare(`SELECT g.id, g.amount, g.reason, g.before_chips AS before, g.after_chips AS after, g.at,
        u.id AS userId, u.name AS userName, a.id AS adminId, a.name AS adminName
      FROM casino_grants g LEFT JOIN users u ON u.id = g.user_id LEFT JOIN users a ON a.id = g.admin_id ORDER BY g.id DESC LIMIT ?`).all(limit)
      .map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
  }

  /**
   * First casino visit of the day pays the streak bonus. Returns { bonus, day } or null when
   * already paid today.
   */
  function checkin(userId) {
    return tx(db, () => {
      const w = ensure(userId);
      const t = today();
      if (w.last_checkin === t) return null;
      const day = w.last_checkin === yesterday() ? w.streak + 1 : 1;
      const bonus = streakBonus(day);
      db.prepare('UPDATE casino_wallets SET streak = ?, last_checkin = ? WHERE user_id = ?').run(day, t, userId);
      move(userId, bonus, 'streak', `Daily streak · day ${day}`);
      return { bonus, day };
    });
  }

  /** kind 'topup' (back to 5,000 once a day) or 'rescue' (+1,000 at zero, once a day). */
  function claim(userId, kind) {
    return tx(db, () => {
      const w = ensure(userId);
      const t = today();
      if (kind === 'topup') {
        if (w.last_topup === t) return { ok: false, error: 'You already took today’s top-up. Next one tomorrow.' };
        if (w.chips >= TOP_UP_TO) return { ok: false, error: `The top-up is for banks under ${TOP_UP_TO.toLocaleString('en-US')}.` };
        db.prepare('UPDATE casino_wallets SET last_topup = ? WHERE user_id = ?').run(t, userId);
        const r = move(userId, TOP_UP_TO - w.chips, 'topup', `Daily top-up · back up to ${TOP_UP_TO.toLocaleString('en-US')}`);
        return { ok: true, added: r.delta };
      }
      if (kind === 'rescue') {
        if (w.last_rescue === t) return { ok: false, error: 'You already took today’s rescue grant. Next one tomorrow.' };
        if (w.chips > 0) return { ok: false, error: 'The rescue grant is for when your bank is at zero.' };
        db.prepare('UPDATE casino_wallets SET last_rescue = ? WHERE user_id = ?').run(t, userId);
        const r = move(userId, RESCUE, 'rescue', 'Rescue grant');
        return { ok: true, added: r.delta };
      }
      return { ok: false, error: 'Unknown claim.' };
    });
  }

  /**
   * Table results from the casino server: [{ userId, delta, note }]. Idempotent on ref, so a
   * retried delivery doesn't pay twice. A bank never goes below zero.
   */
  function settle(ref, entries, gameId) {
    const key = `${gameId}:${ref}`;
    return tx(db, () => {
      const seen = db.prepare('SELECT reply FROM casino_settlements WHERE ref = ?').get(key);
      if (seen) return { ...JSON.parse(seen.reply), duplicate: true };
      const balances = {};
      const loans = {};
      const repaid = {};
      for (const e of entries) {
        const delta = Math.trunc(Number(e.delta) || 0);
        if (Math.abs(delta) > MAX_DELTA) throw Object.assign(new Error('Delta out of range.'), { status: 422 });
        let r = move(e.userId, delta, String(e.reason || 'table').slice(0, 20), e.note ? String(e.note).slice(0, 120) : null, key);
        // Auto-repay: 10% of a winning result pays the loan down until it's cleared.
        if (r.delta > 0) {
          const win = r.delta;
          const owed = ensure(e.userId).loan_owed || 0;
          const pay = Math.min(owed, Math.floor(win * AUTO_REPAY), r.chips);
          if (pay > 0) {
            r = move(e.userId, -pay, 'repay', `Auto-repay · 10% of a ${fmtN(win)} win`, key);
            payLoan(e.userId, pay, 'auto', `Auto-repay · 10% of a ${fmtN(win)} win`);
            repaid[e.userId] = (repaid[e.userId] || 0) + pay;
          }
        }
        balances[e.userId] = r.chips;
        loans[e.userId] = ensure(e.userId).loan_owed || 0;
      }
      const reply = { ref, balances, loans, repaid };
      db.prepare('INSERT INTO casino_settlements (ref, reply, at) VALUES (?, ?, ?)').run(key, JSON.stringify(reply), now());
      return reply;
    });
  }

  /** Chip bonus for winning another launcher game. Only for players allowed in the casino. */
  function creditWin(userId, { ranked, vsBots, gameName, ref }) {
    const u = user(userId);
    if (!casinoAllowed(u)) return 0;
    const amount = ranked ? WIN_RANKED : vsBots ? WIN_VS_BOTS : 0;
    if (!amount) return 0;
    if (ref && db.prepare('SELECT 1 FROM casino_ledger WHERE user_id = ? AND ref = ?').get(userId, ref)) return 0;
    // Runs inside the launcher's match-result transaction, so no transaction of its own.
    move(userId, amount, 'win', `${ranked ? 'Ranked win' : 'Win vs bots'}${gameName ? ' · ' + gameName : ''}`, ref || null);
    return amount;
  }

  /** Moon Points spent at the Prize Counter (server/progress.js). Runs inside its transaction. */
  function creditPrize(userId, chips, note) {
    return move(userId, Math.max(0, Math.floor(chips)), 'prize', note || 'Prize Counter').chips;
  }

  /**
   * board 'chips' (bank now) or 'win' (biggest single table result this week).
   * familyId limits it to one family. Only players allowed in the casino are listed.
   */
  function leaderboard({ board = 'chips', familyId = null, limit = 50 } = {}) {
    const fam = familyId != null ? 'AND u.family_id = ?' : '';
    const args = familyId != null ? [familyId] : [];
    const allowed = `u.status = 'active' AND u.disabled = 0 AND (u.role <> 'kid' OR u.casino_enabled = 1)`;
    if (board === 'win') {
      return db.prepare(`SELECT u.id, u.name, u.color, f.name AS familyName, MAX(l.delta) AS value, MAX(w.loan_owed) AS owes FROM casino_ledger l
        JOIN users u ON u.id = l.user_id JOIN families f ON f.id = u.family_id LEFT JOIN casino_wallets w ON w.user_id = u.id
        WHERE l.reason = 'table' AND l.delta > 0 AND l.at > ? AND ${allowed} ${fam}
        GROUP BY u.id ORDER BY value DESC, u.name LIMIT ?`).all(now() - 7 * 864e5, ...args, limit)
        .map((r) => ({ playerId: String(r.id), displayName: r.name, color: r.color, familyName: r.familyName, value: r.value, owes: r.owes || 0 }));
    }
    return db.prepare(`SELECT u.id, u.name, u.color, f.name AS familyName, w.chips AS value, w.streak, w.loan_owed AS owes FROM casino_wallets w
      JOIN users u ON u.id = w.user_id JOIN families f ON f.id = u.family_id
      WHERE ${allowed} ${fam} ORDER BY w.chips DESC, u.name LIMIT ?`).all(...args, limit)
      .map((r) => ({ playerId: String(r.id), displayName: r.name, color: r.color, familyName: r.familyName, value: r.value, streak: r.streak, owes: r.owes || 0 }));
  }

  function history(userId, limit = 25) {
    return db.prepare('SELECT delta, balance, reason, note, at FROM casino_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?')
      .all(userId, limit).map((r) => ({ ...r, at: new Date(r.at).toISOString() }));
  }

  return { summary, checkin, claim, settle, creditWin, creditPrize, leaderboard, history, today, allowed: casinoAllowed,
    borrow, repay, loanBoard, loanHistory, owedBy, grant, grants };
}

module.exports = { createCasino, casinoAllowed, isCasinoGame, START_CHIPS, TOP_UP_TO, RESCUE, STREAK, WIN_RANKED, WIN_VS_BOTS,
  LOAN_LIMIT, LOAN_RATE, AUTO_REPAY, GRANT_MAX, loanRoom };

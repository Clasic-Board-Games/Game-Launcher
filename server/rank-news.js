'use strict';
// Tells everyone who played a ranked game where their badge went: the moment on their screen (public/ranks.js),
// the family feed for a new tier, and the once-ever tier reward. Used by online results (server/sync.js) and
// games logged by hand (server/in-person.js).
const skill = require('./skill');
const ranks = require('./ranks');

function createRankNews({ db, progress = null, feed = null, getIo = () => null, log = console }) {
  /** `ratings` is [{ playerId, rank: { before, after, delta, change } }]; people without a rank are skipped. */
  return function rankNews({ id, name }, ratings) {
    const io = getIo();
    for (const r of ratings) {
      if (!r.rank) continue;
      const userId = Number(r.playerId);
      const { after, change } = r.rank;
      let reward = null;
      try {
        const reached = [after, ranks.rankOf(db, userId, skill.OVERALL)].flatMap(ranks.tiersUpTo);
        reward = progress?.awardTiers(userId, reached) || null;
        if (change === 'tier-up') {
          feed?.post({ userId, kind: 'rank', ref: `rank:${userId}:${id}:${after.tier}:${ranks.currentSeason(db) ?? 1}`,
            data: { gameId: id, game: name, tier: after.tier[0].toUpperCase() + after.tier.slice(1), icon: after.badge, still: after.still } });
        }
      } catch (e) { log.error('[ranks] could not reward a rank', e); }
      io?.to(`user:${userId}`).emit('rank:update', { gameId: id, game: name, ...r.rank, reward });
    }
  };
}

module.exports = { createRankNews };

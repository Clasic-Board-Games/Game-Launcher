'use strict';
// Everything a player can earn from leveling up: avatars, frames, titles, badges, quests, events
// and cosmetics. Plain data, read by server/progress.js and sent to the browser (GET /api/progress/catalog).
// `art` tells the browser how to draw an item (public/reward-art.js). Nothing here is ever sold for money:
// items unlock by level, quest, seasonal event or family goal, or cost Moon Points at the Prize Counter.

/** XP to go from level n to n + 1. No cap: after 50 every level costs the same. */
const xpToNext = (n) => (n < 50 ? 300 + 75 * (n - 1) : 4000);
/** Moon Points paid when reaching level n. */
const levelPoints = (n) => (n % 5 === 0 ? 500 : 250);

const XP = {
  finish: 50, perMinute: 2, maxMinutes: 30, shortGame: 10, firstOfDay: 100, withFamily: 20, teacher: 30,
  winBase: 25, winPerBeaten: 5, winMax: 40,
  casinoRound: 5, casinoDailyMax: 300,
};

// ---- Avatars (animated SVGs drawn by public/avatars.js) ----
const AVATARS = [
  { id: 'avatar:letter', kind: 'letter', name: 'Your initial', unlock: { free: true } },
  { id: 'avatar:frog', kind: 'frog', name: 'Hopper', unlock: { level: 3 } },
  { id: 'avatar:fox', kind: 'fox', name: 'Ember Fox', unlock: { level: 5 } },
  { id: 'avatar:penguin', kind: 'penguin', name: 'Waddles', unlock: { level: 8 } },
  { id: 'avatar:owl', kind: 'owl', name: 'Night Owl', unlock: { level: 10 } },
  { id: 'avatar:robot', kind: 'robot', name: 'Bolt', unlock: { level: 15 } },
  { id: 'avatar:ghost', kind: 'ghost', name: 'Boo', unlock: { level: 20 } },
  { id: 'avatar:octopus', kind: 'octopus', name: 'Inky', unlock: { level: 25 } },
  { id: 'avatar:rocket', kind: 'rocket', name: 'Liftoff', unlock: { level: 30 } },
  { id: 'avatar:comet', kind: 'comet', name: 'Comet', unlock: { level: 35 } },
  { id: 'avatar:dragon', kind: 'dragon', name: 'Smolder', unlock: { level: 40 } },
  { id: 'avatar:moon', kind: 'moon', name: 'Paper Moon', unlock: { level: 50 } },
  { id: 'avatar:snowfox', kind: 'snowfox', name: 'Frost Fox', unlock: { event: 'winter-fest' } },
  { id: 'avatar:bear', kind: 'bear', name: 'Hearth Bear', unlock: { goal: true } },
].map((a) => ({ ...a, slot: 'avatar', art: { t: 'avatar', kind: a.kind } }));

const FRAMES = [
  { id: 'frame:none', kind: null, name: 'No frame', unlock: { free: true } },
  { id: 'frame:bronze', kind: 'bronze', name: 'Bronze', unlock: { level: 10 } },
  { id: 'frame:silver', kind: 'silver', name: 'Silver', unlock: { level: 25 } },
  { id: 'frame:gold', kind: 'gold', name: 'Gold', unlock: { level: 50 } },
  { id: 'frame:sparkle', kind: 'sparkle', name: 'Sparkle', unlock: { streak: 30 } },
  { id: 'frame:diamond', kind: 'diamond', name: 'Diamond', unlock: { level: 100 } },
].map((f) => ({ ...f, slot: 'frame', art: { t: 'frame', kind: f.kind } }));
// After 50 there is no cap: every 10 levels brings a new frame colour.
for (const [lvl, name, color] of [[60, 'Ruby', '#E11D48'], [70, 'Emerald', '#059669'], [80, 'Sapphire', '#2563EB'], [90, 'Amethyst', '#9333EA']]) {
  FRAMES.push({ id: `frame:${name.toLowerCase()}`, kind: 'gem', color, name, slot: 'frame', unlock: { level: lvl }, art: { t: 'frame', kind: 'gem', color } });
}

// Ranked tiers (docs/RANKS.md): the first time you reach one in any game, its frame and these Moon Points.
const RANK_REWARDS = [['iron', 'Iron', '#6B7079', 100], ['bronze', 'Bronze', '#A9531D', 250], ['silver', 'Silver', '#C6D0DE', 500], ['gold', 'Gold', '#F5B83D', 750],
  ['platinum', 'Platinum', '#7FD6DB', 1000], ['emerald', 'Emerald', '#13824A', 1250], ['diamond', 'Diamond', '#4460D8', 1500],
  ['master', 'Master', '#7A2FD0', 2000], ['grandmaster', 'Grandmaster', '#B81025', 2500], ['challenger', 'Challenger', '#2563EB', 3000],
].map(([tier, name, color, points]) => ({ tier, name, points, item: `frame:rank-${tier}`, color }));
for (const r of RANK_REWARDS) {
  FRAMES.push({ id: r.item, kind: 'rank', color: r.color, name: `Ranked ${r.name}`, slot: 'frame', unlock: { rank: r.name }, art: { t: 'frame', kind: 'rank', color: r.color } });
}

// ---- Badges: three tiers each, earned from what you do ----
// metric names are counters kept in player_progress.stats (server/progress.js).
const BADGES = [
  { id: 'first-win', name: 'Winner', icon: 'trophy', color: '#0F766E', metric: 'wins', tiers: [1, 10, 50], how: 'Win games' },
  { id: 'explorer', name: 'Explorer', icon: 'compass', color: '#1D4ED8', metric: 'distinctGames', tiers: [3, 6, 10], how: 'Play different games' },
  { id: 'family-night', name: 'Family Night', icon: 'users', color: '#BE123C', metric: 'familyGames', tiers: [5, 25, 100], how: 'Play games with your family' },
  { id: 'card-shark', name: 'Card Shark', icon: 'cards', color: '#7C3AED', metric: 'cardGames', tiers: [10, 50, 100], how: 'Play card games' },
  { id: 'dice-roller', name: 'Dice Roller', icon: 'dice', color: '#B45309', metric: 'diceGames', tiers: [10, 50, 100], how: 'Play dice and casino games' },
  { id: 'on-a-roll', name: 'On a Roll', icon: 'flame', color: '#EA580C', metric: 'bestStreak', tiers: [3, 7, 30], how: 'Play days in a row' },
  { id: 'teacher', name: 'Teacher', icon: 'grad', color: '#0E7490', metric: 'taught', tiers: [1, 5, 20], how: 'Play with someone new to a game' },
  { id: 'cousin-connector', name: 'Cousin Connector', icon: 'heart', color: '#DB2777', metric: 'relativeGames', tiers: [1, 10, 50], how: 'Play with linked families' },
  { id: 'night-owl', name: 'Night Owl', icon: 'moon', color: '#4338CA', metric: 'lateGames', tiers: [1, 10, 25], how: 'Finish games after 11 PM' },
  { id: 'regular', name: 'Regular', icon: 'star', color: '#CA8A04', metric: 'games', tiers: [10, 100, 500], how: 'Finish games' },
  { id: 'high-climber', name: 'High Climber', icon: 'bolt', color: '#0F766E', metric: 'level', tiers: [10, 25, 50], how: 'Reach higher levels' },
  { id: 'quest-hunter', name: 'Quest Hunter', icon: 'check', color: '#15803D', metric: 'quests', tiers: [5, 50, 200], how: 'Finish quests' },
  { id: 'casino-regular', name: 'High Roller', icon: 'chip', color: '#1F2340', metric: 'casinoRounds', tiers: [50, 500, 2000], how: 'Play casino rounds' },
];
// Seasonal badges: one tier (gold), earned during the event.
const EVENT_BADGE = (ev, year) => ({ id: `${ev.id}-${year}`, name: `${ev.name} ${year}`, icon: ev.icon, color: ev.color, event: ev.id, tiers: [ev.goal], how: `Play ${ev.goal} games during ${ev.name}` });

// ---- Titles: shown under your name. From badges (silver or better), levels and events ----
const TITLES = [
  { id: 'title:none', name: 'No title', unlock: { free: true } },
  { id: 'title:rookie', name: 'Rookie', unlock: { level: 6 } },
  { id: 'title:veteran', name: 'Veteran', unlock: { level: 30 } },
  { id: 'title:legend', name: 'Legend', unlock: { level: 75 } },
  { id: 'title:card-shark', name: 'Card Shark', unlock: { badge: 'card-shark', tier: 2 } },
  { id: 'title:dice-wizard', name: 'Dice Wizard', unlock: { badge: 'dice-roller', tier: 2 } },
  { id: 'title:explorer', name: 'Explorer', unlock: { badge: 'explorer', tier: 2 } },
  { id: 'title:night-owl', name: 'Night Owl', unlock: { badge: 'night-owl', tier: 2 } },
  { id: 'title:teacher', name: 'Teacher', unlock: { badge: 'teacher', tier: 2 } },
  { id: 'title:family-champ', name: 'Family Champion', unlock: { badge: 'family-night', tier: 2 } },
  { id: 'title:cousin', name: 'Cousin Connector', unlock: { badge: 'cousin-connector', tier: 2 } },
  { id: 'title:winner', name: 'Champion', unlock: { badge: 'first-win', tier: 3 } },
  { id: 'title:cup-champion', name: 'Cup Champion', unlock: { cup: true } },
  { id: 'title:high-roller', name: 'High Roller', unlock: { points: 800 } },
  { id: 'title:snow-day', name: 'Snow Day', unlock: { event: 'winter-fest' } },
].map((t) => ({ ...t, slot: 'title', art: { t: 'title' } }));

// ---- Seasonal events (every year, in the site's time zone) ----
const EVENTS = [
  { id: 'winter-fest', name: 'Winter Fest', icon: 'snow', color: '#0284C7', start: '12-15', end: '01-04', goal: 10,
    blurb: 'Double XP on weekends. Play 10 games for the Frost Fox avatar, the Snow Day title and the Winter Fest badge.' },
  { id: 'spooky-week', name: 'Spooky Week', icon: 'moon', color: '#7C3AED', start: '10-25', end: '10-31', goal: 7,
    blurb: 'Double XP on the weekend. Play 7 games for the Spooky Week badge.' },
  { id: 'summer-cup', name: 'Summer Cup', icon: 'trophy', color: '#EA580C', start: '07-01', end: '07-14', goal: 10,
    blurb: 'Double XP on weekends. Play 10 games for the Summer Cup badge.' },
];

// ---- Quests ----
// type: what counts. n: how many. Daily quests are drawn 3 a day, weekly 2 a week, per player.
const DAILY_QUESTS = [
  { id: 'd-play-2', type: 'play', n: 2, xp: 75, text: 'Finish 2 games' },
  { id: 'd-card', type: 'category', cat: 'card', n: 1, xp: 75, text: 'Play a card game' },
  { id: 'd-board', type: 'category', cat: 'board', n: 1, xp: 75, text: 'Play a board game' },
  { id: 'd-family', type: 'family', n: 1, xp: 100, text: 'Play a game with your family' },
  { id: 'd-relative', type: 'relative', n: 1, xp: 125, text: 'Play with a cousin or another linked family' },
  { id: 'd-win', type: 'win', n: 1, xp: 100, text: 'Win a game' },
  { id: 'd-long', type: 'minutes', n: 30, xp: 100, text: 'Play for 30 minutes' },
  { id: 'd-casino', type: 'casino', n: 20, xp: 75, text: 'Play 20 casino rounds', casino: true },
  { id: 'd-three', type: 'distinct', n: 2, xp: 125, text: 'Play 2 different games' },
];
const WEEKLY_QUESTS = [
  { id: 'w-new', type: 'newGame', n: 1, xp: 250, text: 'Try a game you have never played' },
  { id: 'w-win-5', type: 'win', n: 5, xp: 300, text: 'Win 5 games' },
  { id: 'w-play-15', type: 'play', n: 15, xp: 300, text: 'Finish 15 games' },
  { id: 'w-family-5', type: 'family', n: 5, xp: 300, text: 'Play 5 games with your family' },
  { id: 'w-distinct-4', type: 'distinct', n: 4, xp: 300, text: 'Play 4 different games' },
  { id: 'w-teach', type: 'teach', n: 1, xp: 250, text: 'Play with someone new to that game' },
];
const DAILY_COUNT = 3;
const WEEKLY_COUNT = 2;
// Finishing both weekly quests gives the next "Quest set" cosmetic you don't own yet.

const STREAK_MILESTONES = [
  { days: 3, xp: 100, text: '+100 XP' },
  { days: 7, badge: 'on-a-roll', text: 'On a Roll badge' },
  { days: 14, points: 500, text: '+500 Moon Points' },
  { days: 30, item: 'frame:sparkle', text: 'Sparkle frame' },
];

// ---- Family goal: games with 2 or more of the family at the table, each week ----
const familyGoalTarget = (members) => Math.max(10, Math.min(40, members * 8));
const FAMILY_GOAL_REWARD = { points: 2000, item: 'avatar:bear' };

// ---- Cosmetics ----
// slot: what it replaces. Everyone owns the first (free) item of every slot.
const C = [];
const add = (slot, scope, id, name, unlock, art, extra = {}) => C.push({ id: `${slot}:${id}`, slot, scope, name, unlock, art, ...extra });

// Game tables (any game that supports them). The host's theme covers the table; cards, dice and pawns are each player's own.
const THEMES = [
  ['den', 'Family Den', { free: true }, ['#3F2A1D', '#166534', '#7C2D12', '#FDE68A']],
  ['space', 'Space Station', { level: 11 }, ['#0B1024', '#1E293B', '#64748B', '#22D3EE']],
  ['beach', 'Beach Day', { quest: true }, ['#7DD3FC', '#FDE68A', '#F59E0B', '#0EA5E9']],
  ['lodge', 'Winter Lodge', { event: 'winter-fest' }, ['#1E3A8A', '#E0F2FE', '#7C2D12', '#FFFFFF']],
  ['candy', 'Candy Shop', { goal: true }, ['#FBCFE8', '#F472B6', '#FFFFFF', '#DB2777']],
  ['library', 'Midnight Library', { points: 800 }, ['#1F2340', '#3B0764', '#B45309', '#F5C46B']],
];
for (const [id, name, unlock, c] of THEMES) add('table-theme', 'tables', id, name, unlock, { t: 'theme', c }, { shared: 'host' });
const BACKS = [['classic', 'Classic', { free: true }], ['moon', 'Moonlit', { level: 13 }], ['hex', 'Hex Track', { level: 9 }], ['stars', 'Starfall', { points: 500 }],
  ['waves', 'Low Tide', { quest: true }], ['leaf', 'Harvest', { level: 22 }], ['snow', 'Snowflake', { event: 'winter-fest' }], ['candy', 'Sugar Stripe', { goal: true }]];
for (const [id, name, unlock] of BACKS) add('card-back', 'tables', id, name, unlock, { t: 'cardback', p: id });
const DICE = [['classic', 'Classic', { free: true }], ['goldpip', 'Gold Pip', { points: 600 }], ['glass', 'Sea Glass', { level: 18 }], ['marble', 'Marble', { level: 26 }],
  ['lava', 'Lava', { level: 35 }], ['candy', 'Bubblegum', { goal: true }], ['frost', 'Frost', { event: 'winter-fest' }], ['jade', 'Jade', { level: 45 }]];
for (const [id, name, unlock] of DICE) add('dice', 'tables', id, name, unlock, { t: 'dice', k: id });
const PAWNS = [['wood', 'Wooden', { free: true }], ['chrome', 'Chrome', { level: 12 }], ['crystal', 'Crystal', { level: 24 }], ['gold', 'Crowned', { level: 40 }],
  ['ruby', 'Ruby', { points: 500 }], ['jade', 'Jade', { quest: true }], ['snowman', 'Snowman', { event: 'winter-fest' }], ['robot', 'Bot', { level: 30 }]];
for (const [id, name, unlock] of PAWNS) add('pawn', 'tables', id, name, unlock, { t: 'pawn', k: id });

// Paper Moon Casino.
const FELTS = [['green', 'Classic green', { free: true }, '#15803D', '#78350F'], ['midnight', 'Midnight', { points: 900 }, '#1E3A8A', '#0F172A'],
  ['royal', 'Royal', { level: 20 }, '#6D28D9', '#3B0764'], ['papermoon', 'Paper Moon', { level: 30 }, '#1F2340', '#B45309'],
  ['winter', 'Winter Fest', { event: 'winter-fest' }, '#0C4A6E', '#E0F2FE'], ['crimson', 'Crimson', { points: 700 }, '#9F1239', '#1C1917']];
for (const [id, name, unlock, c, r] of FELTS) add('casino-felt', 'casino', id, name, unlock, { t: 'felt', c, r }, { shared: 'host' });
const CHIPS = [['classic', 'Classic', { free: true }], ['goldrim', 'Gold Rim', { level: 9 }], ['glow', 'Glow', { points: 700 }], ['neon', 'Neon', { level: 28 }],
  ['moon', 'Paper Moon', { level: 50 }], ['frost', 'Frost', { event: 'winter-fest' }]];
for (const [id, name, unlock] of CHIPS) add('casino-chips', 'casino', id, name, unlock, { t: 'chips', k: id });
const CDICE = [['classic', 'House', { free: true }], ['goldpip', 'Gold Pip', { points: 600 }], ['glass', 'Sea Glass', { level: 18 }], ['lava', 'Hot Hand', { level: 35 }],
  ['frost', 'Frost', { event: 'winter-fest' }], ['jade', 'Lucky Jade', { level: 45 }]];
for (const [id, name, unlock] of CDICE) add('casino-dice', 'casino', id, name, unlock, { t: 'dice2', k: id });
const CBACKS = [['classic', 'House red', { free: true }], ['moon', 'Moonlit', { level: 13 }], ['stars', 'Starfall', { points: 500 }], ['plaid', 'Velvet', { level: 33 }],
  ['hex', 'Hex Track', { level: 9 }], ['snow', 'Snowflake', { event: 'winter-fest' }]];
for (const [id, name, unlock] of CBACKS) add('casino-back', 'casino', id, name, unlock, { t: 'cardback2', p: id });

// Emotes: preset only (no free typing), so they are safe for kid accounts. Owned packs, not equipped.
const EMOTES = [
  ['basic', 'Basics', { free: true }, [['smile', 'Nice!', '#0F766E'], ['heart', 'GG', '#BE123C'], ['clock', 'Thinking...', '#475569']]],
  ['wave', 'Wave', { level: 9 }, [['users', 'Hi everyone!', '#1D4ED8'], ['users', 'Rematch?', '#1D4ED8']]],
  ['cheers', 'Cheers', { level: 13 }, [['spark', 'Wow!', '#7C3AED'], ['flame', 'On fire', '#EA580C']]],
  ['lucky', 'Lucky', { points: 300 }, [['star', 'Lucky 7', '#B45309'], ['spark', 'Hot dice!', '#7C3AED'], ['x', 'So close', '#9F1239']]],
  ['oops', 'Oops', { quest: true }, [['x', 'Oops', '#9F1239'], ['smile', 'My bad', '#0F766E']]],
  ['winner', 'Winner', { level: 21 }, [['trophy', 'Winner winner', '#0F766E'], ['star', 'Clean sweep', '#B45309']]],
];
for (const [id, name, unlock, lines] of EMOTES) add('emotes', 'emotes', id, name, unlock, { t: 'emote', lines }, { pack: true });

// Every game's own pieces. One slot per game: game:<id>.
const GAME_ITEMS = {
  'skyline-syndicate': ['Hotel chain buildings', [['city', 'City Classic', ['towers', '#334155', '#475569', '#FDE68A']], ['deco', 'Art Deco', ['towers', '#B45309', '#F59E0B', '#FFF8EE']], ['neon', 'Neon Night', ['towers', '#1E1B4B', '#312E81', '#22D3EE', '#0B1024']], ['glass', 'Glass Towers', ['towers', '#7DD3FC', '#BAE6FD', '#0369A1']]]],
  'iron-horizon': ['Trains', [['steam', 'Steam Classic', ['train', '#166534', '#F59E0B']], ['bullet', 'Bullet Express', ['train', '#F1F5F9', '#DC2626', '#CBD5E1', true]], ['gold', 'Gold Rush', ['train', '#7C2D12', '#F5C46B']], ['toy', 'Toy Blue', ['train', '#1D4ED8', '#FDE68A', '#E0F2FE']]]],
  'low-tide': ['Card decks', [['night', 'Night Tide', ['deck', '#1E3A8A', '#7DD3FC', 'moon', '-2']], ['coral', 'Coral Reef', ['deck', '#DB2777', '#FCE7F3', 'heart', '5']], ['light', 'Lighthouse', ['deck', '#0F766E', '#CCFBF1', 'compass', '9']], ['wreck', 'Shipwreck Gold', ['deck', '#78350F', '#F5C46B', 'star', '12']]]],
  tessera: ['Tile sets', [['palace', 'Palace', ['tiles', ['#0EA5E9', '#F59E0B', '#DC2626', '#111827'], 'sq']], ['seaglass', 'Sea Glass', ['tiles', ['#7DD3FC', '#A5F3FC', '#5EEAD4', '#BAE6FD'], 'rd']], ['terracotta', 'Terracotta', ['tiles', ['#C2410C', '#EA580C', '#FDBA74', '#7C2D12'], 'sq']], ['gem', 'Gemstone', ['tiles', ['#7C3AED', '#059669', '#DC2626', '#CA8A04'], 'rd']]]],
  'last-card': ['Card decks', [['neon', 'Neon', ['deck', '#111827', '#22D3EE', 'bolt', '+2']], ['retro', 'Retro 80s', ['deck', '#DB2777', '#FDE68A', 'star', '8']], ['jungle', 'Jungle', ['deck', '#166534', '#BBF7D0', 'heart', '4']], ['galaxy', 'Galaxy', ['deck', '#312E81', '#FDE68A', 'moon', '0']]]],
  warcrown: ['Royal decks', [['royal', 'Royal Gold', ['deck', '#7F1D1D', '#F5C46B', 'crown', 'K']], ['knights', 'Iron Knights', ['deck', '#334155', '#E2E8F0', 'shield', 'J']], ['dragon', 'Dragon Court', ['deck', '#065F46', '#FDE68A', 'flame', 'Q']], ['ice', 'Ice Crown', ['deck', '#1E3A8A', '#E0F2FE', 'snow', 'A']]]],
  kingfall: ['Chess sets', [['walnut', 'Walnut', ['chess', '#FDE68A', '#7C2D12', '#F5DEB3', '#8B5A2B']], ['marble', 'Marble', ['chess', '#F8FAFC', '#334155', '#E5E7EB', '#64748B']], ['crystal', 'Crystal', ['chess', '#A5F3FC', '#7C3AED', '#E0F2FE', '#6D28D9']], ['obsidian', 'Gold and Obsidian', ['chess', '#F5C46B', '#111827', '#FDE68A', '#1F2937']]]],
  pipstorm: ['Dice and cups', [['storm', 'Storm Cup', ['cup', '#1F2340', '#F5C46B', 'goldpip']], ['copper', 'Copper Cup', ['cup', '#7C2D12', '#FDBA74', 'lava']], ['glass', 'Glass Cup', ['cup', '#E0F2FE', '#0284C7', 'glass']], ['jade', 'Jade Cup', ['cup', '#14532D', '#BBF7D0', 'jade']]]],
  broadside: ['Fleet skins', [['steel', 'Steel Navy', ['ship', '#475569', '#94A3B8', '#DC2626']], ['pirate', 'Pirate Wood', ['ship', '#78350F', '#D6A76C', '#111827']], ['arctic', 'Arctic', ['ship', '#F1F5F9', '#93C5FD', '#0284C7']], ['stealth', 'Stealth', ['ship', '#111827', '#334155', '#22D3EE']]]],
  'sugar-trail': ['Racers', [['ginger', 'Gingerbread', ['ginger', '#B45309', '#FFF8EE', 'ginger']], ['gum', 'Gumdrop', ['ginger', '#22C55E', '#14532D', 'gum']], ['lolli', 'Lollipop', ['ginger', '#F472B6', '#FFFFFF', 'lolli']], ['cupcake', 'Cupcake', ['ginger', '#FBCFE8', '#B45309', 'cupcake']]]],
  orbitfall: ['Armies and fleets', [['mechs', 'Iron Mechs', ['mech', '#475569', '#F59E0B', 'mech']], ['hover', 'Hover Tanks', ['mech', '#0F766E', '#5EEAD4', 'tank']], ['neon', 'Neon Fleet', ['mech', '#7C3AED', '#F0ABFC', 'ship']], ['miners', 'Asteroid Miners', ['mech', '#78350F', '#FDBA74', 'mech']]]],
  'bushel-bell': ['Bells and decks', [['brass', 'Brass Bell', ['bell', '#F5C46B', '#92400E']], ['silver', 'Silver Bell', ['bell', '#E5E7EB', '#475569']], ['harvest', 'Harvest Moon', ['deck', '#B45309', '#FDE68A', 'moon', '3']], ['barn', 'Red Barn', ['deck', '#991B1B', '#FFF8EE', 'heart', '5']]]],
  'homestead-harvest': ['Tractors and farms', [['red', 'Red Classic', ['tractor', '#DC2626', '#F5C46B']], ['blue', 'Vintage Blue', ['tractor', '#1D4ED8', '#E5E7EB']], ['green', 'Green Acres', ['tractor', '#16A34A', '#FDE68A']], ['golden', 'Golden Combine', ['tractor', '#CA8A04', '#1F2340']]]],
  'new-frontier': ['Towns and board', [['glass', 'Glass City', ['settle', '#F1F5F9', '#0EA5E9', '#86EFAC']], ['cabin', 'Log Cabin', ['settle', '#92400E', '#451A03', '#4ADE80']], ['solar', 'Solar Village', ['settle', '#FEF3C7', '#16A34A', '#FDE68A']], ['desert', 'Desert Dusk', ['settle', '#FDBA74', '#9A3412', '#FCA5A5']]]],
  spellwake: ['Sleeves and playmats', [['arcane', 'Arcane Sleeves', ['sleeve', '#312E81', '#C4B5FD', 'spark']], ['dragonfire', 'Dragonfire', ['sleeve', '#7F1D1D', '#FCA5A5', 'flame']], ['grove', 'Grove Ward', ['sleeve', '#064E3B', '#6EE7B7', 'shield']], ['foil', 'Foil Gold', ['sleeve', '#1F2340', '#F5C46B', 'star']]]],
  'rebound-rush': ['Pawns', [['helmet', 'Racing Helmet', ['racepawn', '#DC2626', '#1F2340', 'helmet']], ['rocket', 'Rocket', ['racepawn', '#E5E7EB', '#1D4ED8', 'rocket']], ['knight', 'Knight', ['racepawn', '#F5C46B', '#78350F', 'knight']], ['flag', 'Green Flag', ['racepawn', '#22C55E', '#14532D', 'helmet']]]],
  tantrum: ['Card decks', [['flare', 'Flare', ['deck', '#EA580C', '#FED7AA', 'flame', '3']], ['storm', 'Thunderhead', ['deck', '#1E293B', '#FDE68A', 'bolt', '7']], ['candy', 'Sour Candy', ['deck', '#DB2777', '#FCE7F3', 'heart', '1']], ['ice', 'Cool Down', ['deck', '#0369A1', '#E0F2FE', 'snow', '10']]]],
  'living-room-live': ['Stage and mic', [['spot', 'Spotlight', ['mic', '#1F2340', '#F5C46B']], ['neon', 'Neon Stage', ['mic', '#312E81', '#F0ABFC']], ['retro', 'Retro Mic', ['mic', '#7C2D12', '#FDE68A']], ['gold', 'Golden Mic', ['mic', '#111827', '#F59E0B']]]],
};
const GAME_UNLOCKS = [{ free: true }, { level: 7 }, { level: 16 }, { points: 500 }, { quest: true }, { level: 24 }, { event: 'winter-fest' }, { goal: true }, { points: 700 }, { level: 32 }];
Object.entries(GAME_ITEMS).forEach(([gameId, [kind, items]], gi) => {
  items.forEach(([id, name, art], i) => {
    const unlock = i === 0 ? { free: true } : GAME_UNLOCKS[1 + ((gi * 3 + i) % (GAME_UNLOCKS.length - 1))];
    add(`game-${gameId}`, 'games', id, name, unlock, { t: art[0], a: art.slice(1) }, { gameId, kind });
  });
});

// Prize Counter chip bundles: points turn into Paper Moon chips (never back).
const CHIP_BUNDLES = [
  { id: 'chips:5000', name: '5,000 chips', chips: 5000, points: 250 },
  { id: 'chips:25000', name: '25,000 chips', chips: 25000, points: 1000 },
];

const COSMETICS = C;
const ALL_ITEMS = [...AVATARS, ...FRAMES, ...TITLES, ...COSMETICS];
const ITEM = new Map(ALL_ITEMS.map((i) => [i.id, i]));

module.exports = {
  xpToNext, levelPoints, XP, AVATARS, FRAMES, BADGES, EVENT_BADGE, TITLES, EVENTS, DAILY_QUESTS, WEEKLY_QUESTS, DAILY_COUNT, WEEKLY_COUNT,
  RANK_REWARDS, STREAK_MILESTONES, familyGoalTarget, FAMILY_GOAL_REWARD, COSMETICS, CHIP_BUNDLES, ALL_ITEMS, ITEM, GAME_ITEMS,
};

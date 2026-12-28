// Family feed (docs/TOURNAMENTS.md): good news only (cups, level-ups, new rank tiers, gold badges, family records,
// streaks, first wins) with six fixed reactions and no typing. Parents can hide a kid's posts or reactions.
import { icon, cupSvg } from './cups.js';

let C = null; // { S, api, esc, av, go, toast, show, renderTop }
export function initFeed(ctx) { C = ctx; }

const REACT = {
  love: ['❤️', 'Love'], cheer: ['👏', 'Cheer'], fire: ['🔥', 'Fire'], ha: ['😂', 'Ha'], wow: ['😮', 'Wow'], gg: ['🤝', 'GG'],
};
const FILTERS = [['all', 'Everything', 'heart'], ['cups', 'Tournaments', 'trophy'], ['levels', 'Level-ups', 'star'], ['ranks', 'New ranks', 'trophy'], ['badges', 'Badges', 'shield'], ['records', 'High scores', 'bolt'], ['wins', 'Wins and streaks', 'check']];
const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
const esc = (v) => C.esc(v);

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return new Date(ms).toLocaleDateString(undefined, { weekday: 'long' });
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Unread count for the nav badge. */
export async function feedUnread() {
  if (!C?.S.me) return 0;
  try { C.S.feedUnread = (await C.api('GET', '/feed/unread')).unread; } catch { C.S.feedUnread = 0; }
  return C.S.feedUnread;
}

// One post: who, what, and a picture that fits the kind.
function body(p) {
  const d = p.data || {};
  const who = p.user ? `<b>${esc(p.user.name)}</b>` : '';
  switch (p.kind) {
    case 'cup':
    case 'table-cup':
      return {
        title: `<b>${esc(d.winner)}</b> won <b>${esc(d.name)}</b>`,
        sub: [d.game, `${d.players} players`, p.kind === 'table-cup' ? (d.place || 'At the table') : 'Online cup'].filter(Boolean).map(esc).join(' · '),
        art: `<div class="fd-art cup">${cupSvg(3, 64)}<div class="fd-podium">${(d.podium || []).map((x) => `<span class="fd-pl p${x.place}">${x.place === 1 ? '1st' : x.place === 2 ? '2nd' : '3rd'} <b>${esc(x.name)}</b></span>`).join('')}</div><span class="fd-pts">${icon('moon', 14, '#B45309', 2.4)}+${fmtN(d.prize)}</span></div>`,
        link: d.cupId ? `/cups/${d.cupId}` : null,
      };
    case 'cup-open':
      return {
        title: `${who} opened <b>${esc(d.name)}</b>`,
        sub: [d.game, d.mode === 'table' ? 'At the table' : 'Online cup', `${d.size} spots`].filter(Boolean).map(esc).join(' · '),
        art: '', link: d.cupId ? `/cups/${d.cupId}` : null, cta: 'Open',
      };
    case 'level':
      return { title: `${who} reached <b>level ${esc(d.level)}</b>`, sub: 'From playing games with the family', art: `<div class="fd-art level"><span class="fd-lv">${esc(d.level)}</span><span>LEVEL UP</span></div>` };
    case 'rank': {
      const pic = matchMedia('(prefers-reduced-motion: reduce)').matches ? d.still : d.icon;
      return { title: `${who} reached <b>${esc(d.tier)}</b> in <b>${esc(d.game)}</b>`, sub: 'New rank', art: `<div class="fd-art rank"><img src="${esc(pic)}" alt="" width="132" height="132" loading="lazy"><span class="fd-big">${esc(d.tier)}</span></div>` };
    }
    case 'badge':
      return { title: `${who} earned the gold <b>${esc(d.name)}</b> badge`, sub: 'Gold badge', art: `<div class="fd-art badge">${icon('shield', 44, '#B45309', 2)}<b>${esc(d.name)}</b></div>` };
    case 'record':
      return {
        title: `${who} set a family record in <b>${esc(d.game)}</b>`,
        sub: `${esc(d.label || 'Score')}: <b>${fmtN(d.score)}</b>${d.old != null ? ` (old record ${fmtN(d.old)}${d.oldBy ? ` by ${esc(d.oldBy)}` : ''})` : ''}`,
        art: `<div class="fd-art record"><span class="fd-big">${fmtN(d.score)}</span><span>NEW HIGH SCORE</span></div>`,
      };
    case 'streak':
      return { title: `${who} won <b>${esc(d.run)} in a row</b> in ${esc(d.game)}`, sub: 'Win streak', art: `<div class="fd-art streak">${icon('bolt', 36, '#fff')}<span class="fd-big">${esc(d.run)}</span></div>` };
    case 'first-win':
      return { title: `${who} won their first game of <b>${esc(d.game)}</b>`, sub: 'First win', art: '' };
    default:
      return { title: who, sub: '', art: '' };
  }
}

function postHtml(p, canReact) {
  const b = body(p);
  const user = p.user ? C.av(p.user, 44) : `<span class="fd-cupav">${cupSvg(3, 44)}</span>`;
  const reacts = Object.entries(REACT).map(([k, [e, label]]) => {
    const n = p.counts[k] || 0; const on = p.mine.includes(k);
    return `<button type="button" class="fd-r${on ? ' on' : ''}" data-act="react" data-id="${p.id}" data-r="${k}" aria-pressed="${on}" aria-label="${label}${n ? `, ${n}` : ''}"${canReact ? '' : ' disabled'}><span aria-hidden="true">${e}</span>${n ? `<span class="n">${n}</span>` : ''}</button>`;
  }).join('');
  return `<article class="card fd-post" id="post${p.id}">
    <div class="fd-head">${user}<div class="spacer" style="min-width:0"><div class="fd-title">${b.title}</div><div class="tiny muted">${b.sub ? `${b.sub} · ` : ''}${ago(p.at)}${p.relative ? ' · relatives' : ''}</div></div>
      ${p.canHide ? `<button type="button" class="btn link tiny fd-hide" data-act="hide" data-id="${p.id}">Hide</button>` : ''}</div>
    ${b.art || ''}
    <div class="fd-foot"><div class="fd-rs" role="group" aria-label="Reactions">${reacts}</div>${b.link ? `<a class="btn sm soft" href="${b.link}">${b.cta || 'See the cup'}</a>` : ''}</div>
  </article>`;
}

export async function pageFeed() {
  const q = new URLSearchParams(location.search);
  const kind = q.get('kind') || 'all';
  const scope = q.get('scope') || 'all';
  const [d, cups, kids] = await Promise.all([
    C.api('GET', `/feed?kind=${encodeURIComponent(kind)}&scope=${encodeURIComponent(scope)}`),
    C.api('GET', '/cups').catch(() => ({ cups: [] })),
    C.S.me.role === 'parent' ? C.api('GET', '/feed/kids').catch(() => ({ kids: [] })) : Promise.resolve({ kids: [] }),
  ]);
  C.S.feedUnread = 0;
  C.renderTop();
  let posts = d.posts;
  const link = (k, s) => `/feed?${new URLSearchParams({ ...(k !== 'all' ? { kind: k } : {}), ...(s !== 'all' ? { scope: s } : {}) })}`.replace(/\?$/, '');
  const filters = FILTERS.map(([k, l, ic]) => `<a class="fd-filter${k === kind ? ' on' : ''}" href="${link(k, scope)}"${k === kind ? ' aria-current="page"' : ''}>${icon(ic, 18)}<span class="spacer">${l}</span><span class="n">${d.counts[k] || 0}</span></a>`).join('');
  const scopes = [['all', 'Everyone'], ['family', 'Our family'], ['relatives', 'Relatives']].map(([k, l]) => `<a href="${link(kind, k)}" class="${k === scope ? 'on' : ''}"${k === scope ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  const upNext = cups.cups.filter((c) => c.status === 'signup' || c.status === 'running').slice(0, 3);
  const kidsCard = kids.kids.length ? `<div class="card"><h2 style="font-size:17px">Kids in the feed</h2><p class="tiny muted" style="margin:4px 0 10px">Turn off a kid's posts or reactions. Only parents see this.</p>
    ${kids.kids.map((k) => `<div class="fd-kid">${C.av(k, 30)}<b class="spacer">${esc(k.name)}</b>
      <label class="check tiny"><input type="checkbox" data-change="kid" data-id="${k.id}" data-f="posts"${k.posts ? ' checked' : ''}>Posts</label>
      <label class="check tiny"><input type="checkbox" data-change="kid" data-id="${k.id}" data-f="reactions"${k.reactions ? ' checked' : ''}>Reactions</label></div>`).join('')}</div>` : '';
  const list = () => (posts.length ? posts.map((p) => postHtml(p, d.canReact)).join('') : `<div class="card"><p class="muted" style="margin:0">${kind === 'all' ? 'Nothing yet. Play a game: level-ups, new ranks, gold badges, records and cup wins show up here.' : 'Nothing here yet.'}</p></div>`);
  C.show(`<div class="section-head"><div><h1 style="font-size:36px">Family feed</h1><p class="muted" style="margin:4px 0 0">Good news from the family. Tap a reaction to cheer someone on.</p></div><nav class="cup-tabs" aria-label="Whose posts">${scopes}</nav></div>
    <div class="fd-cols">
      <nav class="fd-filters card" aria-label="Show">${filters}</nav>
      <div class="stack fd-list" id="fdList">${list()}${posts.length >= 30 ? '<button class="btn soft" data-act="more" id="fdMore">Show older</button>' : ''}</div>
      <aside class="stack fd-side">
        ${upNext.length ? `<div class="card"><h2 style="font-size:17px">Up next</h2><div class="stack" style="gap:10px;margin-top:10px">${upNext.map((c) => `<a class="fd-next" href="/cups/${c.id}">${cupSvg(3, 30)}<div class="spacer"><b>${esc(c.name)}</b><div class="tiny muted">${esc(c.gameName)} · ${c.status === 'running' ? 'live now' : `${c.count} of ${c.size} in`}</div></div></a>`).join('')}</div></div>` : ''}
        <div class="card cup-tip">${icon('heart', 22, '#0F766E')}<div class="small"><b>Kind by design.</b> Only good news is posted, never losses or chip counts. Reactions are the six buttons, no typing.${d.canReact ? '' : ' <b>Reactions are off for you.</b>'}</div></div>
        ${kidsCard}
      </aside>
    </div>`, {
    react: async (el) => {
      const r = await C.api('POST', `/feed/${el.dataset.id}/react`, { reaction: el.dataset.r });
      const p = posts.find((x) => x.id === Number(el.dataset.id));
      if (!p) return;
      p.counts = r.counts; p.mine = r.mine;
      document.getElementById(`post${p.id}`).outerHTML = postHtml(p, d.canReact);
    },
    hide: async (el) => {
      if (!el.dataset.armed) { el.dataset.armed = '1'; el.textContent = 'Tap again to hide'; setTimeout(() => { if (el.isConnected) { delete el.dataset.armed; el.textContent = 'Hide'; } }, 4000); return; }
      await C.api('POST', `/feed/${el.dataset.id}/hide`, {});
      posts = posts.filter((x) => x.id !== Number(el.dataset.id));
      document.getElementById(`post${el.dataset.id}`)?.remove();
      C.toast('Hidden from the feed.');
    },
    more: async (el) => {
      const last = posts[posts.length - 1];
      const r = await C.api('GET', `/feed?kind=${encodeURIComponent(kind)}&scope=${encodeURIComponent(scope)}&before=${last.id}`);
      posts = posts.concat(r.posts);
      el.insertAdjacentHTML('beforebegin', r.posts.map((p) => postHtml(p, d.canReact)).join(''));
      if (r.posts.length < 30) el.remove();
    },
    kid: async (el) => {
      const row = el.closest('.fd-kid');
      const val = (f) => row.querySelector(`[data-f="${f}"]`).checked;
      await C.api('POST', `/feed/kids/${el.dataset.id}`, { posts: val('posts'), reactions: val('reactions') });
      C.toast('Saved.');
    },
  });
}

// People: relatives (linked families), the Players page and who's at each game's tables.
//   - Family page "Relatives": linked families, relative invites, link requests (server/relatives.js)
//   - /relatives/<token>: the invite link a cousin opens
//   - /players: everyone on the site, with tabs (online, in a lobby, played with, relatives...)
//   - Lobbies: "Tables open now" on the library, "In the lobby" on each game card, the game page's Lobby
import { rankIcon } from './ranks.js';

let C; // helpers from app.js: S, api, emit, show, esc, av, go, toast, copy, swatches, pickColor, boot, addFriendSlot, refreshFriends

export function initPeople(ctx) { C = ctx; }

const esc = (v) => C.esc(v);
const OTHER = 'Other';
const TAG_CLASS = { Grandparents: 'grand', Grandkids: 'grand' };

/** The coloured relation pill: "Your family", "Cousins", "Friend". */
export function relTag(p) {
  if (!p?.tag || p.relation === 'me' || p.relation === 'none') return '';
  const kind = p.relation === 'family' ? 'family' : p.relation === 'friend' ? 'friend' : TAG_CLASS[p.tag] || 'relative';
  return `<span class="rel-tag ${kind}">${esc(p.tag)}</span>`;
}
const famPill = (name) => `<span class="rel-tag fam">${esc(name)}</span>`;
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const dot = (status) => (['online', 'lobby', 'playing', 'watching'].includes(status) ? ' on' : status === 'away' ? ' away' : '');
const avDot = (p, size = 44) => `<span class="pl-av${dot(p.presence?.status)}">${C.av(p, size)}</span>`;
const stack = (people, size = 30) => `<span class="av-stack">${people.map((p) => `<span title="${esc(p.name)}">${C.av(p, size)}</span>`).join('')}</span>`;

// ======================================================================
// Family page: Relatives
// ======================================================================
const relState = { lastLink: null, mode: 'new', tag: 'Cousins', armed: null };

/** Fetch what the Family page's Relatives section needs. */
export async function loadRelatives() {
  try { return await C.api('GET', '/family/relatives'); } catch { return null; }
}

export function relativesMain(rel, parent) {
  if (!rel) return '';
  const linkRow = (l) => `<div class="rel-row">
    ${stack(l.members.slice(0, 6), 40)}
    <div style="flex:1 1 220px;min-width:0"><div class="row" style="gap:8px"><span class="rel-name">${esc(l.name)}</span>${relTag({ relation: 'relative', tag: l.tag })}</div>
      <div class="tiny muted">${esc(l.members.map((m) => m.name).join(', '))} · linked ${C.relDate(l.createdAt)}${l.createdBy ? ` by ${esc(l.createdBy)}` : ''}${l.kids ? '' : ' · grown-ups only'}</div></div>
    ${parent ? `<details class="rel-edit"><summary class="btn sm soft">Change tag</summary>
      <form class="row" data-submit="relTag" style="margin-top:8px;gap:6px"><input type="hidden" name="familyId" value="${l.familyId}">
        <label class="sr-only" for="tag-${l.familyId}">What you call the ${esc(l.name)} family</label>
        <input id="tag-${l.familyId}" name="tag" value="${esc(l.tag)}" maxlength="30" required style="width:170px"><button class="btn sm primary" type="submit">Save</button></form></details>
      <button class="btn link small danger" data-act="relUnlink" data-id="${l.familyId}" data-name="${esc(l.name)}">${relState.armed === l.familyId ? 'Tap again to unlink' : 'Unlink'}</button>` : ''}
  </div>`;
  const inviteRow = (i) => `<div class="rel-row pending">
    <span class="av" style="width:40px;height:40px;background:#C9B999">?</span>
    <div style="flex:1 1 220px;min-width:0"><div class="row" style="gap:8px"><span class="rel-name">${esc(i.name)}</span>${relTag({ relation: 'relative', tag: i.tag })}<span class="rel-tag wait">${i.targetFamily ? `Waiting for the ${esc(i.targetFamily.name)} family` : 'Invite waiting'}</span></div>
      <div class="tiny muted">${i.contact ? `For ${esc(i.contact)} · ` : ''}sent ${C.relDate(i.createdAt)}${i.invitedBy ? ` by ${esc(i.invitedBy)}` : ''} · link works until ${new Date(i.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</div></div>
    <button class="btn sm soft" data-act="relCopy" data-token="${esc(i.token)}">Copy link</button>
    <button class="btn link small danger" data-act="relCancel" data-token="${esc(i.token)}">Cancel</button>
  </div>`;
  const requestRow = (r) => `<div class="rel-row request">
    ${stack(r.fromFamily.members.slice(0, 6), 40)}
    <div style="flex:1 1 220px;min-width:0"><div class="row" style="gap:8px"><span class="rel-name">The ${esc(r.fromFamily.name)} family wants to link</span></div>
      <div class="tiny muted">${r.invitedBy ? `${esc(r.invitedBy)} sent it` : 'Sent'} ${C.relDate(r.createdAt)}. They call you ${esc(r.theirTag)}; you'd see them as ${esc(r.tag)}.${r.kids ? '' : ' Grown-ups only.'}</div></div>
    ${parent ? `<button class="btn sm primary" data-act="relAccept" data-token="${esc(r.token)}" data-name="${esc(r.fromFamily.name)}">Link families</button>
      <button class="btn sm soft" data-act="relCancel" data-token="${esc(r.token)}">Not now</button>` : '<span class="tiny muted" style="font-weight:800">A parent can accept</span>'}
  </div>`;
  return `<section class="card stack" id="relatives" style="gap:6px;margin-top:12px">
    <h2 style="font-size:24px">Relatives</h2>
    <p class="small muted" style="margin:0 0 6px">Families linked to yours: cousins, grandparents, aunts and uncles. Everyone in a linked family is automatically friends with everyone in yours, and so is anyone either family adds later.</p>
    ${rel.requests.map(requestRow).join('')}
    ${rel.links.length ? rel.links.map(linkRow).join('') : '<p class="muted" style="margin:0">No linked families yet.' + (parent ? ' Use Invite relatives to send the first one.' : ' A parent can invite relatives.') + '</p>'}
    ${parent ? rel.invites.map(inviteRow).join('') : ''}
  </section>`;
}

export function relativesForm(rel) {
  if (!rel) return '';
  const tags = [...rel.tags, OTHER];
  const isOther = !rel.tags.includes(relState.tag);
  return `<form class="card stack" data-submit="relInvite" id="inviteRelatives">
    <h2>Invite relatives</h2>
    <p class="small muted" style="margin:0">Cousins, grandparents, aunts and uncles get their own family here, linked to yours.</p>
    <label class="field">Who are you inviting?<input name="name" placeholder="e.g. Jenna Bennett" maxlength="40" required></label>
    <label class="field">Their email or phone (for your notes)<input name="contact" maxlength="120" placeholder="Where you'll send the link"></label>
    <fieldset class="chips"><legend>How are they related?</legend>
      ${tags.map((t) => `<label class="chip"><input type="radio" name="tagPick" value="${esc(t)}" data-change="relPickTag" ${(t === OTHER ? isOther : t === relState.tag) ? 'checked' : ''}><span>${t === OTHER ? '+ Other…' : esc(t)}</span></label>`).join('')}
    </fieldset>
    ${isOther ? `<label class="field">Your word for them<input name="tagOther" maxlength="30" placeholder="e.g. Second cousins" required value="${relState.tag === OTHER ? '' : esc(relState.tag)}"></label>` : ''}
    <fieldset class="opts"><legend>Do they already play here?</legend>
      <label class="opt"><input type="radio" name="mode" value="new" data-change="relMode" ${relState.mode === 'new' ? 'checked' : ''}><span><b>No, they'll start their own family</b><span class="tiny muted">The invite link walks them through it.</span></span></label>
      <label class="opt"><input type="radio" name="mode" value="link" data-change="relMode" ${relState.mode === 'link' ? 'checked' : ''} ${rel.families.length ? '' : 'disabled'}><span><b>Yes, link the family they already have</b><span class="tiny muted">${rel.families.length ? 'One of their parents accepts.' : 'No other families on the site yet.'}</span></span></label>
    </fieldset>
    ${relState.mode === 'link' && rel.families.length ? `<label class="field">Their family<select name="targetFamilyId" required>${rel.families.map((f) => `<option value="${f.id}" ${String(f.id) === String(relState.target) ? 'selected' : ''}>${esc(f.name)} (${plural(f.members, 'member')})</option>`).join('')}</select></label>` : ''}
    <label class="check"><input type="checkbox" name="kids" checked> Include kids' accounts in the auto-friending</label>
    <p class="tiny muted" style="margin:0">When they accept, everyone in both families becomes friends.</p>
    <p class="form-error" role="alert"></p>
    <button class="btn primary" type="submit">${relState.mode === 'link' ? 'Send link request' : 'Make invite link'}</button>
    ${relState.lastLink ? `<div class="link-out" id="relativeLink">${esc(relState.lastLink)}</div><button type="button" class="btn sm soft" data-act="copyText" data-text="${esc(relState.lastLink)}">Copy link</button>
      <p class="tiny muted" style="margin:0">Send this link by text or email. It works once and lasts 14 days.</p>` : ''}
  </form>`;
}

/** Handlers for the Relatives section; reload re-renders the Family page. */
export function relativesHandlers(reload) {
  return {
    relPickTag: (el) => { relState.tag = el.value; reload(); },
    relMode: (el) => { relState.mode = el.value; reload(); },
    relInvite: async (f) => {
      const tag = f.tagPick === OTHER ? String(f.tagOther || '').trim() : f.tagPick;
      const body = { name: f.name, contact: f.contact, tag, kids: !!f.kids };
      if (relState.mode === 'link') body.targetFamilyId = Number(f.targetFamilyId);
      const r = await C.api('POST', '/family/relatives/invites', body);
      if (relState.mode === 'link') { relState.lastLink = null; C.toast('Link request sent. One of their parents can accept it on their Family page.'); }
      else relState.lastLink = location.origin + r.path;
      relState.tag = 'Cousins';
      await reload();
      if (relState.lastLink) document.getElementById('relativeLink')?.scrollIntoView({ block: 'center' });
    },
    relCopy: (el) => C.copy(`${location.origin}/relatives/${el.dataset.token}`),
    relCancel: async (el) => { await C.api('DELETE', `/family/relatives/invites/${el.dataset.token}`); await reload(); },
    relAccept: async (el) => {
      await C.api('POST', `/relatives/${el.dataset.token}/link`, {});
      C.toast(`Linked with the ${esc(el.dataset.name)} family. Everyone's friends now.`);
      C.refreshFriends(); await reload();
    },
    relTag: async (f) => { await C.api('PATCH', `/family/relatives/${f.familyId}`, { tag: f.tag }); C.toast('Saved.', { ms: 2500 }); await reload(); },
    relUnlink: async (el) => {
      const id = Number(el.dataset.id);
      if (relState.armed !== id) { relState.armed = id; el.textContent = 'Tap again to unlink'; setTimeout(() => { if (relState.armed === id) relState.armed = null; }, 5000); return; }
      relState.armed = null;
      await C.api('DELETE', `/family/relatives/${id}`);
      C.toast(`Unlinked from the ${esc(el.dataset.name)} family. Friends people added by hand stay friends.`);
      C.refreshFriends(); await reload();
    },
  };
}

// ======================================================================
// /relatives/<token>: what the cousin sees
// ======================================================================
/** /family?link=<familyId>: open Invite relatives on "link the family they already have". */
export function presetLink(familyId) { relState.mode = 'link'; relState.target = familyId; }

export async function pageRelativeInvite(token, mode = 'new') {
  let inv;
  try { inv = await C.api('GET', `/relatives/${encodeURIComponent(token)}`); } catch (e) {
    C.show(`<div class="auth"><div class="card"><h1 style="font-size:28px">Invite not found</h1><p>${esc(e.message)}</p><a class="btn primary" href="/">Go to the sign-in page</a></div></div>`);
    return;
  }
  const S = C.S;
  const from = inv.fromFamily;
  const who = inv.invitedBy || `The ${from.name} family`;
  if (inv.targetFamily) mode = 'link';
  const side = `<aside class="side stack">
    <div class="card stack" style="gap:10px"><div class="eyebrow">You'll be friends with</div>
      <div class="row" style="justify-content:space-between"><h2 style="font-size:20px">${esc(from.name)} family</h2><span class="rel-tag fam">${plural(from.members.length, 'player')}</span></div>
      ${from.members.map((m) => `<div class="row" style="gap:10px">${C.av(m, 36)}<div><div style="font-weight:800">${esc(m.name)}</div><div class="tiny muted">${m.role === 'kid' ? 'Kid' : m.role === 'parent' ? 'Parent' : 'Player'}</div></div></div>`).join('')}
    </div>
    <div class="card stack rel-explain"><b>What linking means</b><ul>
      <li>Everyone in both families is friends${inv.kids ? ', kids included' : ' (grown-ups; kids can still add each other)'}.</li>
      <li>Anyone either family adds later is friended too.</li>
      <li>They see you as ${esc(inv.tag)}. You'll see them as ${esc(inv.tagBack)}, and can change it.</li>
      <li>Either family's parents can unlink later.</li></ul></div>
  </aside>`;
  const head = `<span class="rel-tag ${TAG_CLASS[inv.tag] || 'relative'}" style="align-self:flex-start;font-size:13px;padding:5px 12px">Invited as ${esc(inv.tag)}</span>
    <h1 style="font-size:34px;line-height:1.15">${esc(who)} invited ${inv.targetFamily ? `the ${esc(inv.targetFamily.name)} family` : 'your family'} to play with the ${esc(from.name)} family</h1>`;
  let body;
  if (S.me) {
    const parent = S.me.role === 'parent';
    const own = S.me.familyId === from.id;
    body = own ? '<p>This invite came from your own family. Send the link to your relatives.</p><a class="btn primary" href="/family">Back to Family</a>'
      : !parent ? `<p>Only a parent can link families. Ask a parent in the ${esc(S.family?.name || 'your')} family to open this link.</p><a class="btn soft" href="/">Go to the library</a>`
        : `<p class="muted" style="margin:0">You're signed in as ${esc(S.me.name)} (${esc(S.family?.name || '')} family). Linking keeps both families as they are, just connected.</p>
        <form class="stack" data-submit="link"><label class="field">What you'll call them<input name="tagBack" value="${esc(inv.tagBack)}" maxlength="30" required></label>
          <p class="form-error" role="alert"></p>
          <div class="row"><button class="btn primary" type="submit">Link the ${esc(S.family?.name || 'two')} and ${esc(from.name)} families</button><a class="btn link" href="/">Not now</a></div></form>`;
  } else {
    const tabs = inv.targetFamily ? '' : `<div class="opts two" role="radiogroup" aria-label="How to join">
      <button type="button" role="radio" aria-checked="${mode === 'new'}" class="opt-btn" data-act="mode" data-mode="new"><b>Start our family here</b><span class="tiny muted">New here. You'll be the parent and can add your kids.</span></button>
      <button type="button" role="radio" aria-checked="${mode === 'link'}" class="opt-btn" data-act="mode" data-mode="link"><b>We already play here</b><span class="tiny muted">Sign in and link your family.</span></button></div>`;
    const lastWord = (inv.name.trim().split(/\s+/).slice(1).pop() || '');
    body = `<p class="muted" style="margin:0">Hi ${esc(inv.name.split(/\s+/)[0])}. ${mode === 'new' ? 'Set up your family here and everyone in both families becomes friends: you\'ll see who\'s online, jump into each other\'s tables and climb the same leaderboards.' : 'Sign in as a parent of your family to link it.'}</p>
      ${tabs}
      ${mode === 'new' ? `<form class="stack" data-submit="newFamily">
        <label class="field">Family name<input name="familyName" value="${esc(lastWord)}" maxlength="60" required placeholder="e.g. Bennett"></label>
        <label class="field">Your name<input name="name" value="${esc(inv.name.split(/\s+/)[0])}" maxlength="30" required></label>
        <span style="font-weight:800">Pick a colour</span>${C.swatches(S.colors[1] || S.colors[0])}
        <label class="field">Email<input type="email" name="email" autocomplete="email" required></label>
        <label class="field">Password (8 or more characters)<input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
        <label class="field">What you'll call them<input name="tagBack" value="${esc(inv.tagBack)}" maxlength="30" required></label>
        <p class="tiny muted" style="margin:0">You can add your kids on your Family page right after.</p>
        <p class="form-error" role="alert"></p>
        <button class="btn primary" type="submit">Create our family and accept</button></form>`
      : `<form class="stack" data-submit="signIn">
        <label class="field">Email<input type="email" name="email" autocomplete="email" required></label>
        <label class="field">Password<input type="password" name="password" autocomplete="current-password" required></label>
        <p class="form-error" role="alert"></p>
        <button class="btn primary" type="submit">Sign in to link</button></form>`}`;
  }
  C.show(`<div class="rel-invite split" style="max-width:1100px;margin:12px auto">
    <div class="main card stack" style="padding:30px;gap:16px">${head}${body}</div>${side}</div>`, {
    pickColor: C.pickColor,
    mode: (el) => pageRelativeInvite(token, el.dataset.mode),
    newFamily: async (f) => {
      await C.api('POST', `/relatives/${encodeURIComponent(token)}/new-family`, f);
      await C.boot('/family');
      C.toast(`Welcome! You're linked with the ${esc(from.name)} family. Add your kids here.`, { ms: 8000 });
    },
    signIn: async (f) => {
      await C.api('POST', '/login', { email: f.email, password: f.password });
      await C.boot(location.pathname);
    },
    link: async (f) => {
      await C.api('POST', `/relatives/${encodeURIComponent(token)}/link`, { tagBack: f.tagBack });
      C.refreshFriends();
      C.go('/family');
      C.toast(`Linked with the ${esc(from.name)} family. Everyone's friends now.`, { ms: 6000 });
    },
  });
}

// ======================================================================
// /players: everyone, with tabs
// ======================================================================
const PL = { tab: null, q: '', players: [], timer: null };
const TABS = [
  ['online', 'Online now', (p) => p.relation !== 'me' && p.presence && p.presence.status !== 'offline', 'Everyone signed in right now, friends or not. Tap + Add friend on anyone.'],
  ['lobby', 'In a lobby', (p) => p.presence?.status === 'lobby', 'People sitting at a table waiting for players. Join straight in, even if you aren\'t friends yet (unless the host made it friends only).'],
  ['recent', 'Played with', (p) => !!p.playedWith, 'Everyone you shared a table with in the last 30 days.'],
  ['relatives', 'Relatives', (p) => p.relation === 'relative', 'Families linked to yours. You\'re already friends with all of them.'],
  ['friends', 'Friends', (p) => ['family', 'relative', 'friend'].includes(p.relation), 'Your family, linked relatives and everyone you friended.'],
  ['all', 'Everyone', (p) => p.relation !== 'me', 'Every player on the site.'],
];

function statusLine(p) {
  const pr = p.presence || { status: 'offline' };
  const seats = pr.openSeats ? ` · ${plural(pr.openSeats, 'seat')} open` : '';
  switch (pr.status) {
    case 'playing': return { cls: 'playing', text: `Playing ${esc(pr.gameName || 'a game')}` };
    case 'watching': return { cls: 'playing', text: `Watching ${esc(pr.gameName || 'a game')}` };
    case 'lobby': return { cls: 'lobby', text: `In a ${esc(pr.gameName || 'game')} lobby${seats}` };
    case 'online': return { cls: 'online', text: 'Online' };
    case 'away': return { cls: 'away', text: 'Away' };
    default: {
      const pw = p.playedWith ? ` · played ${esc(p.playedWith.game)} with you ${C.relDate(p.playedWith.at).toLowerCase()}` : '';
      return { cls: 'off', text: `${pr.lastSeen ? `Last on ${C.relDate(pr.lastSeen).toLowerCase()}` : 'Offline'}${pw}` };
    }
  }
}

function playerCard(p) {
  const pr = p.presence || {};
  const friend = ['family', 'relative', 'friend'].includes(p.relation);
  const st = statusLine(p);
  const acts = [];
  if (pr.status === 'lobby' && pr.openSeats && pr.roomCode && (friend || !pr.friendsOnly)) acts.push(`<a class="btn sm primary" href="/room/${esc(pr.roomCode)}">Join table</a>`);
  if (pr.status === 'lobby' && pr.openSeats && pr.tableId) acts.push(`<button class="btn sm primary" data-fr="jointable" data-game="${esc(pr.gameId)}" data-table="${esc(pr.tableId)}">Join table</button>`);
  if (friend && pr.status === 'playing' && pr.canWatch && pr.roomCode) acts.push(`<a class="btn sm soft" href="/room/${esc(pr.roomCode)}">Watch</a>`);
  else if (pr.status === 'playing' && pr.canWatch && pr.tableId && pr.gameId) acts.push(`<a class="btn sm soft" href="/game/${esc(pr.gameId)}/play?watch=${encodeURIComponent(pr.tableId)}">Watch</a>`);
  if (friend && pr.status && !['offline', 'playing', 'watching'].includes(pr.status) && pr.invites !== false) acts.push(`<button class="btn sm amber" data-fr="invitefriend" data-id="${p.id}">Invite to play</button>`);
  const add = friend ? '' : C.addFriendSlot(p);
  return `<article class="pl-card${pr.status === 'offline' ? ' off' : ''}">
    <a class="pl-who" href="/players/${p.id}">${avDot(p)}<span style="min-width:0"><span class="pl-name">${esc(p.name)}</span>
      <span class="pl-tags">${famPill(p.familyName)}${relTag(p)}</span></span></a>
    <p class="pl-status ${st.cls}">${st.text}</p>
    <div class="row" style="gap:8px">${acts.join('')}<span class="pl-add">${add}</span></div>
  </article>`;
}

function familiesSide(players) {
  const fams = new Map();
  for (const p of players) {
    if (!fams.has(p.familyId)) fams.set(p.familyId, { id: p.familyId, name: p.familyName, members: [], on: 0, tag: null, mine: false });
    const f = fams.get(p.familyId);
    f.members.push(p);
    if (p.presence && p.presence.status !== 'offline') f.on += 1;
    if (p.relation === 'relative') f.tag = p.tag;
    if (p.relation === 'me' || p.relation === 'family') f.mine = true;
  }
  const order = [...fams.values()].sort((a, b) => (b.mine - a.mine) || (!!b.tag - !!a.tag) || a.name.localeCompare(b.name));
  const parent = C.S.me.role === 'parent';
  return `<section class="card stack" style="gap:6px"><h2 style="font-size:22px">Families here</h2>
    ${order.map((f) => `<div class="row pl-fam" style="gap:10px">${C.av({ name: f.name, color: f.members[0]?.color || '#565B7A' }, 32)}
      <span style="flex:1;font-weight:800;min-width:0">${esc(f.name)}${f.mine ? ' <span class="tiny muted">· you</span>' : ''} ${f.tag ? relTag({ relation: 'relative', tag: f.tag }) : ''}</span>
      ${f.mine || f.tag || !parent ? `<span class="tiny" style="font-weight:800;color:${f.on ? '#166534' : 'var(--muted)'}">${f.on} on</span>` : `<a class="btn sm soft" href="/family?link=${f.id}#inviteRelatives">Link families</a>`}</div>`).join('')}
    <p class="tiny muted" style="margin:0">Linking another family friends everyone in both at once.${parent ? '' : ' Parents can do it from the Family page.'}</p>
  </section>`;
}

function renderPlayersGrid() {
  const list = PL.players;
  const term = PL.q.trim().toLowerCase();
  const tab = TABS.find((t) => t[0] === PL.tab) || TABS[0];
  const shown = list.filter(term ? (p) => p.relation !== 'me' && `${p.name} ${p.familyName}`.toLowerCase().includes(term) : tab[2]);
  const tabsEl = document.getElementById('plTabs');
  if (tabsEl) tabsEl.innerHTML = TABS.map(([id, label, fn]) => `<button type="button" role="tab" class="pl-tab" aria-selected="${!term && id === tab[0]}" data-act="plTab" data-tab="${id}">${label}<span class="n">${list.filter(fn).length}</span></button>`).join('');
  const blurb = document.getElementById('plBlurb');
  if (blurb) blurb.textContent = term ? `Players and families matching "${PL.q.trim()}".` : tab[3];
  const grid = document.getElementById('plGrid');
  if (!grid) return;
  shown.sort((a, b) => {
    const r = (p) => ({ lobby: 0, playing: 1, watching: 1, online: 2, away: 3 }[p.presence?.status] ?? 4);
    return r(a) - r(b) || a.name.localeCompare(b.name);
  });
  grid.innerHTML = shown.length ? shown.map(playerCard).join('')
    : `<p class="muted" style="margin:0">${term ? 'Nobody matches that.' : { online: 'Nobody else is online right now.', lobby: 'Nobody is waiting at a table right now. Start one from the library and invite people.', recent: 'You haven\'t played with anyone in the last 30 days.', relatives: 'No linked families yet. A parent can invite relatives from the Family page.', friends: 'No friends yet.' }[tab[0]] || 'Nobody here yet.'}</p>`;
  const side = document.getElementById('plFamilies');
  if (side) side.innerHTML = familiesSide(list);
}

async function loadPlayers() {
  const { players } = await C.api('GET', '/players');
  PL.players = players;
}

export async function pagePlayers() {
  await loadPlayers();
  const want = new URLSearchParams(location.search).get('tab');
  if (want && TABS.some((t) => t[0] === want)) PL.tab = want;
  if (!PL.tab) PL.tab = PL.players.some(TABS[0][2]) ? 'online' : 'all';
  C.show(`<div class="section-head"><div><h1 style="font-size:36px">Players</h1>
      <p class="muted" style="margin:4px 0 0">Everyone on the site. See who's around, jump into their table, or add them as a friend.</p></div>
      <div class="row"><button type="button" class="btn soft" data-fr="sharelink">Copy my friend link</button><a class="btn outline" href="/players/${C.S.me.id}">My stats</a><a class="btn outline" href="/rankings">Family rankings</a></div></div>
    <form class="pl-search" data-submit="plSearch" role="search">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#565B7A" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4"></path></svg>
      <label class="sr-only" for="plQ">Find a player or family</label>
      <input id="plQ" name="q" type="search" placeholder="Find anyone by name or family" autocomplete="off" value="${esc(PL.q)}">
    </form>
    <div id="friendRequests" class="stack pl-requests"></div>
    <div class="split" style="margin-top:4px">
      <div class="main stack" style="gap:12px">
        <div role="tablist" aria-label="Show players" class="pl-tabs" id="plTabs"></div>
        <p class="small muted" id="plBlurb" style="margin:0"></p>
        <div class="pl-grid" id="plGrid"></div>
      </div>
      <aside class="side stack">
        <div id="plFamilies"></div>
        <div class="card stack" style="gap:6px"><h2 style="font-size:20px">Who sees you</h2>
          <p class="small muted" style="margin:0">Choose whether you show as online, which game you're in, and who can invite you.</p>
          <a class="btn sm soft" href="/friends" style="align-self:flex-start">Privacy and friends list</a></div>
      </aside>
    </div>`, {
    plTab: (el) => { PL.tab = el.dataset.tab; PL.q = ''; const q = document.getElementById('plQ'); if (q) q.value = ''; renderPlayersGrid(); },
    plSearch: async (f) => { PL.q = String(f.q || ''); renderPlayersGrid(); },
  });
  document.getElementById('plQ').addEventListener('input', (e) => { PL.q = e.target.value; renderPlayersGrid(); });
  renderPlayersGrid();
  C.refreshFriends();
  clearInterval(PL.timer);
  PL.timer = setInterval(async () => {
    if (location.pathname !== '/players' || !document.getElementById('plGrid')) { clearInterval(PL.timer); return; }
    if (document.hidden) return;
    try { await loadPlayers(); renderPlayersGrid(); } catch { /* offline for a moment */ }
  }, 15000);
}

// ======================================================================
// Lobbies: who's at each game's tables
// ======================================================================
const LB = { timer: null, tables: [] };

function joinBtn(t, cls = 'btn sm primary') {
  if (t.seated) return t.kind === 'room' ? `<a class="${cls}" href="/room/${esc(t.code)}">Back to your table</a>` : '';
  if (t.status === 'playing') {
    if (!t.canWatch) return '';
    return t.kind === 'room' ? `<a class="btn sm soft" href="/room/${esc(t.code)}">Watch</a>` : t.tableId ? `<a class="btn sm soft" href="/game/${esc(t.gameId)}/play?watch=${encodeURIComponent(t.tableId)}">Watch</a>` : '';
  }
  if (!t.openSeats) return '';
  return t.kind === 'room' ? `<a class="${cls}" href="/room/${esc(t.code)}">Join table</a>`
    : `<button type="button" class="${cls}" data-fr="jointable" data-game="${esc(t.gameId)}" data-table="${esc(t.tableId)}">Join table</button>`;
}
const whoText = (t) => t.seats.map((s) => `${rankIcon(s.rank, 22)}${esc(s.name)}${s.relation === 'me' ? ' (you)' : s.tag ? ` <span class="tiny muted">(${esc(s.tag)})</span>` : ` <span class="tiny muted">(${esc(s.familyName)})</span>`}`).join(', ');
const tableTitle = (t) => `${esc(t.host?.relation === 'me' ? 'Your' : `${t.host?.name || 'Someone'}'s`)} table${t.name ? ` · ${esc(t.name)}` : ''}`;
const statePill = (t) => (t.status === 'playing' ? '<span class="rel-tag playing">Playing</span>'
  : `<span class="rel-tag open-seats">${t.openSeats ? `Waiting · ${plural(t.openSeats, 'seat')} open` : 'Full'}</span>`) + (t.access === 'friends' ? '<span class="rel-tag wait">Friends only</span>' : '');
const openSeats = (n, size) => Array.from({ length: Math.min(n || 0, 4) }, () => `<span class="seat-open" style="width:${size}px;height:${size}px" title="Open seat">+</span>`).join('');

/** Library: "Tables open now". */
function stripHtml(tables) {
  const waiting = tables.filter((t) => t.status === 'waiting' && !t.seated && t.openSeats);
  if (!waiting.length) return '';
  return `<section class="card stack lobby-strip" style="gap:12px;margin-bottom:22px">
    <div class="row" style="gap:10px"><h2>Tables open now</h2><span class="rel-tag open-seats">${plural(waiting.length, 'table')} waiting for players</span><span class="spacer"></span><a href="/players?tab=lobby" class="small" style="font-weight:800">See everyone online</a></div>
    <div class="lobby-tables">${waiting.slice(0, 6).map((t) => `<div class="lobby-table">
      <div class="row" style="gap:10px"><div style="flex:1;min-width:0"><div style="font:600 17px Fredoka,sans-serif">${esc(t.gameName)}</div><div class="tiny muted">${tableTitle(t)}${t.host?.tag && t.host.relation !== 'me' ? ` · ${esc(t.host.tag)}` : ''}</div></div></div>
      <div class="row" style="gap:6px">${t.seats.map((s) => `<span title="${esc(s.name)}">${C.av(s, 32)}</span>`).join('')}${openSeats(t.openSeats, 32)}<span class="tiny" style="font-weight:800;color:var(--teal-ink)">${plural(t.openSeats, 'seat')} open</span></div>
      <p class="tiny muted" style="margin:0">${whoText(t)}</p>
      <div class="row" style="gap:8px">${joinBtn(t)}${t.access === 'friends' ? '<span class="rel-tag wait">Friends only</span>' : ''}</div>
    </div>`).join('')}</div></section>`;
}

/** One game card's "In the lobby" box. */
function cardLobbyHtml(gameId, tables) {
  const mine = tables.filter((t) => t.gameId === gameId);
  const waiting = mine.filter((t) => t.status === 'waiting');
  const playing = mine.filter((t) => t.status === 'playing');
  const people = waiting.flatMap((t) => t.seats);
  const nPlaying = playing.reduce((n, t) => n + t.seats.length, 0);
  const best = waiting.find((t) => t.openSeats && !t.seated) || waiting.find((t) => t.seated);
  return `<div class="card-lobby"><div class="eyebrow">In the lobby${nPlaying ? ` <span class="playing-now">· ${plural(nPlaying, 'person', 'people')} playing</span>` : ''}</div>
    ${people.length ? `<div class="row" style="gap:10px;flex-wrap:nowrap">${stack(people.slice(0, 5), 30)}<span class="small" style="font-weight:800;min-width:0">${esc(people.slice(0, 3).map((p) => (p.relation === 'me' ? 'You' : p.name)).join(', '))}${people.length > 3 ? ` +${people.length - 3}` : ''}${best?.openSeats ? ` · ${plural(best.openSeats, 'seat')} open` : ''}</span></div>
      ${best ? `<div>${joinBtn(best)}</div>` : ''}`
    : '<p class="small muted" style="margin:0">Nobody waiting. Start a table and invite friends.</p>'}</div>`;
}

/** The game page's Lobby panel. */
function gamePanelHtml(gameId, tables) {
  const mine = tables.filter((t) => t.gameId === gameId);
  const people = mine.reduce((n, t) => n + t.seats.length, 0);
  return `<div class="row" style="gap:10px"><h2>Lobby</h2>${people ? `<span class="rel-tag open-seats">${plural(people, 'person', 'people')} here now</span>` : ''}</div>
    ${mine.length ? mine.map((t) => `<div class="lobby-row${t.status === 'waiting' && t.openSeats ? ' open' : ''}">
      <div class="row" style="gap:8px"><span style="font:600 18px Fredoka,sans-serif">${tableTitle(t)}</span>${statePill(t)}</div>
      <div class="lobby-seats">${t.seats.map((s) => `<div class="lobby-seat">${C.av(s, 44)}<span class="small" style="font-weight:800">${esc(s.relation === 'me' ? 'You' : s.name)}${t.host && s.id === t.host.id ? ' · host' : ''}</span>${s.relation === 'me' ? '' : relTag(s) || famPill(s.familyName)}${s.relation === 'none' ? C.addFriendSlot(s) : ''}</div>`).join('')}
        ${t.status === 'waiting' ? Array.from({ length: Math.min(t.openSeats || 0, 6) }, () => '<div class="lobby-seat"><span class="seat-open" style="width:44px;height:44px">+</span><span class="small muted" style="font-weight:800">Open seat</span></div>').join('') : ''}</div>
      <div class="row" style="gap:8px">${joinBtn(t)}</div>
    </div>`).join('') : '<p class="muted" style="margin:0">Nobody is at a table for this game right now. Start one and invite friends: they\'ll see it here and on the library.</p>'}
    <p class="tiny muted" style="margin:0">Hosts choose whether their table is open to everyone or friends only.</p>`;
}

export function paintLobbies() {
  const strip = document.getElementById('lobbyStrip');
  if (strip) strip.innerHTML = stripHtml(LB.tables);
  for (const el of document.querySelectorAll('[data-lobby-for]')) el.innerHTML = cardLobbyHtml(el.dataset.lobbyFor, LB.tables);
  const panel = document.getElementById('gameLobby');
  if (panel) panel.innerHTML = gamePanelHtml(panel.dataset.game, LB.tables);
}

/** Fill the lobby spots on the current page and keep them fresh while it's open. */
export async function mountLobbies(gameId = null) {
  const q = gameId ? `?game=${encodeURIComponent(gameId)}` : '';
  const load = async () => {
    try { LB.tables = (await C.api('GET', `/lobbies${q}`)).tables; } catch { return; }
    paintLobbies();
  };
  clearInterval(LB.timer);
  await load();
  const path = location.pathname;
  LB.timer = setInterval(() => {
    if (location.pathname !== path) { clearInterval(LB.timer); return; }
    if (!document.hidden) load();
  }, 10000);
}

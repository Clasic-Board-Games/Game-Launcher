// Admin panel: link families and make players friends with nobody approving it.
// The Families and Players pages (admin.js) draw the pieces exported here; the API is server/admin-links.js.
let A; // helpers from admin.js: { S, api, esc, av, n, ago, toast, openDialog, closeDialog, reload }
export function initLinks(helpers) { A = helpers; A.S.sel = new Set(); A.S.conn = { links: [], asks: [], friendships: [], log: [], tags: [], reverse: {} }; }

const conn = () => A.S.conn;
const fam = (id) => A.S.families.find((f) => f.id === id);
const plural = (k, one, many = `${one}s`) => `${A.n(k)} ${k === 1 ? one : many}`;
const listNames = (x) => (x.length < 2 ? x.join('') : `${x.slice(0, -1).join(', ')} and ${x.at(-1)}`);
const active = (u) => u.status === 'active' && !u.disabled;
const canPick = (u) => active(u) && u.role !== 'guest';
const linkOf = (links, x, y) => links.find((l) => (l.a === x && l.b === y) || (l.a === y && l.b === x));
/** What family x calls the other side of a link. */
const tagOf = (l, x) => (l.a === x ? l.tagA : l.tagB);
const pairKey = (x, y) => (x < y ? `${x}-${y}` : `${y}-${x}`);

export async function loadConnections() {
  const c = await A.api('GET', '/connections');
  c.byPair = new Map(c.friendships.map((f) => [pairKey(f.a, f.b), f.status]));
  A.S.conn = c;
  for (const id of A.S.sel) { const u = A.S.users.find((x) => x.id === id); if (!u || !canPick(u)) A.S.sel.delete(id); }
}

/** 'family' | 'linked' | 'friend' | 'pending' | 'guest' | 'none': the same rules the server uses. */
function relation(u, v, links = conn().links) {
  if (u.family.id === v.family.id) return 'family';
  const l = linkOf(links, u.family.id, v.family.id);
  if (l && u.role !== 'guest' && v.role !== 'guest' && (l.kids || (u.role !== 'kid' && v.role !== 'kid'))) return 'linked';
  const st = conn().byPair?.get(pairKey(u.id, v.id));
  if (st === 'accepted') return 'friend';
  if (u.role === 'guest' || v.role === 'guest') return 'guest';
  return st === 'pending' ? 'pending' : 'none';
}
const isFriends = (r) => r === 'family' || r === 'linked' || r === 'friend';

// ---------- Families page ----------
export function familyLinks(f) {
  const { esc } = A;
  const asks = conn().asks.filter((q) => q.to === f.id && fam(q.from));
  const links = conn().links.filter((l) => l.a === f.id || l.b === f.id);
  return `${asks.map((q) => `<div class="ask"><span>${esc(fam(q.from).name)} asked to link as ${esc(q.tagBack)}. Waiting for a parent.</span>
      <button class="btn small primary" data-link-act="ask" data-from="${q.from}" data-to="${q.to}">Link now</button></div>`).join('')}
    <div class="fam-links"><h3>Linked families</h3>${links.map((l) => {
    const o = l.a === f.id ? l.b : l.a;
    return `<div class="fam-link"><b>${esc(fam(o)?.name)}</b><span class="badge teal">${esc(tagOf(l, f.id))}</span>${l.kids ? '' : '<span class="badge">Adults only</span>'}
        <span class="spacer"></span><button class="btn small" data-link-act="change" data-a="${f.id}" data-b="${o}" aria-label="Change link with ${esc(fam(o)?.name)}">Change</button></div>`;
  }).join('') || '<div class="tiny muted">Not linked with anyone yet.</div>'}</div>`;
}

const tagOptions = (selected) => {
  const tags = conn().tags.includes(selected) || !selected ? conn().tags : [selected, ...conn().tags];
  return tags.map((t) => `<option${t === selected ? ' selected' : ''}>${A.esc(t)}</option>`).join('');
};

function linkDialog(from, picks = {}, kids = true) {
  const { S, esc } = A;
  if (S.families.length < 2) return A.toast('Make a second family first.', true);
  const st = { from: from || S.families[0].id, picks: { ...picks } };
  A.openDialog(`<h2>Link families</h2>
    <label class="field">Family<select id="lkFrom">${S.families.map((f) => `<option value="${f.id}"${f.id === st.from ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}</select></label>
    <div class="field"><b class="tiny">Link with</b><div id="lkList" class="pick-list"></div></div>
    <label class="check"><input type="checkbox" id="lkKids"${kids ? ' checked' : ''}> Include kid accounts</label>
    <label class="check"><input type="checkbox" id="lkTell" checked> Tell both families they’ve been linked</label>
    <div class="sum" aria-live="polite"><b id="lkSum"></b><div class="tiny muted" id="lkSub"></div></div>
    <div class="row"><span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit" id="lkGo">Link now</button></div>`,
  async (_v, form) => {
    const links = Object.entries(st.picks).map(([id, tag]) => ({ familyId: Number(id), tag }));
    if (!links.length) throw new Error('Tick a family to link.');
    await A.api('POST', '/links', { familyId: st.from, links, kids: form.querySelector('#lkKids').checked, tell: form.querySelector('#lkTell').checked });
    A.closeDialog();
    A.toast(`Linked ${fam(st.from).name} with ${listNames(links.map((l) => fam(l.familyId).name))}.`);
    await A.reload();
  },
  (form) => {
    const q = (s) => form.querySelector(s);
    const total = () => {
      const ids = Object.keys(st.picks).map(Number);
      const after = [...conn().links, ...ids.map((b) => ({ a: st.from, b, kids: q('#lkKids').checked }))];
      const people = S.users.filter(active);
      let fresh = 0;
      if (ids.length) people.forEach((u, i) => people.slice(i + 1).forEach((v) => { if (!isFriends(relation(u, v)) && relation(u, v, after) === 'linked') fresh++; }));
      q('#lkSum').textContent = ids.length ? `${plural(fresh, 'new friendship')}, right away` : 'Tick a family to link';
      q('#lkSub').textContent = ids.length ? 'Nobody has to approve it. Anyone who joins one of these families later becomes friends too.' : 'You can tick more than one.';
      q('#lkGo').textContent = ids.length > 1 ? `Link ${ids.length} families` : 'Link now';
      q('#lkGo').disabled = !ids.length;
    };
    const draw = () => {
      q('#lkList').innerHTML = S.families.filter((f) => f.id !== st.from).map((f) => {
        const linked = !!linkOf(conn().links, st.from, f.id); const on = f.id in st.picks;
        return `<div class="pick${on ? ' on' : ''}"><label><input type="checkbox" data-pick="${f.id}"${on || linked ? ' checked' : ''}${linked ? ' disabled' : ''}>
          <span><b>${esc(f.name)}</b><span class="tiny muted">${linked ? 'Already linked' : plural(f.members, 'member')}</span></span></label>
          ${on ? `<select data-tag="${f.id}" aria-label="What they call ${esc(f.name)}">${tagOptions(st.picks[f.id])}</select>` : ''}</div>`;
      }).join('');
      total();
    };
    q('#lkFrom').onchange = (e) => { st.from = Number(e.target.value); st.picks = {}; draw(); };
    q('#lkKids').onchange = total;
    q('#lkList').onchange = (e) => {
      const { pick, tag } = e.target.dataset;
      if (tag) st.picks[tag] = e.target.value;
      if (pick) {
        if (e.target.checked) st.picks[pick] = conn().tags[0]; else delete st.picks[pick];
        draw(); q(`[data-pick="${pick}"]`).focus();
      }
    };
    draw();
  });
}

function changeDialog(a, b) {
  const { esc } = A;
  const l = linkOf(conn().links, a, b); const fa = fam(a); const fb = fam(b);
  if (!l || !fa || !fb) return;
  A.openDialog(`<h2>${esc(fa.name)} and ${esc(fb.name)}</h2>
    <label class="field">What ${esc(fa.name)} calls them<select name="tag">${tagOptions(tagOf(l, a))}</select></label>
    <label class="field">What ${esc(fb.name)} calls them<select name="tagBack">${tagOptions(tagOf(l, b))}</select></label>
    <label class="check"><input type="checkbox" name="kids"${l.kids ? ' checked' : ''}> Include kid accounts</label>
    <p class="tiny muted">Unlinking ends the friendships that came from the link. Friends people added themselves, or that an admin added one by one, stay.</p>
    <div class="row"><button type="button" class="btn danger small" id="lkUn">Unlink</button><span class="spacer"></span>
      <button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>`,
  async (v) => {
    const r = await A.api('PATCH', `/links/${a}/${b}`, { tag: v.tag, tagBack: v.tagBack, kids: !!v.kids });
    A.closeDialog();
    A.toast(r.changed ? 'Link saved.' : 'Nothing changed.');
    await A.reload();
  },
  (form) => {
    const un = form.querySelector('#lkUn');
    un.onclick = async () => {
      if (!un.dataset.armed) {
        un.dataset.armed = '1'; un.textContent = 'Tap again to unlink';
        setTimeout(() => { if (un.isConnected) { delete un.dataset.armed; un.textContent = 'Unlink'; } }, 4000);
        return;
      }
      un.disabled = true;
      try { await A.api('DELETE', `/links/${a}/${b}`); A.closeDialog(); A.toast(`Unlinked ${fa.name} and ${fb.name}.`); await A.reload(); } catch (e) { A.toast(e.message, true); un.disabled = false; }
    };
  });
}

// ---------- Players page ----------
export function pickCell(u) {
  const ok = canPick(u);
  return `<td data-stop><input type="checkbox" class="tick" data-tick="${u.id}"${A.S.sel.has(u.id) ? ' checked' : ''}${ok ? '' : ` disabled title="${u.role === 'guest' ? 'Guests can only be friends with their own family' : 'Not active yet'}"`} aria-label="Pick ${A.esc(u.name)}"></td>`;
}
export function friendsCell(u) {
  const k = A.S.users.filter((v) => v.id !== u.id && active(v) && isFriends(relation(u, v))).length;
  return `<td data-stop><button class="btn small" style="white-space:nowrap" data-link-act="person" data-id="${u.id}" aria-label="${A.esc(u.name)}: ${plural(k, 'friend')}, open">${plural(k, 'friend')}</button></td>`;
}
/** The bar that shows once someone is ticked. Kept out of the page's own HTML so ticking doesn't redraw the table. */
export function drawBar(show) {
  let bar = document.getElementById('pickBar');
  const k = A.S.sel.size;
  if (!show || !k) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'pickBar'; bar.className = 'pick-bar'; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Picked players'); document.body.append(bar); }
  bar.innerHTML = `<b>${A.n(k)} picked</b><button class="btn amber" data-link-act="befriend"${k < 2 ? ' disabled' : ''}>Make friends</button><button class="btn ghost" data-link-act="clear">Clear</button>`;
}

function befriendDialog() {
  const { S, esc, av } = A;
  const people = S.users.filter((u) => S.sel.has(u.id));
  if (people.length < 2) return;
  const pairs = [];
  people.forEach((u, i) => people.slice(i + 1).forEach((v) => pairs.push({ u, v, r: relation(u, v) })));
  const fresh = pairs.filter((p) => !isFriends(p.r)).length;
  const word = { family: 'Same family', linked: 'Friends by family link', friend: 'Already friends', pending: 'Request waiting, will accept', none: 'New friends' };
  A.openDialog(`<h2>${people.length === 2 ? 'Make these two friends?' : `Make these ${people.length} friends with each other?`}</h2>
    <div class="row" style="gap:8px">${people.map((p) => `<span class="chip">${av(p, 26)}${esc(p.name)}</span>`).join('')}</div>
    <div class="pairs">${pairs.sort((x, y) => isFriends(x.r) - isFriends(y.r)).map((p) => `<div><b>${esc(p.u.name)} and ${esc(p.v.name)}</b><span class="badge ${isFriends(p.r) ? 'teal' : 'amber'}">${word[p.r]}</span></div>`).join('')}</div>
    <label class="check"><input type="checkbox" name="tell" checked> Tell them they’re friends now</label>
    <div class="sum"><b>${fresh ? plural(fresh, 'new friendship') : 'They’re all friends already'}</b><div class="tiny muted">No request is sent and nobody has to accept. Any request already waiting between them is accepted.</div></div>
    <div class="row"><span class="spacer"></span><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit"${fresh ? '' : ' disabled'}>Make them friends</button></div>`,
  async (v) => {
    const r = await A.api('POST', '/friends', { userIds: people.map((p) => p.id), tell: !!v.tell });
    S.sel.clear();
    A.closeDialog();
    A.toast(`Made ${plural(r.added, 'new friendship')}.`);
    await A.reload();
  });
}

function personDialog(id) {
  const { S, esc, av } = A;
  const me = () => S.users.find((u) => u.id === id);
  const u = me();
  if (!u) return;
  A.openDialog(`<div class="row" style="flex-wrap:nowrap">${av(u, 44)}<div><h2>${esc(u.name)}’s friends</h2><div class="tiny muted">${esc(u.family.name)}</div></div></div>
    <input type="search" id="pfQ" placeholder="Find someone by name or family" aria-label="Find someone by name or family">
    ${canPick(u) ? '<label class="check"><input type="checkbox" id="pfTell" checked> Tell them when I add a friend</label>' : `<p class="tiny muted">${u.role === 'guest' ? 'Guests can only be friends with their own family.' : 'This account isn’t active, so nobody can be added.'}</p>`}
    <div id="pfList" class="people"></div>
    <div class="row"><span class="spacer"></span><button type="submit" class="btn primary">Done</button></div>`,
  async () => A.closeDialog(),
  (form) => {
    const list = form.querySelector('#pfList'); const find = form.querySelector('#pfQ');
    const draw = () => {
      const q = find.value.trim().toLowerCase();
      const all = S.users.filter((v) => v.id !== id && active(v) && (!q || `${v.name} ${v.family.name}`.toLowerCase().includes(q))).map((v) => ({ v, r: relation(me(), v) }));
      const row = ({ v, r }) => `<div class="person">${av(v)}<div><b>${esc(v.name)}</b><div class="tiny muted">${esc(v.family.name)}${r === 'pending' ? ' · request waiting' : ''}</div></div><span class="spacer"></span>${
        { family: '<span class="badge teal">Same family</span>', linked: '<span class="badge teal">Family link</span>',
          friend: `<button type="button" class="btn small" data-end="${v.id}" aria-label="End friendship with ${esc(v.name)}">Remove</button>` }[r]
        || `<button type="button" class="btn small teal" data-add="${v.id}" aria-label="Make ${esc(v.name)} a friend">Add friend</button>`}</div>`;
      const none = canPick(u) ? all.filter((x) => ['none', 'pending'].includes(x.r)) : []; const have = all.filter((x) => isFriends(x.r));
      list.innerHTML = `${canPick(u) ? `<h3>Not friends yet</h3>${none.map(row).join('') || '<p class="tiny muted">Nobody left to add here.</p>'}` : ''}<h3>Friends</h3>${have.map(row).join('') || '<p class="tiny muted">No friends here.</p>'}`;
    };
    find.oninput = draw;
    find.onkeydown = (e) => { if (e.key === 'Enter') e.preventDefault(); };
    list.onclick = async (e) => {
      const b = e.target.closest('[data-add], [data-end]');
      if (!b) return;
      b.disabled = true;
      const other = S.users.find((x) => x.id === Number(b.dataset.add || b.dataset.end));
      try {
        if (b.dataset.add) await A.api('POST', '/friends', { userIds: [id, other.id], tell: form.querySelector('#pfTell').checked });
        else await A.api('DELETE', `/friends/${id}/${other.id}`);
        A.toast(b.dataset.add ? `${u.name} and ${other.name} are friends now.` : `${u.name} and ${other.name} are no longer friends.`);
        await A.reload();
        if (form.isConnected) draw();
      } catch (err) { A.toast(err.message, true); b.disabled = false; }
    };
    draw();
  });
}

// ---------- change log ----------
export function changeLog() {
  const { esc } = A;
  const { log } = conn();
  return `<section class="card" style="margin-top:16px"><h2 style="margin-bottom:2px">Recent admin changes</h2><p class="tiny muted" style="margin:0">Every link and friend an admin adds, changes or removes, newest first.</p>
    ${log.map((c) => `<div class="change${c.undone ? ' undone' : ''}"><div><b>${esc(c.text)}</b><div class="tiny muted">${esc(c.admin || 'A removed admin')} · ${A.ago(c.at)}${c.undone ? ' · undone' : ''}</div></div>
      ${c.canUndo ? `<button class="btn small" data-link-act="undo" data-id="${c.id}" aria-label="Undo: ${esc(c.text)}">Undo</button>` : ''}</div>`).join('') || '<div class="empty">No changes yet.</div>'}</section>`;
}

// ---------- events ----------
/** Returns true when the click belonged to this module. */
export function linksClick(e) {
  const b = e.target.closest('[data-link-act]');
  if (!b) return !!e.target.closest('[data-stop]');
  const d = b.dataset;
  ({
    link: () => linkDialog(Number(d.id) || null),
    ask: () => { const q = conn().asks.find((x) => x.from === Number(d.from) && x.to === Number(d.to)); if (q) linkDialog(q.to, { [q.from]: q.tagBack }, q.kids); },
    change: () => changeDialog(Number(d.a), Number(d.b)),
    person: () => personDialog(Number(d.id)),
    befriend: befriendDialog,
    clear: () => { A.S.sel.clear(); document.querySelectorAll('[data-tick]').forEach((t) => { t.checked = false; t.closest('tr').classList.remove('sel'); }); drawBar(true); },
    undo: async () => {
      b.disabled = true;
      try { await A.api('POST', `/connections/${d.id}/undo`); A.toast('Undone.'); } catch (err) { A.toast(err.message, true); }
      await A.reload();
    },
  })[d.linkAct]?.();
  return true;
}
export function linksChange(e) {
  const t = e.target.closest('[data-tick]');
  if (!t) return;
  if (t.checked) A.S.sel.add(Number(t.dataset.tick)); else A.S.sel.delete(Number(t.dataset.tick));
  t.closest('tr').classList.toggle('sel', t.checked);
  drawBar(true);
}

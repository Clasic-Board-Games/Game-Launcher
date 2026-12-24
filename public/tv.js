// The TV screen (docs/COUCH.md). Open /tv in the TV's browser once: it shows a code, a parent
// scans it, and from then on this page shows whatever table the family puts on it.
// It has no account: its own cookie only lets it show tables (server/couch.js).
(function () {
  'use strict';
  const $tv = document.getElementById('tv');
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = { pair: null, shownKey: null, timer: null, frame: null };

  async function call(method, url) {
    const res = await fetch('/api' + url, { method, credentials: 'same-origin' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status, data });
    return data;
  }
  const later = (fn, ms) => { clearTimeout(T.timer); T.timer = setTimeout(fn, ms); };

  // ---------------------------------------------------------------- pairing
  async function startPairing() {
    removeFrame();
    try { T.pair = await call('POST', '/tv/start'); } catch (e) { draw(`<div class="center"><p class="sub err">${esc(e.message)}</p></div>`); return later(startPairing, 10000); }
    draw(`<div class="top"><span class="dot"></span>Family Games TV</div>
      <div class="center">
        <div class="qr"><img src="/api/qr.svg?d=${encodeURIComponent(T.pair.pairUrl)}" alt=""></div>
        <div style="display:flex;flex-direction:column;gap:2.4vh">
          <h1 class="big">Pair this TV</h1>
          <p class="sub">A parent scans the code with their phone, or opens <b>${esc(location.host)}/tv/pair</b> and types:</p>
          <div class="code">${esc(T.pair.code)}</div>
          <p class="sub" style="font-size:2.2vh">You only do this once. The TV can only show tables: no profiles, no messages, no casino bank.</p>
        </div>
      </div>`);
    pollPairing();
  }
  async function pollPairing() {
    let r;
    try { r = await call('GET', `/tv/poll?p=${encodeURIComponent(T.pair.poll)}`); } catch { return later(pollPairing, 4000); }
    if (r.status === 'paired') return tick();
    if (r.status === 'expired') return startPairing();
    later(pollPairing, 2000);
  }

  // ---------------------------------------------------------------- showing tables
  async function tick() {
    let s;
    try { s = await call('GET', '/tv/state'); } catch (e) {
      if (e.status === 401) return startPairing();
      return later(tick, 5000);
    }
    render(s);
    later(tick, 3000);
  }

  function render(s) {
    const show = s.show;
    if (!show || show.status === 'gone') { removeFrame(); return idle(s); }
    if (show.status === 'waiting') { removeFrame(); return lobby(s, show); }
    playing(s, show);
  }

  function idle(s) {
    draw(`<div class="top"><span class="dot"></span>${esc(s.tv.name)} TV<span class="spacer"></span>${esc(s.tv.family)}</div>
      <div class="center"><div style="display:flex;flex-direction:column;gap:2.4vh;align-items:center;text-align:center">
        <h1 class="big">Ready when you are</h1>
        <p class="sub">On your phone, open a game, sit at a table and tap <b>TV</b>. The board shows up here; your hand stays on your phone.</p>
      </div></div>`, 'idle');
  }

  const joinText = (show) => (show.door?.locked ? 'The room is locked' : show.door?.entry === 'open' ? 'Scan to join. No account needed.' : 'Scan to join');

  function lobby(s, show) {
    const n = show.people.length;
    // Up to 8 seats the TV shows every open one; bigger tables just show there's room.
    const open = Math.min(Math.max(0, (show.maxPlayers || 0) - n), show.maxPlayers > 8 ? Math.max(2, 8 - n) : 8);
    const locked = !!show.door?.locked;
    const seats = show.people.map((p) => `<div class="person"><img src="${esc(p.avatar)}" alt="">${esc(p.name)}${p.host ? '<span class="tag">Host</span>' : p.guest ? '<span class="tag guest">Guest</span>' : ''}</div>`).join('')
      + Array.from({ length: open }, () => '<div class="person"><div class="empty">+</div><span class="muted">Open</span></div>').join('');
    draw(`<div class="top"><span class="dot"></span>${esc(s.tv.name)} TV<span class="spacer"></span>${esc(show.gameName)}${show.watch ? ' · watching' : ''}</div>
      <div class="center" style="justify-content:space-between;align-items:flex-start">
        <div style="display:flex;flex-direction:column;gap:1.6vh;flex:1">
          <h1 class="big">${esc(show.gameName)}</h1>
          <p class="sub">${n}${show.maxPlayers > 8 ? ` of ${show.maxPlayers}` : ''} at the table. The host starts when everyone's in.${show.door && !locked ? ' Join now: nobody can join once it starts.' : ''}</p>
          <div class="people${n > 14 ? ' full' : n > 8 ? ' many' : ''}">${seats}</div>
        </div>
        ${locked ? '<div class="locked"><div class="big">🔒</div><div class="sub">The room is locked</div></div>' : show.joinCode ? `<div style="display:flex;flex-direction:column;gap:1.6vh;align-items:center">
          <div class="qr" style="${show.door ? 'width:36vh;height:36vh' : 'width:28vh;height:28vh'}"><img src="/api/qr.svg?d=${encodeURIComponent('/j/' + show.joinCode)}" alt=""></div>
          <div class="sub" style="text-align:center">${show.door ? `${joinText(show)}<br>Or go to` : 'Scan to join, or go to'} <b>${esc(location.host)}/j</b></div>
          <div class="code" style="font-size:8vh">${esc(show.joinCode)}</div></div>` : ''}
      </div>
      ${show.rules.length && n <= 14 ? `<div class="rules">${show.rules.map((r) => `<div><b>${esc(r.title)}</b><span>${esc(r.text)}</span></div>`).join('')}</div>` : ''}`, `lobby:${show.tableId}:${show.people.map((p) => p.id + (p.host ? 'h' : '')).join(',')}:${show.joinCode}:${show.door?.entry}:${locked}`);
  }

  function playing(s, show) {
    const key = `${show.gameId}\n${show.tableId}`;
    if (T.shownKey !== key || !T.frame) {
      // A new table: load the game as a spectator seat. Same table: keep the frame (the URL's token changes every poll).
      removeFrame();
      draw('', `frame:${key}`);
      T.frame = document.createElement('iframe');
      T.frame.src = show.url;
      T.frame.title = show.gameName;
      T.frame.allow = 'autoplay; fullscreen';
      $tv.appendChild(T.frame);
      T.shownKey = key;
    }
    let corner = $tv.querySelector('.corner');
    // Party games: nobody joins during a game, so the code only comes back when it's over.
    if (show.joinCode && !(show.door && (show.status === 'playing' || show.door.locked))) {
      if (!corner) { corner = document.createElement('div'); corner.className = 'corner'; $tv.appendChild(corner); }
      const html = `<img src="/api/qr.svg?d=${encodeURIComponent('/j/' + show.joinCode)}" alt=""><div>Join next game<div class="c">${esc(show.joinCode)}</div></div>`;
      if (corner.dataset.code !== show.joinCode) { corner.innerHTML = html; corner.dataset.code = show.joinCode; }
    } else if (corner) corner.remove();
    let vote = $tv.querySelector('.vote');
    if (show.vote) {
      if (!vote) { vote = document.createElement('div'); vote.className = 'vote'; $tv.appendChild(vote); }
      const v = show.vote;
      const max = Math.max(1, ...v.options.map((o) => o.votes));
      const left = Math.max(0, Math.ceil((v.endsAt - Date.now()) / 1000));
      vote.innerHTML = `<div class="card"><div class="top" style="font-size:3vh"><h1 class="big" style="color:var(--cream)">What's next?</h1><span class="spacer"></span><span class="code" style="font-size:7vh">${left}</span></div>
        <p class="sub">Vote on your phone. ${v.voted} of ${v.voters} voted. The host has the final say.</p>
        ${v.options.map((o) => `<div class="opt"><div><div class="n">${esc(o.name)}</div><div class="s">${esc(o.sub)} · ${esc(o.why)}</div></div><div class="bar"><span style="width:${Math.round((o.votes / max) * 100)}%"></span></div><div class="v">${o.votes}</div></div>`).join('')}</div>`;
    } else if (vote) vote.remove();
  }

  function removeFrame() { if (T.frame) { T.frame.remove(); T.frame = null; T.shownKey = null; } }
  let lastKey = null;
  function draw(html, key) {
    if (key && key === lastKey) return; // nothing changed: don't flash the screen
    lastKey = key || null;
    $tv.innerHTML = html;
  }

  tick();
})();

'use strict';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SIDE_LABEL = { home: 'Home', away: 'Away' };

let MAPS = {};
let IMAGES = { maps: {}, modes: {} };
let state = null;
let session = null; // { code, token }
let source = null;

// ---------- helpers ----------

async function api(path, body) {
  const res = await fetch(`/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { status: res.status });
  return data;
}

function show(view) {
  for (const el of document.querySelectorAll('.view')) el.classList.add('hidden');
  $(`#view-${view}`).classList.remove('hidden');
}

const tokenKey = (code) => `halo-veto:${code}`;
function saveSession(code, token) {
  if (token) localStorage.setItem(tokenKey(code), token);
  session = { code, token: token || null };
}

function go(path) {
  history.pushState(null, '', path);
  route();
}

// ---------- images ----------

function modeIcon(mode, cls = 'mode-icon') {
  const src = IMAGES.modes[mode];
  return src ? `<img class="${cls}" src="${src}" alt="">` : '';
}

// A map banner: the provided artwork, or a styled fallback with the map name.
function mapArt(map) {
  const src = IMAGES.maps[map];
  return src
    ? `<img class="map-img" src="${src}" alt="${esc(map)}" draggable="false">`
    : `<span class="map-fallback"><span>${esc(map)}</span></span>`;
}

const variantTag = (c) => (c.variants ? `<span class="variant-tag">${c.variants.map(esc).join(' / ')}</span>` : '');
const gameLabel = (p) => `${p.mode}${p.variant ? ` · ${p.variant}` : ''}`;

// Modal with one button per option; resolves to the chosen option or null.
function choose(title, options) {
  const dlg = $('#choice');
  $('#choice-title').textContent = title;
  $('#choice-buttons').innerHTML = options.map((o, i) =>
    `<button type="button" class="btn ${i === 0 ? 'primary' : ''}" data-i="${i}">${esc(o)}</button>`).join('')
    + '<button type="button" class="btn" data-i="-1">Cancel</button>';
  return new Promise((resolve) => {
    $('#choice-buttons').onclick = (e) => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      dlg.close();
      resolve(b.dataset.i === '-1' ? null : options[Number(b.dataset.i)]);
    };
    dlg.onclose = () => resolve(null);
    dlg.showModal();
  });
}

// ---------- create form ----------

function renderPoolPicker() {
  const pool = $('#pool');
  pool.innerHTML = Object.entries(MAPS).map(([mode, maps]) => `
    <fieldset>
      <legend>${modeIcon(mode)} ${esc(mode)} <button type="button" class="toggle-all" data-mode="${esc(mode)}">toggle all</button></legend>
      ${maps.map((m) => `
        <label class="pool-item"><input type="checkbox" data-mode="${esc(mode)}" data-map="${esc(m.map)}" ${m.off ? '' : 'checked'}>
          <span class="tile">${mapArt(m.map)}${variantTag(m)}</span></label>
      `).join('')}
    </fieldset>`).join('');
  updatePoolCount();
}

function selectedPool() {
  return [...document.querySelectorAll('#pool input[type=checkbox]:checked')]
    .map((cb) => ({ mode: cb.dataset.mode, map: cb.dataset.map }));
}

function updatePoolCount() {
  $('#pool-count').textContent = `${selectedPool().length} map/mode combinations selected`;
}

$('#pool').addEventListener('change', updatePoolCount);
$('#pool').addEventListener('click', (e) => {
  const btn = e.target.closest('.toggle-all');
  if (!btn) return;
  const boxes = [...document.querySelectorAll(`#pool input[data-mode="${CSS.escape(btn.dataset.mode)}"]`)];
  const allOn = boxes.every((b) => b.checked);
  boxes.forEach((b) => { b.checked = !allOn; });
  updatePoolCount();
});

// Pick starter defaults to whoever starts the bans until changed manually.
let pickStarterTouched = false;
$('#form-create [name=pickStarter]').addEventListener('change', () => { pickStarterTouched = true; });
$('#form-create [name=banStarter]').addEventListener('change', (e) => {
  if (!pickStarterTouched) $('#form-create [name=pickStarter]').value = e.target.value;
});

$('#form-create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  $('#create-error').textContent = '';
  try {
    const res = await api('create', {
      name: f.name.value,
      side: f.side.value,
      bestOf: Number(f.bestOf.value),
      bansPerTeam: Number(f.bansPerTeam.value),
      banStarter: f.banStarter.value,
      pickStarter: f.pickStarter.value,
      noRepeatMaps: f.noRepeatMaps.checked,
      pool: selectedPool(),
    });
    saveSession(res.code, res.token);
    go(`/${res.code}`);
  } catch (err) {
    $('#create-error').textContent = err.message;
  }
});

// ---------- join form ----------

$('#form-join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const code = f.room.value.trim().toUpperCase();
  $('#join-error').textContent = '';
  try {
    const rejoin = f.rejoin.value.trim();
    const res = await api('join', { room: code, name: f.name.value, rejoin: rejoin || undefined, token: localStorage.getItem(tokenKey(code)) });
    saveSession(res.code, res.token);
    go(`/${res.code}`);
  } catch (err) {
    if (err.status === 409) { // room full -> spectate (a returning captain uses the rejoin code instead)
      saveSession(code, null);
      go(`/${code}?watch=1`);
      return;
    }
    $('#join-error').textContent = err.message;
  }
});

// ---------- room ----------

let retryTimer = null;
let retryDelay = 1000;

function setConnection(status) {
  const el = $('#connection');
  el.className = `connection ${status}`;
  el.textContent = {
    ok: '',
    reconnecting: 'Connection lost. Reconnecting… Your seat is kept for you.',
    gone: 'This room no longer exists. Rooms are removed after 24 hours without activity.',
  }[status];
}

// Live updates over Server-Sent Events. If the connection drops (network loss,
// sleeping phone, server restart) keep retrying with backoff until the room is gone.
function connect(code, token) {
  clearTimeout(retryTimer);
  if (source) source.close();
  const qs = new URLSearchParams({ room: code });
  if (token) qs.set('token', token);
  const es = new EventSource(`/api/events?${qs}`);
  source = es;
  es.onmessage = (e) => {
    retryDelay = 1000;
    setConnection('ok');
    state = JSON.parse(e.data);
    renderRoom();
  };
  es.onerror = async () => {
    es.close();
    if (source !== es) return; // replaced or left the room
    source = null;
    setConnection('reconnecting');
    try {
      await api(`room?room=${encodeURIComponent(code)}`);
    } catch (err) {
      if (err.status === 404) { setConnection('gone'); return; }
    }
    if (session?.code !== code) return;
    retryTimer = setTimeout(() => connect(code, token), retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  };
}

// Reconnect right away when the tab/phone wakes up or the network comes back.
function reconnectNow() {
  if (session && !source && !$('#view-room').classList.contains('hidden')
      && !$('#connection').classList.contains('gone')) {
    retryDelay = 1000;
    connect(session.code, session.token);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnectNow(); });
window.addEventListener('online', reconnectNow);

async function action(path, extra = {}) {
  $('#room-error').textContent = '';
  try {
    await api(path, { room: session.code, token: session.token, ...extra });
  } catch (err) {
    $('#room-error').textContent = err.message;
  }
}

function teamCard(side) {
  const c = state.captains[side];
  const isYou = state.you === side;
  const active = (state.phase === 'ban' || state.phase === 'pick') && state.turn === side;
  const el = $(`#team-${side}`);
  el.classList.toggle('active', active);
  let tag = '';
  if (!c) tag = '<span class="tag waiting">Waiting for captain…</span>';
  else if (state.phase === 'lobby') tag = c.ready ? '<span class="tag ready">✔ Ready</span>' : '<span class="tag waiting">Not ready</span>';
  if (c && !c.online) tag += ' <span class="tag offline">Disconnected</span>';
  el.innerHTML = `
    <div class="side"><span class="dot ${c && c.online ? 'on' : ''}"></span>${SIDE_LABEL[side].toUpperCase()}${isYou ? ' · YOU' : ''}</div>
    <div class="name">${c ? esc(c.name) : '—'}</div>
    ${tag}`;
}

function teamName(side) {
  const c = state.captains[side];
  return `<span class="${side}">${esc(c ? c.name : SIDE_LABEL[side])}</span>`;
}

function renderStatus() {
  const s = state;
  const yourTurn = s.you && s.turn === s.you;
  let text = '';
  if (s.phase === 'lobby') {
    if (!s.captains.home || !s.captains.away) text = 'Waiting for the other captain to join…';
    else text = 'Both captains are here. Press Ready to start the veto.';
  } else if (s.phase === 'ban') {
    const n = s.bans.length + 1;
    text = yourTurn
      ? `Your turn to ban a map/mode (${n}/${s.config.bansPerTeam * 2})`
      : `${teamName(s.turn)} is banning (${n}/${s.config.bansPerTeam * 2})`;
  } else if (s.phase === 'pick') {
    const n = s.picks.length + 1;
    text = yourTurn
      ? `Your turn to pick game ${n} of ${s.config.bestOf}${s.picks.length + 1 === s.config.bestOf ? ' (final game)' : ''}`
      : `${teamName(s.turn)} is picking game ${n} of ${s.config.bestOf}`;
  }
  if ((s.phase === 'ban' || s.phase === 'pick') && s.turn !== s.you && s.captains[s.turn] && !s.captains[s.turn].online) {
    text = `${teamName(s.turn)} is disconnected. Waiting for them to rejoin…`;
  } else if (s.phase === 'done') {
    text = s.picks.length >= s.config.bestOf
      ? 'Veto complete. Good luck, have fun!'
      : `Veto ended: only ${s.picks.length} of ${s.config.bestOf} games could be picked.`;
  }
  $('#status').innerHTML = text;
}

function renderLobbyActions() {
  const el = $('#lobby-actions');
  const s = state;
  if (s.phase !== 'lobby' || !s.you) { el.innerHTML = s.phase === 'lobby' && !s.you ? '<p class="muted">You are watching as a spectator.</p>' : ''; return; }
  const both = s.captains.home && s.captains.away;
  const ready = s.captains[s.you].ready;
  el.innerHTML = `<button id="btn-ready" class="btn big ${ready ? '' : 'ok'}" ${both ? '' : 'disabled'}>
    ${ready ? 'Cancel Ready' : 'Ready'}</button>`;
  $('#btn-ready').onclick = () => action('ready', { ready: !ready });
}

function renderPhaseActions() {
  const el = $('#phase-actions');
  const s = state;
  if (s.phase === 'pick' && s.you) {
    const mine = s.turn === s.you;
    el.innerHTML = `<button id="btn-random" class="btn primary" ${mine ? '' : 'disabled'}>🎲 Random Pick</button>`;
    $('#btn-random').onclick = () => action('random');
  } else {
    el.innerHTML = '';
  }
}

function renderBoard() {
  const s = state;
  const board = $('#board');
  if (s.phase === 'lobby') {
    // Preview the pool in the lobby.
    board.innerHTML = renderColumns((c) => `<button class="combo" disabled>${mapArt(c.map)}${variantTag(c)}</button>`);
    return;
  }
  const key = (c) => `${c.mode}|${c.map}`;
  const banOf = (c) => s.bans.find((b) => b.map === c.map && b.mode === c.mode);
  const picks = new Map(s.picks.map((p, i) => [key(p), { ...p, game: i + 1 }]));
  const avail = new Set(s.available.map(key));
  const canAct = (s.phase === 'ban' || s.phase === 'pick') && s.you && s.turn === s.you;

  board.innerHTML = renderColumns((c) => {
    const k = key(c);
    const b = banOf(c);
    if (b) {
      return `<button class="combo banned" disabled>${mapArt(c.map)}<span class="badge ${b.side}">BANNED · ${SIDE_LABEL[b.side].toUpperCase()}</span></button>`;
    }
    if (picks.has(k)) {
      const p = picks.get(k);
      return `<button class="combo picked" disabled>${mapArt(c.map)}<span class="badge ${p.side}">GAME ${p.game} · ${SIDE_LABEL[p.side].toUpperCase()}</span>${p.variant ? `<span class="variant-tag">${esc(p.variant)}</span>` : ''}</button>`;
    }
    if (!avail.has(k)) return `<button class="combo unavailable" disabled title="Map already played">${mapArt(c.map)}</button>`;
    return `<button class="combo${canAct ? ' actionable' : ''}" data-mode="${esc(c.mode)}" data-map="${esc(c.map)}" ${canAct ? '' : 'disabled'}>${mapArt(c.map)}${variantTag(c)}</button>`;
  });
}

function renderColumns(renderCombo) {
  const byMode = {};
  for (const c of state.config.pool) (byMode[c.mode] ||= []).push(c);
  return Object.entries(byMode).map(([mode, combos]) => `
    <div class="mode-col"><h4>${modeIcon(mode)}<span>${esc(mode)}</span></h4>${combos.map(renderCombo).join('')}</div>`).join('');
}

$('#board').addEventListener('click', async (e) => {
  const btn = e.target.closest('.combo[data-map]');
  if (!btn || btn.disabled) return;
  const combo = { mode: btn.dataset.mode, map: btn.dataset.map };
  if (state.phase === 'ban') {
    if (await choose(`Ban ${combo.mode} on ${combo.map}?`, ['Ban'])) action('ban', { combo });
    return;
  }
  const entry = state.config.pool.find((c) => c.mode === combo.mode && c.map === combo.map);
  const variant = entry && entry.variants
    ? await choose(`${combo.mode} on ${combo.map}: choose a variant`, entry.variants)
    : await choose(`Pick ${combo.mode} on ${combo.map}?`, ['Pick']);
  if (!variant) return;
  action('pick', { combo, variant: entry && entry.variants ? variant : undefined });
});

function renderLogs() {
  const s = state;
  $('#ban-list').innerHTML = s.bans.map((b) =>
    `<li>${modeIcon(b.mode, 'log-icon')}<span class="who ${b.side}">${esc(SIDE_LABEL[b.side])}</span> banned <b>${esc(b.map)}</b> <span class="mode">${esc(b.mode)}</span></li>`
  ).join('') || '<li class="muted" style="list-style:none">—</li>';
  $('#pick-list').innerHTML = s.picks.map((p, i) =>
    `<li class="game">
      <span class="game-no">G${i + 1}</span>
      <span class="game-art">${mapArt(p.map)}</span>
      <span class="game-info">
        <span class="game-mode">${modeIcon(p.mode, 'log-icon')}${esc(gameLabel(p))}</span>
        <span class="mode">${esc(SIDE_LABEL[p.side])} pick${p.random ? ' <span class="random">RANDOM</span>' : ''}</span>
      </span>
    </li>`
  ).join('') || '<li class="muted" style="list-style:none">—</li>';
}

function renderRejoin() {
  const el = $('#rejoin');
  if (!state.rejoinCode) { el.innerHTML = ''; return; }
  el.innerHTML = `
    <div class="muted small">Your rejoin code</div>
    <div class="rejoin-code">${esc(state.rejoinCode)}</div>
    <button id="btn-copy-rejoin" class="btn small">Copy rejoin link</button>
    <div class="muted small hint">Lost connection or switching device? Open the rejoin link,
      or use Join Room with the room code and this rejoin code. Keep it to yourself.</div>`;
  $('#btn-copy-rejoin').onclick = async () => {
    const link = `${location.origin}/${state.code}?rejoin=${state.rejoinCode}`;
    try { await navigator.clipboard.writeText(link); $('#btn-copy-rejoin').textContent = 'Copied!'; }
    catch { prompt('Copy this link:', link); }
    setTimeout(() => { const b = $('#btn-copy-rejoin'); if (b) b.textContent = 'Copy rejoin link'; }, 1500);
  };
}

function renderRoom() {
  const s = state;
  $('#room-code').textContent = s.code;
  renderRejoin();
  $('#series-info').innerHTML = `BO${s.config.bestOf} · ${s.config.bansPerTeam} ban(s) per team · `
    + `first ban: ${SIDE_LABEL[s.config.banStarter]} · first pick: ${SIDE_LABEL[s.config.pickStarter]}`
    + (s.config.noRepeatMaps ? ' · no repeat maps' : '');
  teamCard('home');
  teamCard('away');
  renderStatus();
  renderLobbyActions();
  renderPhaseActions();
  renderBoard();
  renderLogs();
}

$('#btn-copy').addEventListener('click', async () => {
  const link = `${location.origin}/${state.code}`;
  try { await navigator.clipboard.writeText(link); $('#btn-copy').textContent = 'Copied!'; }
  catch { prompt('Copy this link:', link); }
  setTimeout(() => { $('#btn-copy').textContent = 'Copy invite link'; }, 1500);
});

// ---------- routing ----------

function route() {
  const code = location.pathname.slice(1).toUpperCase();
  if (source && (!code || code !== session?.code)) { source.close(); source = null; }
  if (location.pathname === '/create') { show('create'); return; }
  if (location.pathname === '/join') { show('join'); return; }
  if (/^[A-Z0-9]{5}$/.test(code)) {
    const params = new URLSearchParams(location.search);
    if (params.has('rejoin')) {
      // Rejoin link: trade the personal code for this captain's seat, then clean the URL.
      api('join', { room: code, rejoin: params.get('rejoin') })
        .then((res) => { saveSession(res.code, res.token); history.replaceState(null, '', `/${res.code}`); route(); })
        .catch((err) => { $('#form-join').room.value = code; show('join'); $('#join-error').textContent = err.message; });
      return;
    }
    const token = localStorage.getItem(tokenKey(code));
    const watching = params.has('watch');
    if (!token && !watching) {
      // Invite link opened by someone without a seat: offer join with the code prefilled.
      $('#form-join').room.value = code;
      show('join');
      return;
    }
    saveSession(code, token);
    show('room');
    setConnection('ok');
    connect(code, token);
    return;
  }
  show('home');
}

$('#btn-show-create').onclick = () => go('/create');
$('#btn-show-join').onclick = () => go('/join');
document.querySelectorAll('[data-back]').forEach((b) => { b.onclick = () => go('/'); });
window.addEventListener('popstate', route);

api('maps').then((data) => {
  MAPS = data.maps;
  IMAGES = data.images || IMAGES;
  renderPoolPicker();
  route();
});

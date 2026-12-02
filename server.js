'use strict';
// Halo Infinite map veto server. No dependencies: Node's http module + Server-Sent Events.
// Rooms live in memory, are saved to DATA_FILE so they survive a restart, and
// expire after ROOM_TTL_HOURS (default 24) without activity or connected viewers.
// A captain who loses connection keeps their seat: the browser remembers it, and
// a personal rejoin code restores it from any device.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// Normalize maps.js into { mode: [{ map, variants? }] }.
const MAP_POOL = {};
for (const [mode, maps] of Object.entries(require('./maps'))) {
  MAP_POOL[mode] = maps.map((m) => (typeof m === 'string' ? { map: m } : {
    map: m.map,
    ...(m.variants ? { variants: m.variants } : {}),
    ...(m.off ? { off: true } : {}),
  }));
}
const poolEntry = (mode, map) => (MAP_POOL[mode] || []).find((m) => m.map === map) || null;

const PORT = Number(process.env.PORT) || 3000;
const ROOM_TTL_MS = (Number(process.env.ROOM_TTL_HOURS) || 24) * 60 * 60 * 1000;
const DATA_FILE = process.env.DATA_FILE === undefined
  ? path.join(__dirname, 'data', 'rooms.json')
  : process.env.DATA_FILE; // set DATA_FILE= (empty) to keep rooms in memory only
const REJOIN_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_REJOIN_FAILURES = 20; // per room, then rejoin codes for that room are locked
const BEST_OF = [3, 5, 7, 9];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const SIDES = ['home', 'away'];
const other = (side) => (side === 'home' ? 'away' : 'home');

const rooms = new Map();

// ---------- room logic ----------

function newCode() {
  for (;;) {
    let code = '';
    for (let i = 0; i < 5; i++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!rooms.has(code)) return code;
  }
}

const newToken = () => crypto.randomBytes(16).toString('hex');
function newRejoinCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += REJOIN_ALPHABET[crypto.randomInt(REJOIN_ALPHABET.length)];
  return code;
}
const newCaptain = (name, side) => ({
  token: newToken(),
  rejoinCode: newRejoinCode(),
  name: cleanName(name, side === 'home' ? 'Home' : 'Away'),
  ready: false,
});
const comboKey = (c) => `${c.mode}|${c.map}`;
const cleanName = (s, fallback) => String(s || '').trim().slice(0, 32) || fallback;

function isValidCombo(c) {
  return c && typeof c.map === 'string' && typeof c.mode === 'string' && !!poolEntry(c.mode, c.map);
}


// Combos still pickable: in pool, not banned, not picked, and (optionally) map not already played.
function available(room) {
  const banned = new Set(room.bans.map(comboKey));
  const picked = new Set(room.picks.map(comboKey));
  const usedMaps = new Set(room.picks.map((p) => p.map));
  return room.config.pool.filter((c) =>
    !banned.has(comboKey(c)) && !picked.has(comboKey(c)) &&
    !(room.config.noRepeatMaps && usedMaps.has(c.map)));
}

// Maximum number of picks still achievable from a set of combos.
function maxPicks(combos, noRepeatMaps) {
  return noRepeatMaps ? new Set(combos.map((c) => c.map)).size : combos.length;
}

function createRoom(body) {
  const bestOf = body.bestOf === undefined ? 7 : Number(body.bestOf); // BO7 by default
  if (!BEST_OF.includes(bestOf)) throw new Error('Best-of must be 3, 5, 7 or 9.');
  const bansPerTeam = Number(body.bansPerTeam);
  if (!Number.isInteger(bansPerTeam) || bansPerTeam < 0 || bansPerTeam > 10) {
    throw new Error('Bans per team must be between 0 and 10.');
  }
  const side = SIDES.includes(body.side) ? body.side : 'home';
  const banStarter = SIDES.includes(body.banStarter) ? body.banStarter : 'home';
  const pickStarter = SIDES.includes(body.pickStarter) ? body.pickStarter : banStarter;
  const noRepeatMaps = body.noRepeatMaps === true;

  const seen = new Set();
  const pool = [];
  for (const c of Array.isArray(body.pool) ? body.pool : []) {
    if (!isValidCombo(c) || seen.has(comboKey(c))) continue;
    seen.add(comboKey(c));
    const entry = poolEntry(c.mode, c.map);
    pool.push(entry.variants ? { map: c.map, mode: c.mode, variants: entry.variants } : { map: c.map, mode: c.mode });
  }
  if (maxPicks(pool, noRepeatMaps) < bestOf) {
    throw new Error(noRepeatMaps
      ? `Select at least ${bestOf} different maps for a BO${bestOf}.`
      : `Select at least ${bestOf} map/mode combinations for a BO${bestOf}.`);
  }
  if (pool.length - 2 * bansPerTeam < bestOf) {
    throw new Error(`Pool too small: ${pool.length} combinations minus ${2 * bansPerTeam} bans leaves fewer than ${bestOf}.`);
  }

  const room = {
    code: newCode(),
    lastActive: Date.now(),
    config: { bestOf, bansPerTeam, banStarter, pickStarter, noRepeatMaps, pool },
    captains: { home: null, away: null },
    phase: 'lobby', // lobby -> ban -> pick -> done
    turn: null,
    bans: [],
    picks: [],
    rejoinFailures: 0,
    clients: new Set(),
  };
  room.captains[side] = newCaptain(body.name, side);
  rooms.set(room.code, room);
  return { room, token: room.captains[side].token, side };
}

function joinRoom(room, body) {
  const side = SIDES.find((s) => !room.captains[s]);
  if (!side) throw Object.assign(new Error('Room is full. Joining as a spectator.'), { status: 409 });
  room.captains[side] = newCaptain(body.name, side);
  return { token: room.captains[side].token, side };
}

// Returning captain on any device: the personal rejoin code gives back the seat.
function rejoinRoom(room, code) {
  if (room.rejoinFailures >= MAX_REJOIN_FAILURES) {
    throw Object.assign(new Error('Too many wrong rejoin codes for this room.'), { status: 429 });
  }
  const wanted = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const side = SIDES.find((s) => room.captains[s] && room.captains[s].rejoinCode === wanted);
  if (!side) {
    room.rejoinFailures++;
    throw Object.assign(new Error('Wrong rejoin code.'), { status: 403 });
  }
  return { token: room.captains[side].token, side };
}

function sideForToken(room, token) {
  if (!token) return null;
  return SIDES.find((s) => room.captains[s] && room.captains[s].token === token) || null;
}

function startPicks(room) {
  room.phase = 'pick';
  room.turn = room.config.pickStarter;
  checkFinished(room);
}

function checkFinished(room) {
  if (room.phase === 'pick' && (room.picks.length >= room.config.bestOf || available(room).length === 0)) {
    room.phase = 'done';
    room.turn = null;
  }
}

function setReady(room, side, ready) {
  if (room.phase !== 'lobby') throw new Error('Veto has already started.');
  room.captains[side].ready = !!ready;
  if (SIDES.every((s) => room.captains[s] && room.captains[s].ready)) {
    if (room.config.bansPerTeam > 0) {
      room.phase = 'ban';
      room.turn = room.config.banStarter;
    } else {
      startPicks(room);
    }
  }
}

function findAvailable(room, combo) {
  if (!combo) return null;
  return available(room).find((c) => c.map === combo.map && c.mode === combo.mode) || null;
}

function ban(room, side, combo) {
  if (room.phase !== 'ban') throw new Error('Not in the ban phase.');
  if (room.turn !== side) throw new Error('Not your turn.');
  const c = findAvailable(room, combo);
  if (!c) throw new Error('That combination is not available.');
  const entry = { side, map: c.map, mode: c.mode };
  // Never allow a ban that makes the series impossible to complete.
  const remaining = available(room).filter((x) => comboKey(x) !== comboKey(c));
  if (maxPicks(remaining, room.config.noRepeatMaps) < room.config.bestOf) {
    throw new Error('Banning that would leave too few maps to finish the series.');
  }
  room.bans.push(entry);
  if (room.bans.length >= room.config.bansPerTeam * 2) startPicks(room);
  else room.turn = other(side);
}

function pick(room, side, combo, variant, random) {
  if (room.phase !== 'pick') throw new Error('Not in the pick phase.');
  if (room.turn !== side) throw new Error('Not your turn.');
  let c;
  if (random) {
    const options = available(room);
    c = options[crypto.randomInt(options.length)];
  } else {
    c = findAvailable(room, combo);
  }
  if (!c) throw new Error('That combination is not available.');
  let chosen = null;
  if (c.variants) {
    chosen = random ? c.variants[crypto.randomInt(c.variants.length)] : variant;
    if (!c.variants.includes(chosen)) throw new Error(`Choose one of: ${c.variants.join(', ')}.`);
  }
  room.picks.push({ side, map: c.map, mode: c.mode, variant: chosen, random: !!random });
  room.turn = other(side);
  checkFinished(room);
}

function publicState(room, you) {
  const online = (s) => [...room.clients].some((c) => c.side === s);
  const cap = (s) => room.captains[s] && { name: room.captains[s].name, ready: room.captains[s].ready, online: online(s) };
  return {
    code: room.code,
    you, // 'home' | 'away' | null (spectator)
    rejoinCode: you ? room.captains[you].rejoinCode : null, // only ever sent to that captain
    config: room.config,
    captains: { home: cap('home'), away: cap('away') },
    phase: room.phase,
    turn: room.turn,
    bans: room.bans,
    picks: room.picks,
    available: room.phase === 'ban' || room.phase === 'pick' ? available(room) : [],
  };
}

function broadcast(room, { save = true } = {}) {
  room.lastActive = Date.now();
  for (const client of room.clients) {
    client.res.write(`data: ${JSON.stringify(publicState(room, client.side))}\n\n`);
  }
  if (save) scheduleSave();
}

// ---------- persistence ----------

function serialize() {
  return [...rooms.values()].map(({ clients, ...room }) => room);
}

function restore(list) {
  for (const r of list || []) {
    for (const s of SIDES) if (r.captains[s] && !r.captains[s].rejoinCode) r.captains[s].rejoinCode = newRejoinCode();
    rooms.set(r.code, { rejoinFailures: 0, ...r, clients: new Set() });
  }
}

let saveTimer = null;
function scheduleSave() {
  if (!DATA_FILE || saveTimer) return;
  saveTimer = setTimeout(saveNow, 500);
}

function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!DATA_FILE) return;
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = `${DATA_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(serialize()));
    fs.renameSync(tmp, DATA_FILE);
  } catch (err) {
    console.error('Could not save rooms:', err.message);
  }
}

function loadSaved() {
  if (!DATA_FILE || !fs.existsSync(DATA_FILE)) return;
  try {
    restore(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
    console.log(`Restored ${rooms.size} room(s) from ${DATA_FILE}`);
  } catch (err) {
    console.error('Could not load saved rooms:', err.message);
  }
}

// ---------- HTTP ----------

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 64 * 1024) { reject(new Error('Body too large.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON.')); }
    });
    req.on('error', reject);
  });
}

// Images live in public/img/{maps,modes}/<slug>.png, e.g. "Live Fire" -> live-fire.png.
const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function imageUrl(kind, name) {
  const file = path.join(__dirname, 'public', 'img', kind, `${slug(name)}.png`);
  return fs.existsSync(file) ? `/img/${kind}/${slug(name)}.png` : null;
}
const IMAGES = { maps: {}, modes: {} };
for (const [mode, maps] of Object.entries(MAP_POOL)) {
  IMAGES.modes[mode] = imageUrl('modes', mode);
  for (const { map } of maps) IMAGES.maps[map] = imageUrl('maps', map);
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function getRoom(code) {
  const room = rooms.get(String(code || '').toUpperCase().trim());
  if (!room) throw Object.assign(new Error('Room not found. Check the code.'), { status: 404 });
  return room;
}

async function handleApi(req, res, url) {
  const route = url.pathname.slice('/api/'.length);

  if (req.method === 'GET' && route === 'room') {
    const room = getRoom(url.searchParams.get('room'));
    return sendJson(res, 200, { code: room.code, phase: room.phase });
  }

  if (req.method === 'GET' && route === 'maps') return sendJson(res, 200, { maps: MAP_POOL, images: IMAGES, bestOf: BEST_OF });

  if (req.method === 'GET' && route === 'events') {
    const room = getRoom(url.searchParams.get('room'));
    const side = sideForToken(room, url.searchParams.get('token'));
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const client = { res, side };
    room.clients.add(client);
    // Everyone (including this client) gets the new online status.
    broadcast(room, { save: false });
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => {
      clearInterval(ping);
      room.clients.delete(client);
      if (side) broadcast(room, { save: false });
    });
    return;
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
  const body = await readBody(req);

  if (route === 'create') {
    const { room, token, side } = createRoom(body);
    return sendJson(res, 200, { code: room.code, token, side });
  }

  const room = getRoom(body.room);

  if (route === 'join') {
    const existing = sideForToken(room, body.token);
    if (existing) return sendJson(res, 200, { code: room.code, token: body.token, side: existing });
    if (body.rejoin) {
      const { token, side } = rejoinRoom(room, body.rejoin);
      return sendJson(res, 200, { code: room.code, token, side });
    }
    const { token, side } = joinRoom(room, body);
    broadcast(room);
    return sendJson(res, 200, { code: room.code, token, side });
  }

  const side = sideForToken(room, body.token);
  if (!side) return sendJson(res, 403, { error: 'Only the team captains can do that.' });

  if (route === 'ready') setReady(room, side, body.ready);
  else if (route === 'ban') ban(room, side, body.combo);
  else if (route === 'pick') pick(room, side, body.combo, body.variant, false);
  else if (route === 'random') pick(room, side, null, null, true);
  else return sendJson(res, 404, { error: 'Unknown endpoint.' });

  broadcast(room);
  return sendJson(res, 200, { ok: true });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (/^\/img\/(maps|modes)\/[a-z0-9-]+\.png$/.test(url.pathname)) {
      const file = path.join(__dirname, 'public', url.pathname);
      if (fs.existsSync(file)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' });
        fs.createReadStream(file).pipe(res);
        return;
      }
      res.writeHead(404); res.end(); return;
    }
    // Any non-API path serves the SPA, so /ABCDE links work.
    const [file, type] = STATIC[url.pathname] || STATIC['/'];
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(path.join(__dirname, 'public', file)).pipe(res);
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 400, { error: err.message });
  }
});

// Drop idle rooms.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.clients.size === 0 && now - room.lastActive > ROOM_TTL_MS) {
      rooms.delete(code);
      scheduleSave();
    }
  }
}, 10 * 60 * 1000).unref();

if (require.main === module) {
  loadSaved();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { saveNow(); process.exit(0); });
  server.listen(PORT, () => console.log(`Halo map veto running on http://localhost:${PORT}`));
}

module.exports = { server, rooms, serialize, restore, ROOM_TTL_MS };

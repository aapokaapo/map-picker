'use strict';
const test = require('node:test');
const assert = require('node:assert');
process.env.DATA_FILE = ''; // tests never write rooms to disk
const { server, rooms, serialize, restore, ROOM_TTL_MS } = require('../server');

let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
test.after(() => { server.closeAllConnections(); server.close(); });

async function post(path, body) {
  const res = await fetch(`${base}/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
}

// Read one SSE state snapshot.
async function snapshot(code, token) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/events?room=${code}&token=${token || ''}`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  let buf = '';
  while (!buf.includes('\n\n')) buf += new TextDecoder().decode((await reader.read()).value);
  ctrl.abort();
  return JSON.parse(buf.slice(buf.indexOf('data: ') + 6, buf.indexOf('\n\n')));
}

// The pool exactly as Create Room ticks it by default.
async function defaultPool() {
  const { maps } = await (await fetch(`${base}/api/maps`)).json();
  return Object.entries(maps).flatMap(([mode, list]) => list.filter((m) => !m.off).map((m) => ({ mode, map: m.map })));
}

async function readyRoom(config) {
  const c = await post('create', { name: 'Alpha', side: 'home', ...config });
  assert.equal(c.status, 200, c.data.error);
  const j = await post('join', { room: c.data.code.toLowerCase(), name: 'Bravo' });
  assert.equal(j.data.side, 'away');
  await post('ready', { room: c.data.code, token: c.data.token, ready: true });
  await post('ready', { room: c.data.code, token: j.data.token, ready: true });
  return { code: c.data.code, home: c.data.token, away: j.data.token };
}

test('map list: season pool, Fortress/Forbidden off by default, Origin CTF has variants', async () => {
  const { maps } = await (await fetch(`${base}/api/maps`)).json();
  const ctf = maps['Capture the Flag'];
  assert.deepEqual(ctf.find((m) => m.map === 'Origin').variants, ['5 Flag', '3 Flag']);
  assert.ok(ctf.find((m) => m.map === 'Fortress').off);
  assert.ok(ctf.find((m) => m.map === 'Forbidden').off);
  assert.equal((await defaultPool()).length, 19);
});

test('season format: BO7, one map/mode ban each, higher seed picks 1,3,5,7', async () => {
  const pool = await defaultPool();
  const { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, banStarter: 'away', pickStarter: 'home', pool });

  let s = await snapshot(code, home);
  assert.equal(s.phase, 'ban');
  assert.equal(s.turn, 'away');
  assert.equal((await post('ban', { room: code, token: home, combo: pool[0] })).status, 400, 'not your turn');
  assert.equal((await post('ban', { room: code, token: 'nope', combo: pool[0] })).status, 403);

  // Ban only the map/mode combination, not the whole map.
  assert.equal((await post('ban', { room: code, token: away, combo: { mode: 'Slayer', map: 'Streets' } })).status, 200);
  assert.equal((await post('ban', { room: code, token: home, combo: { mode: 'Slayer', map: 'Streets' } })).status, 400, 'already banned');
  assert.equal((await post('ban', { room: code, token: home, combo: { mode: 'Capture the Flag', map: 'Aquarius' } })).status, 200);

  s = await snapshot(code, away);
  assert.equal(s.phase, 'pick');
  assert.equal(s.turn, 'home');
  assert.deepEqual(s.bans.map((b) => [b.side, b.mode, b.map]), [['away', 'Slayer', 'Streets'], ['home', 'Capture the Flag', 'Aquarius']]);
  const keys = s.available.map((x) => `${x.mode}|${x.map}`);
  assert.ok(!keys.includes('Slayer|Streets'));
  assert.ok(keys.includes('King of the Hill|Streets'), 'same map in another mode stays available');
  assert.equal(s.available.length, 17);

  // Banned combo cannot be picked.
  assert.equal((await post('pick', { room: code, token: home, combo: { mode: 'Slayer', map: 'Streets' } })).status, 400);
  // Origin CTF needs a variant.
  const origin = { mode: 'Capture the Flag', map: 'Origin' };
  assert.equal((await post('pick', { room: code, token: home, combo: origin })).status, 400);
  assert.equal((await post('pick', { room: code, token: home, combo: origin, variant: '4 Flag' })).status, 400);
  assert.equal((await post('pick', { room: code, token: home, combo: origin, variant: '3 Flag' })).status, 200); // G1 home

  assert.equal((await post('pick', { room: code, token: away, combo: { mode: 'King of the Hill', map: 'Streets' } })).status, 200); // G2
  assert.equal((await post('pick', { room: code, token: home, combo: { mode: 'Slayer', map: 'Origin' } })).status, 200, 'same map, other mode'); // G3
  for (const token of [away, home, away, home]) { // G4-G7
    assert.equal((await post('random', { room: code, token })).status, 200);
  }
  assert.equal((await post('random', { room: code, token: away })).status, 400, 'series over');

  s = await snapshot(code, null);
  assert.equal(s.you, null);
  assert.equal(s.phase, 'done');
  assert.equal(s.picks.length, 7);
  assert.deepEqual(s.picks.map((p) => p.side), ['home', 'away', 'home', 'away', 'home', 'away', 'home']);
  assert.equal(s.picks[0].variant, '3 Flag');
  assert.equal(s.picks[1].variant, null);
  assert.equal(new Set(s.picks.map((p) => `${p.mode}|${p.map}`)).size, 7, 'no combination twice');
  for (const p of s.picks) assert.ok(!(p.mode === 'Slayer' && p.map === 'Streets'));
  assert.ok(!JSON.stringify(s).includes(home), 'tokens must not leak');
});

test('random pick of Origin CTF also picks a variant', async () => {
  const pool = [{ mode: 'Capture the Flag', map: 'Origin' }, { mode: 'Slayer', map: 'Recharge' }, { mode: 'Oddball', map: 'Lattice' }];
  const { code, home, away } = await readyRoom({ bestOf: 3, bansPerTeam: 0, pool });
  for (const token of [home, away, home]) await post('random', { room: code, token });
  const s = await snapshot(code, home);
  const origin = s.picks.find((p) => p.map === 'Origin');
  assert.ok(['5 Flag', '3 Flag'].includes(origin.variant));
});

test('rejects bad configs and impossible bans', async () => {
  const pool = await defaultPool();
  assert.equal((await post('create', { bestOf: 4, bansPerTeam: 0, pool })).status, 400);
  // Series length defaults to BO7.
  const d = await post('create', { bansPerTeam: 1, pool });
  assert.equal((await snapshot(d.data.code, d.data.token)).config.bestOf, 7);
  assert.equal((await post('join', { room: 'ZZZZZ' })).status, 404);
  // Unknown combos are dropped: Fortress is not a Slayer map.
  const small = [{ mode: 'Slayer', map: 'Fortress' }, { mode: 'Slayer', map: 'Recharge' }, { mode: 'Oddball', map: 'Lattice' }, { mode: 'Strongholds', map: 'Live Fire' }];
  assert.equal((await post('create', { bestOf: 3, bansPerTeam: 1, pool: small })).status, 400, '3 combos - 2 bans < 3');
  // No-repeat option needs enough different maps.
  const tiny = [{ mode: 'Slayer', map: 'Recharge' }, { mode: 'Strongholds', map: 'Recharge' }, { mode: 'Oddball', map: 'Lattice' }];
  assert.equal((await post('create', { bestOf: 3, bansPerTeam: 0, noRepeatMaps: true, pool: tiny })).status, 400);
  // Room full -> 409 (spectator)
  const r = await readyRoom({ bestOf: 3, bansPerTeam: 1, pool });
  assert.equal((await post('join', { room: r.code })).status, 409);

  // A ban that would make the series impossible is refused.
  const p = [['Slayer', 'Recharge'], ['Strongholds', 'Recharge'], ['Oddball', 'Lattice'], ['King of the Hill', 'Streets'], ['Slayer', 'Origin']]
    .map(([mode, map]) => ({ mode, map }));
  const g = await readyRoom({ bestOf: 3, bansPerTeam: 1, banStarter: 'home', noRepeatMaps: true, pool: p });
  assert.equal((await post('ban', { room: g.code, token: g.home, combo: p[2] })).status, 200); // Lattice out: 3 maps left
  assert.equal((await post('ban', { room: g.code, token: g.away, combo: p[3] })).status, 400); // would leave 2 maps
  assert.equal((await post('ban', { room: g.code, token: g.away, combo: p[0] })).status, 200); // Recharge still via Strongholds
});

// Open a live connection and collect every state it receives.
async function listen(code, token) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/events?room=${code}&token=${token || ''}`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  const states = [];
  let buf = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          if (chunk.startsWith('data: ')) states.push(JSON.parse(chunk.slice(6)));
        }
      }
    } catch { /* aborted */ }
  })();
  const until = async (pred) => {
    for (let t = 0; t < 100; t++) { const s = states.findLast(pred); if (s) return s; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error('timed out waiting for state');
  };
  return { close: () => ctrl.abort(), until, last: () => states[states.length - 1] };
}

test('reconnect: online status, rejoin code from another device, seat kept', async () => {
  const pool = await defaultPool();
  const { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, banStarter: 'away', pool });

  const h = await listen(code, home);
  const a = await listen(code, away);
  let s = await h.until((x) => x.captains.away.online && x.captains.home.online);
  assert.match(s.rejoinCode, /^[A-Z0-9]{6}$/);
  const homeRejoin = s.rejoinCode;
  const awayRejoin = (await a.until(() => true)).rejoinCode;
  assert.notEqual(homeRejoin, awayRejoin);

  // Spectators never see rejoin codes.
  const spec = await snapshot(code, null);
  assert.equal(spec.rejoinCode, null);
  assert.ok(!JSON.stringify(spec).includes(homeRejoin));

  // Away drops: home sees it offline.
  a.close();
  await h.until((x) => !x.captains.away.online);

  // Away comes back on a new device with the rejoin code (lower-case, with a typo-space).
  const r = await post('join', { room: code, rejoin: ` ${awayRejoin.toLowerCase()}` });
  assert.equal(r.status, 200);
  assert.equal(r.data.side, 'away');
  assert.equal(r.data.token, away);
  const a2 = await listen(code, r.data.token);
  await h.until((x) => x.captains.away.online);

  // Wrong code is refused and does not give a seat.
  assert.equal((await post('join', { room: code, rejoin: 'ZZZZZZ' })).status, 403);

  // Away can act with the restored seat (away bans first in this room).
  s = await snapshot(code, home);
  assert.equal(s.phase, 'ban');
  assert.equal((await post('ban', { room: code, token: r.data.token, combo: pool[0] })).status, 200);
  h.close(); a2.close();
});

test('rejoin codes lock after repeated wrong guesses', async () => {
  const pool = await defaultPool();
  const { code } = await readyRoom({ bestOf: 3, bansPerTeam: 0, pool });
  for (let i = 0; i < 20; i++) assert.equal((await post('join', { room: code, rejoin: 'AAAAAA' })).status, 403);
  assert.equal((await post('join', { room: code, rejoin: 'AAAAAA' })).status, 429);
});

test('rooms survive a server restart (save + restore) and the timeout is generous', async () => {
  assert.ok(ROOM_TTL_MS >= 24 * 60 * 60 * 1000);
  const pool = await defaultPool();
  const { code, home } = await readyRoom({ bestOf: 5, bansPerTeam: 1, pool });
  await post('ban', { room: code, token: home, combo: pool[3] });
  const saved = JSON.parse(JSON.stringify(serialize()));
  assert.ok(!JSON.stringify(saved).includes('"clients"'));
  rooms.clear();
  assert.equal((await fetch(`${base}/api/room?room=${code}`)).status, 404);
  restore(saved);
  assert.equal((await fetch(`${base}/api/room?room=${code}`)).status, 200);
  const s = await snapshot(code, home);
  assert.equal(s.you, 'home');
  assert.equal(s.bans.length, 1);
  assert.equal(s.config.bestOf, 5);
});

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
  return Object.entries(maps).flatMap(([mode, list]) => list.filter((m) => !m.off)
    .map((m) => ({ mode, map: m.map, ...(m.variant ? { variant: m.variant } : {}) })));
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

test('map list: season pool, extra maps off by default, Origin 3 Flag and 5 Flag as separate entries', async () => {
  const { maps } = await (await fetch(`${base}/api/maps`)).json();
  const ctf = maps['Capture the Flag'];
  assert.deepEqual(ctf.map((m) => [m.map, m.variant || null]), [
    ['Aquarius', null], ['Origin', '3 Flag'], ['Origin', '5 Flag'], ['Empyrean', null], ['Fortress', null], ['Forbidden', null]]);
  assert.ok(ctf.find((m) => m.map === 'Fortress').off);
  assert.ok(ctf.find((m) => m.map === 'Forbidden').off);
  const off = Object.entries(maps).flatMap(([mode, list]) => list.filter((m) => m.off).map((m) => `${mode}: ${m.map}`));
  assert.deepEqual(off.sort(), [
    'Capture the Flag: Forbidden', 'Capture the Flag: Fortress',
    'King of the Hill: Interference', 'King of the Hill: Vacancy',
    'Oddball: Vacancy', 'Slayer: Interference',
    'Strongholds: Interference', 'Strongholds: Streets',
  ]);
  assert.equal((await defaultPool()).length, 20, 'default pool unchanged');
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
  assert.equal(s.available.length, 18);

  // Banned combo cannot be picked.
  assert.equal((await post('pick', { room: code, token: home, combo: { mode: 'Slayer', map: 'Streets' } })).status, 400);
  // Origin CTF is picked as "Origin 3 Flag" or "Origin 5 Flag".
  const origin3 = { mode: 'Capture the Flag', map: 'Origin', variant: '3 Flag' };
  const origin5 = { mode: 'Capture the Flag', map: 'Origin', variant: '5 Flag' };
  assert.equal((await post('pick', { room: code, token: home, combo: { mode: 'Capture the Flag', map: 'Origin' } })).status, 400);
  assert.equal((await post('pick', { room: code, token: home, combo: { ...origin3, variant: '4 Flag' } })).status, 400);
  assert.equal((await post('pick', { room: code, token: home, combo: origin3 })).status, 200); // G1 home
  // Picking 3 Flag also blocks 5 Flag.
  s = await snapshot(code, away);
  assert.ok(!s.available.some((x) => x.map === 'Origin' && x.mode === 'Capture the Flag'));
  assert.equal((await post('pick', { room: code, token: away, combo: origin5 })).status, 400);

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

test('banning Origin 5 Flag also removes Origin 3 Flag', async () => {
  const pool = await defaultPool();
  const { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, banStarter: 'home', pool });
  assert.equal((await post('ban', { room: code, token: home, combo: { mode: 'Capture the Flag', map: 'Origin', variant: '5 Flag' } })).status, 200);
  assert.equal((await post('ban', { room: code, token: away, combo: { mode: 'Capture the Flag', map: 'Origin', variant: '3 Flag' } })).status, 400);
  let s = await snapshot(code, home);
  assert.deepEqual([s.bans[0].map, s.bans[0].variant], ['Origin', '5 Flag']);
  assert.ok(!s.available.some((x) => x.map === 'Origin' && x.mode === 'Capture the Flag'));
  assert.ok(s.available.some((x) => x.map === 'Origin' && x.mode === 'Slayer'), 'Origin Slayer unaffected');
  assert.equal((await post('ban', { room: code, token: away, combo: { mode: 'Slayer', map: 'Origin' } })).status, 200);
  s = await snapshot(code, home);
  assert.equal(s.phase, 'pick');
  assert.equal((await post('pick', { room: code, token: home, combo: { mode: 'Capture the Flag', map: 'Origin', variant: '3 Flag' } })).status, 400);
});

test('random pick never repeats a map/mode combination already picked (incl. the other Origin variant)', async () => {
  // Small pool so every random pick is forced to avoid earlier ones: 3 groups, 4 entries, BO3.
  const pool = [
    { mode: 'Capture the Flag', map: 'Origin', variant: '3 Flag' },
    { mode: 'Capture the Flag', map: 'Origin', variant: '5 Flag' },
    { mode: 'Slayer', map: 'Recharge' },
    { mode: 'Oddball', map: 'Lattice' },
  ];
  for (let run = 0; run < 25; run++) {
    const { code, home, away } = await readyRoom({ bestOf: 3, bansPerTeam: 0, pool });
    for (const token of [home, away, home]) assert.equal((await post('random', { room: code, token })).status, 200);
    const s = await snapshot(code, home);
    assert.equal(s.phase, 'done');
    assert.equal(new Set(s.picks.map((p) => `${p.mode}|${p.map}`)).size, 3, JSON.stringify(s.picks));
  }
  // Origin CTF counts as ONE option: with Origin 3/5 Flag + Recharge Slayer + Lattice Oddball,
  // the first random pick lands on Origin about 1/3 of the time (not 1/2), and both variants occur.
  const counts = { origin: 0, '3 Flag': 0, '5 Flag': 0 };
  const N = 300;
  for (let run = 0; run < N; run++) {
    const { code, home } = await readyRoom({ bestOf: 1 + 2, bansPerTeam: 0, pool });
    await post('random', { room: code, token: home });
    const p = (await snapshot(code, home)).picks[0];
    if (p.map === 'Origin') { counts.origin++; counts[p.variant]++; }
  }
  assert.ok(counts.origin > N * 0.22 && counts.origin < N * 0.45, `Origin picked ${counts.origin}/${N}`);
  assert.ok(counts['3 Flag'] > 0 && counts['5 Flag'] > 0, JSON.stringify(counts));

  // Full season pool: 7 random picks, all different combinations.
  const big = await defaultPool();
  for (let run = 0; run < 10; run++) {
    const { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 0, pool: big });
    for (let i = 0; i < 7; i++) await post('random', { room: code, token: i % 2 ? away : home });
    const s = await snapshot(code, home);
    assert.equal(s.picks.length, 7);
    assert.equal(new Set(s.picks.map((p) => `${p.mode}|${p.map}`)).size, 7);
  }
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
test('forced Slayer: games 2, 5 and 7 are Slayer, the rest objective', async () => {
  const pool = await defaultPool();
  const slayer = (map) => ({ mode: 'Slayer', map });
  const koth = (map) => ({ mode: 'King of the Hill', map });

  // Off unless asked for.
  let { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, pool });
  assert.deepEqual((await snapshot(code, home)).config.slayerGames, []);

  ({ code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, banStarter: 'away', pickStarter: 'home', forceSlayer: true, pool }));
  let s = await snapshot(code, home);
  assert.deepEqual(s.config.slayerGames, [2, 5, 7]);
  assert.equal((await post('ban', { room: code, token: away, combo: slayer('Streets') })).status, 200);
  assert.equal((await post('ban', { room: code, token: home, combo: slayer('Solitude') })).status, 200);

  s = await snapshot(code, home);
  assert.equal(s.phase, 'pick');
  assert.ok(s.available.length && s.available.every((c) => c.mode !== 'Slayer'), 'game 1 is objective');
  let r = await post('pick', { room: code, token: home, combo: slayer('Recharge') });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /objective/);
  assert.equal((await post('pick', { room: code, token: home, combo: koth('Streets') })).status, 200); // G1

  s = await snapshot(code, away);
  assert.ok(s.available.every((c) => c.mode === 'Slayer'), 'game 2 is Slayer');
  r = await post('pick', { room: code, token: away, combo: koth('Recharge') });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Slayer/);
  assert.equal((await post('pick', { room: code, token: away, combo: slayer('Recharge') })).status, 200); // G2

  const tokens = { home, away };
  for (let g = 3; g <= 7; g++) {
    assert.equal((await post('random', { room: code, token: tokens[g % 2 ? 'home' : 'away'] })).status, 200);
  }
  s = await snapshot(code, null);
  assert.equal(s.phase, 'done');
  assert.deepEqual(s.picks.map((p) => p.mode === 'Slayer'), [false, true, false, false, true, false, true]);
});

test('forced Slayer: random picks always follow the rule', async () => {
  const pool = await defaultPool();
  for (let i = 0; i < 25; i++) {
    const { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, forceSlayer: true, pool });
    let s = await snapshot(code, home);
    const tok = (side) => (side === 'home' ? home : away);
    while (s.phase === 'ban') {
      assert.equal((await post('ban', { room: code, token: tok(s.turn), combo: s.available[0] })).status, 200);
      s = await snapshot(code, home);
    }
    while (s.phase === 'pick') {
      assert.equal((await post('random', { room: code, token: tok(s.turn) })).status, 200);
      s = await snapshot(code, home);
    }
    assert.deepEqual(s.picks.map((p) => p.mode === 'Slayer'), [false, true, false, false, true, false, true]);
  }
});

test('forced Slayer: bans that would leave too few Slayer maps are refused, and bad pools rejected', async () => {
  const pool = await defaultPool();
  const onlyThreeSlayer = pool.filter((c) => c.mode !== 'Slayer' || ['Live Fire', 'Recharge', 'Streets'].includes(c.map));
  const { code, home, away } = await readyRoom({ bestOf: 7, banStarter: 'home', forceSlayer: true, bansPerTeam: 1, pool: onlyThreeSlayer });
  const r = await post('ban', { room: code, token: home, combo: { mode: 'Slayer', map: 'Streets' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /too few/);
  const s = await snapshot(code, away);
  assert.ok(s.available.every((c) => c.mode !== 'Slayer'), 'Slayer combos cannot be banned');

  const twoSlayer = pool.filter((c) => c.mode !== 'Slayer' || ['Live Fire', 'Recharge'].includes(c.map));
  const c = await post('create', { name: 'A', side: 'home', bestOf: 7, bansPerTeam: 1, forceSlayer: true, pool: twoSlayer });
  assert.equal(c.status, 400);
  assert.match(c.data.error, /Slayer/);
  // BO3 only needs game 2 to be Slayer.
  const bo3 = await post('create', { name: 'A', side: 'home', bestOf: 3, bansPerTeam: 1, forceSlayer: true, pool: twoSlayer });
  assert.equal(bo3.status, 200, bo3.data.error);
});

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

test('reconnect: same browser gets its seat back with the room code; extra people are spectators', async () => {
  const pool = await defaultPool();
  const { code, home, away } = await readyRoom({ bestOf: 7, bansPerTeam: 1, banStarter: 'away', pool });

  const h = await listen(code, home);
  const a = await listen(code, away);
  await h.until((x) => x.captains.away.online && x.captains.home.online);

  // Away drops: home sees it offline.
  a.close();
  await h.until((x) => !x.captains.away.online);

  // Away comes back in the same browser: Join Room with the room code sends the saved seat.
  const r = await post('join', { room: code.toLowerCase(), token: away });
  assert.equal(r.status, 200);
  assert.equal(r.data.side, 'away');
  assert.equal(r.data.token, away);
  const a2 = await listen(code, away);
  const back = await h.until((x) => x.captains.away.online);
  assert.equal(back.captains.away.name, 'Bravo');

  // Someone else with the room code (no saved seat, or a made-up one) only gets to watch.
  assert.equal((await post('join', { room: code, name: 'Sneaky' })).status, 409);
  assert.equal((await post('join', { room: code, name: 'Sneaky', token: 'f'.repeat(32) })).status, 409);
  const spec = await snapshot(code, null);
  assert.equal(spec.you, null);
  assert.equal(spec.captains.away.name, 'Bravo');
  assert.equal(spec.captains.home.name, 'Alpha');
  assert.ok(!JSON.stringify(spec).includes('rejoin'));
  assert.equal((await post('ban', { room: code, token: null, combo: pool[0] })).status, 403);

  // The returning captain can act with the seat.
  assert.equal((await post('ban', { room: code, token: away, combo: pool[0] })).status, 200);
  h.close(); a2.close();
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

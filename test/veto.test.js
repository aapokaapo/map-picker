'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { server } = require('../server');

let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
test.after(() => server.close());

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

const pool = [
  ['Slayer', 'Aquarius'], ['Slayer', 'Live Fire'], ['Slayer', 'Recharge'],
  ['Capture the Flag', 'Fortress'], ['Capture the Flag', 'Aquarius'],
  ['Oddball', 'Streets'], ['Oddball', 'Lattice'], ['Strongholds', 'Solitude'],
].map(([mode, map]) => ({ mode, map }));

test('full BO3 veto: create, join, ready, bans, picks, random pick', async () => {
  const c = await post('create', { name: 'Alpha', side: 'home', bestOf: 3, bansPerTeam: 2, banStarter: 'away', pickStarter: 'home', pool });
  assert.equal(c.status, 200);
  assert.match(c.data.code, /^[A-Z0-9]{5}$/);
  const home = c.data.token, code = c.data.code;

  const j = await post('join', { room: code.toLowerCase(), name: 'Bravo' });
  assert.equal(j.data.side, 'away');
  const away = j.data.token;

  // Room full -> 409
  assert.equal((await post('join', { room: code, name: 'X' })).status, 409);

  await post('ready', { room: code, token: home, ready: true });
  let s = await snapshot(code, home);
  assert.equal(s.phase, 'lobby');
  await post('ready', { room: code, token: away, ready: true });
  s = await snapshot(code, home);
  assert.equal(s.phase, 'ban');
  assert.equal(s.turn, 'away');

  // Wrong turn rejected
  assert.equal((await post('ban', { room: code, token: home, combo: pool[0] })).status, 400);
  // Spectator / bad token rejected
  assert.equal((await post('ban', { room: code, token: 'nope', combo: pool[0] })).status, 403);

  await post('ban', { room: code, token: away, combo: pool[0] });
  // Cannot ban already banned
  assert.equal((await post('ban', { room: code, token: home, combo: pool[0] })).status, 400);
  await post('ban', { room: code, token: home, combo: pool[3] });
  await post('ban', { room: code, token: away, combo: pool[5] });
  await post('ban', { room: code, token: home, combo: pool[7] });

  s = await snapshot(code, away);
  assert.equal(s.phase, 'pick');
  assert.equal(s.turn, 'home');
  assert.equal(s.bans.length, 4);

  await post('pick', { room: code, token: home, combo: pool[1] }); // Slayer Live Fire
  s = await snapshot(code, away);
  // No-repeat: Aquarius CTF still available, Live Fire gone; banned ones gone
  const keys = s.available.map((x) => `${x.mode}|${x.map}`);
  assert.ok(!keys.includes('Slayer|Live Fire'));
  assert.ok(!keys.includes('Slayer|Aquarius'));
  assert.ok(keys.includes('Capture the Flag|Aquarius'));

  const r = await post('random', { room: code, token: away });
  assert.equal(r.status, 200);
  await post('random', { room: code, token: home });

  s = await snapshot(code, null);
  assert.equal(s.you, null);
  assert.equal(s.phase, 'done');
  assert.equal(s.picks.length, 3);
  assert.deepEqual(s.picks.map((p) => p.side), ['home', 'away', 'home']);
  assert.ok(s.picks[1].random && s.picks[2].random);
  assert.equal(new Set(s.picks.map((p) => p.map)).size, 3);
  assert.ok(!JSON.stringify(s).includes(home), 'tokens must not leak');
});

test('rejects bad configs and impossible bans', async () => {
  assert.equal((await post('create', { bestOf: 4, bansPerTeam: 0, pool })).status, 400);
  // 8 combos - 6 bans < 3
  assert.equal((await post('create', { bestOf: 3, bansPerTeam: 3, pool })).status, 400);
  // Only 2 distinct maps with no-repeat for a BO3
  const tiny = [{ mode: 'Slayer', map: 'Aquarius' }, { mode: 'Capture the Flag', map: 'Aquarius' }, { mode: 'Slayer', map: 'Recharge' }];
  assert.equal((await post('create', { bestOf: 3, bansPerTeam: 0, pool: tiny })).status, 400);
  assert.equal((await post('join', { room: 'ZZZZZ' })).status, 404);

  // Ban that would leave too few distinct maps is refused
  const p = [['Slayer', 'Aquarius'], ['Capture the Flag', 'Aquarius'], ['Slayer', 'Recharge'], ['Oddball', 'Streets'], ['Oddball', 'Lattice']].map(([mode, map]) => ({ mode, map }));
  const c = await post('create', { bestOf: 3, bansPerTeam: 1, banStarter: 'home', pool: p });
  const j = await post('join', { room: c.data.code });
  await post('ready', { room: c.data.code, token: c.data.token, ready: true });
  await post('ready', { room: c.data.code, token: j.data.token, ready: true });
  assert.equal((await post('ban', { room: c.data.code, token: c.data.token, combo: p[2] })).status, 200); // Recharge out -> 3 maps left
  assert.equal((await post('ban', { room: c.data.code, token: j.data.token, combo: p[3] })).status, 400); // would leave 2
  assert.equal((await post('ban', { room: c.data.code, token: j.data.token, combo: p[0] })).status, 200); // Aquarius still via CTF
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { createD1 } from './d1-shim.js';
import { id, wire } from './helpers.js';
import { ipBucket } from '../src/ip.js';
import { recompute } from '../src/recompute.js';

const URL_ = 'https://w.test/api/samples';
const post = (env, body, { type = 'application/json', ip = '203.0.113.7', headers = {} } = {}) =>
  worker.fetch(new Request(URL_, {
    method: 'POST',
    headers: { 'content-type': type, 'cf-connecting-ip': ip, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }), env);
const good = (install = 1) => ({ samples: [wire(install, Date.now() - 60000)] });
const setup = () => ({ DB: createD1(), IP_SALT: 'x' });

test('good POST is stored, with no CORS header', async () => {
  const env = setup();
  const res = await post(env, good());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, accepted: 1, rejected: [] });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(env.DB.rows('SELECT COUNT(*) AS n FROM samples')[0].n, 1);
  assert.equal(env.DB.rows('SELECT COUNT(*) AS n FROM install_daily')[0].n, 1);
  const salted = env.DB.rows('SELECT ip_hash FROM samples')[0].ip_hash;
  await post({ ...env, IP_SALT: 'y' }, good(2));
  assert.notEqual(env.DB.rows('SELECT ip_hash FROM samples WHERE install_id = ?', id(2))[0].ip_hash, salted);
});

test('415 for text/plain (no preflight cross-site posts)', async () => {
  const res = await post(setup(), good(), { type: 'text/plain' });
  assert.equal(res.status, 415);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('413 from content-length before reading, and from the real size', async () => {
  const env = setup();
  assert.equal((await post(env, '{}', { headers: { 'content-length': String(70000) } })).status, 413);
  assert.equal((await post(env, `{"samples":[],"pad":"${'x'.repeat(70000)}"}`)).status, 413);
});

test('503 when IP_SALT is missing', async () => {
  const res = await post({ DB: createD1() }, good());
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'not configured' });
});

test('400 for a plan key outside the allowlist', async () => {
  const res = await post(setup(), { samples: [wire(1, Date.now() - 60000, { plan_key: 'claude/hacker' })] });
  assert.equal(res.status, 400);
});

test('20 installs from one IP are accepted, the 21st gets 429; known installs still pass', async () => {
  const env = setup();
  for (let i = 1; i <= 20; i++) assert.equal((await post(env, good(i))).status, 200, `install ${i}`);
  assert.equal((await post(env, good(21))).status, 429);
  assert.equal((await post(env, good(21), { ip: '198.51.100.1' })).status, 200);
  assert.equal((await post(env, good(2))).status, 200);
});

test('IPv6 addresses in the same /64 share a bucket', async () => {
  assert.equal(ipBucket('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(ipBucket('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
  assert.equal(ipBucket('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(ipBucket('192.0.2.1'), '192.0.2.1');
  const env = setup();
  for (let i = 1; i <= 20; i++) assert.equal((await post(env, good(i), { ip: `2001:db8:1:2:${i.toString(16)}::${i}` })).status, 200);
  assert.equal((await post(env, good(21), { ip: '2001:db8:1:2:ffff:ffff:ffff:ffff' })).status, 429);
  assert.equal((await post(env, good(21), { ip: '2001:db8:1:3::1' })).status, 200);
});

test('429 when an install goes over 300 samples a day', async () => {
  const env = setup();
  const now = Date.now();
  for (let b = 0; b < 6; b++) {
    const samples = Array.from({ length: 50 }, (_, k) => wire(1, now - (b * 50 + k + 1) * 1000));
    assert.equal((await post(env, { samples })).status, 200);
  }
  assert.equal((await post(env, { samples: [wire(1, now - 999999)] })).status, 429);
});

test('GET pages read the snapshot and keep CORS + caching', async () => {
  const env = setup();
  const before = await worker.fetch(new Request('https://w.test/api/summary.json'), env);
  assert.equal(before.status, 200);
  assert.deepEqual((await before.json()).cards, []);
  assert.equal(before.headers.get('access-control-allow-origin'), '*');
  assert.equal(before.headers.get('cache-control'), 'public, max-age=300');
  for (let i = 1; i <= 3; i++) await post(env, good(i), { ip: `198.51.100.${i}` });
  await recompute(env.DB, Date.now());
  const summary = await (await worker.fetch(new Request('https://w.test/api/summary.json'), env)).json();
  assert.equal(summary.cards[0].models[0].latest.installs, 3);
  const page = await (await worker.fetch(new Request('https://w.test/'), env)).text();
  assert.match(page, /Max 5x/);
  const feed = await worker.fetch(new Request('https://w.test/feed.xml'), env);
  assert.match(await feed.text(), /<rss version="2.0">/);
});

test('scheduled awaits the recompute and logs errors', async () => {
  const env = setup();
  await worker.scheduled({}, env, { waitUntil() {} });
  assert.equal(env.DB.rows('SELECT COUNT(*) AS n FROM snapshot')[0].n, 1);
  const logged = [];
  const orig = console.error;
  console.error = (...a) => logged.push(a);
  try {
    await assert.rejects(worker.scheduled({}, { DB: { prepare() { throw new Error('boom'); }, batch() {} } }, {}));
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 1);
});

test('mixed batch: the good samples are stored, the bad one is reported, limits count only accepted', async () => {
  const env = setup();
  const now = Date.now();
  const res = await post(env, { samples: [wire(1, now - 60000), wire(1, now - 120000, { plan_key: 'codex/go' }), wire(1, now - 180000)] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, accepted: 2, rejected: [{ index: 1, error: 'bad plan_key' }] });
  assert.equal(env.DB.rows('SELECT COUNT(*) AS n FROM samples')[0].n, 2);
  assert.equal(env.DB.rows("SELECT SUM(n) AS n FROM usage WHERE key LIKE 'i:%'")[0].n, 2);
});

test('400 when every sample is bad, or install ids are mixed', async () => {
  const env = setup();
  const now = Date.now();
  const all = await post(env, { samples: [wire(1, now - 60000, { window: '1d' }), wire(1, now - 120000, { plan_key: 'x' })] });
  assert.equal(all.status, 400);
  assert.equal((await all.json()).rejected.length, 2);
  assert.equal((await post(env, { samples: [wire(1, now - 60000), wire(2, now - 120000)] })).status, 400);
  assert.equal(env.DB.rows('SELECT COUNT(*) AS n FROM samples')[0].n, 0);
});

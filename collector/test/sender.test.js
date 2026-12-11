import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { flush } from '../src/sender.js';
import { paths } from '../src/paths.js';
import { writeJsonl, readJsonl } from '../src/jsonfile.js';

const setup = (n) => {
  const p = paths({ WATCHERATOR_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'wtr-')) });
  writeJsonl(p.queue, Array.from({ length: n }, (_, i) => ({ i })));
  return p;
};
const reply = (status) => async () => ({ ok: status < 300, status, text: async () => 'msg' });

test('sends in batches of 50 and empties the queue', async () => {
  const p = setup(120);
  const bodies = [];
  const fetchImpl = async (url, init) => {
    assert.equal(url, 'https://x.test/api/samples');
    bodies.push(JSON.parse(init.body).samples.length);
    return { ok: true, status: 200 };
  };
  assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl }), { sent: 120, remaining: 0 });
  assert.deepEqual(bodies, [50, 50, 20]);
  assert.equal(readJsonl(p.queue).length, 0);
  assert.equal(readJsonl(p.sent).length, 120);
});

test('keeps everything on network error, 429 or 5xx', async () => {
  for (const fetchImpl of [async () => { throw new Error('offline') }, reply(429), reply(503)]) {
    const p = setup(3);
    assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl }), { sent: 0, remaining: 3 });
    assert.equal(readJsonl(p.queue).length, 3);
  }
});

test('drops a batch the server rejects with 4xx and logs it', async () => {
  const p = setup(2);
  const logs = [];
  assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl: reply(400), log: (m) => logs.push(m) }), { sent: 0, remaining: 0 });
  assert.match(logs[0], /rejected 2 samples \(400\)/);
});

test('trims sent.jsonl to the last 1000 lines after a flush', async () => {
  const p = setup(1100);
  await flush({ p, endpoint: 'https://x.test', fetchImpl: async () => ({ ok: true, status: 200 }) });
  const sent = readJsonl(p.sent);
  assert.equal(sent.length, 1000);
  assert.equal(sent.at(-1).sample.i, 1099);
});

test('logs one line when the server accepts a batch but rejects some samples', async () => {
  const p = setup(3);
  const logs = [];
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accepted: 2, rejected: [{ index: 1, error: 'bad plan_key' }] }) });
  assert.deepEqual(await flush({ p, endpoint: 'https://x.test', fetchImpl, log: (m) => logs.push(m) }), { sent: 3, remaining: 0 });
  assert.deepEqual(logs, ['server rejected 1 of 3 samples, first: bad plan_key']);
});

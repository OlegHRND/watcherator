import { readJsonl, writeJsonl, appendJsonl } from './jsonfile.js';

const BATCH = 50;
const SENT_KEEP = 1000;

// The server answers 200 with { rejected: [{ index, error }] } when only some samples were bad.
async function partlyRejected(res) {
  try {
    const body = JSON.parse(await res.text());
    return Array.isArray(body?.rejected) ? body.rejected : [];
  } catch {
    return [];
  }
}

export async function flush({ p, endpoint, fetchImpl = fetch, log = () => {} }) {
  const queue = readJsonl(p.queue);
  if (!queue.length) return { sent: 0, remaining: 0 };
  let i = 0;
  let sent = 0;
  for (; i < queue.length; i += BATCH) {
    const batch = queue.slice(i, i + BATCH);
    let res;
    try {
      res = await fetchImpl(`${endpoint}/api/samples`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ samples: batch }),
      });
    } catch (e) {
      log(`send failed, will retry: ${e.message}`);
      break;
    }
    if (res.ok) {
      for (const sample of batch) appendJsonl(p.sent, { at: Date.now(), sample });
      sent += batch.length;
      const rejected = await partlyRejected(res);
      if (rejected.length) log(`server rejected ${rejected.length} of ${batch.length} samples, first: ${rejected[0].error}`);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      log(`server busy (${res.status}), will retry`);
      break;
    }
    const text = await res.text().catch(() => '');
    log(`server rejected ${batch.length} samples (${res.status}): ${text}`);
  }
  writeJsonl(p.queue, queue.slice(i));
  if (sent) {
    const all = readJsonl(p.sent);
    if (all.length > SENT_KEEP) writeJsonl(p.sent, all.slice(-SENT_KEEP));
  }
  return { sent, remaining: queue.length - Math.min(i, queue.length) };
}

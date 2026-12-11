import { validateBatch } from './validate.js';
import { checkLimits, storeSamples } from './ingest.js';
import { recompute } from './recompute.js';
import { readSnapshotJson, loadAlertEvents } from './db.js';
import { hashIp } from './ip.js';
import { renderPage, renderAbout, renderFeed } from './page.js';

const MAX_BODY = 64 * 1024;
const PUBLIC_CACHE = 'public, max-age=300';

// GET responses are public data and may be read cross-site; POST responses carry no CORS header.
const respond = (body, type, { status = 200, cache = PUBLIC_CACHE, cors = true } = {}) => {
  const headers = { 'content-type': type, 'cache-control': cache };
  if (cors) headers['access-control-allow-origin'] = '*';
  return new Response(body, { status, headers });
};
const JSON_TYPE = 'application/json; charset=utf-8';
const json = (value, status = 200) => respond(JSON.stringify(value), JSON_TYPE, { status, cache: status === 200 ? PUBLIC_CACHE : 'no-store' });
const postReply = (value, status = 200) => respond(JSON.stringify(value), JSON_TYPE, { status, cache: 'no-store', cors: false });
const html = (text) => respond(text, 'text/html; charset=utf-8');

// Reads the body but stops as soon as it passes max bytes. Returns null when too large.
async function readCapped(request, max) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function handleSamples(request, env) {
  const type = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!type.startsWith('application/json')) return postReply({ error: 'content-type must be application/json' }, 415);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return postReply({ error: 'too large' }, 413);
  if (!env.IP_SALT) return postReply({ error: 'not configured' }, 503);
  const text = await readCapped(request, MAX_BODY);
  if (text === null) return postReply({ error: 'too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return postReply({ error: 'invalid JSON' }, 400);
  }
  const now = Date.now();
  const v = validateBatch(body, now);
  if (!v.ok) return postReply(v.rejected ? { error: v.error, rejected: v.rejected } : { error: v.error }, 400);
  const installId = v.value[0].install_id;
  const ipHash = await hashIp(env.IP_SALT, request.headers.get('cf-connecting-ip') ?? 'unknown');
  const limited = await checkLimits(env.DB, { installId, ipHash, count: v.value.length, now });
  if (limited) return postReply({ error: limited }, 429);
  await storeSamples(env.DB, v.value, ipHash, now);
  return postReply({ ok: true, accepted: v.value.length, rejected: v.rejected });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === 'POST /api/samples') return await handleSamples(request, env);
      if (route === 'GET /') return html(renderPage(JSON.parse(await readSnapshotJson(env.DB, Date.now()))));
      if (route === 'GET /about') return html(renderAbout());
      if (route === 'GET /api/summary.json') return respond(await readSnapshotJson(env.DB, Date.now()), JSON_TYPE);
      if (route === 'GET /feed.xml') return respond(renderFeed(await loadAlertEvents(env.DB), url.origin), 'application/rss+xml; charset=utf-8');
      return json({ error: 'not found' }, 404);
    } catch (e) {
      console.error(e);
      return request.method === 'POST' ? postReply({ error: 'server error' }, 500) : json({ error: 'server error' }, 500);
    }
  },
  async scheduled(_event, env) {
    try {
      await recompute(env.DB, Date.now());
    } catch (e) {
      console.error('recompute failed', e);
      throw e;
    }
  },
};

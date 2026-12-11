import { validateBatch } from './validate.js';
import { countSince, insertSamples, recompute, loadSummary, loadAllAlerts } from './db.js';
import { renderPage, renderAbout, renderFeed } from './page.js';

const DAY = 86400000;
const PER_INSTALL_PER_DAY = 300;
const PER_IP_PER_DAY = 2000;

const respond = (body, type, status = 200, cache = 'public, max-age=300') =>
  new Response(body, { status, headers: { 'content-type': type, 'cache-control': cache, 'access-control-allow-origin': '*' } });
const json = (value, status = 200) => respond(JSON.stringify(value), 'application/json; charset=utf-8', status, status === 200 ? 'public, max-age=300' : 'no-store');
const html = (text) => respond(text, 'text/html; charset=utf-8');

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function handleSamples(request, env) {
  const text = await request.text();
  if (text.length > 64 * 1024) return json({ error: 'too large' }, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'invalid JSON' }, 400);
  }
  const now = Date.now();
  const v = validateBatch(body, now);
  if (!v.ok) return json({ error: v.error }, 400);
  const installId = v.value[0].install_id;
  const ipHash = await sha256Hex(`${env.IP_SALT ?? ''}|${request.headers.get('cf-connecting-ip') ?? 'unknown'}`);
  const since = now - DAY;
  if ((await countSince(env.DB, 'install_id', installId, since)) + v.value.length > PER_INSTALL_PER_DAY) return json({ error: 'daily limit reached' }, 429);
  if ((await countSince(env.DB, 'ip_hash', ipHash, since)) + v.value.length > PER_IP_PER_DAY) return json({ error: 'daily limit reached' }, 429);
  await insertSamples(env.DB, v.value, ipHash, now);
  return json({ ok: true, accepted: v.value.length });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    try {
      if (route === 'POST /api/samples') return await handleSamples(request, env);
      if (route === 'GET /') return html(renderPage(await loadSummary(env.DB, Date.now())));
      if (route === 'GET /about') return html(renderAbout());
      if (route === 'GET /api/summary.json') return json(await loadSummary(env.DB, Date.now()));
      if (route === 'GET /feed.xml') return respond(renderFeed(await loadAllAlerts(env.DB), url.origin), 'application/rss+xml; charset=utf-8');
      return json({ error: 'not found' }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: 'server error' }, 500);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(recompute(env.DB, Date.now()));
  },
};

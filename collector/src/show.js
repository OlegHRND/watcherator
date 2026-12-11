import { readJson, readJsonl } from './jsonfile.js';
import { detectTools } from './detect.js';

export function show({ p, out = console.log }) {
  const config = readJson(p.config, null);
  if (!config) return out('Watcherator is not installed. Run: npx watcherator install');
  out(`Install ID (random, not linked to you): ${config.installId}`);
  out(`Sends to: ${process.env.WATCHERATOR_ENDPOINT || config.endpoint}`);
  out(`Watching: ${detectTools(p).map((t) => t.planKey).join(', ') || 'no tools found'}`);
  out(`Waiting to send: ${readJsonl(p.queue).length}`);
  const sent = readJsonl(p.sent).slice(-10);
  out(`Last ${sent.length} samples, exactly as sent:`);
  for (const s of sent) out(JSON.stringify(s.sample));
}

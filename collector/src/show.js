import { readJson, readJsonl } from './jsonfile.js';
import { detectTools } from './detect.js';
import { describeTools } from './supported.js';
import { vscodeStatus, CANNOT_RUN } from './vscode-setup.js';

const STALE_MIN = 30;

export function show({ p, out = console.log, now = Date.now() }) {
  const config = readJson(p.config, null);
  if (!config) return out('Watcherator is not installed. Run: npx github:OlegHRND/watcherator install');
  out(`Install ID (random, not linked to you): ${config.installId}`);
  out(`Sends to: ${process.env.WATCHERATOR_ENDPOINT || config.endpoint}`);
  for (const line of describeTools(detectTools(p))) out(line);
  const lastTickAt = readJson(p.state, null)?.lastTickAt;
  if (typeof lastTickAt === 'number') {
    const minutes = Math.max(0, Math.floor((now - lastTickAt) / 60000));
    out(`Last background run: ${minutes} minutes ago`);
    if (minutes > STALE_MIN) out(`Warning: the background task has not run for over ${STALE_MIN} minutes. Try: npx github:OlegHRND/watcherator install`);
  } else {
    out('Last background run: never');
    out('Warning: the background task has never run. Try: npx github:OlegHRND/watcherator install');
  }
  const vs = vscodeStatus(p, config);
  out(`VS Code capture: ${vs.on ? 'on' : config.vscodeAutoOff ? `off (turned off automatically: ${CANNOT_RUN})` : 'off'}`);
  if (vs.on || vs.lastTs != null) {
    out(`Last VS Code reading: ${vs.lastTs == null ? 'never' : `${Math.max(0, Math.floor((now - vs.lastTs) / 60000))} minutes ago`}`);
  }
  const queue = readJsonl(p.queue);
  out(`Waiting to send: ${queue.length}`);
  for (const s of queue.slice(0, 10)) out(JSON.stringify(s));
  const sent = readJsonl(p.sent).slice(-10);
  out(`Last ${sent.length} samples, exactly as sent:`);
  for (const s of sent) out(JSON.stringify(s.sample));
}

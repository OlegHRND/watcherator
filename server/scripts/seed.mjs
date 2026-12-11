import fs from 'node:fs';

const DAY = 86400000;
const now = Date.now();
const lines = ['DELETE FROM samples;'];
for (let install = 0; install < 6; install++) {
  const id = `00000000-0000-4000-8000-00000000000${install}`;
  for (let daysAgo = 16; daysAgo >= 0; daysAgo--) {
    for (let k = 0; k < 3; k++) {
      const ended = now - daysAgo * DAY - k * 3600000 - install * 60000;
      // a real limit cut shrinks every token type together
      const f = (daysAgo < 3 ? 0.75 : 1) * (0.95 + Math.random() * 0.1);
      const r = (n) => Math.round(n * f);
      const tokens = JSON.stringify({ 'claude-opus-5-5': { input: r(40), output: r(10000), cache_write: r(20000), cache_read: r(900000) } });
      lines.push(
        `INSERT INTO samples (install_id, ip_hash, received_at, collector_version, tool, plan_key, win, pct_from, started_at, ended_at, tokens) VALUES ('${id}', 'seed', ${ended}, 'seed', 'claude', 'claude/max_5x', '5h', ${k + 10}, ${ended - 1800000}, ${ended}, '${tokens}');`,
      );
    }
  }
}
fs.writeFileSync(new URL('../seed.sql', import.meta.url), lines.join('\n') + '\n');
console.log(`wrote ${lines.length - 1} samples to server/seed.sql`);

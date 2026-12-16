import { costOf, PRICES_AS_OF, PRICE_SOURCES } from './prices.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// below this many reporters a card is labelled early data
export const EARLY_BELOW = 3;

export const TOOL_NAMES = { claude: 'Claude', codex: 'Codex' };
export const WINDOW_NAMES = { '5h': '5-hour limit', '7d': 'weekly limit' };

export function planName(planKey) {
  const plan = planKey.split('/')[1] ?? planKey;
  return plan.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function fmt(n) {
  if (n == null) return '–';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

// Dollars: cents below $100, whole dollars above.
export function money(n) {
  if (n == null || !Number.isFinite(n)) return '–';
  if (n > 0 && n < 0.01) return '<$0.01';
  return n >= 100 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2);
}

// How many weekly limits fit in an average month.
export const WEEKS_PER_MONTH = 365.25 / 12 / 7;

export function alertText(a) {
  return `${TOOL_NAMES[a.tool] ?? a.tool} ${planName(a.plan_key)} (${a.model}): ${WINDOW_NAMES[a.win] ?? a.win} appears ~${Math.abs(a.change_pct)}% ${a.direction} since ${a.since_day} (${a.reporters} reporters)`;
}

function sparkline(history, w = 260, h = 50) {
  const pts = history.filter((x) => x.weighted != null);
  if (pts.length < 2) return '<p class="muted">Trend appears after two days of data.</p>';
  const vals = pts.map((x) => x.weighted);
  const max = Math.max(...vals);
  const min = Math.min(...vals);
  const span = max - min || 1;
  const points = pts
    .map((x, i) => `${((i / (pts.length - 1)) * w).toFixed(1)},${(h - 4 - ((x.weighted - min) / span) * (h - 8)).toFixed(1)}`)
    .join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="90-day trend"><polyline fill="none" stroke="currentColor" stroke-width="2" points="${points}"/></svg>`;
}

const STYLE = `
body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#0f1115;color:#e8e8e8}
main{max-width:1100px;margin:0 auto;padding:24px}
a{color:#8ab4ff}
h1{margin:0 0 4px}
.muted{color:#9aa0a6;font-size:14px}.early{color:#f0b429}
.banner{background:#c62828;color:#fff;padding:16px 24px;font-size:20px;font-weight:700}
.banner p{margin:4px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px;margin-top:24px}
.card{background:#181b22;border:1px solid #2a2f3a;border-radius:10px;padding:16px}
.card h2{font-size:18px;margin:0 0 8px}
.model{border-top:1px solid #2a2f3a;padding-top:10px;margin-top:10px}
.big{font-size:26px;font-weight:700}
.cost{font-size:18px;font-weight:600;color:#7ee0a1}
.calc label{display:inline-block;margin:6px 16px 6px 0}
.calc select,.calc input{background:#0f1115;color:#e8e8e8;border:1px solid #2a2f3a;border-radius:6px;padding:4px 6px;font:inherit}
.calc input{width:90px}
`;

function layout(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="alternate" type="application/rss+xml" href="/feed.xml" title="Limit changes"><style>${STYLE}</style></head><body>${body}</body></html>`;
}

function costLines(m, win) {
  const c = costOf(m.model, m.latest);
  if (!c) return '<div class="muted">No public API price for this model.</div>';
  return `<div class="cost">≈ ${esc(money(c.total))} at API prices · the full ${esc(WINDOW_NAMES[win] ?? win)} ≈ ${esc(money(c.total * 100))}</div>
<div class="muted">output ${esc(money(c.output))} · cache read ${esc(money(c.cache_read))} · cache write ${esc(money(c.cache_write))} · input ${esc(money(c.input))}</div>`;
}

function modelBlock(m, win) {
  const l = m.latest;
  return `<div class="model"><div class="muted">${esc(m.model)}</div>
<div class="big">1% ≈ ${fmt(l.output)} output tokens</div>
<div class="muted">+ ${fmt(l.input)} input · ${fmt(l.cache_write)} cache write · ${fmt(l.cache_read)} cache read</div>
${costLines(m, win)}
<div class="muted">${esc(l.installs)} ${l.installs === 1 ? 'reporter' : 'reporters'} on ${esc(l.day)}${l.installs < EARLY_BELOW ? ' · <span class="early">early data: few reporters, not verified yet</span>' : ''}</div>${sparkline(m.history)}</div>`;
}

export function renderPage(summary) {
  const banner = summary.alerts.length
    ? `<div class="banner">${summary.alerts.map((a) => `<p>⚠ ${esc(alertText(a))}</p>`).join('')}</div>`
    : '';
  const cards = summary.cards.length
    ? summary.cards
        .map((c) => `<section class="card"><h2>${esc(TOOL_NAMES[c.tool] ?? c.tool)} · ${esc(planName(c.plan_key))} · ${esc(WINDOW_NAMES[c.win] ?? c.win)}</h2>${c.models.map((m) => modelBlock(m, c.win)).join('')}</section>`)
        .join('')
    : '<p>No data yet. Numbers appear once people install the collector and use their tools.</p>';
  return layout(
    'Watcherator: how big are AI subscription limits?',
    `${banner}<main><h1>Watcherator</h1>
<p class="muted">How many tokens 1% of each AI subscription limit buys, measured by the community. Updated hourly · ${esc(summary.generated_at)}</p>
<p>Join in: <code>npx github:OlegHRND/watcherator install</code> · <a href="/about">How it's measured</a> · <a href="/about#install">What install changes</a>${sourceLink()} · <a href="/api/summary.json">JSON</a> · <a href="/feed.xml">RSS</a></p>
${calculator(summary)}<div class="grid">${cards}</div></main>`,
  );
}

// What a share of a limit, or a month of a plan, would cost on the API. Plain inline script, no libraries.
export function calculator(summary) {
  const options = [];
  for (const c of summary.cards) {
    for (const m of c.models) {
      const cost = costOf(m.model, m.latest);
      if (!cost) continue;
      const label = `${TOOL_NAMES[c.tool] ?? c.tool} ${planName(c.plan_key)} · ${WINDOW_NAMES[c.win] ?? c.win} · ${m.model}`;
      options.push(`<option value="${cost.total.toFixed(6)}" data-win="${esc(c.win)}">${esc(label)}</option>`);
    }
  }
  if (!options.length) return '';
  return `<section class="card calc" style="margin-top:24px"><h2>Cost calculator</h2>
<p class="muted">What the tokens of a subscription would cost at public pay-as-you-go API prices (as of ${esc(PRICES_AS_OF)}, see <a href="/about#prices">prices</a>).</p>
<label>Limit <select id="calc-limit">${options.join('')}</select></label>
<label>Used <input id="calc-pct" type="number" min="0" max="100000" step="any" value="100">%</label>
<label>Your plan $<input id="calc-plan" type="number" min="0" step="any" placeholder="optional"> / month</label>
<div class="big" id="calc-out"></div><div class="muted" id="calc-note"></div>
<script>
(function () {
  var sel = document.getElementById('calc-limit'), pct = document.getElementById('calc-pct'), plan = document.getElementById('calc-plan');
  var out = document.getElementById('calc-out'), note = document.getElementById('calc-note');
  function money(n) { return n >= 100 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2); }
  function update() {
    var per1 = parseFloat(sel.value) || 0, p = parseFloat(pct.value) || 0, price = parseFloat(plan.value);
    out.textContent = '≈ ' + money(per1 * p) + ' at API prices';
    var weekly = sel.options[sel.selectedIndex].getAttribute('data-win') === '7d';
    if (!weekly) { note.textContent = 'Pick a weekly limit to compare a full month with a plan price.'; return; }
    var month = per1 * 100 * ${WEEKS_PER_MONTH.toFixed(4)};
    note.textContent = 'Using the full weekly limit every week ≈ ' + money(month) + ' of API usage per month' +
      (price > 0 ? ' · about ' + (month / price).toFixed(1) + '× the plan price' : '') + '.';
  }
  [sel, pct, plan].forEach(function (el) { el.addEventListener('input', update); });
  update();
})();
</script></section>`;
}

// Public source repository; filled in once the repo exists. Empty = no link shown.
export const SOURCE_URL = 'https://github.com/OlegHRND/watcherator';

const sourceLink = () => (SOURCE_URL ? ` · <a href="${esc(SOURCE_URL)}">Source code</a>` : '');

export function renderAbout() {
  return layout(
    'Watcherator: how it is measured',
    `<main><h1>How it's measured</h1>
<p>Claude Code and Codex record every message's token counts on your computer and report how much of your plan's 5-hour and weekly limit you have used. Each time that number goes up by exactly one percent, the collector adds up the tokens spent since the previous one-percent step, split by model and type (input, output, cache write, cache read), and sends that sample anonymously.</p>
<p>Samples are dropped when the limit window resets mid-way, when the percentage jumps by two or more, and when almost no tokens were used locally (the percentage was probably used on another device). Use the collector cannot see (claude.ai, the desktop and phone apps, another computer) moves the limit too, so a step is also dropped when visible use paused for over 15 minutes inside it, or when it holds less than half of what that install usually needs for 1% of the same model.</p>
<p>The site first takes each install's own median for the day, then the median across installs, so one heavy or dishonest reporter cannot move the number. Every day with data is shown. While fewer than 3 installs reported a day, its card says "early data": one person's numbers can be off (a heavy day, use the collector could not see), so treat them as a first look. A model disappears from the page after 7 days without data.</p>
<p>To compare over time, each sample gets one weight score: output tokens count fully, input 0.2×, cache writes 0.25×, cache reads 0.02× (API price ratios). A red banner appears when the last 3 days differ from the 14 days before by more than 15%, with at least 5 reporters on 5 different networks on each side.</p>
<h2 id="prices">Prices</h2>
<p>Dollar values show what the same tokens would cost on the pay-as-you-go API, at the public standard prices as of ${esc(PRICES_AS_OF)} (<a href="${esc(PRICE_SOURCES.claude)}">Claude</a>, <a href="${esc(PRICE_SOURCES.codex)}">OpenAI</a>): input, output, cache writes and cache reads, each at its own price. Claude cache writes use the 1-hour rate, which Claude Code uses. OpenAI does not bill cache writes separately, so they count as input. Batch discounts, regional pricing and long-context surcharges are left out. A model without a public price shows no dollar value.</p>
<p><strong>Known bias:</strong> using the same subscription in a browser or phone while coding makes one percent look smaller than it is. The medians soften this, but they cannot remove it.</p>
<p><strong>Privacy:</strong> only token counts, model names, plan name, limit window, times, the collector version and a random install ID are sent. No prompts, files, project names, emails or keys. Plans and model names the site does not know yet are never sent. Run <code>npx github:OlegHRND/watcherator show</code> to see exactly what was sent.</p>
<p>The server also stores a salted hash of the network a sample came from (the IPv4 address, or the IPv6 /64 prefix). It is used only for rate limits and to require several different networks before a card or an alert appears. The raw IP address is never stored.</p>
<h2 id="install">What install changes on your computer</h2>
<p><code>npx github:OlegHRND/watcherator install</code> sets up a small collector for your user account (not per project: plan limits are account-wide, so it watches all your Claude Code and Codex use). It:</p>
<ul>
<li>copies itself to <code>~/.watcherator</code> and keeps its data there;</li>
<li>adds a background task that runs every 5 minutes (Windows Task Scheduler, macOS launchd or a Linux systemd user timer);</li>
<li>points Claude Code's status line (<code>statusLine</code> in <code>~/.claude/settings.json</code>) at the collector, which reads the limit percentage and then runs your previous status line unchanged. A backup of the file is kept;</li>
<li>reads, but never changes, Claude Code and Codex logs and the plan name in their login files (never the keys).</li>
</ul>
<p>Optional, only with <code>npx github:OlegHRND/watcherator install --vscode</code>: it also sets <code>claudeCode.claudeProcessWrapper</code> in VS Code so Claude chats in VS Code are measured too. While that is on, the Claude extension's own rules for process wrappers apply: new chats start in "default" permission mode, Claude can't read your VS Code terminal, you can't delete old chats, and closing VS Code ends chats abruptly. Turn it off with <code>npx github:OlegHRND/watcherator vscode off</code>.</p>
<h2 id="remove">How to remove it</h2>
<p><code>npx github:OlegHRND/watcherator uninstall</code> removes the background task, puts your status line and VS Code setting back, and deletes <code>~/.watcherator</code>. <code>npx github:OlegHRND/watcherator show</code> shows what is set up and exactly what was sent.</p>
<p>The random install ID never changes, so your samples can be linked to each other, but not to you.${sourceLink() ? ` The collector is open source${sourceLink()}.` : ''}</p>
<p><a href="/">← Back</a></p></main>`,
  );
}

export function renderFeed(events, baseUrl) {
  const items = events
    .map(
      (a) => `<item><title>${esc(alertText(a))}</title><link>${esc(baseUrl)}/</link><guid isPermaLink="false">watcherator-alert-${esc(a.id)}</guid><pubDate>${new Date(a.created_at).toUTCString()}</pubDate></item>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Watcherator: AI subscription limit changes</title><link>${esc(baseUrl)}/</link><description>Community-measured changes in AI subscription usage limits</description>${items}</channel></rss>`;
}

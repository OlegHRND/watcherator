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
  if (pts.length < 2) return '';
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
*{box-sizing:border-box}
body{font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#0f1115;color:#e8e8e8}
main{max-width:1100px;margin:0 auto;padding:28px 20px}
a{color:#8ab4ff}
h1{margin:0;font-size:30px}
.muted{color:#9aa0a6;font-size:14px}
.tag{margin:2px 0 10px;color:#c4c7cc}
.links{font-size:14px;color:#9aa0a6}
.links code{background:#181b22;border:1px solid #2a2f3a;border-radius:6px;padding:2px 6px;color:#e8e8e8}
.banner{background:#c62828;color:#fff;padding:16px 24px;font-size:20px;font-weight:700}
.banner p{margin:4px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:16px;margin-top:16px}
@media (max-width:480px){.grid{grid-template-columns:1fr}}
.card{background:#181b22;border:1px solid #2a2f3a;border-radius:12px;padding:18px 20px}
.head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.card h2{font-size:20px;margin:0}
.card h2 span{color:#9aa0a6;font-weight:500}
.pill{font-size:12px;font-weight:600;color:#f0b429;border:1px solid #6b5212;border-radius:999px;padding:2px 9px;white-space:nowrap;cursor:help}
.model{margin-top:14px}
.mname{font-size:13px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#9aa0a6;margin-bottom:4px}
table.t{width:100%;border-collapse:collapse}
.t th,.t td{padding:8px 6px;text-align:right;white-space:nowrap}
.t thead th{font-size:12px;font-weight:500;color:#9aa0a6;border-bottom:1px solid #2a2f3a}
.t tbody th{text-align:left;font-weight:500;color:#c4c7cc}
.t tbody tr+tr th,.t tbody tr+tr td{border-top:1px solid #222631}
.t td{font-size:20px;font-weight:700}
.t td.usd{color:#7ee0a1}
.t td.na{color:#5f6570;font-weight:500;font-size:16px}
.t th:first-child,.t td:first-child{padding-left:0}
.t th:last-child,.t td:last-child{padding-right:0}
details{margin-top:6px}
summary{cursor:pointer;font-size:13px;color:#9aa0a6}
.det{font-size:13px;color:#9aa0a6;margin:6px 0 0}
.det b{color:#c4c7cc;font-weight:600}
.foot{margin-top:12px;font-size:13px;color:#7d838c}
.legend{font-size:13px;color:#9aa0a6;margin-top:22px}
.calc{margin-top:18px;display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px}
.calc h2{font-size:16px;margin:0;color:#c4c7cc}
.calc select,.calc input{background:#0f1115;color:#e8e8e8;border:1px solid #2a2f3a;border-radius:8px;padding:6px 8px;font:inherit;font-size:14px}
.calc input{width:80px}
.calc .res{font-size:22px;font-weight:700;color:#7ee0a1}
.calc .note{flex-basis:100%;font-size:13px;color:#9aa0a6}
`;

function layout(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="alternate" type="application/rss+xml" href="/feed.xml" title="Limit changes"><style>${STYLE}</style></head><body>${body}</body></html>`;
}

// claude-opus-5-5 -> Opus 5.5, gpt-6.2-sol -> GPT-6.2 Sol, gpt-5.3-codex -> GPT-5.3 Codex
export function modelName(model) {
  const s = String(model);
  const c = s.match(/^claude-([a-z]+)-(\d+)(?:-(\d))?(?:-\d{8})?$/);
  if (c) return `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? '.' + c[3] : ''}`;
  const g = s.match(/^gpt-([\d.]+)(?:-([a-z]+))?$/);
  if (g) return `GPT-${g[1]}${g[2] ? ' ' + g[2][0].toUpperCase() + g[2].slice(1) : ''}`;
  return s;
}

const WINDOW_ORDER = ['5h', '7d'];
const SHORT_WINDOW = { '5h': '5-hour', '7d': 'Weekly' };

// summary.cards is one entry per (tool, plan, window); the page shows one card per (tool, plan) with a
// row per window for each model.
export function groupCards(cards) {
  const plans = new Map();
  for (const c of cards) {
    const key = `${c.tool}|${c.plan_key}`;
    if (!plans.has(key)) plans.set(key, { tool: c.tool, plan_key: c.plan_key, models: new Map() });
    const plan = plans.get(key);
    for (const m of c.models) {
      if (!plan.models.has(m.model)) plan.models.set(m.model, {});
      plan.models.get(m.model)[c.win] = m;
    }
  }
  return [...plans.values()];
}

const rank = (w) => (WINDOW_ORDER.includes(w) ? WINDOW_ORDER.indexOf(w) : 99);

function windowRow(win, m) {
  const cost = costOf(m.model, m.latest);
  const usd = (v) => (cost ? `<td class="usd">${esc(money(v))}</td>` : '<td class="na">–</td>');
  return `<tr><th>${esc(SHORT_WINDOW[win] ?? WINDOW_NAMES[win] ?? win)}</th><td>${esc(fmt(m.latest.output))}</td>${usd(cost?.total)}${usd(cost ? cost.total * 100 : null)}</tr>`;
}

function details(byWin) {
  const lines = Object.entries(byWin)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([win, m]) => {
      const l = m.latest;
      const cost = costOf(m.model, l);
      const usd = (k) => (cost ? ` (${esc(money(cost[k]))})` : '');
      return `<p class="det"><b>${esc(SHORT_WINDOW[win] ?? win)}, per 1%:</b> ${esc(fmt(l.output))} output${usd('output')} · ${esc(fmt(l.cache_read))} cache read${usd('cache_read')} · ${esc(fmt(l.cache_write))} cache write${usd('cache_write')} · ${esc(fmt(l.input))} input${usd('input')}</p>${sparkline(m.history)}`;
    });
  return `<details><summary>Details</summary>${lines.join('')}</details>`;
}

function modelBlock(model, byWin) {
  const rows = Object.entries(byWin).sort(([a], [b]) => rank(a) - rank(b)).map(([win, m]) => windowRow(win, m)).join('');
  return `<div class="model"><div class="mname">${esc(modelName(model))}</div>
<table class="t"><thead><tr><th></th><th>Tokens per 1%</th><th>$ per 1%</th><th>$ full limit</th></tr></thead><tbody>${rows}</tbody></table>${details(byWin)}</div>`;
}

function planCard(plan) {
  const all = [...plan.models.values()].flatMap((byWin) => Object.values(byWin));
  const reporters = Math.min(...all.map((m) => m.latest.installs));
  const day = all.map((m) => m.latest.day).sort().at(-1);
  const early = reporters < EARLY_BELOW
    ? '<span class="pill" title="Fewer than 3 people reported this. One person\'s numbers can be off (a heavy day, use the collector could not see).">Early data</span>'
    : '';
  const models = [...plan.models.entries()].map(([model, byWin]) => modelBlock(model, byWin)).join('');
  return `<section class="card"><div class="head"><h2>${esc(TOOL_NAMES[plan.tool] ?? plan.tool)} <span>${esc(planName(plan.plan_key))}</span></h2>${early}</div>
${models}<div class="foot">${esc(reporters)} ${reporters === 1 ? 'reporter' : 'reporters'} · ${esc(day)}</div></section>`;
}

export function renderPage(summary) {
  const banner = summary.alerts.length
    ? `<div class="banner">${summary.alerts.map((a) => `<p>⚠ ${esc(alertText(a))}</p>`).join('')}</div>`
    : '';
  const cards = summary.cards.length
    ? `<div class="grid">${groupCards(summary.cards).map(planCard).join('')}</div>
<p class="legend">Tokens = output tokens one percent of the limit buys. $ = what the same tokens would cost on the API (<a href="/about#prices">prices</a>).</p>`
    : '<p>No data yet. Numbers appear once people install the collector and use their tools.</p>';
  return layout(
    'Watcherator: how big are AI subscription limits?',
    `${banner}<main><h1>Watcherator</h1>
<p class="tag">How much AI work 1% of a subscription limit buys, measured by the community.</p>
<p class="links">Join in: <code>npx github:OlegHRND/watcherator install</code> · <a href="/about">How it works</a>${sourceLink()} · <a href="/api/summary.json">JSON</a> · <a href="/feed.xml">RSS</a></p>
${cards}${calculator(summary)}</main>`,
  );
}

// What a share of a limit, or a month of a plan, would cost on the API. Plain inline script, no libraries.
export function calculator(summary) {
  const options = [];
  for (const c of summary.cards) {
    for (const m of c.models) {
      const cost = costOf(m.model, m.latest);
      if (!cost) continue;
      const label = `${TOOL_NAMES[c.tool] ?? c.tool} ${planName(c.plan_key)} · ${modelName(m.model)} · ${SHORT_WINDOW[c.win] ?? c.win}`;
      options.push(`<option value="${cost.total.toFixed(6)}" data-win="${esc(c.win)}">${esc(label)}</option>`);
    }
  }
  if (!options.length) return '';
  return `<section class="card calc"><h2>Cost calculator</h2>
<select id="calc-limit" aria-label="Limit">${options.join('')}</select>
<label><input id="calc-pct" type="number" min="0" max="100000" step="any" value="100" aria-label="Percent used"> % used</label>
<label>plan $<input id="calc-plan" type="number" min="0" step="any" placeholder="opt." aria-label="Plan price per month">/mo</label>
<span class="res" id="calc-out"></span><span class="note" id="calc-note"></span>
<script>
(function () {
  var sel = document.getElementById('calc-limit'), pct = document.getElementById('calc-pct'), plan = document.getElementById('calc-plan');
  var out = document.getElementById('calc-out'), note = document.getElementById('calc-note');
  function money(n) { return n >= 100 ? '$' + Math.round(n).toLocaleString('en-US') : '$' + n.toFixed(2); }
  function update() {
    var per1 = parseFloat(sel.value) || 0, p = parseFloat(pct.value) || 0, price = parseFloat(plan.value);
    out.textContent = '= ' + money(per1 * p) + ' at API prices';
    var weekly = sel.options[sel.selectedIndex].getAttribute('data-win') === '7d';
    if (!weekly) { note.textContent = ''; return; }
    var month = per1 * 100 * ${WEEKS_PER_MONTH.toFixed(4)};
    note.textContent = 'Full weekly limit every week ≈ ' + money(month) + '/month' +
      (price > 0 ? ' · ' + (month / price).toFixed(1) + '× the plan price' : '') + '.';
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

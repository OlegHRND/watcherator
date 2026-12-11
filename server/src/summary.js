const DAY = 86400000;
export const STALE_DAYS = 7;

// daily rows must be ordered by day (oldest first). Models with no data in the last 7 days are dropped,
// and so are cards left without models.
export function buildSummary(daily, alerts, now) {
  const oldest = new Date(now - STALE_DAYS * DAY).toISOString().slice(0, 10);
  const cards = new Map();
  for (const row of daily) {
    const key = `${row.tool}|${row.plan_key}|${row.win}`;
    if (!cards.has(key)) cards.set(key, { tool: row.tool, plan_key: row.plan_key, win: row.win, models: new Map() });
    const models = cards.get(key).models;
    if (!models.has(row.model)) models.set(row.model, []);
    models.get(row.model).push(row);
  }
  const list = [...cards.values()]
    .map((c) => ({
      tool: c.tool,
      plan_key: c.plan_key,
      win: c.win,
      models: [...c.models.entries()]
        .filter(([, history]) => history.at(-1).day >= oldest)
        .map(([model, history]) => ({
          model,
          latest: history.at(-1),
          history: history.map((h) => ({ day: h.day, weighted: h.weighted, installs: h.installs })),
        })),
    }))
    .filter((c) => c.models.length);
  list.sort((a, b) => `${a.tool}|${a.plan_key}|${a.win}`.localeCompare(`${b.tool}|${b.plan_key}|${b.win}`));
  return { generated_at: new Date(now).toISOString(), alerts, cards: list };
}

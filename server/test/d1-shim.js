// Tiny stand-in for Cloudflare D1 on top of node:sqlite, covering the API the Worker uses:
// prepare(sql).bind(...).all()/first()/run() and db.batch([...]) (atomic, like D1).
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
const returnsRows = (sql) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

class Statement {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    for (const p of params) if (p === undefined) throw new Error(`D1_TYPE_ERROR: undefined bound in: ${this.sql}`);
    return new Statement(this.sqlite, this.sql, params);
  }
  _exec() {
    const stmt = this.sqlite.prepare(this.sql);
    if (returnsRows(this.sql)) return { success: true, results: stmt.all(...this.params).map((r) => ({ ...r })), meta: {} };
    const info = stmt.run(...this.params);
    return { success: true, results: [], meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
  async all() {
    return this._exec();
  }
  async run() {
    return this._exec();
  }
  async first(column) {
    const row = this._exec().results[0] ?? null;
    return column && row ? row[column] : row;
  }
}

export function createD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA);
  return {
    sqlite,
    prepare: (sql) => new Statement(sqlite, sql),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => s._exec());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
    // test helper: synchronous query
    rows: (sql, ...params) => sqlite.prepare(sql).all(...params).map((r) => ({ ...r })),
  };
}

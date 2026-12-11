import fs from 'node:fs';
import path from 'node:path';

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value, { pretty = true } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, (pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)) + '\n');
  fs.renameSync(tmp, file);
}

export function appendJsonl(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(value) + '\n');
}

export function readJsonl(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

export function writeJsonl(file, values) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, values.map((v) => JSON.stringify(v) + '\n').join(''));
}

export function logLine(p, message) {
  try {
    fs.mkdirSync(p.root, { recursive: true });
    const stat = fs.existsSync(p.log) ? fs.statSync(p.log) : null;
    if (stat && stat.size > 1_000_000) {
      const text = fs.readFileSync(p.log, 'utf8');
      fs.writeFileSync(p.log, text.slice(text.length / 2));
    }
    fs.appendFileSync(p.log, `${new Date().toISOString()} ${message}\n`);
  } catch {
    // logging must never break anything
  }
}

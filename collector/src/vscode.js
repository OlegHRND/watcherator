// Edits VS Code's user settings.json (JSONC) at text level, so the user's comments and formatting stay.
import fs from 'node:fs';
import path from 'node:path';

export const KEY = 'claudeCode.claudeProcessWrapper';

// Tokens of a JSONC text: punctuation, strings and bare literals, with their offsets. Comments and
// whitespace are skipped. Throws on an unterminated string or block comment.
function tokenize(text) {
  const tokens = [];
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
    else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error('unterminated comment');
      i = end + 2;
    } else if ('{}[]:,'.includes(c)) {
      tokens.push({ t: c, s: i, e: i + 1 });
      i++;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (j >= text.length) throw new Error('unterminated string');
      tokens.push({ t: 'str', s: i, e: j + 1 });
      i = j + 1;
    } else {
      let j = i;
      while (j < text.length && !' \t\r\n{}[]:,"'.includes(text[j]) && !(text[j] === '/' && (text[j + 1] === '/' || text[j + 1] === '*'))) j++;
      tokens.push({ t: 'lit', s: i, e: j });
      i = j;
    }
  }
  return tokens;
}

function toJson(text, tokens) {
  let out = '';
  tokens.forEach((tok, k) => {
    const next = tokens[k + 1];
    if (tok.t === ',' && (next?.t === '}' || next?.t === ']')) return;
    out += text.slice(tok.s, tok.e) + ' ';
  });
  return out;
}

export function parseJsonc(text) {
  return JSON.parse(toJson(text, tokenize(text)));
}

// The last top-level entry named key: token indexes of the key and of the value's first and last token.
function findEntry(text, tokens, key) {
  let depth = 0;
  let found = null;
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t === '{' || tok.t === '[') depth++;
    else if (tok.t === '}' || tok.t === ']') depth--;
    else if (depth === 1 && tok.t === 'str' && tokens[k + 1]?.t === ':' && ['{', ','].includes(tokens[k - 1]?.t)) {
      let name;
      try {
        name = JSON.parse(text.slice(tok.s, tok.e));
      } catch {
        continue;
      }
      if (name !== key) continue;
      let end = k + 2;
      if (tokens[end]?.t === '{' || tokens[end]?.t === '[') {
        let d = 0;
        for (; end < tokens.length; end++) {
          if (tokens[end].t === '{' || tokens[end].t === '[') d++;
          else if (tokens[end].t === '}' || tokens[end].t === ']') d--;
          if (d === 0) break;
        }
      }
      found = { key: k, value: k + 2, valueEnd: end };
    }
  }
  return found;
}

const isBlank = (s) => /^\s*$/.test(s);

function insertEntry(text, tokens, json) {
  const open = tokens[0];
  const entry = `"${KEY}": ${json}`;
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  if (tokens[1]?.t === '}' && isBlank(text.slice(open.e, tokens[1].s))) {
    return text.slice(0, open.e) + `${nl}  ${entry}${nl}` + text.slice(tokens[1].s);
  }
  // first content after '{' (an entry or a comment) gives the indentation
  const rest = text.slice(open.e);
  const q = rest.search(/\S/);
  const gap = q === -1 ? rest : rest.slice(0, q);
  const lastNl = gap.lastIndexOf('\n');
  // all on one line: put the entry right after '{'
  if (lastNl === -1) return text.slice(0, open.e) + `${entry}, ` + text.slice(open.e);
  const indent = gap.slice(lastNl + 1);
  return text.slice(0, open.e) + `${nl}${indent}${entry},` + text.slice(open.e);
}

function removeEntry(text, tokens, entry) {
  const keyTok = tokens[entry.key];
  const last = tokens[entry.valueEnd];
  const before = tokens[entry.key - 1];
  const after = tokens[entry.valueEnd + 1];
  // the only entry, with nothing but whitespace around it: empty the object
  if (before.t === '{' && after?.t === '}' && isBlank(text.slice(before.e, keyTok.s)) && isBlank(text.slice(last.e, after.s))) {
    return text.slice(0, before.e) + text.slice(after.s);
  }
  let start = keyTok.s;
  let end = last.e;
  const lineStart = text.lastIndexOf('\n', start - 1);
  const atLineStart = isBlank(text.slice(lineStart + 1, start));
  if (after?.t === ',') {
    end = after.e;
    if (atLineStart) start = lineStart > 0 && text[lineStart - 1] === '\r' ? lineStart - 1 : Math.max(lineStart, 0);
    else end += text.slice(end).match(/^[ \t]*/)[0].length;
  } else if (before.t === ',') {
    start = before.s;
  } else if (atLineStart) {
    start = lineStart > 0 && text[lineStart - 1] === '\r' ? lineStart - 1 : Math.max(lineStart, 0);
  }
  return text.slice(0, start) + text.slice(end);
}

function load(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { exists: false, text: '' };
    throw e;
  }
  return { exists: true, text };
}

function analyse(text) {
  try {
    const tokens = tokenize(text);
    const data = JSON.parse(toJson(text, tokens));
    if (!data || typeof data !== 'object' || Array.isArray(data) || tokens[0]?.t !== '{') return null;
    return { tokens, data };
  } catch {
    return null;
  }
}

// { exists, ok (parsed), value (the setting, or undefined) }
export function readWrapperSetting(file) {
  const { exists, text } = load(file);
  if (!exists || isBlank(text)) return { exists, ok: true, value: undefined };
  const a = analyse(text);
  return { exists, ok: !!a, value: a ? a.data[KEY] : undefined };
}

// Writes a temp file in the same folder and renames it over the original, so VS Code (or a crash) never sees a
// half-written settings.json. A symlinked settings.json (dotfiles) stays a link: its target is replaced.
function write(file, before, after, exists) {
  if (after === before) return;
  const backup = `${file}.watcherator-backup`;
  if (exists && !fs.existsSync(backup)) fs.writeFileSync(backup, before);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let real = file;
  let mode;
  try {
    real = fs.realpathSync(file);
    mode = fs.statSync(real).mode;
  } catch {
    // a new file
  }
  const tmp = path.join(path.dirname(real), `.${path.basename(real)}.watcherator-${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, after);
    if (mode !== undefined) fs.chmodSync(tmp, mode & 0o7777);
    fs.renameSync(tmp, real);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Sets the wrapper. Returns { ok, previous (the old string value or null), reason }.
export function setWrapperSetting(file, value) {
  const json = JSON.stringify(value);
  const { exists, text } = load(file);
  if (!exists || isBlank(text)) {
    write(file, text, `{\n  "${KEY}": ${json}\n}\n`, false);
    return { ok: true, previous: null };
  }
  const a = analyse(text);
  if (!a) return { ok: false, reason: 'VS Code settings.json could not be read (not valid JSON with comments)' };
  const previous = typeof a.data[KEY] === 'string' ? a.data[KEY] : null;
  const entry = findEntry(text, a.tokens, KEY);
  const next = entry
    ? text.slice(0, a.tokens[entry.value].s) + json + text.slice(a.tokens[entry.valueEnd].e)
    : insertEntry(text, a.tokens, json);
  if (analyse(next)?.data[KEY] !== value) return { ok: false, reason: 'VS Code settings.json could not be edited safely' };
  write(file, text, next, true);
  return { ok: true, previous };
}

// Puts back the original value (or removes the entry), but only while the setting still holds ours.
export function restoreWrapperSetting(file, original, ours) {
  const { exists, text } = load(file);
  if (!exists) return { ok: true, changed: false };
  const a = analyse(text);
  if (!a) return { ok: false, changed: false };
  if (a.data[KEY] !== ours) return { ok: true, changed: false };
  const entry = findEntry(text, a.tokens, KEY);
  const next = typeof original === 'string'
    ? text.slice(0, a.tokens[entry.value].s) + JSON.stringify(original) + text.slice(a.tokens[entry.valueEnd].e)
    : removeEntry(text, a.tokens, entry);
  const check = analyse(next);
  if (!check || check.data[KEY] !== (typeof original === 'string' ? original : undefined)) return { ok: false, changed: false };
  write(file, text, next, true);
  return { ok: true, changed: true };
}

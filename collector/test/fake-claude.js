// Shared by the wrapper tests (POSIX script and Windows launcher). Not a test file itself.
import fs from 'node:fs';
import path from 'node:path';

export const EVENT = (uuid) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.19, resetsAt: 1796994600 }, seven_day: { utilization: 0.03, resetsAt: 1797112800 } } }, uuid, session_id: 's' });

// A stand-in for Claude: prints lines (a rate_limit_event twice, only the uuid differs), echoes stdin,
// ends with a partial line, exits with 3.
export function fakeChild(dir) {
  const file = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(file, `
const ev = (u) => ${JSON.stringify(EVENT('UUID'))}.replace('UUID', u);
process.stdout.write('args:' + JSON.stringify(process.argv.slice(2)) + '\\n' + ev('a') + '\\n{"type":"assistant","x":"\\u00e9"}\\n');
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  process.stdout.write('echo:' + input + '\\n' + ev('b') + '\\n' + 'partial-no-newline');
  process.exitCode = 3;
});
`);
  return file;
}
export const expectedOut = (args) => `args:${JSON.stringify(args)}\n${EVENT('a')}\n{"type":"assistant","x":"é"}\necho:hello stdin\n${EVENT('b')}\npartial-no-newline`;


import readline from 'node:readline/promises';
import { paths } from './paths.js';
import { logLine } from './jsonfile.js';
import { install, uninstall, vscodeOff } from './install.js';
import { tick } from './tick.js';
import { statusline } from './statusline.js';
import { show } from './show.js';
import { describeTools } from './supported.js';
import { DISCLOSURE } from './vscode-setup.js';

export const HELP = `watcherator: measures how many tokens 1% of your AI subscription limit buys

  install            set up (status line wrapper, background task every 5 minutes)
  install --vscode   also measure Claude in VS Code (asks first; add --yes to confirm without asking)
  vscode off         stop measuring Claude in VS Code and put its setting back
  show               show exactly what was sent
  uninstall          remove everything (--keep-data keeps ~/.watcherator)
  tick               one collection pass (the background task runs this)
  statusline         used by Claude Code's status line (not for humans)

Claude in VS Code: the extension does not run the status line, so Watcherator measures it through the
extension's claudeCode.claudeProcessWrapper setting, only when you turn it on.
${DISCLOSURE}`;

async function askStdin(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

// Shows the side effects; true only with --yes or a typed "yes" in a terminal.
async function confirmVsCode({ rest, out, isTTY, ask }) {
  out(DISCLOSURE);
  if (rest.includes('--yes')) return true;
  if (!isTTY) {
    out('VS Code capture was not turned on. To turn it on, run: npx github:OlegHRND/watcherator install --vscode --yes');
    return false;
  }
  const answer = String((await ask('Turn it on? Type "yes" to confirm: ')) ?? '').trim().toLowerCase();
  if (answer === 'yes' || answer === 'y') return true;
  out('VS Code capture was not turned on.');
  return false;
}

export async function main(args, { p = paths(), out = console.log, isTTY = !!process.stdin.isTTY, ask = askStdin, installImpl = install, tickImpl = tick } = {}) {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'install': {
      const enableVsCode = rest.includes('--vscode') && (await confirmVsCode({ rest, out, isTTY, ask }));
      const { tools, vscode } = installImpl({ p, enableVsCode });
      out('Watcherator is on.');
      for (const line of describeTools(tools)) out(line);
      if (vscode) out(vscode);
      const r = await tickImpl({ p }).catch((e) => ({ error: e.message }));
      if (r.error) out(`First pass failed (will retry in 5 minutes): ${r.error}`);
      else out(`First pass: ${r.queued} samples found, ${r.sent} sent.`);
      out('See what is sent any time with: npx github:OlegHRND/watcherator show');
      return;
    }
    case 'vscode': {
      if (rest[0] !== 'off') return out(HELP);
      const r = vscodeOff({ p });
      for (const line of r.lines) out(line);
      if (r.ok) out('VS Code capture is off.');
      return;
    }
    case 'uninstall':
      for (const line of uninstall({ p, keepData: rest.includes('--keep-data') })) out(line);
      out('Watcherator removed.');
      return;
    case 'tick':
      try {
        await tickImpl({ p });
      } catch (e) {
        logLine(p, `tick failed: ${e.stack || e.message}`);
        throw e;
      }
      return;
    case 'statusline':
      await statusline({ p });
      return;
    case 'show':
      show({ p, out });
      return;
    default:
      out(HELP);
  }
}

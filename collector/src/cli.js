import { paths } from './paths.js';
import { logLine } from './jsonfile.js';
import { install, uninstall } from './install.js';
import { tick } from './tick.js';
import { statusline } from './statusline.js';
import { show } from './show.js';
import { describeTools } from './supported.js';

const HELP = `watcherator: measures how many tokens 1% of your AI subscription limit buys

  install      set up (status line wrapper, VS Code Claude launcher, background task every 5 minutes)
  show         show exactly what was sent
  uninstall    remove everything (--keep-data keeps ~/.watcherator)
  tick         one collection pass (the background task runs this)
  statusline   used by Claude Code's status line (not for humans)`;

export async function main(args, { p = paths() } = {}) {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case 'install': {
      const { tools, vscode } = install({ p });
      console.log('Watcherator is on.');
      for (const line of describeTools(tools)) console.log(line);
      if (vscode) console.log(vscode);
      const r = await tick({ p }).catch((e) => ({ error: e.message }));
      if (r.error) console.log(`First pass failed (will retry in 5 minutes): ${r.error}`);
      else console.log(`First pass: ${r.queued} samples found, ${r.sent} sent.`);
      console.log('See what is sent any time with: npx watcherator show');
      return;
    }
    case 'uninstall':
      for (const line of uninstall({ p, keepData: rest.includes('--keep-data') })) console.log(line);
      console.log('Watcherator removed.');
      return;
    case 'tick':
      try {
        await tick({ p });
      } catch (e) {
        logLine(p, `tick failed: ${e.stack || e.message}`);
        throw e;
      }
      return;
    case 'statusline':
      await statusline({ p });
      return;
    case 'show':
      show({ p });
      return;
    default:
      console.log(HELP);
  }
}

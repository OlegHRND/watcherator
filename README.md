# Watcherator

How many tokens does 1% of your AI subscription limit buy, and is it shrinking?

Watcherator is a small collector for **Claude Code** and **Codex** users. Each time your 5-hour or weekly limit goes up by 1%, it adds up the tokens you spent for that 1%. It sends those numbers anonymously to a public page, which shows the community median and puts up a red banner when a limit changes.

**Live page:** https://watcherator.watcherator-server.workers.dev

## Join in

```
npx github:OlegHRND/watcherator install
```

It needs Node.js 20.1 or newer, and works on Windows, macOS and Linux.

```
npx github:OlegHRND/watcherator show        # what is set up, and exactly what was sent
npx github:OlegHRND/watcherator uninstall   # remove everything
```

## What install changes on your computer

The collector is installed for your user account, not per project. Plan limits are account-wide, so it watches all your Claude Code and Codex use. It:

- copies itself to `~/.watcherator` and keeps its data there;
- adds a background task that runs every 5 minutes. This is a Windows Task Scheduler task, a macOS launchd agent or a Linux systemd user timer;
- points Claude Code's status line (`statusLine` in `~/.claude/settings.json`) at the collector. The collector reads the limit percentage, then runs your previous status line unchanged. A backup of the file is kept;
- reads Claude Code and Codex logs, and the plan name in their login files, but never changes them. It never reads the login keys.

### Claude in VS Code (optional)

The Claude extension for VS Code has no status line, so its usage is not measured by default. To measure it too, run:

```
npx github:OlegHRND/watcherator install --vscode
```

This sets VS Code's `claudeCode.claudeProcessWrapper` to a tiny launcher. The launcher passes everything through unchanged and only notes the limit percentage. While it is on, the extension's own rules for process wrappers apply:

- new chats start in "default" permission mode, and your configured default is ignored;
- Claude can't read your VS Code terminal output;
- you can't delete old chat sessions;
- closing VS Code ends chats abruptly.

To turn it off at any time, run `npx github:OlegHRND/watcherator vscode off`. If the launcher ever stops working (for example, if security software blocks it), the collector turns the setting off by itself.

### Your own programs that run Claude headless (optional)

A program that starts `claude -p` itself can be measured too: start it through the launcher (`~/.watcherator/claude-wrapper.exe <path to claude.exe> <args>` on Windows, `~/.watcherator/claude-wrapper` elsewhere) with `--output-format stream-json --verbose`. The launcher passes everything through unchanged and notes the limit %. For runs with `--no-session-persistence` (which leave no transcript) it also notes the per-model token totals of the final result, numbers only.

## What is sent

Each sample contains only:

- token counts per model and type;
- the plan name (e.g. `claude/max_5x`);
- the limit window;
- times;
- the collector version;
- a random install ID.

Prompts, files, project names, emails and keys are never sent. Plans and models the site doesn't know yet are not sent either. The install ID never changes, so your samples can be linked to each other, but not to you.

The server stores a salted hash of the network a sample came from (the IPv4 address, or the IPv6 /64 prefix). It is used only for rate limits, and to require several different networks before a card or an alert appears. The raw IP address is never stored.

## How it's measured

See the [About page](https://watcherator.watcherator-server.workers.dev/about). In short:

- a 1% step is dropped when visible use paused for over 15 minutes inside it, or when it holds less than half the install's usual tokens (use on claude.ai, the apps or another computer moves the limit too);
- each install's daily median is taken first, then the median across installs;
- every model with data gets a card; with fewer than 3 reporters it is labelled "early data";
- an alert appears when the last 3 days differ from the 14 days before by more than 15%, with 5 reporters on 5 networks on each side.

## Remove it

```
npx github:OlegHRND/watcherator uninstall
```

This removes the background task, puts your status line and VS Code setting back, and deletes `~/.watcherator`.

## Repository layout

- `collector/`: the collector. It is installed straight from this repo (`npx github:OlegHRND/watcherator`), not from the npm registry. It has no dependencies. Run its tests with `cd collector && node --test`.
- `server/`: the public site, a Cloudflare Worker with a D1 database. Run its tests with `cd server && npm install && node --test`.
- `docs/`: the design spec and the build plan.

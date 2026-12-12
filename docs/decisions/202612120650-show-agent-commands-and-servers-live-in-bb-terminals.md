# Run agents' commands and servers in bb terminals, so their output is live

- Status: accepted
- Date: 2026-12-12
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md, docs/specs/commands.md, docs/specs/services.md, docs/specs/agent-surface.md, server.ts, lib/, components/commands-page.tsx, components/services-page.tsx, skills/undershell/SKILL.md, README.md

## Context

Undershell's Commands view shows what agents ran only once each command has
ended. A test run or a build is hidden while it runs, and a dev server never
ends, so its row says "running" with no output at all.

bb records a command as two events: `item/started`, then `item/completed`
with the output. The SDK also defines `item/commandExecution/outputDelta`,
but on 2026-12-12 no saved thread had one: 0 of 42 commands in a Claude Code
thread and 0 of 331 in a Codex thread. Agents' own shells are not a source of
live output.

Rex (Superlogical, public since 2026-12-03) gets live output by having agents
run their commands in its terminal panes, through a skill and a startup hook it
installs into Claude Code and Codex. bb has the same building block: a thread
terminal is a real PTY that shows in the thread's terminal panel and whose
output a plugin can read (`useSdk().terminals`, `experimental_openTerminal`).

Services already tails a detached server's log file (SVC-5). A server in a bb
terminal only says "Output goes to its terminal", although that terminal's
output can be read.

A Claude Code or Codex `PreToolUse` hook can rewrite or deny a Bash command
before it runs. Matching hooks run in parallel, and when two rewrite the same
command the last one to finish wins: tested with the user's `rtk` hook, one of
the two rewrites was silently dropped. A deny always wins, even over a rewrite
(finding 2026-12-12-routing-agent-commands-to-bb-terminals). A hook in
`~/.claude/settings.json` runs in every Claude Code session, including those
outside bb (Claude Desktop, the plain CLI).

`bb terminal run --thread` already runs a command in a thread terminal, waits
for it, and returns its plain output and exit code; on timeout the command
keeps running (same finding).

The user reviewed a mockup of the three screens on 2026-12-12 and agreed to the
direction, including that `up` starts servers in bb terminals.

## Decision

1. **`bb undershell run -- <command>`** runs the command in a new terminal of
   the calling thread (`$BB_THREAD_ID`) through `bb terminal run`, waits for it
   to end, and exits with its exit code. The user sees the full output live in
   the thread's terminal panel. The agent gets that output made compact by
   `rtk` (`rtk pipe`) when `rtk` is installed and has a filter for the command,
   else its last 64 KB, so redirecting does not cost the agent the token
   savings its own shell would have had.
2. **A hook redirects every command that is not known to be quick to `run`.**
   In a bb thread, a Bash command is denied unless it is on a short list of
   quick, read-only commands (`ls`, `cat`, `grep`, `rg`, `find`, `head`,
   `sed -n`, read-only `git` subcommands, `bb`); it is denied with the exact `bb undershell run -- <command>` to
   run instead as the reason; the agent runs that. The hook never rewrites, so
   it does not race other hooks (such as `rtk`). Commands on the quick list are
   left alone and logged when they end, as today. A wrong guess opens a tab
   that closes at once; it never hides a long command. The hook does nothing outside bb (no
   `BB_THREAD_ID`) and never denies a command that already goes through
   `bb undershell`. `bb undershell setup` installs it for Claude Code and Codex,
   `--dry-run` shows what it would change, and `--remove` takes it out.
3. **`bb undershell up` starts servers in a bb terminal**, not detached, so
   every server an agent starts has live output. A server ends with its
   terminal; whatever must outlive bb, the user starts outside it.
4. **Commands shows a routed command live.** Its row shows the command
   without the `bb undershell run --` wrapper and, while it runs, "live" with
   its running time. The denied attempt just before it is not listed. Its drawer streams the terminal's output and has "Open in
   thread's terminal". Stopping stays in the terminal; nothing in the view
   stops or re-runs a command.
5. **Services streams a bb-terminal server's output** in its drawer, in the
   same view Commands uses, with "Open terminal". Detached servers keep the
   log-file tail; a server in Terminal.app or iTerm still has no readable
   output.
6. **The skill** tells agents to use `run` for long commands when no hook
   routed them, and `up` for servers.

## Consequences

- The user can watch any command or server an agent runs that is not on the
  quick list, in the thread or from Undershell, without asking the agent.
- A routed command's terminal tab appears in the thread, and goes once the
  command exits. Quick commands (`ls`, `grep`, `git status`) never open one.
- Each redirected command costs the agent one extra tool call: the denied
  attempt, then `run`. If that slows agents down noticeably, a hook router
  (one hook that runs the others in order, so ours can rewrite) is the next
  step, in its own ADR and probably its own plugin.
- Undershell writes to `~/.claude/settings.json` and `~/.codex/hooks.json`,
  only through `setup`. A broken hook would block agents' shell commands, so it
  must fail open: on any error it lets the command run.
- The quick list is a guess that will need tuning; a command missing from it
  only costs a redirect.
- An agent's tool timeout (two minutes by default in Claude Code) ends `run`'s
  wait, not the command: it keeps running in its terminal.
- Servers started by `up` stop when their terminal or thread is closed. This
  reverses the "detached" half of ADR 202612110819's `up`; its other decisions
  stand.
- Specs: a new `live-output` spec; CMD-5 (unwrapping), CMD-7 (live row, and
  the hidden denied attempt), CMD-13 (live drawer), SVC-5 (terminal output), and new AGENT rules for `run`,
  `up` and `setup`.
- Ruled out: rewriting the command in the hook (it races other rewriting
  hooks); a hook router in Undershell that runs the user's other hooks (it
  would re-implement both agents' hook merging, run the user's safety hooks,
  break every hook if it broke, and lose the race again when a tool
  reinstalls its own hook); listing long commands instead of quick ones (a
  long command missing from the list would run hidden); rendering a terminal inside the chat (the SDK has no terminal
  view, and it would bring back a terminal engine of our own, which the pivot
  removed); routing every command (one tab per `ls`); integrating with the Rex
  app itself (it isn't installed here, and the same result is reachable with bb
  terminals alone).

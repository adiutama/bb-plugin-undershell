# From Terminal Hub to Undershell

This repository started as **Terminal Hub**, a bb page for seeing and
controlling every terminal running in a checkout or worktree. It was built
from 2026-10-10 to 2026-10-18. The last version is tagged
`terminal-hub-final`; check out that tag to run or read it.

## Why it changed

Two months later we looked at how it was actually used:

- The user never opened the Terminals page. Terminals are mostly started by
  agents, and bb's thread sidebar already shows each thread's own.
- Agents used the command line part some of the time. In 6 of 23 sessions
  that started a server, the agent checked what was already running first. In
  the other 17 it didn't.
- What the user needed was missing: a record of which shell commands agents
  ran, and from which thread.

## What it is now

**Undershell**, named for what runs under the shell, out of sight:

| | Terminal Hub | Undershell |
|---|---|---|
| For | The user, managing terminals | The user overseeing agents, and agents managing servers |
| Page | Environment rail, tabs, live terminal | **Commands** (audit log) and **Services** |
| Agent CLI | `bb terminal-hub list`, `services` | `bb undershell services`, `up` |
| Kept | n/a | Services view, agent service records |

The decision and what it supersedes are in
[ADR 202612110819](decisions/202612110819-pivot-to-undershell.md). The
evidence is in
[finding 2026-12-11](findings/2026-12-11-agent-commands-in-thread-events.md).
Older ADRs and [BRIEF.md](BRIEF.md) describe Terminal Hub and stay as they
were.

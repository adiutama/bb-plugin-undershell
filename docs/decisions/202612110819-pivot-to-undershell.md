# Pivot to Undershell: an audit log of agent shell commands and the Services view, without the Terminals page

- Status: accepted
- Date: 2026-12-11
- Supersedes: 202610100901, 202610100905, 202610100907, 202610100908, 202610100910, 202610100911, 202610100912, 202610100913, 202610101645, 202610171617, 202610180433
- Superseded by: none
- Applies to: all specs, server.ts, app.tsx, components/, hooks/, lib/, skills/, package.json, README.md, docs/overview.md, docs/architecture.md

## Context

Terminal Hub was built (2026-10-10 to 2026-10-18, tagged `terminal-hub-final`)
so the user could see and control the terminals in every checkout. Two months
later the user reports never opening the Terminals page. Terminals are mostly
started by agents, not by the user, and bb's thread sidebar already shows a
thread's own terminals.

What did get used is the agent side. In 6 of the 23 Claude Code sessions that
started a server, the agent ran `bb terminal-hub services` first and labelled
the server with an agent service record. In the other 17 it started the server
without checking, so the plugin's main protection mostly did not happen
(finding 2026-12-11-agent-commands-in-thread-events).

What the user does need is an audit log: which shell commands agents ran, from
which thread, when, and how they ended. bb already records each one as a
`commandExecution` thread event, which plugins can read with
`bb.threads.events.list` for every provider (same finding).

The Services view (ADRs 202610180433 and 202610180513) stays useful: it is the
only place that shows and stops servers agents left running detached.

## Decision

The plugin becomes **Undershell**, named for what runs under the shell, out of
sight:

- **Commands view (new):** a read-only audit log of agent shell commands
  across every thread of every project, built from `commandExecution` thread
  events. Each row shows time, command, thread (a link to the message), project
  and environment, and exit code. The view can filter by project, environment,
  thread, and text. Only shell commands are listed; file edits and other tool
  calls are not.
- **Services view (kept):** as decided in ADRs 202610180433 and 202610180513.
  The Services table, drawer and Stop behaviour decided in ADR 202610180433
  stay as they are; only where Services sits changes: it is a view of the
  plugin's page, beside Commands once that exists.
- **Agent CLI and skill:** `bb undershell services` keeps the current
  `services` output. A new `bb undershell up --name <name> -- <command>`
  reuses a matching labelled service if it already runs, else starts the
  command detached and labels it with an agent service record. This makes
  checking first the shortest path for an agent. The skill is rewritten around
  `up`.
- **Removed:** the Terminals page (environment rail, tabs, Ghostty view,
  terminal bar, New terminal menu), `bb terminal-hub list`, and the skill's
  advice to start servers as bb environment terminals. Live terminals stay in
  bb's own thread sidebar.
- **Names:** repository and package `bb-plugin-undershell`, plugin ID and CLI
  command `undershell`, rail entry **Undershell**, views **Commands** and
  **Services**.

## Consequences

- About 9K of the 12K lines of code go, along with their Ghostty port and the
  upgrade risk that came with it. The rail entry, route, CLI command, and skill
  name change, so the old install has to be removed before the new one is
  installed.
- The superseded ADRs' specs (`session-list`, `terminal-view`, `actions`,
  `navigation`, and the terminal rules in `agent-surface`) are retired. New
  specs are needed for Commands, for `up`, and for the page's navigation
  between the two views. `services.md` stays, except for rules that refer to
  the Terminals page.
- The Commands view has no cross-thread query to build on. It lists threads
  and reads each one's new events after the last `seq` it saw. Large histories
  need paging, and the first load will be slow.
- Claude Code, Codex and OpenCode all record `commandExecution` items. The
  working folder comes from the thread's environment when `cwd` is empty
  (Claude Code), and Codex's `<shell> -lc '…'` wrapper is unwrapped for
  display.
- Ruled out: a Claude Code hook or transcript reading as the log's source
  (Claude Code only), and keeping the Terminals page hidden instead of
  removing it.
- `docs/PIVOT.md` tells the story for readers. `docs/BRIEF.md` stays frozen as
  Terminal Hub's brief.

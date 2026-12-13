# Replay only the user's own hooks, on the thread's host, and never run without a thread

- Status: accepted
- Date: 2026-12-12
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md, server.ts, lib/live-run.ts, lib/live-guards.ts, README.md

## Context

ADR 202612120936 has `run` pass a command to the user's other `PreToolUse`
Bash hooks before starting it, reading Claude Code's user and project
settings and Codex's hooks file. Round 2 of the council's review
(2026-12-12) found two problems with that, and one in `run` itself:

- The files were read on the bb server's host. An agent whose environment is
  on another host has its guards there, so they were missed and `run` failed
  open.
- Project hooks run only once Claude Code or Codex trusts the project. Replaying
  them would run code the user never approved for that project.
- Without `BB_THREAD_ID`, `run` ran the command in the plugin server's own
  process: outside any sandbox, with the server's environment. This
  conflicted with LIVE-17, which starts nothing when the mode can't be read.

The user decided all three on 2026-12-12.

## Decision

1. `run` replays only the user-level hook files, `~/.claude/settings.json`
   and `~/.codex/hooks.json`, read and run on the host of the calling thread's
   environment, through the plugin's host entry. Project hook files are not
   replayed. This narrows decision 2 of ADR 202612120936; its other decisions
   stand.
2. `run` called with no thread starts nothing and exits 2, saying to run the
   command directly.

## Consequences

- Guards such as a user-level `pkill` blocker keep working for agents on any
  host.
- A guard defined only in a project's `.claude/settings.json` or
  `.codex/hooks.json` is not re-checked by `run`; the deny message (LIVE-16) is
  the only cover for it.
- `run` can no longer be used from a plain terminal outside bb.
- Specs: LIVE-1 and LIVE-15 change.

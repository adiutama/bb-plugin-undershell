# List servers that run in a terminal too

- Status: accepted
- Date: 2026-12-11
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/services.md, lib/host-scanner.ts, lib/services.ts, components/services-page.tsx, skills/undershell/SKILL.md, README.md

## Context

Services leaves out any process with a controlling terminal or
`BB_TERMINAL_SESSION_ID` (SVC-3, from ADR 202610171802). The reason was that
the Terminals page already showed those servers, and that Stop could hit a
terminal's shell when the shell leads the server's process group.

The pivot (ADR 202612110819) removed the Terminals page. A server started in a
bb terminal now shows up nowhere in Undershell. On 2026-12-11 a thread's
preview server (`:4500`, in the bb terminal "site redesign preview :4500") and
another thread's `astro dev :4391` were both running and Services said "No
servers running." The user can't tell a terminal server from a detached one,
and doesn't need to: both are a server on a port in an environment.

The same gap hits agents: `bb undershell services` is the check an agent runs
before starting a server (AGENT-7), so it misses a server already running in a
terminal and starts a second one.

The Stop risk is already handled: SVC-19 signals only the listener, never its
group, when any process in the group has a terminal.

## Decision

1. **Terminal servers are listed** like any other: a listening process in an
   environment's folder, or started by one of its threads, is listed whether
   or not it has a controlling terminal or `BB_TERMINAL_SESSION_ID`. This
   includes servers started in Terminal.app or iTerm inside an environment's
   folder. bb's own processes stay protected (SVC-22).
2. **The row looks the same.** Nothing in the table marks a terminal server;
   the user sees one list of servers.
3. **The drawer says where its output goes.** A terminal server has no log
   file, so instead of the log the drawer shows "Output goes to its terminal",
   with the bb terminal's title when it has `BB_TERMINAL_SESSION_ID` and bb
   knows that terminal.
4. **Stop signals only the listener** for a terminal server (SVC-19 as it is),
   so the terminal and its shell stay open. The confirmation already says how
   many processes are signalled.
5. **The CLI lists them too**, so an agent's check before starting a server
   sees them (AGENT-7).

## Consequences

- Services and the CLI answer "what's running here?" in full, whoever started
  it.
- Stopping a server in a user's own terminal ends it there; the user sees the
  shell prompt come back. Stop already asks for confirmation.
- A process in a terminal whose environment macOS hides (Apple-signed
  programs, ADR 202610171802) is still found by its folder; as today, Stop
  reaches only the listener.
- Specs: SVC-3 is replaced by the rule above; SVC-5 gains the terminal-output
  line; README and the skill drop "outside bb terminals". AGENT-7 needs no
  change: it prints what the Services view lists. No ADR is superseded as a whole: the terminal rule came
  from ADR 202610171802 (already superseded) and is carried by ADR
  202612110819, whose other decisions stand; this ADR overrides only that
  rule, and SVC-3 will cite it.

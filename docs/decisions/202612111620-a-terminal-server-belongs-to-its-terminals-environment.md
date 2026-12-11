# A server in a bb terminal belongs to that terminal's environment

- Status: accepted
- Date: 2026-12-11
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/services.md, lib/host-contract.ts, lib/host-scanner.ts, lib/services.ts

## Context

ADR 202612111601 lists servers that run in a terminal. Its own example, a
thread's preview on `:4500` in the bb terminal "site redesign preview :4500",
is still not listed. SVC-2 places a process in an environment by its
`BB_ENVIRONMENT_ID`, else by its working folder. That preview runs from the
thread's storage folder (`~/.bb/thread-storage/<thread>/preview`), outside
the checkout, and bb didn't set `BB_ENVIRONMENT_ID` in that terminal. Its
`BB_TERMINAL_SESSION_ID` names a bb terminal, and bb's record of that terminal
names the environment (`environmentId`).

## Decision

1. **A third way to belong:** when a process's `BB_ENVIRONMENT_ID` names no
   environment bb knows and its folder is inside none, it belongs to the
   environment of the bb terminal its `BB_TERMINAL_SESSION_ID` names, when bb
   knows that terminal and the terminal has an environment on the same host.
2. **Order:** `BB_ENVIRONMENT_ID` first, then the folder, then the terminal.
   The terminal only fills a gap; it never moves a process the other two
   already place.
3. **The host still decides:** the server sends each environment's bb
   terminal ids with the scan (from `bb.terminals.list`), and the host entry
   applies the rule, as it does the other two. Stop's checks on the host
   (SVC-8, SVC-13) use the same placement.

## Consequences

- A server started in a bb terminal shows up under that terminal's environment
  wherever its working folder is.
- A terminal that bb has forgotten, or one with no environment, places
  nothing; the process is listed only if one of the other two rules applies.
- When the terminal list can't be read, scans go ahead without it, as if no
  terminal matched.
- Specs: SVC-2 gains the third rule and cites this ADR.

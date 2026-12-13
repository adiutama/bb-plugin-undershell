# Services is one flat table, read like a log, with no rows about other machines

- Status: superseded
- Date: 2026-12-11
- Supersedes: 202612110957, 202610180513
- Superseded by: 202612121654
- Applies to: docs/specs/services.md (SVC-4, SVC-5, SVC-14, SVC-15, SVC-18, SVC-25, SVC-31, SVC-32, mockup), docs/specs/commands.md (CMD-1, CMD-4, CMD-8, CMD-13, mockup), docs/specs/agent-surface.md (Decisions), components/services-page.tsx, lib/services-view.ts

## Context

ADR 202612110957 folded the 73 environments on `lima-strata` into one line
per machine, and it was built (commit 18972a2). Seeing it in the app, the
user did not like it:

- The "Not checked: 73 environments on lima-strata" line shows something
  empty. Nothing was looked at there, so there is nothing to show.
- Rows are grouped under environment headers (project and branch, which for
  bb worktrees is mostly the thread's name), and agent services are grouped
  again under set rows (ADR 202610180513). The user wants a flat list, read
  like an execution log; the thread and the environment are information in
  a column, not a grouping.

The Commands view (spec `commands.md`) is already a flat, time-ordered table
with the thread and the place as columns. Services should read the same way, so the two
views look like one product.

## Decision

- **Flat.** Services is one table with no header rows: no environment
  groups and no set rows. Columns: Port, Program, Thread, Project, Up. Rows
  are ordered newest first, by when the process started, like a log.
- **Thread and Project are columns.** Thread shows the starting thread's
  name as a link ("Started by" is renamed Thread); a process no thread
  started shows its environment's name instead, muted. Project shows the
  project's name. The environment is not a column; hovering the thread and
  the drawer show `project › environment`. Commands uses the same columns.
- **The exact command is inspectable.** The drawer shows the full command
  line, whole, wrapped and selectable, with a copy button, in Services and
  in Commands.
- **Nothing about other machines' environments.** There is no line, list or
  count for environments on another machine. The title says which machine
  is shown, "Services on studio-mac", so an empty page or an empty search
  cannot read as "nothing runs anywhere" (the design council's finding of
  2026-12-11). The empty messages stay scoped to this machine.
- **Agent service labels, without set rows.** This restates ADR
  202610180513, changing only how sets are shown:
  1. A labelled row is named by its `AGENT_SERVICE_NAME` (`api`), with the
     program (`node`) beside it. Rows with the same `AGENT_SERVICE_RECORD`
     form a set; the set has no row of its own. Its title (when the record
     is readable, else the record's folder name) shows on hovering the name
     and in the drawer, with `case` beside it.
  2. When the record passes the consumer checks of record version 1, the
     drawer gains a Connect section: the service's URLs and the set's
     credentials.
  3. Credential secrets and URL passwords show as `••••` with a Show
     toggle; copying gives the full value. Only `http(s)` URLs on
     `127.0.0.1`, `localhost` or `::1` are links. All strings are plain
     text.
  4. Nothing in the record is acted on: what is listed, the log shown, and
     what Stop signals never depend on it.
  5. Find also matches service names, set titles and cases.
  6. `bb undershell services` prints each process's name and set title, and
     `--json` adds `name` and `set` (`record`, `id`, `title`); neither prints
     URLs or credentials. The skill tells agents to label the detached
     servers they start.
- **Commands is the main view.** The page opens on the view last shown; the
  first time, on Commands (CMD-1).

## Consequences

- The local servers are the whole page; nothing about lima-strata takes
  space. A worktree on another machine is not findable in Services any more;
  the title naming this machine is the only trace that other machines exist.
- Rows of one environment, or of one set, are no longer adjacent; the
  Thread and Project columns and Find (which matches project and environment names) replace
  that. Sorting by time means a newly started server appears at the top.
- The code built for ADR 202612110957 (machine lines, disclosure state, the
  host list in the RPC contract) mostly goes; the host names stay, since the
  title and the empty messages name this machine.
- The CLI is unchanged.
- The user approved this on 2026-12-11 after seeing the fold built, with
  four changes: plain wording for the machine, the thread's name as a link,
  the project as its own column, and the exact command in the drawer.

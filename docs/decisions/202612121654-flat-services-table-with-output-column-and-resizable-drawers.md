# Keep Services one flat table, add an Output column, drop columns when narrow, and let drawers resize

- Status: accepted
- Date: 2026-12-12
- Supersedes: 202612111134
- Superseded by: none
- Applies to: docs/specs/services.md (SVC-4, SVC-32, SVC-35, new SVC-37, SVC-38, SVC-39, Decisions), docs/specs/commands.md (CMD-13, new CMD-26, Decisions), docs/specs/agent-surface.md (Decisions), components/services-page.tsx, components/commands-page.tsx, lib/services-view.ts, README.md

## Context

ADR 202612111134 made Services one flat table that reads like a log, with
the columns Port, Program, Thread, Project and Up, and a drawer that shows
the exact command whole and wrapped, in Services and in Commands. ADR
202612111332 later added a Machine column and a muted line for a host that
doesn't answer. ADR 202612120650 then had Services stream the output of a
server that runs in a bb terminal.

The live-output UI audit of 2026-12-12 found three problems that these
decisions now cause:

- **Services doesn't say whose output is live (#9).** A live terminal stream
  and a log-file tail look the same in the drawer, and nothing in the list
  says which servers have output Undershell can read at all.
- **The table breaks when it narrows (#10).** With bb's terminal panel open
  beside Undershell, the Thread column collapses and "Project" is drawn over
  it.
- **The drawer leaves little room for output (#8).** A long command wrapped
  over three lines, plus the header, left about 12 output lines at 900 px,
  and about 6 with the side panel open. The drawer's height is fixed at 42%.

The user approved the design and its spec lines on 2026-12-12 (mockup v2).
Rules 3, 4 and 5 below change decisions of ADR 202612111134, and an accepted
ADR is never edited, so this ADR replaces it. Everything else in it is
restated unchanged. It changes nothing in ADR 202612111332 or ADR
202612120650.

## Decision

Restated from ADR 202612111134, unchanged except where noted:

1. **Flat.** Services is one table with no header rows: no environment
   groups and no set rows. Rows are ordered newest first, by when the
   process started, like a log. The columns are Port, Program, Thread,
   Project, Machine (ADR 202612111332, only when more than one host has
   environments), **Output** (new, rule 4) and Up, as wide as rule 5 allows.
2. **Thread and Project are columns.** Thread shows the starting thread's
   name as a link; a process no thread started shows its environment's name
   instead, muted. Project shows the project's name. The environment is not
   a column; hovering the thread and the drawer show
   `project › environment`. Commands uses the same Thread and Project
   columns.
3. **The exact command is inspectable** (changed). Services' drawer shows
   the full command line whole, wrapped and selectable, with a copy button,
   as before. Commands' drawer shows the command on **one line**, cut with
   an ellipsis, with an expander that shows it whole and wrapped, the whole
   command on hover, and a copy button that copies it whole. It stays
   selectable either way.
4. **Services says where each server's output can be read** (new). An
   Output column says, for each row: **live**, when its drawer streams a bb
   terminal Undershell can read (in the live pill that Commands uses);
   **log**, when standard output is a regular file Undershell tails (the
   path on hover); or **unreadable**, with the reason on hover (a terminal
   outside bb, a bb terminal bb doesn't know, or standard output that isn't
   a file). The drawer's header says the same: "live · terminal “<title>”"
   in the pill, or the log file's name.
5. **Columns give way when the table narrows** (new). Below set widths of
   the table itself, not the window, Machine is left out first, then
   Project, then Output shows only its mark. Port, Program, Thread, Up and
   `⋯` always show. A header is cut with an ellipsis rather than drawn over
   another. What is left out shows on hovering the Thread cell and in the
   drawer.
6. **Drawers can be resized** (new). In both views the drawer's top edge is
   a handle that sets its height, by dragging or the arrow keys, between a
   minimum that keeps the output readable and a maximum that keeps a few
   rows of the table in view. A double-click resets it. The height is one
   local preference, shared by both views and kept across reloads.
7. **Nothing about other machines' environments.** There is no line, list
   or count for environments on another machine. When only one host has
   environments, the title says which machine is shown ("Services on
   studio-mac"), so an empty page or an empty search cannot read as "nothing
   runs anywhere"; the empty messages stay scoped to it. ADR 202612111332's
   Machine column, "Services" title and "<host> didn't answer" line apply
   when there are more hosts.
8. **Agent service labels, without set rows.**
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
      `--json` adds `name` and `set` (`record`, `id`, `title`); neither
      prints URLs or credentials. The skill tells agents to label the
      detached servers they start.
9. **Commands is the main view.** The page opens on the view last shown;
   the first time, on Commands (CMD-1).

## Consequences

- At a glance, the list says which servers have output Undershell can show,
  and the drawer says whether what it shows is live.
- Services stays readable with bb's terminal panel open; what a narrow
  table leaves out is one hover or one click away.
- The output gets the room: one command line instead of up to 30% of the
  view, and a drawer as tall as the user wants. A long command in Commands
  costs a click to read whole; Services, whose command lines are paths the
  user reads to tell servers apart, keeps them whole.
- The Output column decides "live" from the row's listed fields (log path,
  terminal, terminal title), and so must the drawer, through one helper, so
  the two never disagree.
- Column widths now depend on the table's own width (a container query), so
  tests pin the thresholds the spec gives.
- When this ADR is accepted, ADR 202612111134 is marked superseded in the
  same commit, and the specs' Decisions lines that cite it cite this one
  too.
- Specs: SVC-4 and SVC-32 (columns), SVC-35 (the drawer's live marker), new
  SVC-37 (resize), SVC-38 (Output) and SVC-39 (narrow widths); CMD-13 (the
  command line) and new CMD-26 (resize). Code: `components/services-page.tsx`,
  `components/commands-page.tsx`, `lib/services-view.ts`. README: the Output
  column, resizing the drawer and the one-line command.

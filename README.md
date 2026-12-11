# Undershell

It started as Terminal Hub ([docs/PIVOT.md](docs/PIVOT.md); last version tagged `terminal-hub-final`).

A [BB](https://getbb.app) plugin that lists the servers running in your
checkouts and worktrees, whether agents started them detached or they run in a
terminal, and lets you stop them. Live terminals stay in bb's own thread
sidebar.

Requires bb 0.46 or later.

## Install

From a clone of this repository:

```sh
npm install
bb plugin install .
```

Upgrading from Terminal Hub? Run `bb plugin uninstall terminal-hub` first.

bb builds the page on install. An **Undershell** entry appears in the rail; it
opens the Services view.

## Use

### Services

Agents often start servers detached (`nohup … &`, a database's own daemon) so
they outlive the session; those never show up as terminals. Open **Undershell**
from the rail to see them (the title bar shows how many run): every process,
on any machine that has environments, that listens on a TCP port and belongs
to one of your environments: an agent of that environment started it (bb's
`BB_ENVIRONMENT_ID` variable), it runs inside the environment's folder, or,
failing both, it runs in one of the environment's bb terminals, wherever its
folder is. Servers running in a terminal (a bb terminal,
Terminal.app, iTerm) are listed too, with rows like any other; bb's own
processes are never listed or stopped.

- One flat table, read like a log, newest first: each process's port (a link
  that opens `http://127.0.0.1:<port>`, or on another machine the port through
  bb's shared-port tunnel for it), its program (`node`, `postgres`;
  point at it for the full command line), the thread that started it (a link
  to the thread; for a process no thread started, its environment's name),
  its project, the machine it runs on (when more than one has environments),
  and how long it has been up. Point at the thread to see
  `project › environment`. **Find** narrows the rows by port, command line,
  PID, service or set name, thread, project or environment.
- Servers labelled with an *agent service record* (see below) are named by
  their role (`api  node`, `postgres  postgres`); point at the name for their
  set's title and the case it was seeded with.
- Each row's **⋯** menu copies its PID, command line, or a port, and offers
  **Stop…**.
- Click a row to open a drawer below the table with its port, program, PID,
  uptime, `project › environment`, set, and log file (copy the path from
  there), **Open** and **Stop** buttons, the exact command line (whole, to
  select or copy), and the log itself (the last 64 KB of the file its output goes
  to), kept at the end as it grows. For a server whose output goes to a
  terminal, it says so instead, with the bb terminal's name when it has one.
  **×** closes it. For a labelled server,
  a **Connect** section lists its URLs and its set's logins: passwords and
  secrets show as `••••` until you press **Show**, copying gives the full
  value, and only `http(s)` URLs on `127.0.0.1`, `localhost` or `::1` are
  links.
- Stop asks first and says how many processes it signals: a launch such as
  `npm run dev` started in its own process group is stopped as a whole, so a
  watcher cannot restart the server, when every process in it can be told
  apart; otherwise only the listener. A server in a terminal is always stopped
  alone, so the terminal and its shell stay open. The row then says **Stopping…**; if the
  process is still running 5 seconds later, **Force stop** (on the row and in
  the drawer) sends SIGKILL. Before any signal, the process is checked to
  still be the one listed.
- The selected row is not part of the URL, so a reload opens the view with
  nothing selected.
- The list refreshes every 5 seconds while the page is shown, and not at all
  while it is hidden. It needs `lsof` (macOS and Linux); without it the view
  says so.
- Every machine with environments is checked at once, by the plugin's host
  entry running there; Stop, the log and the record are handled on the
  process's own machine, and of a process's environment only bb's and the
  agent service variables leave it. With one such machine, the title names it
  ("Services on studio-mac"). A machine that doesn't answer gets one line
  under the title ("lima-strata didn't answer; its servers aren't shown.") and
  is tried again after a while. Opening a port on another machine asks bb to
  route that port through its tunnel; where bb can't, the port is copy-only
  and pointing at it says why.

#### Agent service records

Any tool that starts detached servers can label them so they read as a set:
each process carries `AGENT_SERVICE_RECORD` (the absolute path of the set's
`services.json`) and `AGENT_SERVICE_NAME` (its entry's `name`), and
`services.json` (version 1) holds the set's title, case and logins and, per
service, its ports, URLs and log. The record is only read when it is a
regular file you own, not a symlink, at most 64 KiB, with `version` 1;
otherwise the labels still name and group the rows. It is only ever shown:
what is listed, which log is shown, and what Stop signals never depend on it.
Processes macOS hides the environment of (Apple-signed programs such as
`/usr/bin/python3`) and Docker containers stay unlabelled.

### For agents

The plugin ships a skill that tells agents to check which servers already run
before starting one, to reuse a listed one instead of starting a duplicate,
and to label the detached servers they start with an agent service record.
Agents and you can list an environment's servers from the command line:

```sh
bb undershell services                      # the calling thread's environment
bb undershell services --environment env_…  # any environment, on any machine
bb undershell services --json               # pid, ports, command, startedAt, threadId, logPath, name, set
```

## Contributing

Read [AGENTS.md](AGENTS.md) first: it is the working agreement for people and
agents alike.

### Commands

```sh
npm install
npm run check         # Biome + typecheck + tests + check:specs; run before every commit
npm run format        # Biome: format and organize imports
npm test              # Vitest
npm run check:specs   # decisions, specs, and tests are in sync
```

```sh
npm run build         # bb plugin build: dist/ bundles, as an install builds them
npm run test:live     # smoke test against the running bb (plugin installed)
bb plugin types       # repin @get-bb/plugin-sdk and shimmed types to the installed bb
```

### Docs

| Path | Holds |
| --- | --- |
| [`docs/overview.md`](docs/overview.md) | Pitch, layout, names, glossary |
| `docs/architecture.md` | Modules and data flow (added with the first code) |
| [`docs/decisions/`](docs/decisions/) | ADRs, `YYYYMMDDHHMM-slug.md`, append-only |
| [`docs/specs/`](docs/specs/) | Behaviour per feature area, with numbered rules |
| [`docs/findings/`](docs/findings/) | Results of live tests against BB, with versions |
| [`docs/BRIEF.md`](docs/BRIEF.md) | The original brief; frozen |

Each folder has a `_template.md`. Specs move `draft` → `agreed` →
`implemented`. Each declares a unique `Prefix` and lists rules as
`- **PREFIX-1** text (ADR 202610100901)`. Rule IDs are never renumbered or reused.

`npm run check:specs` enforces this:

- ADR names, statuses, and reciprocal `Supersedes` / `Superseded by` links.
- Accepted ADRs are unchanged since acceptance (except status lines), and none
  are deleted or renamed. This needs full git history.
- Spec headers and rule lines are well formed; cited ADRs are in `Decisions` and
  accepted.
- Every rule in an `implemented` spec has a passing test, and every test ID names
  a real rule. `agreed` specs are approved but not yet required to be covered.

### Tests

Tests live in `tests/`. A test covers a rule when its title starts with the
rule's ID: `it("SVC-8: asks before stopping a process", …)`. Several
IDs are comma-separated: `it("SVC-8, SVC-19: …")`.

`check:specs` reads coverage from the Vitest JSON report that `npm test` writes
to `.cache/test-results.json`, so only tests that actually ran and passed count.
Run the full suite before it; a filtered run reports rules as untested.
Fixtures go in `tests/fixtures/`, which Vitest does not run.

### Commits

Conventional style: `feat:`, `fix:`, `test:`, `chore:`, `docs:`, with
`docs(adr):` for decisions and `docs(spec):` for specs.

## License

MIT. See [LICENSE](LICENSE).

# Architecture

How the code is laid out and how data moves through it. The behaviour lives in
[`specs/`](specs/); this page only maps it onto files.

## Entry points

| File | Runs in | Does |
| --- | --- | --- |
| `server.ts` | bb server | Scans and signals processes for the Services view over plugin RPC; registers the `bb terminal-hub` CLI. |
| `app.tsx` | bb app (browser) | Registers the `navPanel` whose page is the Services view, with the services count as its `headerContent` (ADR 202612110819). |
| `skills/terminal-hub/SKILL.md` | agent threads | Tells agents to check `services` before starting a server and to label detached ones. |

The Services view has to look at processes on the machine running bb, which
only the server entry can do, so the page asks the server over plugin RPC.

## Services view and CLI

```
useRpc().call ──► server.ts (bb.rpc) ──► lib/services.ts ──► lib/processes.ts ──► ProcessHost
                  bb terminal-hub services ─┘   (environments,      (lsof, ps output)   (lib/process-host.ts:
                                                 threads, stops)                        execFile, fs, kill)
```

- `lib/processes.ts` reads `lsof -iTCP -sTCP:LISTEN` for listeners, `ps -A`
  for parent, process group, controlling terminal, and start time,
  `lsof -d cwd,1` for working folder and log
  file, and `ps eww` (macOS) or `/proc/<pid>/environ` (Linux) for the bb
  variables and the agent service record's labels (`AGENT_SERVICE_RECORD`,
  `AGENT_SERVICE_NAME`). Everything goes through a `ProcessHost`, so tests
  answer with recorded output and never touch a real process.
- `lib/service-record.ts` reads a set's `services.json` (ADR 202610180513)
  through the `ProcessHost`: `lstat` first, so only a regular file is ever
  opened (never a device or FIFO), then `readOpened`, which opens it with
  `O_NOFOLLOW`, `O_NONBLOCK` and `O_NOCTTY` and must find the same device and
  inode. The checks of SVC-27 (absolute, regular, not a symlink, the server's
  user, ≤ 64 KiB, `version` 1) apply to the file read, and a read taking over
  1 s counts as unreadable. Control and bidi characters are stripped from
  record strings (secrets aside), so the CLI prints plain text. Fields are parsed one by one;
  a bad one is dropped, not the record. `lib/services.ts` reads each record
  once per scan, and only for processes already listed, so the record never
  decides what is listed, which log is read, or what is signalled (SVC-30).
- The list carries each process's `name` and `set` (`record`, `id`,
  `title`, `case`) only. URLs and credentials travel in `services.connect`,
  asked for once when a labelled row is selected and read from the record
  then; the page masks secrets and URL passwords until Show (SVC-29) and
  builds links only for local `http(s)` URLs, from the parsed URL.
- bb's own processes are protected (SVC-22): the server's process, its
  ancestors, their process groups, and anything running bb's executable,
  which is the server's `process.execPath` unless that is a plain runtime such
  as `node` (then only the ancestry applies). They are never listed, and a
  group holding one, or a member with a terminal or an unreadable
  environment, is never signalled whole (SVC-19).
- `lib/services.ts` keeps the latest scan: only PIDs it listed can be signalled
  (SVC-13), and each signal re-checks the PID's start time first (SVC-8). Stop
  carries the plan the user confirmed (group or process, target, count) and
  signals nothing when it no longer matches (SVC-19). A process stopped from
  the page stays listed while it runs with the same start time, port closed or
  not, so Force stop can reach it (SVC-9). It
  names and orders environments with `lib/environments.ts` (SVC-14) and treats
  `system.config().primaryHostId` as this machine (SVC-11).
- The title bar's count (`headerContent`) mounts apart from the page, so the
  two share the latest list through `lib/services-store.ts`, never the URL.
  The page runs the scans: every 5 s while the Services view shows, none while
  hidden (SVC-10). The view reads the selected log every 2 s while the drawer
  shows it.

| File | Role |
| --- | --- |
| `lib/services-contract.ts` | The RPC methods (`services.list`, `.plan`, `.stop`, `.log`, `.connect`) and their schemas; the page imports only its types. |
| `lib/processes.ts` | `ProcessHost`, and parsing `lsof`/`ps` output into listeners with ports, folder, log, and bb variables. |
| `lib/process-host.ts` | The real `ProcessHost`: `execFile` with argument arrays, `LC_ALL=C`, and the system folders on the lookup path; records opened without following symlinks. |
| `lib/service-record.ts` | The agent service record, version 1: the checks before reading it and its tolerant parsing (SVC-27). |
| `lib/services.ts` | Which listeners are listed and under which environment (SVC-2, SVC-3), thread titles, sets and their order (SVC-25), stop planning and signalling (SVC-19), log tails, Connect (SVC-28). |
| `lib/services-view.ts` | The find field's filter and the running count (SVC-15), set runs and labels (SVC-25), URL masking and local links (SVC-29). |
| `lib/environments.ts` | Environment names as Services shows them, told apart within a project (SVC-14). |
| `lib/services-cli.ts` | `bb terminal-hub services`: which environment to list, and text and JSON for it. |
| `lib/services-store.ts` | The latest list, shared by the title-bar count and the page. |
| `lib/time.ts`, `lib/errors.ts` | Details: "2h", an error's message. |
| `components/services-page.tsx` | The page, the title-bar count, the scan cadence, and the Services view: the port-led table with set rows and service names and its `⋯` menu, the stop confirmation, and the drawer with Open, Stop, Connect and the log (ADR 202610180433, 202610180513). |
| `components/dialogs.tsx` | The Stop confirmation (SVC-8). |
| `components/empty-pane.tsx` | The pane with nothing to show. |
| `components/ui/tooltip.tsx` | The program's full command line on hover (SVC-24). |

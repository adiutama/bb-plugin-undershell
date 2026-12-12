# Architecture

How the code is laid out and how data moves through it. The behaviour lives in
[`specs/`](specs/); this page only maps it onto files.

## Entry points

| File | Runs in | Does |
| --- | --- | --- |
| `server.ts` | bb server | Scans and signals processes for the Services view and keeps the Commands view's index, both over plugin RPC; registers the `bb undershell` CLI. |
| `app.tsx` | bb app (browser) | Registers the one `navPanel`: its page shows the Commands or the Services view, and its `headerContent` is the switch between them, with the services count on Services (CMD-1, ADR 202612110819). |
| `skills/undershell/SKILL.md` | agent threads | Tells agents to check `services` before starting a server, to start servers with `up` and run long commands with `run` in a Full Access thread (else directly, and servers detached), and to label detached ones. |

The Services view has to look at processes on the machine running bb, which
only the server entry can do, so the page asks the server over plugin RPC.

## Services view and CLI

```
useRpc().call ──► server.ts (bb.rpc) ──► lib/services.ts ──► lib/processes.ts ──► ProcessHost
                  bb undershell services ─┘   (environments,      (lsof, ps output)   (lib/process-host.ts:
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
- The title bar's switch (`headerContent`) mounts apart from the page, so the
  two share the latest list through `lib/services-store.ts`, never the URL.
  The page runs the scans whichever view shows: every 5 s while the Services
  view shows, every 30 s for the count otherwise, none while hidden (SVC-10).
  The view reads the selected log every 2 s while the drawer shows it.

| File | Role |
| --- | --- |
| `lib/services-contract.ts` | The RPC methods (`services.list`, `.plan`, `.stop`, `.log`, `.connect`) and their schemas; the page imports only its types. |
| `lib/processes.ts` | `ProcessHost`, and parsing `lsof`/`ps` output into listeners with ports, folder, log, and bb variables. |
| `lib/process-host.ts` | The real `ProcessHost`: `execFile` with argument arrays, `LC_ALL=C`, and the system folders on the lookup path; records opened without following symlinks. |
| `lib/service-record.ts` | The agent service record, version 1: the checks before reading it and its tolerant parsing (SVC-27). |
| `lib/services.ts` | Which listeners are listed and under which environment (SVC-2, SVC-3), thread titles, sets and their order (SVC-25), stop planning and signalling (SVC-19), log tails, Connect (SVC-28). |
| `lib/services-view.ts` | The find field's filter and the running count (SVC-15), set runs and labels (SVC-25), URL masking and local links (SVC-29). |
| `lib/environments.ts` | Environment names as Services shows them, told apart within a project (SVC-14). |
| `lib/services-cli.ts` | `bb undershell services`: which environment to list, and text and JSON for it. |
| `lib/services-store.ts` | The latest list, shared by the title-bar count and the page. |
| `lib/time.ts`, `lib/errors.ts` | Details: "2h", an error's message. |
| `components/services-page.tsx` | The scan cadence and the Services view: the port-led table with set rows and service names and its `⋯` menu, the stop confirmation, and the drawer with Open, Stop, Connect and the log (ADR 202610180433, 202610180513). |
| `components/dialogs.tsx` | The Stop confirmation (SVC-8). |
| `components/empty-pane.tsx` | The pane with nothing to show. |
| `components/ui/tooltip.tsx` | The program's full command line on hover (SVC-24). |

## Commands view

```
page (Commands view shown)
  └─ every ~1 s: commands.sync({since, cursor}) ─► server.ts ─► lib/commands.ts
                                                                 ├─ threads.list (archived + hidden), projects, environments
                                                                 ├─ dirty threads ◄── realtime thread:changed
                                                                 ├─ threads.events.list, 6 threads at a time
                                                                 │    └─ lib/commands-item.ts (pure)
                                                                 └─ data.db: command_threads, command_rows
  └─ drawer: commands.output({threadId, itemId}) ─► threads.events.list at the completion's seq
```

- bb has no query across threads, so `lib/commands.ts` lists every thread
  (CMD-3), then reads each one's `item/started` and `item/completed` (commands
  and agent messages), `client/turn/requested`, `turn/started` and
  `turn/input/accepted` events. Threads not updated since the window's start
  are skipped: a thread's `updatedAt` is never earlier than its last event.
- A command belongs to the turn bb scoped its event to (`scope.turnId`). The
  request that started a turn is the one bb accepted into it before anything
  else of that turn (a command, message or other acceptance), unless the
  request was sent to steer that same turn; a request accepted later is a
  steer and never becomes the link. A command links to its turn's request
  (CMD-6). A turn a system notice started, or no request at all, links to
  its latest top-level agent reply instead, the final one once the turn ends,
  and to the thread only until its first reply; each later reply relinks the
  turn's rows already stored. Otherwise a command keeps the link it got
  when it started.
- The first read of a thread goes newest first until a request older than
  the window's start (CMD-15), but only once every turn met on the way (by a
  command, acceptance or reply) has had its `turn/started` read, and the
  request that started it too, so every command read also has its link
  (CMD-6); it walks past steers. Later reads go after the newest seq read
  (CMD-16), oldest first, carrying the newest turn and the requests not yet
  accepted from the read before.
- The plugin's SQLite (`bb.storage.database()`) holds, per thread, the
  cursors (newest seq, oldest seq and the time reached, whether read to its
  first event, its last message), its newest turn (id, whether what started
  it is known, its request, whether it links to its reply, its latest reply)
  and the requests read and not yet accepted (the newest 20), and, per
  command, what the row needs, its turn and its link, never its output:
  outputs reach 250 KB, so the drawer reads one with `commands.output`. A
  thread bb no longer lists is deleted with its rows. The tables only cache
  bb's events: when how a row is read changes, a new migration empties them
  and every thread is read again once.
- bb's `thread:changed` only marks a thread dirty (and the thread list stale
  for status, title, archive and environment changes). Threads are read only
  within 5 s of a `commands.sync`, so nothing is read while no page shows the
  view (CMD-17).
- Every row and thread view gets a rev when written or changed; the cursor
  holds the last revs the page has, so each answer carries only changes. A
  command is running while its thread is active and its turn is the thread's
  newest (CMD-7), so the thread going active or idle, or a new turn starting,
  bumps the revs of its unfinished rows; a steer stays in the turn. A changed
  environment path bumps all its rows' revs (CMD-9), and a relink the rows it
  moves (CMD-6).
  A cursor from another window or another server run starts over (`reset`).

| File | Role |
| --- | --- |
| `lib/commands-contract.ts` | The RPC methods (`commands.sync`, `.retry`, `.output`), their schemas, and the window length; the page imports only its types. |
| `lib/commands-item.ts` | Pure: which events are commands, messages and turn events (CMD-2), folding them into command records with their link and turn (CMD-6), where a backward read can stop (CMD-15), unwrapping (CMD-5), outcome (CMD-7), folder (CMD-9), duration (CMD-13). |
| `lib/commands.ts` | The index: thread list and scope, dirty set, reading queue and concurrency, SQLite cursors and rows, deltas, progress and retry (CMD-19), output. |

### The page side

```
components/undershell-page.tsx ── view: lib/view-store.ts (localStorage, CMD-1)
  ├─ ViewSwitch (headerContent): (Commands|Services <n>), segmented
  └─ UndershellPage
       ├─ useServicesPolling ──► lib/services-store.ts ◄── ViewSwitch's count
       └─ CommandsView (components/commands-page.tsx)
            ├─ useCommandsSync: commands.sync every 1 s while shown and visible
            │    └─► lib/commands-store.ts (rows, threads, cursor, window)
            ├─ lib/commands-view.ts: order, Where, filters, find, labels (pure)
            ├─ hooks/useVirtualRows.ts: the rows in view in the DOM, scroll anchor
            └─ drawer: commands.output once per command (again once it completes)
```

- The page asks `commands.sync` about every second, and at once again while
  the answer says `more`, only while the Commands view shows and the page is
  visible (CMD-17). The store keeps rows and threads across view switches and
  applies each answer by identity; a `reset` (another window after Load older,
  or a new server run) is buffered until its last page, so the table never
  empties midway. Load older only moves the window's start (CMD-15).
- Rows carry no output. The drawer reads it with `commands.output` when it
  opens, and reads it again when the row's outcome changes, as when a running
  command completes.
- The table holds tens of thousands of rows, so only the rows in view, eight
  more past each edge, and the row that is the table's tab stop are in the
  DOM; spacer rows of the right height stand in for the rest. Every row is
  38 px, so a row's place is its index times that, and nothing is measured.
  The tab stop stays in the DOM however far it scrolls, so Tab and Esc reach
  it; moving to a row out of view scrolls it in below the sticky header and
  focuses it once it renders (CMD-20).
- New rows arrive above the ones shown. Before the browser paints, the view
  keeps the selected row, else the first row in view once scrolled, where it
  was on screen by moving the scroll position by one row per row that arrived
  above it (CMD-17); the browser's own scroll anchoring is off there so the
  two don't add up.
- The thread cell is the thread's title from the index, as the app SDK's
  `UrlLink` to bb's route for the message:
  `/projects/<projectId>/threads/<threadId>#msg=<seq>`, or `/threads/…` for a
  thread outside any project, the form bb's own message links take. bb routes
  a same-origin app route in the app and opens the thread at that message
  (CMD-6); the SDK has no other way to open a thread at a message. A thread
  with no title shows bb's name for it, `Thread <first 8 characters of its
  id>`. bb's `@thread:` mention is not used: it names the thread from bb's
  sidebar list, so archived and hidden threads showed as a bare id. Open in
  thread clicks a copy of that link kept out of sight.
- `hooks/useTableKeyboard.ts` gives both views the same keyboard (CMD-20,
  SVC-34): one row is the table's tab stop, the arrows move focus, the drawer
  follows it while open, Esc closes it from anywhere in the view, and `/`
  focuses find unless a text field has focus.

| File | Role |
| --- | --- |
| `components/undershell-page.tsx` | The page and the title bar's switch (CMD-1, SVC-1). |
| `components/commands-page.tsx` | The Commands view: sync cadence, toolbar, status line, table, `⋯` menu, drawer. |
| `components/copy.tsx` | Copy to the clipboard with a toast, and the drawers' copy button. |
| `lib/view-store.ts` | The view last shown, a local preference. |
| `lib/commands-store.ts` | The page's copy of the index, built from `commands.sync` answers. |
| `lib/commands-view.ts` | Pure: row order (CMD-4), Where and filters (CMD-10, CMD-11), find (CMD-12), whether the narrowed scope is fully read and so which empty message shows (CMD-18, CMD-19), Exit labels (CMD-7), times and durations, the thread's title and message link (CMD-6), where bb cut the output (CMD-13). |
| `hooks/useTableKeyboard.ts` | Rows by keyboard, shared by both views (CMD-20, SVC-34). |
| `hooks/useVirtualRows.ts` | The Commands table's rows in view, in the DOM, and its scroll anchor (CMD-4, CMD-17, CMD-20). |

## Live output

Agents' long commands and servers run in a terminal of their bb thread, so
their output is live (ADR 202612120650, live-output spec). bb records a
command as the agent typed it, so a routed row's command is literally
`bb undershell run -- <command>`, and its terminal is found by thread and
title, not by an ID.

```
agent Bash call ──► PreToolUse hook (timeout 10 s): [ -z "$BB_THREAD_ID" ] || bb undershell hook --input-stdin … || true
                      └─► server.ts `hook` ──► lib/live-commands.ts hookDecision: allow, or, when quick (LIVE-4)
                                                 is false and threads.defaultExecutionOptions says `full` (LIVE-14),
                                                 deny with "bb undershell run -- '<command>'" (LIVE-3)
agent runs that ──► server.ts `run` ──► lib/live-guard-call.ts ──► host entry `guards` on the thread's host
                                         ──► lib/live-guards.ts guardDenial: the user's other Bash hooks (LIVE-15)
                                    ──► lib/live-run.ts ──► bb.sdk.terminals.create (thread scope,
                                                             title = command, /bin/sh → bash/zsh -lc `cd <cwd> || exit 1⏎<command>`)
                                         polls terminals.output until exited ──► rtk pipe -f / last 64 KB
Commands page ──► hooks/useLiveTerminals.ts: terminals.list per thread of a running routed row,
                  lib/live-output.ts linkTerminal (LIVE-12) ──► components/live-output.tsx LiveOutput
Services page ──► a process's BB_TERMINAL_SESSION_ID ──► the same LiveOutput (LIVE-9)
```

- **The hook is a plugin CLI command.** bb's CLI reads one stdin line (up to
  16 KiB) into a plugin command's option when it is passed as
  `--<option>-stdin`, so the hook needs no script of its own to install or
  keep in step with the plugin. The shell guard means it never calls bb outside
  a bb thread, and `|| true` with stderr dropped means any failure (bb down,
  input too long, plugin removed) exits 0 with nothing printed, which lets the
  command run. The cost is a bb CLI round trip on every agent Bash call in a
  bb thread: about 0.14 s measured on 2026-12-12 (bb 0.51), against about
  0.03 s for a bare `node` script. If that proves too slow, a standalone script
  is the fallback.
- **`run` and `up` use the SDK's terminals**, not a `bb terminal run`
  subprocess: the server entry may not have `bb` on its `PATH`. A plugin CLI
  answers only when its handler returns, so `run` cannot print once its caller
  is gone (LIVE-2): when `ctx.signal` aborts it stops reading and leaves the
  terminal running.
- **Terminals start through `/bin/sh`**: a bb terminal's `command` start runs
  in the user's own shell, which may be fish, so `run` and `up` start an argv
  that hands the script to the user's bash or zsh (else bash) as a login
  shell, as agents' own shells read it. Found by running `run` against bb
  0.51 with fish as the login shell.
- **`up` writes the agent service record from the terminal's own shell**, at
  `$HOME/.local/state/undershell/<environment>/<name>/services.json`, so the
  record is on the host the server runs on.
- **`setup` writes only through `lib/live-setup.ts`**: one `PreToolUse` group
  of its own in each file, with a 10 s `timeout` (both agents' hook config
  takes one, in seconds), every other key kept, the file replaced whole. A
  symlinked file's target is replaced, so the link stays.
- **The hook, `run` and `up` read the sandbox from the thread's mode** (ADR
  202612120936, LIVE-14, LIVE-17), with one reader in `lib/live-commands.ts`:
  `threads.defaultExecutionOptions` gives the `permissionMode` bb last ran
  the thread with (the same call `bb thread show` uses; per thread, checked
  on 2026-12-12 against threads of one project in `full` and `auto`), and only
  `full` runs the agent's shell unsandboxed. Any other answer, or none, makes
  the hook let the command run and `run` and `up` start nothing.
- **The quick check is an allowlist** (LIVE-4): a command is read only as
  blanks, the separators, single-quoted text, double-quoted text with no `$`,
  backtick or backslash, and plain characters (`<`, `>`, `&` only as
  redirections). For `tail`, `sed` and `git`, whose arguments it tests, an
  argument with a brace, glob character or leading `~` is not quick either,
  since bash expands it after the check. Anything else is not quick, so a shell feature the check
  doesn't model costs a redirect, never an escape. The exact
  `bb undershell run -- '<command>'` the hook suggests, bare or in Codex's
  `<shell> -lc` wrapper, is quick before any of that, so the hook never denies
  its own suggestion. The hook classifies the command as the agent's shell
  gets it, wrapper included. Its suggestion decodes nothing: the command is
  always single-quoted as one word, which bash, zsh and sh all pass on as
  written (zsh would expand a plain `=word`), and it is the script of a
  single-quoted `<shell> -lc '…'` wrapper, else the whole command, a
  double-quoted wrapper too. Two tests hold this: every suggested command is
  quick, and, through the `hook` command itself, real bash and real zsh
  (every program, builtin and Codex wrapper shell a stub that records its
  words) run nothing but quick-list programs for a command the hook lets
  run, and give `bb` the original command byte for byte, as one argument,
  for the `run` it suggests, bare and wrapped.
- **`run` re-checks the other guards on the thread's host** (LIVE-15, ADR
  202612121011): the server finds the host of the calling thread's
  environment and calls the host entry's `guards` there (`lib/host-call.ts`,
  the same time-limited call Services scans with). One 10 s limit covers the
  whole check, bb's thread and environment lookups included. The host entry reads
  `~/.claude/settings.json` and `~/.codex/hooks.json` in its own home, opened
  without blocking and read only when regular files, within 2 s, and runs
  every other Bash hook at once, with the inner command as a Claude-shaped
  Bash `PreToolUse` input on stdin, `CLAUDE_PROJECT_DIR` set to the command's
  folder, and each stopped (its process group killed) after 5 s. A project's
  hook files are never read. Any failure to reach the host lets the command
  run. Without a thread `run` starts nothing (LIVE-1).
- **`up` keeps the terminals it started in memory**, by environment and name,
  and serialises calls for the same name, so two at once start one server. A
  terminal merely titled with the name is not taken for the server. After a
  plugin restart, a server is found again once it listens on a port and is
  listed with its label.

| File | Role |
| --- | --- |
| `lib/live-commands.ts` | The quick list (LIVE-4), the hook's decision and reason (LIVE-2, LIVE-3, LIVE-14, LIVE-16), the `run` command for a command and reading it back (LIVE-7), a terminal's title for a command. |
| `lib/shell-words.ts` | Pure: reading and writing single shell words (CMD-5, LIVE-3, LIVE-7). |
| `lib/live-run.ts` | `run`: the terminal, pager and editor environment, waiting, the rtk filter table and the 64 KB tail (LIVE-1, LIVE-2, LIVE-11, LIVE-18). |
| `lib/live-guards.ts` | On the host: `run`'s check of the user's other `PreToolUse` Bash hooks, and running one with a timeout (LIVE-15). |
| `lib/live-guard-call.ts` | On the server: asking the host of the calling thread's environment for that check, failing open (LIVE-15). |
| `lib/host-call.ts` | A call to one host's host entry with a time limit, shared by Services and `run`. |
| `lib/live-up.ts` | `up`: the reuse check and the terminal's start command with the record (LIVE-6). |
| `lib/live-setup.ts` | `setup`: adding and removing the hook in each agent's settings (LIVE-5). |
| `lib/terminal-text.ts` | Pure: a terminal's chunks decoded, escapes dropped, rewritten lines as they last read. |
| `lib/live-output.ts` | Pure: linking a running row to its terminal (LIVE-12), running times (LIVE-8). |
| `hooks/useLiveTerminals.ts`, `hooks/useTerminalOutput.ts` | The page reading thread terminals and a terminal's output while shown. |
| `components/live-output.tsx` | The live view both drawers share, following the end unless scrolled up (LIVE-8, LIVE-9). |


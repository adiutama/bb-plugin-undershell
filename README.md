# Undershell

It started as Terminal Hub ([docs/PIVOT.md](docs/PIVOT.md); last version tagged `terminal-hub-final`).

A [BB](https://getbb.app) plugin that lists the servers running in your
checkouts and worktrees, whether agents started them detached or they run in a
terminal, and lets you stop them; and that keeps a read-only log of the shell
commands agents ran, in every thread of every project. Agents' long commands
and servers can run in the thread's bb terminal, so you can watch their output
live, in the thread or from Undershell.

Requires bb 0.46 or later.

## Install

From a clone of this repository:

```sh
npm install
bb plugin install .
```

Upgrading from Terminal Hub? Run `bb plugin uninstall terminal-hub` first.

bb builds the page on install. An **Undershell** entry appears in the rail; it
opens the Commands view the first time, and after that the view you last
showed. Switch views from its title bar: **Commands** | **Services 3**; the
view shown is raised.

## Use

### Commands

Open **Undershell** from the rail and pick **Commands** in its title bar to
see the shell commands agents ran, newest first, across every thread bb lists:
every project, archived threads, side and quick chats, and threads on other
machines. Only commands count (bb's `commandExecution` items); file edits, tool
and MCP calls are not listed.

- One flat table: when it ran (the time of day today, else the date; point at
  it for the full date), the command on one line (point at it to read it
  whole; Codex's `bash -lc '…'` or `bash -lc "…"` wrapper is taken off), the
  thread's title, archived threads and side chats included (a link that opens
  the thread at the request that started the command's turn; point at it for
  `project › environment`), the project, and the exit code, red when not 0. A
  command still going shows **running**; one whose turn ended without a result
  shows **no result recorded**; one you denied shows **denied**. A command an
  agent ran through `bb undershell run` is listed as the command itself, or as
  typed when the agent piped the run on, as in
  `bb undershell run -- 'npm test' | tail -1`; while it runs its Exit cell
  shows **live** and its running time, and the denied attempt the hook
  redirected is not listed. One that `run` refused to start
  (the thread isn't in Full Access, another hook blocked it, or there was no
  bb thread) shows **not started**, and its drawer says why. When the table
  is narrow (say with bb's terminal panel open), Project is left out; point
  at the thread or open the drawer to see it.
- **Where** narrows to a project or one of its environments; **Failed** (exit
  code not 0; **not started** isn't a failure) and **Running** narrow further.
  When a change leaves the open drawer's row out, the drawer closes. A row's **⋯** menu copies the
  command or its folder and offers **Show only this thread**, which shows a
  chip with the thread's title; **×** on the chip removes it. **Find** (press
  `/`) narrows by every word, in the command, its folder, the thread's title,
  the environment or the project.
- Click a row (or press Enter on it; ↑ and ↓ move between rows) to open a
  drawer with the exit code, the time and how long it took, `project ›
  environment`, the folder, the exact command on one line (point at it to read
  it whole, **›** to show it whole and wrapped, or copy it), and the output
  bb recorded, read when you open it. Where bb cut a long output, the drawer
  says so at the cut, and **Copy recorded output** copies what was kept.
  **Open in thread** follows the same link as the thread cell. Esc or **×**
  closes it. Drag the drawer's top edge (or focus it and press ↑ or ↓) to
  make it taller or shorter; double-click it to reset. Both views share the
  height, and it is remembered.
- The first load reads the last 7 days, newest threads first, and shows rows as
  they come; the line above the table says how far it got ("Checking more
  threads… (412/1,316)"). A thread that couldn't be read is counted there, with
  **Retry**. **Load older** at the end reads the 7 days before those already
  covered, even when they held no commands.
  An empty result ("No agent commands in the last 7 days.") is only claimed
  once every thread in scope has been read.
- While the view shows, threads bb reports changed are read again within a
  couple of seconds; new rows appear without moving the row you selected or
  your scroll position. Nothing is read while the page is hidden.
- It is an audit log: nothing in it runs, re-runs or stops a command.
  Commands are shown, copied and searched exactly as bb recorded them, with
  nothing masked, so a token typed on a command line shows here as it does in
  the thread. The plugin keeps its index (commands, never their output) in its
  own database on the machine running bb, and drops the rows of threads bb no
  longer lists.

### Services

Agents often start servers detached (`nohup … &`, a database's own daemon) so
they outlive the session; those never show up as terminals. Open **Undershell**
from the rail and pick **Services** to see them (the switch shows how many run): every process,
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
  where its output can be read (**live** for a bb terminal Undershell
  streams, **log** for a log file, point at it for the path, or
  **unreadable**, point at it for why), and how long it has been up. When the
  table is narrow (say with bb's terminal panel open), Machine and then
  Project are left out and Output shows only its mark; point at the thread
  for what's missing. Point at the thread to see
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
- The list refreshes every 5 seconds while the Services view is shown (the
  count every 30 seconds otherwise), and not at all while the page is hidden.
  The keyboard works as in Commands: ↑ and ↓ move between rows, Enter opens
  the drawer, Esc closes it, `/` jumps to **Find**. It needs `lsof` (macOS and Linux); without it the view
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

### Live output

Agents' long commands (test suites, builds) and servers can run in the
thread's own bb terminal, so their output is live in the thread's terminal
panel and in Undershell, instead of showing only once they end:

- A command running in its terminal shows a green **live** pill with its
  running time in **Commands**, also when the agent sent it to the
  background. Its drawer streams the terminal's output, kept at the end
  unless you scroll up, with **Open terminal** (the terminal opens beside
  Undershell) and **Open in thread**. Stop it in the terminal; nothing in the
  view stops or re-runs it.
- A server in a bb terminal streams that terminal's output in its **Services**
  drawer, with **Open terminal**. Detached servers keep their log-file tail.
- Live output keeps the terminal's colours, drawn in your theme's colours so
  they read in light and dark mode. Long lines wrap in every drawer; the
  **Wrap lines** toggle in the drawer's header turns that off for a sideways
  scroll, in both views, and is remembered.
- Motion only marks what is running or what just changed: live dots pulse
  together, new output fades in at the end you follow, and a run that ends
  while you watch briefly tints green or red. With reduced motion turned on
  in your system, nothing moves and the colours and words say the same.

To route long commands automatically, install the hook once:

```sh
bb undershell setup            # adds a PreToolUse Bash hook to ~/.claude/settings.json and ~/.codex/hooks.json
bb undershell setup --dry-run  # shows the change without writing it
bb undershell setup --remove   # takes it out
```

In Codex, open `/hooks`, review the newly added hook, and trust it before
it can run. [Codex hook documentation](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)

In a bb thread running in **Full Access**, the hook denies each Bash command
that is not quick with the exact `bb undershell run -- …` to run instead, and
the agent runs that. Quick commands only read or print: `ls`, `cat`, `head`,
`tail`, `wc`, `grep`, `rg`, `find`, `sed -n` that only prints (addresses and
`p`, as in `sed -n '10,20p' f`; not `-i`, `-f`, or a script with `w`, `e`,
`r` or `s`), `pwd`, `echo`, `printf`, `which`, `bb`, and `git status`,
`diff`, `log`, `show`, `rev-parse` and `branch` in its listing forms
(`git branch -a`, `git branch --list feat`; not `git branch new` or
`git branch -d old`), also as `git -C <folder> …`. `tail`, `rg`, `find`,
`printf`, `sed` and `git diff`, `log` and `show` are quick only with the
read-only options the check lists (such as `tail -n 50`, `rg -i -g '*.ts'`,
`find . -name x -type f`, `git log --oneline -5`), so any other option sends
the command to a terminal: never `tail -f`, `rg --pre` or `--hostname-bin`,
`find -exec` or `-delete`, `printf -v` or a `%n` format,
`git diff --no-index`, or git's `--ext-diff`, `--textconv` or `--output`.
A bare `git diff`, `show` or `log -p` stays quick
even when your git config sets a diff or text-conversion helper, since that
helper is your own configuration. A command longer than 4,000 characters is
never quick, except the single-quoted `bb undershell run -- '…'` the hook
suggests for it. Quick commands may be piped or chained
together, and any part may write its output to a file with `>` or `>>`
(`printf 'done\n' >> notes.txt`). The quick list also includes `cd`, so the
folder it moves to is the one the agent's next command starts in; `export` and
`source` are not on it, since neither lasts past the command. An `echo` of the
last exit code (`ls; echo "exit=$?"`) is quick, and so is a
`bb undershell run -- '…'` followed only by quick parts. For a command that
may hold a `bb undershell run`, the hook never suggests wrapping it in
another: it asks the agent to run each call on its own.

The check reads the words the shell builds, so a redirection is never taken
for a folder or a subcommand, and it reads only the redirections bash and zsh
read the same way: `<`, `>` and `>>` after an optional one-digit file
descriptor (`2>/dev/null`), `>&` with one digit or `-` (`2>&1`), and `&>`.
A command with any other redirection (`>|`, `>!`, `<<`, `<<<`, `&>>`, …), any
other `$`, a backtick, a backslash or parentheses outside single quotes is
never quick, since the check can't see what it would run, and nor is a
`tail`, `sed`, `printf` or `git` call with a brace, glob or leading `~` in an
argument, since bash expands those after the check. It never rewrites a
command, so it does not race other hooks such as `rtk`.

- **Commands run without interactive pagers or editors by default.** `run`
  sets `PAGER` and `GIT_PAGER` to `cat`, and `EDITOR`, `VISUAL` and `GIT_EDITOR` to `true`.
- **Sandboxed threads keep their sandbox.** A bb terminal runs outside the
  agent's sandbox, so in Accept Edits and Approve for me (or when bb can't say
  the thread's mode) the hook lets every command run where the agent runs it,
  and you see it when it ends; `run` and `up` start nothing and exit 2, and
  the agent runs the command directly or starts the server detached. Run the
  thread in Full Access for live output.
- **Your other guards still apply.** Before it starts a command, `run` gives
  it to your other user-level `PreToolUse` Bash hooks (`~/.claude/settings.json`
  and `~/.codex/hooks.json`, on the machine the thread's environment is on) as
  the agent's Bash call, and refuses it with that hook's reason when one
  denies it. A hook that fails or takes over 5 s does not block, and neither
  does a machine that doesn't answer. A project's own hook files are not
  re-checked, and neither are your Claude Code `permissions` rules; the hook's
  message and the skill tell agents not to route a command one of them
  blocked.
- `run` works only from a bb thread: called without one, it starts nothing
  and exits 2.
- Outside bb the hook does nothing, and if anything fails, or it takes over
  10 s, it lets the command run. Each redirected command costs the agent one
  extra tool call, and each Bash call about 0.15 s for the hook.
- `setup` keeps a symlinked settings file a symlink and changes the file it
  points to.

### For agents

The plugin ships a skill that tells agents to check which servers already run
before starting one, to reuse a listed one instead of starting a duplicate, to
start servers with `up` and run long commands with `run` in a Full Access
thread (in any other thread, to run commands directly and start servers
detached), and to label the detached servers they start with an agent service
record. Agents and you can
use the command line:

```sh
bb undershell services                      # the calling thread's environment
bb undershell services --environment env_…  # any environment, on any machine
bb undershell services --json               # pid, ports, command, startedAt, threadId, logPath, name, set
bb undershell run -- npm test               # run in this thread's terminal, wait, print the output, exit with its code
bb undershell up --name web -- npm run dev  # start a server in this thread's terminal, or reuse the one named web
```

`run` gives the agent the output made compact by `rtk` when it is installed
and has a filter for the runner (vitest, tsc, pytest, cargo test, …), else the
last 64 KB; the terminal keeps it all. If the agent's wait is cut off, the
command keeps running in its terminal. A server started with `up` stops when
its terminal closes.

## Contributing

Read [AGENTS.md](AGENTS.md) first: it is the working agreement for people and
agents alike.

### Commands

```sh
npm install
npm run check         # Biome + typecheck + tests + check:specs + the plugin build; run before every commit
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

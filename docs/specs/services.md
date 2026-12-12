# Services

- Status: implemented
- Prefix: SVC
- Decisions: 202612110819, 202612121654, 202612111332, 202612111601, 202612111620, 202612120650

A view of the plugin's page listing the servers running in bb environments' folders, whether
started detached or in a terminal, so the user can see them, open them, read their logs, and
stop them.

## Behaviour

The plugin's page shows Services as one flat table, newest first, and its title bar shows how many are running. Services read like a log: which ports are taken, what each one runs, which thread started it and where. The log and the actions that matter are one click away, in a drawer.

```
┌ Services ───────────────────────────────────────────────────────────────────── [⌕ Find        ] ┐
│  Port      Program       Thread                          Project               Machine      Up  │
│  :47811    python        Undershell: design council on…  bb-plugin-undershell  neogatotkaca now ⋯│
│▌ :55401 ↗  api  node     Map all page URLs for the app   kai-platform          lima-strata  5h  ⋯│
│  :55400    db  postgres  Map all page URLs for the app   kai-platform          lima-strata  5h  ⋯│
│  :3164     node          Worker: payments slice D (se…   kai-platform          lima-strata  2d  ⋯│
├─────────────────────────────────────────────────────────────────────────────────────────────────┤
│  :55401  api  node   PID 48345   Up 5h   kai-platform › bb/map-all-page-urls-for-the-app-thr_6… │
│  set "Kai app" (A-153 review)   ▤ app-kai.log                       [↗ Open] [Stop]   ✕         │
│  $ /Users/me/.local/share/mise/installs/node/22.23.2/bin/node --require ./otel.js           [⧉] │
│    apps/api/src/main.ts --port 55401                                                            │
│ ╭─────────────────────────────────────────────────────────────────────────────────────────────╮ │
│ │ [t] GET /entities/:id/cost-sheet/items/:itemId 200 316.1ms db=311.6ms …                     │ │
│ ╰─────────────────────────────────────────────────────────────────────────────────────────────╯ │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- No header rows: the thread and the project are columns.
- The port is the row's anchor and a link (↗ on hover and on the selected
  row).
- The program is underlined with dots, and hovering it shows the full command
  line (and, for a labelled service, its set's title).
- The thread is its name, as a link to the thread.
- The drawer shows the exact command line, whole, with a copy button.
- `⋯` holds Copy PID, Copy command line, Copy port and Stop….
- The marked row is selected, and its log is in the drawer.
- Every machine with environments is scanned; the Machine column says where
  each server runs. A machine that didn't answer gets one muted line under the
  title.

## Rules

- **SVC-1** Services is one of the plugin page's two views (CMD-1). The number of listed services, when above zero, shows on the Services switch in the page's title bar. (ADR 202612110819, 202612121654)
- **SVC-2** A process on any host that has environments is listed when it listens on a TCP port and belongs to an environment on that host: the one its `BB_ENVIRONMENT_ID` environment variable names, when bb knows it; else the one whose `path` is its working folder or contains it; else the environment of the bb terminal its `BB_TERMINAL_SESSION_ID` names, when bb knows that terminal and its environment is on the same host. When its environment variables cannot be read, only the folder applies. (ADR 202612110819, 202612111332, 202612111620)
- **SVC-3** A process is listed whether or not it has a controlling terminal or `BB_TERMINAL_SESSION_ID`; its row looks the same either way. (ADR 202612111601)
- **SVC-18** A process whose `BB_THREAD_ID` names a thread bb knows shows that thread's title in the Thread column, as a link. Clicking it opens the thread in bb and does not select the row. Otherwise the cell shows its environment's name (SVC-14) in muted text, with no link. Hovering the cell shows `project › environment` (SVC-14) whole. (ADR 202612110819, 202612121654)
- **SVC-4** The Services view holds one full-width table with the columns Port, Program, Thread, Project, Output and Up (Machine, SVC-32, before Output), headed in sentence case, and a `⋯` menu per row, with no header rows, at the widths SVC-39 allows. Each process is one row: its listening ports in ascending order (SVC-6), its program (SVC-24), its starting thread (SVC-18), its project's name, where its output can be read (SVC-38), and the time since it started, right-aligned. Rows are ordered newest first by start time, then by lowest port. The PID is not a column. (ADR 202612110819, 202612121654)
- **SVC-24** A row's program is the file name of its command line's first word: `node` for `/Users/me/.local/share/mise/installs/node/22.23.2/bin/node --require … apps/api/src/main.ts`. Hovering it shows the full command line, wrapped. (ADR 202612110819)
- **SVC-14** A process's environment is named as bb names it: its name, else its branch, else the last part of its path, and when environments of the same project share a name, each is followed by " · " and the last segment of its path that differs from the others'. Where a row shows it (SVC-18, SVC-5) it reads `project › environment`. (ADR 202612110819, 202612121654)
- **SVC-15** The Services view's header shows the title "Services" and a find field. The find field narrows the rows to those where every whitespace-separated word appears, ignoring case, in a port, the command line, the PID, the service's name (SVC-26), its set's title or case (SVC-25), the thread's title, the environment's name, or the project's name. With no match, including when no process is listed at all, the view says "No service matches “…”." (ADR 202612110819, 202612121654)
- **SVC-5** Selecting a row opens a drawer along the bottom of the Services view, below the table. Its header shows the process's ports, its program, its PID, the time since it started, `project › environment` (SVC-14) whole, its set's title when it has one (SVC-25), and its log file's name (the full path on hover, with a copy action). Below the header, the exact command line is shown whole, wrapped, in monospace and selectable, with a button that copies it. It also has Open, Stop and × buttons. Below that, the log file's last 64 KB is shown read-only, scrolled to the end and refreshed while shown. One drawer is open at a time: selecting another row switches it, and × closes it. When standard output is a terminal, the drawer says "Output goes to its terminal", followed by the bb terminal's title when the process has `BB_TERMINAL_SESSION_ID` and bb knows that terminal. When standard output is otherwise not a regular file, the drawer says the process has no log file. (ADR 202612110819, 202612121654, 202612111601)
- **SVC-16** When the selected process is no longer listed, its drawer says it ended and keeps the last log shown until closed. (ADR 202612110819)
- **SVC-17** With no listed process and an empty find field, the Services view says "No servers running." (or "No servers running on <host>." when SVC-32 names a single host), and explains that it lists processes listening on a port inside an environment's folder. (ADR 202612110819, 202612121654)
- **SVC-6** Each port in a row is a link that opens it in a new browser tab: `http://127.0.0.1:<port>` for this host, and through bb's shared-port tunnel for another host. When bb cannot tunnel a port, it is not a link and hovering says why; Copy port still works. The drawer's "Open" does the same; for a process with several ports, it offers a menu with one item per port. (ADR 202612110819, 202612111332)
- **SVC-7** A row's `⋯` menu copies the PID, the command line, or a port (one item per port), and offers Stop…. (ADR 202612110819)
- **SVC-8** "Stop", from the row's `⋯` menu or the drawer, asks for confirmation. The host entry on the process's host then re-checks that the PID has the start time that was listed. If it does, it sends SIGTERM; if not, it reports that the process changed and the list refreshes. (ADR 202612110819, 202612111332)
- **SVC-19** Stop and Force stop signal the listener's whole process group when the group's leader is gone, is listed, or belongs to the same environment by SVC-2, and every process in the group had its environment read, has no controlling terminal and no `BB_TERMINAL_SESSION_ID`, and is not protected (SVC-22); otherwise only the listener. The confirmation says how many processes will be signalled. (ADR 202612110819)
- **SVC-9** After Stop, the row's Up cell says "Stopping…". If the process is still alive 5 seconds after SIGTERM, its row shows a "Force stop" button beside its `⋯`, and the drawer's Stop becomes "Force stop". Force stop sends SIGKILL after the same identity check. (ADR 202612110819)
- **SVC-10** While the Services view is shown the list refreshes every 5 seconds. Otherwise, the title bar's count refreshes every 30 seconds. Nothing refreshes while the page is hidden. (ADR 202612110819)
- **SVC-11** Every host that has environments, this one included, is scanned by the plugin's host entry running on that host; the hosts are scanned in parallel, each with its own timeout. (ADR 202612111332)
- **SVC-31** When a host's scan fails or times out, one muted line under the title says "<host> didn't answer; its servers aren't shown.", the host named as bb names it. That host is tried again after a backoff; the other hosts' rows stay listed. A host that answers with no servers shows nothing. (ADR 202612121654, 202612111332)
- **SVC-32** When more than one host has environments, the table has a Machine column (SVC-39) between Project and Output, showing the host's name as bb names it, and the title is "Services". When only one host has environments, there is no Machine column and the title reads "Services on <host>", with the host in muted text. (ADR 202612121654, 202612111332)
- **SVC-12** When `lsof` is not available on a host, the Services view says detection is unavailable on that host, by name, instead of listing nothing for it. (ADR 202612110819, 202612111332)
- **SVC-13** A host entry signals only PIDs it listed in its own latest scan. (ADR 202612110819, 202612111332)
- **SVC-20** A process listening only on Unix sockets, with no TCP port, is not listed. (ADR 202612110819)
- **SVC-21** The URL carries neither the view shown nor a selected row: the Services view opens with no row selected and the drawer closed, a reload included, and selecting a row adds no history entry. (ADR 202612110819)
- **SVC-22** bb's own processes are never listed and never signalled, on any host: the plugin's server or host-entry process, its ancestors, every process in their process groups, and any process running bb's executable or bb's daemon. (ADR 202612110819, 202612111332)
- **SVC-25** Rows whose processes have the same `AGENT_SERVICE_RECORD` environment variable form a set. A set has no row of its own and does not change the rows' order. Its title (the record's `title` when the record is readable, SVC-27, else the name of the folder holding the record) shows on hovering the row's program and in the drawer header, with its `case` beside it. (ADR 202612121654)
- **SVC-26** A row whose process has `AGENT_SERVICE_NAME` shows that name in the Program column, with the program (SVC-24) after it in muted text (`api  node`); hovering still shows the full command line. (ADR 202612121654)
- **SVC-27** The record is read only when `AGENT_SERVICE_RECORD` is an absolute path to a regular file, not a symlink, owned by the current user, of at most 64 KiB, holding a JSON object with `version` 1 and a `services` array. Otherwise it is unreadable and only SVC-25's set (titled by the folder name) and SVC-26's name apply. Fields of the wrong type, entries missing a required field, and unknown fields are ignored one by one. (ADR 202612121654)
- **SVC-28** When the record is readable and has an entry whose `name` matches the row's, the drawer shows a Connect section: that entry's URLs, each with its label, and the set's credentials, each with its label and username. Copy actions give each full value. (ADR 202612121654)
- **SVC-29** Credential secrets and the password in a URL's user info are shown as `••••` until the user presses Show, in the drawer only; copying gives the full value. A URL is a link, opening in a new browser tab, only when its scheme is `http` or `https` and its host is `127.0.0.1`, `localhost` or `::1`; other URLs are copy-only. Record strings are shown as plain text. (ADR 202612121654)
- **SVC-30** Nothing read from a record changes which processes are listed, which log is shown, or what Stop signals. (ADR 202612121654)
- **SVC-33** Of a process's environment, only `BB_*` and `AGENT_SERVICE_*` variables leave its host. Log tails and agent service records are read on the process's host with the checks of SVC-5 and SVC-27. (ADR 202612111332)
- **SVC-34** Rows are reachable with the keyboard: Tab reaches the table, ↑ and ↓ move focus between rows, Enter or Space opens the drawer for the focused row, and while the drawer is open it follows the focused row. Esc closes the drawer and returns focus to its row, and `/` focuses find unless a text field has focus. (ADR 202612121654)
- **SVC-35** The drawer of a running process with no log file whose `BB_TERMINAL_SESSION_ID` names a terminal bb knows shows that terminal's output as it arrives, with an Open terminal button, as LIVE-9 says, in place of SVC-5's "Output goes to its terminal “<title>”". Its header shows "live · terminal “<title>”" in the pill of LIVE-8, where a log file's name would be. A terminal bb does not know keeps SVC-5's "Output goes to its terminal.". (ADR 202612120650)
- **SVC-36** The drawer's output, a log tail (SVC-5) or live (LIVE-9), wraps long lines by default, with the Wrap toggle and preference of CMD-25. (ADR 202612110819)
- **SVC-37** The Services drawer has the handle and height of CMD-26. (ADR 202612121654)
- **SVC-38** The Output column says where a row's output can be read: "live", in the pill of LIVE-8, when its drawer would show a bb terminal's output (SVC-35); "log", muted, when standard output is a regular file, the path on hover; else "unreadable", muted, with the reason on hover: a terminal outside bb, a bb terminal bb doesn't know, or standard output that isn't a file. (ADR 202612121654)
- **SVC-39** The columns follow the table's width: under 860 px Machine is left out, under 680 px Project too, and under 540 px Output shows only its mark (● or ▤ or –), its words on hover. Port, Program, Thread, Up and `⋯` always show, and a header is cut with an ellipsis rather than drawn over another. While Project or Machine is left out, hovering the Thread cell shows it: `project › environment · on <host>`. (ADR 202612121654)

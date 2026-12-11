# Commands

- Status: draft
- Prefix: CMD
- Decisions: 202612110819

A read-only audit log of the shell commands agents ran, across every thread of
every project, so the user can see what ran, from which thread, where, and how
it ended, without opening each thread.

## Behaviour

Commands is a view of the plugin's page, beside Services. It is a table of
commands, newest first. Each row is one command an agent ran; selecting it
opens a drawer with the full command and its output, like Services.

```
┌ Undershell   Commands · Services 3 ─────────────────────────── [⌕ Find          ] ┐
│  [All projects ▾] [All environments ▾] [Thread: Fold other-machine rows ✕]         │
│  Time     Command                                Thread                Exit        │
│  [U] undershell  ⑂ docs/services-fold-other-machines ────────────────────────────  │
│▌ 10:42    npm run check                          Fold other-machine…   0     ⋯     │
│  10:41    git diff docs/specs/services.md        Fold other-machine…   0     ⋯     │
│  10:40    bun dev                                Fold other-machine…   ◌ running   │
│  [K] kai-platform  ⑂ bb/map-all-page-urls-for-the-app-thr_6z6iitf6ba ────────────  │
│  10:31    pnpm test apps/api                     Map all page URLs…    1     ⋯     │
├────────────────────────────────────────────────────────────────────────────────────┤
│  pnpm test apps/api   exit 1   10:31, 4.2s   ~/w/kai-platform   [Open in thread] ✕ │
│ ╭────────────────────────────────────────────────────────────────────────────────╮ │
│ │ FAIL apps/api/src/cost-sheet.test.ts > totals …                                │ │
│ ╰────────────────────────────────────────────────────────────────────────────────╯ │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- Rows are grouped under the same environment header as Services, but a
  header repeats whenever the environment changes from the row above, since
  rows follow time, not environments.
- The thread is a link to the message that ran the command.
- A failed command's exit code is shown in the destructive colour.
- `⋯` holds Copy command, Copy folder, Show only this thread, and Open in
  thread.

## Rules

- **CMD-1** The plugin's page has two views, Commands and Services, switched from its title bar. The page opens on Commands; the view shown is not kept in the URL. (ADR 202612110819)
- **CMD-2** A command is a thread event whose item has `type` `commandExecution`. Other items (file edits, `toolCall`, MCP calls, messages) are never listed. (ADR 202612110819)
- **CMD-3** Commands from every thread bb lists are shown, in every project, including archived threads and threads on another machine. (ADR 202612110819)
- **CMD-4** The table has the columns Time, Command, Thread and Exit, and a `⋯` menu per row, newest first by the event's `createdAt`. Time shows the time of day for today, else the date and time; hovering shows the full date and time. (ADR 202612110819)
- **CMD-5** A row's command is shown on one line, cut with an ellipsis; hovering shows it whole, wrapped. A command recorded as `<shell> -lc '<command>'` (Codex) is shown as `<command>`, unquoted; the drawer and Copy command give the same unwrapped text. (ADR 202612110819)
- **CMD-6** A row's thread cell shows the thread's title, as a link that opens the thread at the message that ran the command. Clicking it does not select the row. (ADR 202612110819)
- **CMD-7** The Exit cell shows the exit code, in the destructive colour when not 0. A command with `item/started` and no `item/completed` shows "running". A command that completed with no exit code shows its `status` (for example "declined"). (ADR 202612110819)
- **CMD-8** Rows are grouped under environment headers as SVC-14 names them; a header starts each run of consecutive rows from the same environment. A command's environment is its thread's. (ADR 202612110819)
- **CMD-9** A command's folder is its `cwd`, or its thread's environment path when `cwd` is empty (Claude Code). (ADR 202612110819)
- **CMD-10** Above the table, a Project menu and an Environment menu narrow the rows to one project and to one of its environments. The Environment menu lists only the chosen project's environments and is disabled until a project is chosen. (ADR 202612110819)
- **CMD-11** A row's `⋯` "Show only this thread" narrows the rows to that thread and shows a chip with the thread's title and ×, which removes the narrowing. (ADR 202612110819)
- **CMD-12** The find field narrows the rows to those where every whitespace-separated word appears, ignoring case, in the command, its folder, the thread's title, the environment's name or the project's name. It combines with CMD-10 and CMD-11. With no match, the table says "No command matches “…”." (ADR 202612110819)
- **CMD-13** Selecting a row opens a drawer along the bottom of the view. Its header shows the command (whole on hover), the exit code, the time and duration when known, and the folder, with Open in thread and × buttons. Below it, the recorded output is shown read-only; when bb cut it, the drawer says so where the cut is. One drawer is open at a time. (ADR 202612110819)
- **CMD-14** A row's `⋯` menu copies the command or the folder, offers Show only this thread (CMD-11), and opens the thread (CMD-6). Nothing in the view runs, re-runs or stops a command. (ADR 202612110819)
- **CMD-15** The first load reads the commands of the last 7 days and shows them as they arrive, newest threads first. A "Load older" row at the end reads the 7 days before the oldest shown. (ADR 202612110819)
- **CMD-16** The plugin keeps, per thread, the last event `seq` it read, across restarts, and reads only events after it. A thread bb no longer lists is dropped from the log. (ADR 202612110819)
- **CMD-17** While the Commands view is shown, a thread that bb reports changed is read again within 2 seconds, and new rows appear without moving the selected row or the scroll position. Nothing is read while the page is hidden. (ADR 202612110819)
- **CMD-18** With no command in range, the view says "No agent commands in the last 7 days." (ADR 202612110819)

## Open questions

- **History on first load (CMD-15).** 7 days is a guess at "recent enough to
  be useful, cheap enough to load" across ~1,300 threads. Alternative: only
  threads updated in the last 7 days, with no Load older.
- **Grouping (CMD-8).** Repeating environment headers keep Services' look but
  add a line at every switch when threads run in parallel. Alternative: no
  headers, and a Where column with the chip and environment name.
- **Secrets in commands.** Commands can hold tokens passed on the command
  line. bb already stores and shows them in the thread; this view only
  gathers them. Masking is not proposed.
- **SVC-1** says Services is the page's only view "until Commands exists";
  CMD-1 makes Commands the default view. SVC-1 is reworded when this spec is
  agreed.

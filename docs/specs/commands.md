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
┌ Undershell   Commands · Services 3 ─────────────────────────────────────── [⌕ Find          ] ┐
│  [All projects ▾] [All environments ▾]                      ◌ Checking more threads… (412/1,316) │
│  Time    Command                          Where                                  Thread     Exit │
│  10:42   npm run check                    bb-plugin-undershell › …other-machines Fold oth…  0  ⋯ │
│  10:41   git diff docs/specs/services.md  bb-plugin-undershell › …other-machines Fold oth…  0  ⋯ │
│  10:40   bun dev                          bb-plugin-undershell › …other-machines Fold oth…  running ⋯ │
│▌ 10:31   pnpm test apps/api               kai-platform › …the-app-thr_6z6iitf6ba Map all …  1  ⋯ │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│  pnpm test apps/api   exit 1   10:31, 4.2s   kai-platform › bb/map-all-page-urls-for-the-app-…   │
│  ~/w/kai-platform                                                         [Open in thread]   ✕   │
│ ╭──────────────────────────────────────────────────────────────────────────────────────────────╮ │
│ │ FAIL apps/api/src/cost-sheet.test.ts > totals …                                              │ │
│ ╰──────────────────────────────────────────────────────────────────────────────────────────────╯ │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Rows follow time, not environments, so there are no group headers: the
  Where cell says where each command ran: the project's name, then the
  environment's name cut from the left, so its distinguishing end shows.
- The thread is a link to the message that ran the command.
- A failed command's exit code is shown in the destructive colour.
- The marked row is selected, and its output is in the drawer.
- While threads are still being read, the status line says so; an empty
  result is only claimed once everything in scope has been read.
- `⋯` holds Copy command, Copy folder, Show only this thread, and Open in
  thread.

## Rules

- **CMD-1** The plugin's page has two views, Commands and Services, switched from its title bar. The page opens on Commands; the view shown is not kept in the URL. (ADR 202612110819)
- **CMD-2** A command is a thread event whose item has `type` `commandExecution`. Other items (file edits, `toolCall`, MCP calls, messages) are never listed. (ADR 202612110819)
- **CMD-3** Commands from every thread bb lists are shown, in every project, including archived threads and threads on another machine. (ADR 202612110819)
- **CMD-4** The table has the columns Time, Command, Where, Thread and Exit, and a `⋯` menu per row, newest first by the event's `createdAt`. Time shows the time of day for today, else the date and time; hovering shows the full date and time. (ADR 202612110819)
- **CMD-5** A row's command is shown on one line, cut with an ellipsis; hovering shows it whole, wrapped. A command recorded as `<shell> -lc '<command>'` (Codex) is shown as `<command>`, unquoted; the drawer and Copy command give the same unwrapped text. (ADR 202612110819)
- **CMD-6** A row's thread cell shows the thread's title, as a link that opens the thread at the message that ran the command. Clicking it does not select the row. (ADR 202612110819)
- **CMD-7** The Exit cell shows the exit code, in the destructive colour when not 0. A command with `item/started` and no `item/completed` shows "running". A command that completed with no exit code shows its `status` (for example "declined"). (ADR 202612110819)
- **CMD-8** Rows have no group headers. A row's Where cell shows `project › environment` as text: the project's name, never cut, then the environment's name as SVC-14 names it, in monospace, cut from the left with an ellipsis so its end shows. Hovering and the drawer show it whole. A command's environment is its thread's. (ADR 202612110819)
- **CMD-9** A command's folder is its `cwd`, or its thread's environment path when `cwd` is empty (Claude Code). (ADR 202612110819)
- **CMD-10** Above the table, a Project menu and an Environment menu narrow the rows to one project and to one of its environments. The Environment menu lists only the chosen project's environments and is disabled until a project is chosen. (ADR 202612110819)
- **CMD-11** A row's `⋯` "Show only this thread" narrows the rows to that thread and shows a chip with the thread's title and ×, which removes the narrowing. (ADR 202612110819)
- **CMD-12** The find field narrows the rows to those where every whitespace-separated word appears, ignoring case, in the command, its folder, the thread's title, the environment's name or the project's name. It combines with CMD-10 and CMD-11. With no match, the table says "No command matches “…”." (ADR 202612110819)
- **CMD-13** Selecting a row opens a drawer along the bottom of the view. Its header shows the command (whole on hover), the exit code, the time and duration when known, `project › environment` whole, and the folder, with Open in thread and × buttons. Below it, the recorded output is shown read-only; when bb cut it, the drawer says so where the cut is. One drawer is open at a time. (ADR 202612110819)
- **CMD-14** A row's `⋯` menu copies the command or the folder, offers Show only this thread (CMD-11), and opens the thread (CMD-6). Nothing in the view runs, re-runs or stops a command. (ADR 202612110819)
- **CMD-15** The first load reads the commands of the last 7 days and shows them as they arrive, newest threads first. A "Load older" row at the end reads the 7 days before the oldest shown. (ADR 202612110819)
- **CMD-16** The plugin keeps, per thread, the last event `seq` it read, across restarts, and reads only events after it. A thread bb no longer lists is dropped from the log. (ADR 202612110819)
- **CMD-17** While the Commands view is shown, a thread that bb reports changed is read again within 2 seconds, and new rows appear without moving the selected row or the scroll position. Nothing is read while the page is hidden. (ADR 202612110819)
- **CMD-18** With no command in range, the view says "No agent commands in the last 7 days.", and with no match "No command matches “…”." (CMD-12), only once every thread in the narrowed scope has been read (CMD-19). (ADR 202612110819)
- **CMD-19** While threads in scope are still being read, a status line above the table says "Checking commands…" before the first row, and "Checking more threads… (<read>/<total>)" once rows show, announced politely to screen readers; the rows found so far stay listed. When a thread cannot be read, the status line says "Couldn't check every thread" with the number missed and a Retry button, and keeps the rows found; no empty message from CMD-18 is shown while any thread in scope is unread or failed. (ADR 202612110819)

## Open questions

- **History on first load (CMD-15).** 7 days is a guess at "recent enough to
  be useful, cheap enough to load" across ~1,300 threads. Alternative: only
  threads updated in the last 7 days, with no Load older.
- **Secrets in commands.** Commands can hold tokens passed on the command
  line. bb already stores and shows them in the thread; this view only
  gathers them. Masking is not proposed.
- **SVC-1** says Services is the page's only view "until Commands exists";
  CMD-1 makes Commands the default view. SVC-1 is reworded when this spec is
  agreed.
- **Council calls not yet in the rules** (design council, 2026-12-11; the
  chair's call in each case):
  - Where the page opens (CMD-1): the last view used, kept locally, else
    Services; the running count opens Services.
  - Filters (CMD-10): one Where menu (a project, then its environments)
    instead of two menus; drop "Open in thread" from `⋯`.
  - Exit (CMD-7): digits only, no ✓/✕ glyphs; an accessible name such as
    "Exit code 1, failed".
  - "running" (CMD-7): only while the thread's turn is active, else "no
    result recorded"; check an interrupted thread's events first.
  - Keyboard, shared with Services: rows focusable, Enter or Space opens the
    drawer and Esc closes it returning focus, ↑/↓ move, `/` focuses Find.
  - Copy output in the drawer, and Failed / Running filters.

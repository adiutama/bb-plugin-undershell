# Commands

- Status: implemented
- Prefix: CMD
- Decisions: 202612110819, 202612121654, 202612120650, 202612121835, 202612130252

A read-only audit log of the shell commands agents ran, across every thread of
every project, so the user can see what ran, from which thread, where, and how
it ended, without opening each thread.

## Behaviour

Commands is a view of the plugin's page, beside Services. It is a table of
commands, newest first. Each row is one command an agent ran; selecting it
opens a drawer with the full command and its output, like Services.

```
┌ Undershell   (Commands|Services 3) ─────────────────────────────────────── [⌕ Find          ] ┐
│  [Where: everywhere ▾] [Failed] [Running]                    ◌ Checking more threads… (412/1,316) │
│  Time    Command                          Thread                          Project          Exit  │
│  10:42   npm run check                    Fold other-machine rows, then…  bb-plugin-unde…  0   ⋯ │
│  10:41   git diff docs/specs/services.md  Fold other-machine rows, then…  bb-plugin-unde…  0   ⋯ │
│  10:40   bun dev                          Fold other-machine rows, then…  bb-plugin-unde…  running ⋯ │
│▌ 10:31   pnpm test apps/api               Map all page URLs for the app   kai-platform     1   ⋯ │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│  exit 1   10:31, 4.2s   kai-platform › bb/map-all-page-urls-for-the-app-thr_6z6iitf6ba            │
│  ~/w/kai-platform                                [Copy output] [Open in thread]   ✕               │
│  $ pnpm test apps/api                                                                       [⧉] │
│ ╭──────────────────────────────────────────────────────────────────────────────────────────────╮ │
│ │ FAIL apps/api/src/cost-sheet.test.ts > totals …                                              │ │
│ ╰──────────────────────────────────────────────────────────────────────────────────────────────╯ │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Rows follow time, so there are no group headers: the thread (its name, a
  link) and the project are columns, as in Services.
- The drawer shows the exact command, whole, with a copy button.
- The thread is a link to the request that started the command's turn.
- A failed command's exit code is shown in the destructive colour.
- The marked row is selected, and its output is in the drawer.
- While threads are still being read, the status line says so; an empty
  result is only claimed once everything in scope has been read.
- `⋯` holds Copy command, Copy folder and Show only this thread.

## Rules

- **CMD-1** The plugin's page has two views, Commands and Services, switched from its title bar. The page opens on the view last shown, kept as a local preference and not in the URL; the first time, on Commands. The running count in the title bar sits on the Services switch and opens Services. (ADR 202612110819, 202612121654)
- **CMD-2** A command is a thread event whose item has `type` `commandExecution`. Other items (file edits, `toolCall`, MCP calls, messages) are never listed. (ADR 202612110819)
- **CMD-3** Commands from every thread bb lists are shown, in every project, including archived threads, hidden threads (side and quick chats) and threads on another machine. (ADR 202612110819)
- **CMD-4** The table has the columns Time, Command, Thread, Project and Exit, and a `⋯` menu per row, newest first by the event's `createdAt`. Time shows the time of day for today, else the date and time; hovering shows the full date and time. (ADR 202612110819, 202612121654)
- **CMD-5** A row's command is shown on one line, cut with an ellipsis; hovering shows it whole, wrapped. A command recorded as `<shell> -lc '<command>'` or `<shell> -lc "<command>"` (Codex), where `<shell>` is `sh`, `bash` or `zsh`, bare or at the end of an absolute path of plain characters (`/bin/zsh`; a relative or quoted path is no wrapper), is shown as `<command>`, unquoted (inside double quotes, `\"`, `\\`, `` \` `` and `\$` read as the character); the drawer and Copy command give the same unwrapped text. (ADR 202612110819)
- **CMD-6** A row's thread cell shows the thread's title, as a link that opens the thread at the request that started the command's turn. When a bb system notice (such as a child thread finishing) started the turn, or no request did (bb started it, such as when a background task finished), bb shows no message for it, so the link opens the turn's final agent reply (its last top-level agent message) instead, and the thread with no message target while the turn has no reply yet (both approved by the user on 2026-12-12). Clicking it does not select the row. (ADR 202612110819)
- **CMD-7** The Exit cell shows the exit code (or "not started", CMD-28) in monospace tabular digits, with no glyph, in the destructive colour when not 0, and an accessible name such as "Exit code 1, failed". A command with `item/started` and no `item/completed` shows "running" while its thread's turn is active, else "no result recorded". A command that completed with no exit code shows "denied" when bb recorded it as denied, else its `status` (for example "interrupted"). (ADR 202612110819)
- **CMD-8** Rows have no group headers. The Project column shows the project's name. The environment is not a column: hovering the thread cell and the drawer show `project › environment` (SVC-14) whole. A command's environment is its thread's. (ADR 202612110819, 202612121654)
- **CMD-9** A command's folder is its `cwd`, or its thread's environment path when `cwd` is empty (Claude Code). When `cwd` is empty and the environment no longer has a path (a removed worktree), the folder is unknown: the drawer leaves it out and `⋯` has no Copy folder. (ADR 202612110819)
- **CMD-10** Above the table, one Where menu narrows the rows to a project, or to one of its environments (a project, then its environments, in one menu), and two toggles, Failed (an exit code not 0; not started, CMD-28, isn't one) and Running (CMD-7's "running"), narrow them further. (ADR 202612110819)
- **CMD-11** A row's `⋯` "Show only this thread" narrows the rows to that thread and shows a chip with the thread's title and ×, which removes the narrowing. (ADR 202612110819)
- **CMD-12** The find field narrows the rows to those where every whitespace-separated word appears, ignoring case, in the command, its folder, the thread's title, the environment's name or the project's name. It combines with CMD-10 and CMD-11. With no match, the table says "No command matches “…”." (ADR 202612110819)
- **CMD-13** Selecting a row opens a drawer along the bottom of the view. Its header shows the exit code, the time and duration when known (`durationMs` when recorded, as Codex does, else the time between the command's start and completion events), `project › environment` whole, and the folder, with Copy output ("Copy recorded output" when bb cut it), Open in thread and × buttons. Below the header, the exact command as recorded (unwrapped as CMD-5) is shown on one line, cut with an ellipsis, in monospace and selectable, with an expander that shows it whole, wrapped, and a button that copies it; hovering it shows it whole. It stays expanded while the drawer shows that row. Below that, the recorded output is shown read-only; when bb cut it, the drawer says so where the cut is. One drawer is open at a time. (ADR 202612110819, 202612121654)
- **CMD-14** A row's `⋯` menu copies the command or the folder, and offers Show only this thread (CMD-11); the thread link (CMD-6) and the drawer open the thread. Nothing in the view runs, re-runs or stops a command. (ADR 202612110819)
- **CMD-15** The first load reads the commands of the last 7 days and shows them as they arrive, newest threads first. A "Load older" row at the end reads the 7 days before the window's start. (ADR 202612110819)
- **CMD-16** The plugin keeps, per thread, the last event `seq` it read, across restarts, and reads only events after it. A thread bb no longer lists is dropped from the log. (ADR 202612110819)
- **CMD-17** While the Commands view is shown, a thread that bb reports changed is read again within 2 seconds, and new rows appear without moving the selected row or the scroll position. Nothing is read while the page is hidden. (ADR 202612110819)
- **CMD-18** With no command in range, the view says "No agent commands in the last 7 days.", with no match "No command matches “…”." (CMD-12), and with only CMD-10 or CMD-11 narrowing it "No commands in these filters.", only once every thread in the narrowed scope has been read (CMD-19). (ADR 202612110819)
- **CMD-20** Rows are reachable with the keyboard: Tab reaches the table, ↑ and ↓ move focus between rows, Enter or Space opens the drawer for the focused row, and while the drawer is open it follows the focused row. Esc closes the drawer and returns focus to its row, and `/` focuses find unless a text field has focus. (ADR 202612110819)
- **CMD-19** While threads in scope are still being read, a status line above the table says "Checking commands…" before the first row, and "Checking more threads… (<read>/<total>)" once rows show, announced politely to screen readers; the rows found so far stay listed. When a thread cannot be read, the status line says "Couldn't check every thread" with the number missed and a Retry button, and keeps the rows found; no empty message from CMD-18 is shown while any thread in scope is unread or failed. A thread that cannot be read is logged to the plugin's log, once per distinct error. (ADR 202612110819)
- **CMD-21** Commands are shown, copied and searched exactly as bb recorded them; nothing is masked. A token passed on a command line shows here as it does in the thread. (ADR 202612110819)
- **CMD-22** A command recorded as `bb undershell run -- <command>` (after CMD-5's unwrapping) is shown, copied and found as `<command>`, unquoted, as LIVE-7 says. One recorded as that run followed only by quick parts (LIVE-3) is shown, copied and found as recorded (approved by the user on 2026-12-13). (ADR 202612120650) (ADR 202612130252)
- **CMD-23** A command that is the attempt the hook redirected (LIVE-13: recorded as denied, or exit 1 with the hook's deny reason as its output) is not listed; CMD-7 applies to every other command, so another denied command shows "denied" and another command that exits 1 shows `1`. (ADR 202612120650)
- **CMD-24** A command run through `bb undershell run` and linked to its terminal (LIVE-12), running or not, shows "live" and its running time in the Exit cell, and its drawer shows the terminal's output with Open terminal and Open in thread, as LIVE-8 says; otherwise CMD-7 and CMD-13 apply. Nothing in the view stops it (CMD-14). (ADR 202612120650)
- **CMD-25** The drawer's output, recorded (CMD-13) or live (LIVE-8), wraps long lines by default. A Wrap toggle in the drawer's header turns wrapping off, for a sideways scroll; the choice is a local preference shared with Services (SVC-36), kept across reloads. (ADR 202612110819)
- **CMD-26** The drawer's top edge is a handle that sets its height: dragged, or ↑ and ↓ by 24 px while focused; a double-click resets it to 42% of the view. The height stays between 150 px and the view's height less 150 px, and is a local preference shared with Services (SVC-37), kept across reloads. (ADR 202612121654)
- **CMD-27** When the user changes Where, Failed, Running, find or the thread chip and the selected row is no longer listed, the drawer closes and no row is selected; undoing the change does not reopen it. A row that leaves the list because it changed (a live row ending while Running is on) keeps its drawer until the user closes it or changes a filter. (ADR 202612110819)
- **CMD-28** A command run through `bb undershell run` (CMD-22) whose recorded output starts with one of `run`'s own refusals (LIVE-1's no thread, LIVE-15's blocking hook, LIVE-17's sandboxed thread) shows "not started", muted, in the Exit cell, with an accessible name that says why, and Failed does not include it. Its drawer shows "not started" in place of the exit, and under the header "Undershell didn't start it: <reason>." (the thread isn't in Full Access, another hook blocked it, the call had no bb thread), with the output as recorded. (ADR 202612120650)
- **CMD-29** The columns follow the table's width, as in Services (SVC-39): under 680 px Project is left out. Time, Command, Thread, Exit and `⋯` always show, and a header is cut with an ellipsis rather than drawn over another. While Project is left out, hovering the Thread cell and the drawer still show it (CMD-8) (approved by the user on 2026-12-13). (ADR 202612121654) (ADR 202612121835)

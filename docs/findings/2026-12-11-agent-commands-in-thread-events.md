# Can a plugin read the shell commands agents ran, and from which thread?

- Date: 2026-12-11
- bb: 0.51.0
- Plugin SDK: 0.6.37

## Question

The pivot to Undershell (ADR 202612110819) needs an audit log of the shell
commands agents run: the command, the thread, when, and how it ended. Does bb
record this in a form a plugin can read for every provider, or would we need
provider hooks or transcript files?

## Procedure

1. `bb thread log --self --all --json` in a Claude Code thread, then counted
   event types and read the `item/started` and `item/completed` events whose
   `data.item.type` is `commandExecution`.
2. Searched the SDK's bundled types
   (`node_modules/@get-bb/plugin-sdk/bundled-types/bb-plugin-sdk.d.ts`) for a
   thread event API.
3. To measure the problem, searched `~/.claude/projects/**/*.jsonl` changed
   since 2026-10-18 (the last Terminal Hub commit) for sessions that started a
   server (`nohup`, `bb terminal create|start`, a backgrounded dev server) and
   sessions that ran `bb terminal-hub list|services`.

## Result

- **bb records every shell command as a thread event.** Each one is an
  `item/started` then an `item/completed` event with a `commandExecution`
  item:

  ```json
  { "type": "commandExecution", "id": "da311e5e0a-i4",
    "command": "git log --reverse …", "cwd": "", "status": "completed",
    "approvalStatus": null, "aggregatedOutput": "682c9ee 2026-10-17 …",
    "exitCode": 0 }
  ```

  The event carries `threadId`, `seq`, `createdAt` (ms) and a turn scope.
  `cwd` was empty for Claude Code, so the folder has to come from the thread's
  environment.
- **The SDK exposes it:** `bb.threads.events.list({ threadId, afterSeq,
  beforeSeq, limit, order, types })` returns `ThreadEventRow[]`, and
  `bb.threads.events.wait` waits for the next one. `bb.realtime.subscribe`
  with `thread:changed` says when a thread changed. There is no query across
  threads: an audit log has to list threads, then read each one's events
  after the last `seq` it saw.
- **Codex and OpenCode record the same item.** bb has 1,138 Claude Code, 169
  Codex and 9 OpenCode (`acp-opencode`) threads. Checked
  `bb thread log <id> --all --json` for Codex threads `thr_bwx4vhw3sx`,
  `thr_9b53wta5ab` and OpenCode threads `thr_a429g3zuvx`, `thr_8nxybkd4dh`,
  `thr_wpvws5bdmm`. All have `commandExecution` items with `command`, `cwd`
  and `exitCode`. Differences:

  | | Claude Code | Codex | OpenCode |
  |---|---|---|---|
  | `command` | as written | wrapped: `/bin/zsh -lc '<command>'` (`/bin/bash` on Linux) | as written |
  | `cwd` | empty | filled | filled |
  | `durationMs` | no | yes (often 0) | no |

  Their `toolCall` items are not shell commands: OpenCode's are `read`,
  `grep`, `glob`, `webfetch`, `websearch`, `skill`, and Codex's are MCP calls
  such as `google_drive.search`.
- **Other details:** `aggregatedOutput` can be cut to its first and last
  2,048 characters, with a `truncation` field saying so. Threads on another
  machine (paths under `/home/adiutama.guest/…`) are readable from this bb
  like local ones.
- **Usage since 2026-10-18:** 354 Claude Code sessions, 23 started a server,
  6 of those ran `bb terminal-hub list|services` first (the skill loaded), and
  7 labelled the server with an agent service record. No session opened the
  Terminals page for the user, and the user reports never using it.

## Consequences

ADR 202612110819 builds the Commands view on `bb.threads.events.list`, with
no provider hooks. The plugin keeps an index (`threadId` → last `seq`) so a
refresh reads only new events. The Commands spec has to unwrap Codex's
`<shell> -lc '…'` and take the folder from the thread's environment when
`cwd` is empty.

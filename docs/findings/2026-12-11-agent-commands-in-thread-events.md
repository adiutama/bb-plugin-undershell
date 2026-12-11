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
- **Not checked:** a Codex thread's `commandExecution` events, and whether
  `cwd` is filled for providers other than Claude Code.
- **Usage since 2026-10-18:** 354 Claude Code sessions, 23 started a server,
  6 of those ran `bb terminal-hub list|services` first (the skill loaded), and
  7 labelled the server with an agent service record. No session opened the
  Terminals page for the user, and the user reports never using it.

## Consequences

ADR 202612110819 builds the Commands view on `bb.threads.events.list`, with
no provider hooks. The plugin keeps an index (`threadId` → last `seq`) so a
refresh reads only new events. Confirm the Codex case before the Commands
spec is agreed.

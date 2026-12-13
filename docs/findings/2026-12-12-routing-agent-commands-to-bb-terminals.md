# Can a hook route agents' long commands into bb terminals, and how do they show up?

- Date: 2026-12-12
- bb: 0.51.0
- Plugin SDK: 0.6.37
- Claude Code: 2.1.345; Codex CLI: 0.177.0

## Question

ADR 202612120650 (proposed) routes agents' long commands into bb terminals so
their output is live. It rests on four things nobody had checked:

1. Can our `PreToolUse` hook rewrite a Bash command when another hook (`rtk`)
   rewrites it too?
2. Can a Codex hook rewrite a command?
3. How can the Commands view link a row to its terminal?
4. Does bb record live output (`item/commandExecution/outputDelta`) for
   commands that are not routed?

## Procedure

1. In a Claude Code thread in bb, with `rtk hook claude` already a user-level
   `PreToolUse` Bash hook, added a project hook
   (`.claude/settings.local.json`, picked up without a restart) that logged its
   input and rewrote every command to `echo OURS-WRAPPED; <command>`. Ran
   `git status` (which `rtk` rewrites to `rtk git status`) and
   `ps -o args= -p $$`, then read the hook's log and the commands bb recorded
   (`bb thread log --self --all --json`). Removed the hook.
2. Replaced it with a hook that returns `permissionDecision: "deny"` with a
   reason for `git status` only. Ran `git status` twice. Removed the hook.
3. Read the Codex hooks docs (learn.chatgpt.com/docs/hooks.md) and searched
   Claude Code issues on several hooks rewriting the same call.
4. Compared the `commandExecution` item IDs bb records with the hook input.
5. Ran `bb thread wait --self --event item/commandExecution/outputDelta
   --timeout 60s` while a command printed a line every 2 s for 12 s.
6. Ran `bb terminal run --thread $BB_THREAD_ID --id term_spikeabcde --title
   "spike: ticks" --json -- sh -c 'pwd; for i in 1 2 3; do echo tick $i;
   sleep 1; done; exit 3'`, then `bb terminal list --thread`.

## Result

1. **Rewrites don't chain; the last hook to finish wins.** Our hook received
   the original command, not `rtk`'s rewrite. Our rewrite ran
   (`eval 'echo OURS-WRAPPED; ps -o args= -p $$'`) and `rtk`'s was dropped
   (`git status` printed git's long form). Claude Code runs matching hooks in
   parallel; issue reports say conflicting `updatedInput`s resolve by
   completion order (claudeissues #83353, #66203). Two rewriting hooks are a
   race.
2. **A deny is not a race.** Both times, `git status` was blocked with our
   reason, although `rtk` returned an allow with a rewrite. The agent sees the
   reason as the tool's error.
3. **Codex can rewrite** a Bash command (`updatedInput` with
   `permissionDecision: "allow"`) and can deny, also runs matching hooks
   concurrently, and does not document how conflicting rewrites resolve.
4. **bb records the command as the agent wrote it**, before any hook rewrote
   it (`git status`, with `OURS-WRAPPED` only in its output). bb's item IDs
   (`da238af0e4-i32`) are its own; the hook input has no matching ID.
5. **No `outputDelta` was recorded**: the wait timed out
   (`Timed out waiting for thread … event item/commandExecution/outputDelta`).
   Whether bb streams deltas without saving them can't be seen from the CLI;
   either way, nothing a plugin can read later has them.
6. **`bb terminal run` already runs a command in a thread terminal and waits
   for it**: `cwd` was the environment's folder, `exitCode` 3, `output`
   `"…\ntick 1\ntick 2\ntick 3\n"` as plain text, `truncated` false. It takes
   `--id` (`term_` plus 10 characters from `23456789abcdefghijkmnpqrstuvwxyz`),
   `--title`, `--timeout` (the command keeps running; default 30s) and
   `--contains` / `--regex` (return once the output matches). The exited
   terminal no longer appears in `bb terminal list`.

## Consequences

- ADR 202612120650 changes from rewriting to **deny and redirect**: the hook
  blocks a long command with the exact `bb undershell run -- <command>` to
  run instead. This works the same with `rtk` installed and in Codex, at the
  cost of one extra tool call per long command and a denied row in Commands,
  which the view hides.
- `bb undershell run` is a thin layer over `bb terminal run --thread`, with a
  long `--timeout` and an ID it chooses; `up` can use `--contains` to return
  once a server is ready.
- Because bb records the command as the agent wrote it, the routed row's
  command is `bb undershell run -- <command>` (unwrapped for display), and its
  terminal is found through the record `run` writes, not through IDs.
- Unrouted commands stay ended-only: there is no live output to show for them.

# Redirect only when the agent's shell is unsandboxed, and let other guards' denials stand

- Status: accepted
- Date: 2026-12-12
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md, lib/live-commands.ts, lib/live-run.ts, skills/undershell/SKILL.md, README.md

## Context

ADR 202612120650 redirects every command that is not known to be quick to
`bb undershell run`, which has the bb server start it in a thread terminal.
The council's review of its build (2026-12-12) found two safety gaps that the
ADR never considered:

- **The sandbox.** In Accept Edits and Approve modes, bb runs Claude Code's
  Bash commands in a sandbox (`sandboxEnabled`, on by default); Codex has
  sandbox modes of its own. A bb terminal is started by the bb host, outside
  any agent sandbox. Redirecting a sandboxed command therefore takes it out of
  the sandbox. bb reports a thread's mode as
  `executionOptions.permissionMode`; only `full` runs the agent's shell
  unsandboxed.
- **Other guards.** The user's own `PreToolUse` hooks (for example one that
  blocks `pkill`) see the command again when the agent runs the redirected
  form, now wrapped as `bb undershell run -- '…'`, and a pattern written for
  the bare command may no longer match. Following our deny reason could then
  undo another hook's deny. Claude Code's `permissions.ask`/`deny` rules are
  matched against the wrapper the same way.

The user decided both on 2026-12-12.

## Decision

1. **Redirect only in `full`.** The hook redirects a command only when bb
   reports the calling thread's `permissionMode` as `full`. In any other mode,
   or when the mode can't be read, it lets the command run where the agent
   runs it (logged when it ends, not live). This adds to ADR 202612120650's
   decision 2; its other decisions stand.
2. **`run` re-checks the user's other guards.** Before it starts a command,
   `run` passes the inner command to the user's other `PreToolUse` Bash hooks
   (Claude Code's user and project settings, and Codex's hooks file), as
   those agents would, and refuses to start it, with that hook's reason, if any
   of them denies it (exit code 2, or `permissionDecision` `deny`). It uses
   only their verdict, never their rewrites, and skips its own hook. A hook
   that fails or times out does not block.
3. **The deny reason and the skill** tell the agent not to wrap a command
   that another hook or a permission rule blocked.

## Consequences

- Sandboxed threads keep their sandbox and lose live output; the user gets live
  output by running the thread in Full Access.
- Claude Code's `permissions` rules are covered only by the instruction in
  decision 3, not enforced by `run`.
- `run` runs the user's other hooks once more per redirected command, which
  costs their run time (usually milliseconds).
- Specs: `live-output` gains rules for 1 to 3 and goes back to `agreed` until
  they have tests.

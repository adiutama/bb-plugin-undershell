# Keep bare git diff, show and log -p quick, though they run configured diff helpers

- Status: accepted
- Date: 2026-12-12
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md

## Context

Decision 1 of ADR 202612121615 keeps a program off the quick list, or on it
only without the options that do so, when it can "run code the check can't
read". For `git` it leaves out `--ext-diff` and `--textconv`.

Review round 5 of PR #17 found that bare `git diff` runs an external diff
program set in `diff.external`, and that `git diff`, `git show` and
`git log -p` run the text-conversion drivers `.gitattributes` names, both by
default and without those options (confirmed in a temporary repository). Read
literally, that is code the check can't read.

But those programs come from the user's or the repository's git config, not
from the command the agent wrote. The agent can't choose them through the
words the check reads. And requiring `--no-ext-diff --no-textconv` would
redirect every bare `git diff`, the quick command agents write most.

ADR 202612121615 is accepted and frozen, so this one records the change. It
amends decision 1 and supersedes nothing: decision 1 stands except as changed
here.

## Decision

1. **Bare `git diff`, `git show` and `git log -p` stay quick**, although
   they run the diff and text-conversion helpers set in the user's or the
   repository's git config. Those helpers are the user's own configuration,
   not part of the agent's command.
2. **A command that picks a helper itself is still not quick**:
   `--ext-diff`, `--textconv`, and `git -c …` (no option but `-C <folder>`
   may come before the subcommand), as decision 1 of ADR 202612121615 says.

## Consequences

- `git diff`, `git show` and `git log -p` keep running in the agent's own
  shell, with no redirect.
- A repository whose git config runs a slow or unexpected helper runs it
  there too, out of the user's live view. That is what the same command did
  before this plugin.
- Specs: LIVE-4 names this exception. No code changes: the check already
  behaves so.

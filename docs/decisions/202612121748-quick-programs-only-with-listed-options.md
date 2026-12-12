# Quick programs take only the options on their accepted lists

- Status: proposed
- Date: 2026-12-12
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md, lib/live-commands.ts

## Context

Decision 1 of ADR 202612121615 keeps a program on the quick list "only
without" the options that run code the check can't read, write, or set the
agent's shell state, and names them: `printf -v`, `find -exec` and the other
actions, `rg --pre`, git's `--ext-diff` and `--textconv`.

Review rounds 6 to 8 of PR #17 kept finding another word that slipped past
those lists of left-out options: `tail`'s `--fo` prefix and BSD's `+1f`,
`rg --hostname-bin`, sed's options after its first operand. Each fix chased
one more spelling, platform or version. `sed -n` and `git branch` were
already checked the other way, against a list of the options they may take.

On 2026-12-13 (local time) the user decided to check the rest the same way.
ADR 202612121615 is accepted and frozen, so this one records the change. It
amends decision 1 and supersedes nothing: decision 1 stands except as
changed here.

## Decision

1. **`tail`, `rg`, `find`, `printf` and `git diff`, `log` and `show` are
   quick only with options on an accepted list**, as `sed -n` and
   `git branch` already were. Any option not on the list, wherever it
   stands, makes the command not quick. The lists hold the options these
   programs take for real read-only use, so agents seldom meet a redirect.
2. **The options decision 1 of ADR 202612121615 leaves out stay out**, and
   are still matched as whole words in any position, even as another
   option's value.
3. **`printf`'s format counts like its options**: only listed conversions,
   since `%n` and zsh's numeric conversions can set a variable.

## Consequences

- Fewer words slip past: a new option, platform or version makes a command
  not quick until someone lists it.
- Some read-only commands now run in a terminal, such as `rg --mmap`,
  `git log --format %H` (the value only after `=` is listed),
  `find . -quit` and `tail -z`. Listing one later is a spec change to
  LIVE-4.
- Specs: LIVE-4 summarises each list; the full lists live in
  `lib/live-commands.ts`, each with a test.

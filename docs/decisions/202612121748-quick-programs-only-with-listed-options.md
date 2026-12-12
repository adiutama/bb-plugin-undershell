# Quick programs take only the options on their accepted lists

- Status: accepted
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
Rounds 9 and 10 found that a `printf` format sets a variable with no option
at all, and that the check's cost grew with the square of some inputs, so a
long enough command outlasted the hook's 10-second timeout and ran unchecked.

The user decided to check the rest against lists too, and to bound the
length of a command the check reads. ADR 202612121615 is accepted and
frozen, so this one records the change. It amends decision 1 and supersedes
nothing: decision 1 stands except as changed here.

## Decision

1. **`tail`, `rg`, `find`, `printf` and `git diff`, `log` and `show` are
   quick only with options on an accepted list**, as `sed -n` and
   `git branch` already were. Any option not on the list, wherever it
   stands, makes the command not quick. The lists hold the options these
   programs take for real read-only use, so agents seldom meet a redirect.
2. **The options decision 1 of ADR 202612121615 leaves out stay out**, and
   are still matched as whole words in any position, even as another
   option's value.
3. **A `printf` format is made only of listed pieces**: plain text, the
   escapes `\n`, `\t` and `\\`, `%%`, and the conversions `%s`, `%b`, `%c`
   and the numeric ones (`%d`, `%i`, `%u`, `%o`, `%x`, `%X`, `%e`, `%E`,
   `%f`, `%F`, `%g`, `%G`) with flags, a width and a precision written as
   digits. When the format holds a numeric conversion, every operand must
   be a plain number. `%n` stores a count in a variable, zsh turns an escape
   such as `\u0025` into a `%` before it formats, and zsh reads a numeric
   operand as arithmetic that may assign (`printf '%d' c=7`).
4. **A command longer than 4,000 characters is never quick**, whatever it
   holds, and the check looks at the length before it reads anything else.
   The one exception is the `bb undershell run -- '<command>'` the hook
   gives for such a command, alone or followed by quick parts. It is found
   with one pass of plain patterns, so the agent is never denied in a loop.

## Consequences

- A new option, or a new spelling of one, makes a command not quick until
  someone lists it. A platform or version that reads a listed option in a
  new way is not caught by the lists.
- Some read-only commands now run in a terminal, such as `rg --mmap`,
  `git log --format %H` (the value only after `=` is listed),
  `find . -quit`, `tail -z`, `printf '\a'` and a 5,000-character `echo`.
  Listing one later is a spec change to LIVE-4.
- The length bound limits the quick check's own reading. Building the deny
  reason still reads the whole command, in time linear in its length (about
  a quarter of a second at 1 MB). A command much longer than that is past
  what one argument may hold on macOS (1 MB) or Linux (128 KB), so the
  agent's shell can't start it either.
- Specs: LIVE-4 summarises each list; the full lists live in
  `lib/live-commands.ts`, each with a test.

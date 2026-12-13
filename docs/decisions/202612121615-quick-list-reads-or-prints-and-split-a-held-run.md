# Let the quick list hold commands that only read or print, and split a command that holds a run

- Status: accepted
- Date: 2026-12-12
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md, lib/live-commands.ts, skills/undershell/SKILL.md

## Context

Decision 2 of ADR 202612120650 has the hook deny every Bash command that is
not on "a short list of quick, read-only commands", "with the exact
`bb undershell run -- <command>` to run instead as the reason". It expects the
list to need tuning.

Tuning it on 2026-12-12, the user approved changes that no longer fit those
words:

- Agents often write a quick command that also writes a file
  (`printf 'done\n' >> notes.txt`), and any quick part could already redirect
  its output (`cat a > b`). So the list is no longer read-only.
- `export` and `source` were on the list as commands that change the agent's
  own shell. Neither lasts past the command: Claude Code keeps only the folder
  between commands, and Codex starts a fresh shell for each. And
  `source /dev/stdin <<<'npm test'` runs code the check can't read. `cd` does
  last: its folder is where the agent's next command starts (finding F-1).
- Four shapes agents often write each cost a redirect, although nothing in
  them runs long.
- For a command that already holds a `bb undershell run`
  (`bb undershell run -- 'x'; npm test`), the reason suggested a run that
  wraps that run, seen in the UI audit.

Review round 4 of PR #17 showed the check must read these shapes as the
shell builds the words, not as raw text: `git -C </dev/null status push`
runs `git push`, and `printf -v CDPATH …` sets a variable. It also found
older entries that hand work to other programs through their options:
`find . -exec sh -c 'npm test' {} +`, `rg --pre ./x foo`, and
`git log --ext-diff`.

An accepted ADR is never edited, so this one records the change. Like ADR
202612120650 did for ADR 202612110819's `up`, it amends one decision and
supersedes nothing: decision 2 stands except as changed here.

## Decision

1. **The quick list holds short commands that only read or print.** Any part
   may write its output to a file with `>` or `>>`. A program that can set
   the agent's shell state or run code the check can't read is not on the
   list, or is on it only without the options that do so, matched as whole
   words with no reading of what they would run: `printf` without `-v`;
   `find` without `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fprint`,
   `-fprint0`, `-fprintf` or `-fls`; `rg` without `--pre` or `--pre-glob`;
   `git` without `--ext-diff` or `--textconv`, and with no option before its
   subcommand but `-C <folder>`, so `git -c …` is not quick.
2. **`cd` is on the list; `export` and `source` are not.** `cd` must run in
   the agent's own shell, since its folder carries over to the next command.
3. **Four shapes are quick:**
   - `git -C <folder> <subcommand>` for a quick `git` subcommand;
   - an `echo` part that expands `$?`, the last exit code, and no other `$`
     (`ls; echo "exit=$?"`; `npm test; echo $?` is still redirected);
   - `printf`, like `echo`, writing to a file;
   - the suggested `bb undershell run -- '<command>'` followed only by quick
     parts (`bb undershell run -- 'npm test'; echo $?`).
4. **The check reads each part as the shell builds its words.** A
   redirection's operator, its file descriptor and its target are not words
   of the program's, and anything the check can't read that way is not quick.
5. **A command that holds a `bb undershell run` gets no command to run.** The
   hook still denies it, and its reason says to run each `bb undershell run`
   call on its own and the rest through `bb undershell run -- '<the rest>'`,
   so the hook never suggests a run that wraps a run. Every other denied
   command still gets the exact `bb undershell run -- <command>`.

## Consequences

- Fewer redirects for commands agents write often: `git -C app status`,
  `ls; echo $?`, a note written with `printf`, and the suggested run followed
  by an `echo` of its exit code.
- A quick command may now create or overwrite a file the agent names. That is
  no new power: `cat a > b` was quick before.
- An agent that relied on `export` or `source` in its own shell gets a
  redirect; nothing it set lasted anyway.
- `find -exec`, `find -delete`, `rg --pre` and `git log --ext-diff` are
  redirected, even when what they run is harmless. A `find` or `rg` with an
  unquoted brace, glob or `~` is too, since bash could expand it into one of
  those options.
- For a command that holds a run, the agent must split it itself, at the cost
  of one more tool call.
- The check stays an allowlist that fails towards "not quick": a shape it
  reads wrongly costs a redirect, never a hidden long command.
- Specs: LIVE-3 (the split reason) and LIVE-4 (the list, the shapes, reading
  the shell's words). Code: `lib/live-commands.ts`. Skill: the quick-command
  line in `skills/undershell/SKILL.md`.

# Live output

- Status: implemented
- Prefix: LIVE
- Decisions: 202612120650, 202612120936, 202612121011, 202612121615

Agents' long commands and servers run in bb terminals, so the user can watch
them live, in the thread or from Undershell, instead of seeing their output only
once they end.

## Behaviour

Mockup: three screens, reviewed with the user on 2026-12-12.

```
Thread                                   │ Terminal panel
  › run the tests and fix what fails      │ [zsh] [● npm test · agent]
  ✓ git status --short          0.1s      │ > vitest run
  ✗ npm test  (redirected by hook)        │
  ● bb undershell run -- npm test         │  ✓ tests/services.test.ts (24)
                                          │  ✗ tests/commands-page.test.tsx …▌

Undershell › Commands
  14:32  npm test             fix(commands)…  undershell  ● live 0:42
  14:32  git status --short   fix(commands)…  undershell  0
  ── drawer: running · 0:42 · live output ─ [Open thread] [Copy command]

Undershell › Services
  5174  vite   kai: deploy fix  12m  ● terminal "vite :5174"
  ── drawer: live output of the terminal ── [Open terminal] [Open ↗] [Stop]
```

- A quick command (LIVE-4) looks the same as today: it runs in the agent's own
  shell and shows up when it ends. Every other command is redirected and live.
- Outside bb the hook does nothing.

## Rules

- **LIVE-1** `bb undershell run -- <command>` runs `<command>` in the current folder in a new terminal of the calling thread (`$BB_THREAD_ID`), titled with the command (on one line, each run of whitespace made one space; a title longer than bb's 200-character limit is cut to at most 200 characters ending in `…`, never splitting a character, and the command still runs whole), waits for it to end, prints its output as plain text (LIVE-11), and exits with its exit code. Without `BB_THREAD_ID` it starts nothing, says to run the command directly, and exits 2. (ADR 202612120650, 202612121011)
- **LIVE-2** When `run` is cut off before the command ends (Ctrl-C, or the agent's tool timeout), the command keeps running in its terminal; nothing is printed on stop. The hook's deny reason (LIVE-3) and `run --help` tell the agent three things: the command runs in a thread terminal titled with the command, it keeps running if the wait is cut off, and the agent can set a longer Bash tool timeout (approved by the user on 2026-12-12). (ADR 202612120650)
- **LIVE-3** The hook lets a command run unchanged when `BB_THREAD_ID` is not set, when the command already runs through `bb undershell` (also as a first part `bb undershell run -- '<command>'` followed only by quick parts, as in `bb undershell run -- 'npm test'; echo $?`), when it is on the quick list (LIVE-4), or when anything in the hook fails. Otherwise it denies the command, with a reason that gives the exact `bb undershell run -- <command>` to run instead. It never suggests a `run` that wraps a `bb undershell run`: for a command that holds one, the reason gives no command and says to run each `bb undershell run` call on its own and the rest through `bb undershell run -- '<the rest>'` (approved by the user on 2026-12-12). A command holds one when the words the shell builds for some part (LIVE-4) have `bb`, `undershell` and `run` in a row, or one of those words does read as a command itself, or when its text does with quotes and backslashes dropped, as in a script quoted for `bash -lc`. Since the check reads no better the words of a command it can't read (LIVE-4), such a command holds one when its text, with quotes and backslashes dropped, has `bb`, `undershell` and `run` in that order: `bb >|f undershell run -- 'x'; npm test` holds one, as bash and zsh run `bb undershell run`. It never rewrites a command. (ADR 202612120650) (ADR 202612121615)
- **LIVE-4** The quick list holds short commands that only read or print, matched on the words the shell builds for each part, where a redirection's operator, its file descriptor and its target are none of the program's words (`git -C </dev/null status push` runs `git push`), by the first word and, for `git`, the subcommand: `ls`, `cat`, `head`, `tail` without `-f`, `wc`, `grep`, `rg` without `--pre` or `--pre-glob`, `find` without `-exec`, `-execdir`, `-ok`, `-okdir`, `-delete`, `-fprint`, `-fprint0`, `-fprintf` or `-fls`, `sed -n`, `pwd`, `echo`, `printf` without `-v` (which sets a variable), `which`, `bb`, and `git` `status`, `diff`, `log`, `show`, `branch` in its listing forms only (no branch name, and only listing options such as `-a`, `-r`, `-v`, `--show-current`, `--contains`, `--merged` or `--sort`, with a pattern only after `-l` or `--list`, so `git branch new` and `git branch -d old` are not quick), `rev-parse` without `--ext-diff` or `--textconv`, also after `-C <folder>` (`git -C app status`), the only option that may come before the subcommand, so `git -c …` is not quick (approved by the user on 2026-12-12). The options left out run another program, delete, write a file or set config; they are matched as whole words, so `find -exec` is never quick, whatever it runs. It also holds `cd`, which sets the folder the agent's next command starts in and so must run in the agent's own shell (approved by the user on 2026-12-12). `export` and `source` are not on it: neither lasts past the command (Claude Code keeps only the folder between commands, and Codex starts a fresh shell for each), and `source` runs code the check can't read (approved by the user on 2026-12-12). A command with a pipe, `;`, `&&` or `||` is quick only when every part is. Any part may write its output to a file with `>` or `>>`, as in `printf 'done\n' >> notes.txt`. The only redirections the check reads are those bash and zsh read the same way: `<`, `>` and `>>`, each after an optional one-digit file descriptor (`2>/dev/null`), `>&` followed by one digit or `-` (`2>&1`, `2>&-`), and `&>`. An `echo` part may expand `$?`, the last exit code, bare or in double quotes (`echo "exit=$?"`), so `ls; echo $?` is quick and `npm test; echo $?` is not (approved by the user on 2026-12-12). A command the check can't read fully is not quick: one with any other `$`, a backtick, a backslash, parentheses or an unbalanced quote outside single quotes, any other redirection (such as `>|`, `>!`, `<>`, `<<`, `<<<`, `<&`, `&>>`, `>&f`, `10>f` or one that stores its file descriptor in a variable, `{fd}>f`), a redirection with no target, a `tail`, `sed`, `printf` or `git` part with an argument or a redirection target containing `{`, `}`, `*`, `?`, `[` or a leading `~`, or a `find` or `rg` part with one of those outside quotes (`find src -name '*.ts'` is quick), which bash expands after the check. (ADR 202612120650) (ADR 202612121615)
- **LIVE-5** `bb undershell setup` adds the hook as a `PreToolUse` Bash hook to `~/.claude/settings.json` and `~/.codex/hooks.json` and keeps everything else in those files; it is idempotent. `--dry-run` prints the change without writing it; `--remove` takes the hook out. (ADR 202612120650)
- **LIVE-6** `bb undershell up --name <name> -- <command>` starts the command in a terminal of the calling thread, titled `<name>`, labelled with the agent service record, unless a server with that name is already running in the environment, in which case it reuses it and prints where it is. (ADR 202612120650)
- **LIVE-7** In Commands, a command run through `run` is shown as `<command>`, without the `bb undershell run --` wrapper, in the row, the drawer and Copy command; Find matches the unwrapped text. The attempt the hook denied and redirected (LIVE-3, LIVE-13) is not listed. (ADR 202612120650)
- **LIVE-8** While a routed command runs, its Exit cell shows "live" and its running time. Its drawer shows the terminal's output, updating as it arrives and scrolled to the end unless the user scrolled up, and an "Open thread" button that opens that thread, whose terminal panel has the terminal as a tab. Once it ends, the row and drawer are as for any completed command (CMD-7, CMD-13). (ADR 202612120650)
- **LIVE-9** In Services, the drawer of a server whose process has `BB_TERMINAL_SESSION_ID` and whose terminal bb knows shows that terminal's output, updating as it arrives, in the same view as LIVE-8, with an "Open terminal" button. A detached server keeps its log-file tail (SVC-5); any other terminal server still says its output goes to its terminal. (ADR 202612120650)
- **LIVE-10** The skill tells agents to run long commands with `bb undershell run` when the hook did not, and to start servers with `bb undershell up`, both only in a Full Access thread (LIVE-17); in any other thread it tells them to run commands directly and to start servers detached with the agent service record (AGENT-10). (ADR 202612120650, 202612120936)
- **LIVE-11** What `run` prints for the agent is the command's output made compact with `rtk pipe -f <filter>` when `rtk` is on `PATH` and the command's runner has a filter in a fixed table (for example `vitest`, `jest`, `pytest`, `cargo test`, `tsc`, `eslint`, matched as the first word or after `npx`, `pnpm`, `npm run`, `bun`), else its last 64 KB. When `rtk pipe` fails, it prints the last 64 KB. The terminal always shows the full output. (ADR 202612120650)
- **LIVE-12** A running Commands row whose command runs through `bb undershell run` is linked to its terminal by thread and title: the thread's open terminal titled with the unwrapped command, as LIVE-1 titles it, whose start is closest to the command's. With no such terminal, the row shows "running" as any other command (CMD-7). (ADR 202612120650)
- **LIVE-13** A command is the redirected attempt that LIVE-7 hides when the hook denied it and the thread's next command in the same turn is `bb undershell run -- <the same command>`. The hook denied it when bb recorded it as denied, or when it exited 1 and its recorded output is the hook's deny reason for that command (LIVE-3): the reason's opening and the `run` command it gives, after at most a prefix on the same line, which is how Claude Code records the hook's deny (approved by the user on 2026-12-12). Any other command is listed as today (CMD-7), a command that exits 1 with any other output included. (ADR 202612120650)
- **LIVE-14** The hook redirects a command (LIVE-3) only when bb reports the calling thread's `executionOptions.permissionMode` as `full`. In any other mode, or when the mode can't be read, it lets the command run unchanged. (ADR 202612120936)
- **LIVE-15** Before starting a command, `run` gives the inner command, as the agent's Bash tool input, to every other `PreToolUse` hook that matches Bash in the user-level files `~/.claude/settings.json` and `~/.codex/hooks.json`, read and run on the host of the calling thread's environment. Project hook files are not read. If any of them denies it (exit code 2, or `hookSpecificOutput.permissionDecision` `deny`), `run` does not start it, prints that hook's reason and exits 2. Their rewrites are ignored, Undershell's own hook (its exact installed command) is skipped, and a hook that fails otherwise or runs longer than 5 s does not block. (ADR 202612120936, 202612121011)
- **LIVE-16** The hook's deny reason and the skill tell the agent not to run a command through `bb undershell run` when another hook or a permission rule blocked it. (ADR 202612120936)
- **LIVE-17** `bb undershell run` and `bb undershell up` start nothing unless bb reports the calling thread's `permissionMode` as `full` (as LIVE-14). Otherwise, or when the mode can't be read, they print that the thread's shell is sandboxed and the command should be run directly, and exit 2. (ADR 202612120936)
- **LIVE-18** `run` starts its command with `PAGER=cat`, `GIT_PAGER=cat`, `GIT_EDITOR=true`, `EDITOR=true` and `VISUAL=true` (approved by the user on 2026-12-12), so a command that would open a pager or an editor ends instead of waiting for input. (ADR 202612120650)
- **LIVE-19** `run` and `up` start their command with `BB_THREAD_ID`, `BB_PROJECT_ID`, `BB_ENVIRONMENT_ID` and `BB_THREAD_STORAGE` set to the calling thread's, as in the agent's own shell, so a command that calls `bb` for its thread works in the terminal. One bb can't report is left unset, and the variables bb sets for the terminal itself (such as `BB_TERMINAL_SESSION_ID`) are kept. `BB_THREAD_TOKEN` is not passed, since bb gives plugins no way to read it; `bb` calls from the terminal count as unverified for the thread. (ADR 202612120650)

## Known limitations

- A `bb undershell run` call an agent types by hand inside an explicit `<shell> -lc '…'` wrapper, with an unquoted word starting with `=`, is shown wrapped in Commands and gets no live link. The hook never suggests that form. Waived by the user on 2026-12-12 (review finding R5-1).

## Open questions

None. Answered by finding 2026-12-12-routing-agent-commands-to-bb-terminals
(LIVE-3) and settled on 2026-12-12 when the user approved the spec (LIVE-11 to
LIVE-13).

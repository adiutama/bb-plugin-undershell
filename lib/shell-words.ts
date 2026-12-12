// Reading and writing single shell words: Codex's `<shell> -lc '…'` wrapper
// (CMD-5) and the command `bb undershell run --` takes (LIVE-3, LIVE-7).

/** A shell word made only of single-quoted parts and `\'`; null when it is anything else. */
export function singleQuotedWord(word: string): string | null {
  const parts = word.match(/'[^']*'|\\'/g);
  if (!parts || parts.join("") !== word) return null;
  return parts.map((part) => (part === "\\'" ? "'" : part.slice(1, -1))).join("");
}

const DOUBLE_QUOTED = /^"((?:[^"\\]|\\[\s\S])*)"$/;

/** A shell word that is one double-quoted string; `\"`, `\\`, `` \` `` and `\$` read as the character. */
export function doubleQuotedWord(word: string): string | null {
  const quoted = DOUBLE_QUOTED.exec(word);
  if (quoted?.[1] === undefined) return null;
  return quoted[1].replace(/\\([\\"`$])/g, "$1");
}

const SHELL_WRAP = /^(?:\/[\w.+-]+)*\/?(?:ba|z)?sh -lc (.+)$/s;

/**
 * CMD-5, LIVE-3: `<shell> -lc '<command>'` or `"<command>"`, as Codex runs a
 * command, as `<command>`; anything else as given.
 */
export function unwrapShell(command: string): string {
  const wrapped = SHELL_WRAP.exec(command);
  if (!wrapped?.[1]) return command;
  return singleQuotedWord(wrapped[1]) ?? doubleQuotedWord(wrapped[1]) ?? command;
}

/** Words the shell reads as written: no quoting, globbing or operators. */
const PLAIN_WORDS = /^[\w./:=@%+,-]+(?: [\w./:=@%+,-]+)*$/;
const PLAIN_WORD = /^[\w./:=@%+,-]+$/;

const singleQuoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The command as shell words that give it back whole: as written when plain, else single-quoted. */
export function shellArgument(command: string): string {
  return PLAIN_WORDS.test(command) ? command : singleQuoted(command);
}

/** The text as one shell word: as written when plain, else single-quoted. */
export function shellWord(text: string): string {
  return PLAIN_WORD.test(text) ? text : singleQuoted(text);
}

/** `'a'\''b'`, the way `shellArgument` quotes, reads back as one word; anything else as written. */
export function unquoteArgument(argument: string): string {
  return singleQuotedWord(argument) ?? argument;
}

/**
 * A terminal's argv that runs `script` the way agents' shells do: in the
 * user's shell when it is bash or zsh, else bash, as a login shell. A bb
 * terminal's `command` start runs in the user's own shell, which may not read
 * POSIX syntax (fish), so `/bin/sh` picks the shell on the terminal's host.
 */
export function posixShellArgv(script: string): string[] {
  return [
    "/bin/sh",
    "-c",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
    'case "${SHELL##*/}" in bash|zsh) exec "$SHELL" -lc "$1" ;; *) exec bash -lc "$1" ;; esac',
    "sh",
    script,
  ];
}

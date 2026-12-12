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

/** `<shell> -lc <script>`, the shell named sh, bash or zsh, alone or as the last part of a path. */
const SHELL_WRAP = /^(?:(?:\/[\w.+-]+)*\/)?(?:ba|z)?sh -lc (.+)$/s;

/**
 * CMD-5, LIVE-3: `<shell> -lc '<command>'` or `"<command>"`, as Codex runs a
 * command, as `<command>`; anything else as given.
 */
export function unwrapShell(command: string): string {
  const wrapped = SHELL_WRAP.exec(command);
  if (!wrapped?.[1]) return command;
  return singleQuotedWord(wrapped[1]) ?? doubleQuotedWord(wrapped[1]) ?? command;
}

/** LIVE-3: the script of `<shell> -lc '<script>'`, which every shell passes on as written; null for anything else. */
export function singleQuotedShellScript(command: string): string | null {
  const wrapped = SHELL_WRAP.exec(command);
  return wrapped?.[1] ? singleQuotedWord(wrapped[1]) : null;
}

/**
 * LIVE-4: the script of `<shell> -lc '<script>'`, or of `"<script>"` when the
 * shell expands nothing in it; null for anything else.
 */
export function literalShellScript(command: string): string | null {
  const wrapped = SHELL_WRAP.exec(command);
  if (!wrapped?.[1]) return null;
  return singleQuotedWord(wrapped[1]) ?? literalDoubleQuotedWord(wrapped[1]);
}

/**
 * A word bash and zsh read as written: no quoting, globbing or operators, and
 * no leading `=`, which zsh expands to a command's path.
 */
const PLAIN_WORD = /^(?!=)[\w./:=@%+,-]+$/;

/** The text as one single-quoted shell word, which no shell expands. */
export const singleQuoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The text as one shell word: as written when plain, else single-quoted. */
export function shellWord(text: string): string {
  return PLAIN_WORD.test(text) ? text : singleQuoted(text);
}

/** A double-quoted word the shell passes on as written: one with no `$` or backtick to expand. */
function literalDoubleQuotedWord(word: string): string | null {
  const unescaped = word.replace(/\\[\s\S]/g, "");
  return /[$`]/.test(unescaped) ? null : doubleQuotedWord(word);
}

/**
 * Words the shell reads as written, split on spaces and tabs and joined by one
 * space as a passthrough CLI joins them; null for any other, and for any line
 * break, which ends the call there.
 */
function plainWords(text: string): string | null {
  if (/[\r\n]/.test(text)) return null;
  const words = text.trim().split(/[ \t]+/);
  return words.every((word) => PLAIN_WORD.test(word)) ? words.join(" ") : null;
}

/**
 * LIVE-7: the shell words after `--` as `bb undershell run` receives them: one
 * single- or double-quoted word, or words the shell reads as written; null
 * for anything else (more words, operators, expansions).
 */
export function cliArgument(argument: string): string | null {
  return singleQuotedWord(argument) ?? literalDoubleQuotedWord(argument) ?? plainWords(argument);
}

/**
 * LIVE-1, LIVE-6: the command as a terminal's shell runs it, in the caller's
 * folder, which the terminal does not start in. When that folder is gone,
 * none of the command's parts runs.
 */
export function inFolder(command: string, cwd: string | undefined): string {
  return cwd ? `cd ${shellWord(cwd)} || exit 1\n${command}` : command;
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

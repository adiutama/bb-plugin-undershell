// Which agent commands run live in a bb terminal (ADR 202612120650): the quick
// list a command must be on to stay in the agent's own shell (LIVE-4), the
// `bb undershell run` command the hook redirects the rest to (LIVE-3), and how
// a routed command reads back (LIVE-7). Pure: strings in, plain values out.
import {
  cliArgument,
  literalShellScript,
  singleQuoted,
  singleQuotedShellScript,
  singleQuotedWord,
} from "./shell-words";

/** A quick-list test: it reads a part's arguments, and the part as the shell builds it. */
type QuickTest = (args: readonly string[], part: Part) => boolean;

const always: QuickTest = () => true;

/**
 * `tail` follows with `-f` or `-F`, alone or in a cluster of short flags, or
 * after the old `+N` form BSD tail reads as an option (`+1f`), or with
 * `--follow` in any prefix GNU tail accepts for it, down to `--f`, with or
 * without a value after `=`.
 */
const FOLLOWS = /^[-+][^-\s]*[fF]|^--f(?:o(?:l(?:l(?:o(?:w)?)?)?)?)?(?:=|$)/;

/** What bash expands in a word after the check: braces, globs, a leading tilde. */
const EXPANDS = /[{}*?[]|^~/;

/** LIVE-4: a test that reads the arguments holds only when bash passes them, and the redirections' targets, on as written. */
const asWritten =
  (test: QuickTest): QuickTest =>
  (args, part) =>
    ![...args, ...part.targets].some((word) => EXPANDS.test(word)) && test(args, part);

/** LIVE-4: a test that reads the arguments holds only when bash expands nothing outside quotes in the part. */
const unexpanded =
  (test: QuickTest): QuickTest =>
  (args, part) =>
    !part.expands && test(args, part);

/** LIVE-4: `find`'s actions that run another program, delete, or write a file. */
const FIND_ACTIONS: ReadonlySet<string> = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

/**
 * LIVE-4: `rg --pre`, which runs a program on each file, `--pre-glob`, which
 * picks those files, and `--hostname-bin`, which runs a program for the
 * hyperlink host; the value after `=` or as the next word.
 */
const PREPROCESSES = /^--(?:pre|pre-glob|hostname-bin)(?:=|$)/;

/** LIVE-4: `git`'s options that run an external diff or text conversion program. */
const GIT_RUNS: ReadonlySet<string> = new Set(["--ext-diff", "--textconv"]);

/** LIVE-4: `git`'s `--output`, which writes its output to a file, the file after `=` or as the next word. */
const GIT_WRITES = /^--output(?:=|$)/;

/** LIVE-4: a `git` option the quick list leaves out. */
const gitLeavesOut = (arg: string): boolean => GIT_RUNS.has(arg) || GIT_WRITES.test(arg);

/** LIVE-4: the options a program is quick with; any other option makes it not quick. */
interface Listed {
  /** Short letters that take no value, alone or in a cluster (`-iw`). */
  shortFlags: string;
  /** Short letters that take a value, attached (`-n5`) or as the next word, ending a cluster. */
  shortValued: string;
  /** Whole words that take no value. */
  flags: ReadonlySet<string>;
  /** Whole words that take a value as the next word, or after `=` for a long one. */
  valued: ReadonlySet<string>;
  /** Long options that take a value only after `=`. */
  attached: ReadonlySet<string>;
  /** Other whole words that are listed, such as a count (`-5`). */
  words: RegExp;
  /** A word starting with `+` is an option too, as for BSD tail. */
  plus: boolean;
  /** `--` ends the options, so every word after it is an operand; not so for `find`, which reads its expression after it. */
  endsOptions: boolean;
}

const NONE: ReadonlySet<string> = new Set();
const NO_WORDS = /(?!)/;

/** The listed short cluster at `arg`: how many words it takes (1, or 2 when its value is the next word), or 0 when a letter is not listed. */
function clusterWords(listed: Listed, arg: string): number {
  for (const [at, letter] of [...arg.slice(1)].entries()) {
    if (listed.shortValued.includes(letter)) return at + 2 < arg.length ? 1 : 2;
    if (!listed.shortFlags.includes(letter)) return 0;
  }
  return 1;
}

/** How many words the option at `arg` takes (1 or 2), or 0 when it is not listed. */
function optionWords(listed: Listed, arg: string, at: number, args: readonly string[]): number {
  if (listed.flags.has(arg) || listed.words.test(arg)) return 1;
  if (listed.valued.has(arg)) return at + 1 < args.length ? 2 : 1;
  const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : "";
  if (arg.startsWith("--")) return listed.valued.has(name) || listed.attached.has(name) ? 1 : 0;
  return arg.startsWith("-") ? clusterWords(listed, arg) : 0;
}

/**
 * LIVE-4: every option is listed. A word is an option when it starts with `-`
 * (or `+`, for BSD tail) and is more than that one character; a value it takes
 * is no option, and after `--` every word is an operand, except for `find`. Read anywhere, not
 * just before the first operand: a listed option only reads or prints, whether
 * the program reads it as an option (GNU) or as a file (BSD). A loop, so no
 * command is too long to read (LIVE-3).
 */
function listedOnly(listed: Listed, args: readonly string[]): boolean {
  for (let at = 0; at < args.length; ) {
    const arg = args[at] ?? "";
    if (arg === "--" && listed.endsOptions) return true;
    const isOption =
      arg.length > 1 && (arg.startsWith("-") || (listed.plus && arg.startsWith("+")));
    const words = isOption ? optionWords(listed, arg, at, args) : 1;
    if (words === 0) return false;
    at += words;
  }
  return true;
}

/** LIVE-4: `tail`'s listed options: counts in lines or bytes, quiet or verbose headers, and BSD's reverse. */
const TAIL: Listed = {
  shortFlags: "qvr",
  shortValued: "nc",
  flags: new Set(["--quiet", "--silent", "--verbose"]),
  valued: new Set(["--lines", "--bytes"]),
  attached: NONE,
  words: /^[-+]\d+[bcl]?$/,
  plus: true,
  endsOptions: true,
};

/** LIVE-4: `rg`'s listed options: what to search, how to match, and how to print, never one that runs a program. */
const RG: Listed = {
  shortFlags: "zsFivxUPSaL.ubnN0opqHIclhVw",
  shortValued: "efEmjgdtTABCMr",
  flags: new Set(
    [
      "search-zip",
      "case-sensitive",
      "crlf",
      "fixed-strings",
      "ignore-case",
      "invert-match",
      "line-regexp",
      "multiline",
      "multiline-dotall",
      "no-unicode",
      "null-data",
      "pcre2",
      "smart-case",
      "stop-on-nonmatch",
      "text",
      "word-regexp",
      "auto-hybrid-regex",
      "no-pcre2-unicode",
      "binary",
      "follow",
      "glob-case-insensitive",
      "hidden",
      "ignore-file-case-insensitive",
      "no-ignore",
      "no-ignore-global",
      "no-ignore-dot",
      "no-ignore-exclude",
      "no-ignore-files",
      "no-ignore-parent",
      "no-ignore-vcs",
      "no-require-git",
      "one-file-system",
      "unrestricted",
      "block-buffered",
      "byte-offset",
      "vimgrep",
      "column",
      "no-context-separator",
      "heading",
      "no-heading",
      "help",
      "include-zero",
      "line-buffered",
      "line-number",
      "no-line-number",
      "max-columns-preview",
      "null",
      "only-matching",
      "passthru",
      "pretty",
      "quiet",
      "trim",
      "with-filename",
      "no-filename",
      "sort-files",
      "count",
      "count-matches",
      "files-with-matches",
      "files-without-match",
      "json",
      "debug",
      "no-ignore-messages",
      "no-messages",
      "stats",
      "trace",
      "files",
      "no-config",
      "pcre2-version",
      "type-list",
      "version",
    ].map((name) => `--${name}`),
  ),
  valued: new Set(
    [
      "regexp",
      "file",
      "encoding",
      "engine",
      "max-count",
      "threads",
      "glob",
      "iglob",
      "ignore-file",
      "max-depth",
      "max-filesize",
      "type",
      "type-not",
      "after-context",
      "before-context",
      "context",
      "color",
      "colors",
      "context-separator",
      "field-context-separator",
      "field-match-separator",
      "max-columns",
      "path-separator",
      "replace",
      "sort",
      "sortr",
      "dfa-size-limit",
      "regex-size-limit",
    ].map((name) => `--${name}`),
  ),
  attached: NONE,
  words: NO_WORDS,
  plus: false,
  endsOptions: true,
};

/** LIVE-4: `find`'s listed options and primaries: tests, operators, and actions that only print. */
const FIND: Listed = {
  shortFlags: "",
  shortValued: "",
  flags: new Set([
    "--",
    "-H",
    "-L",
    "-P",
    "-empty",
    "-prune",
    "-not",
    "-a",
    "-o",
    "-and",
    "-or",
    "-print",
    "-print0",
    "-ls",
    "-follow",
    "-depth",
    "-xdev",
    "-mount",
    "-readable",
    "-writable",
    "-executable",
  ]),
  valued: new Set([
    "-name",
    "-iname",
    "-path",
    "-ipath",
    "-wholename",
    "-iwholename",
    "-regex",
    "-iregex",
    "-type",
    "-maxdepth",
    "-mindepth",
    "-newer",
    "-mtime",
    "-mmin",
    "-atime",
    "-amin",
    "-ctime",
    "-cmin",
    "-size",
    "-perm",
    "-user",
    "-group",
    "-links",
    "-samefile",
    "-inum",
    "-printf",
  ]),
  attached: NONE,
  words: NO_WORDS,
  plus: false,
  endsOptions: false,
};

/**
 * LIVE-4: the listed options of `git diff`, `log` and `show`: what to show and
 * how to print it. Only the options git 2.54 reads with the next word as
 * their value are in `valued`; the others take theirs after `=` or attached.
 */
const GIT_READS: Listed = {
  shortFlags: "",
  shortValued: "",
  flags: new Set([
    "-p",
    "-u",
    "-s",
    "-w",
    "-b",
    "-i",
    "-M",
    "-C",
    "--patch",
    "--no-patch",
    "--stat",
    "--numstat",
    "--shortstat",
    "--name-only",
    "--name-status",
    "--raw",
    "--summary",
    "--compact-summary",
    "--oneline",
    "--graph",
    "--decorate",
    "--no-decorate",
    "--pretty",
    "--abbrev-commit",
    "--no-abbrev-commit",
    "--all",
    "--branches",
    "--tags",
    "--remotes",
    "--cached",
    "--staged",
    "--word-diff",
    "--color",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-space-change",
    "--ignore-all-space",
    "--merges",
    "--no-merges",
    "--first-parent",
    "--reverse",
    "--date-order",
    "--topo-order",
    "--relative",
    "--follow",
    "--full-diff",
    "--regexp-ignore-case",
    "--find-renames",
    "--no-renames",
  ]),
  valued: new Set([
    "-n",
    "-S",
    "-G",
    "--max-count",
    "--skip",
    "--author",
    "--committer",
    "--grep",
    "--since",
    "--after",
    "--until",
    "--before",
    "--date",
    "--diff-filter",
  ]),
  attached: new Set([
    "--format",
    "--pretty",
    "--decorate",
    "--color",
    "--stat",
    "--relative",
    "--word-diff",
    "--abbrev",
    "--unified",
    "--find-renames",
    "--branches",
    "--tags",
    "--remotes",
  ]),
  words: /^-(?:\d+|[nUMCSG].+)$/,
  plus: false,
  endsOptions: true,
};

/** LIVE-4: one `sed` address: a line number, `$`, or `/re/` with no flag after it. */
const SED_ADDRESS = String.raw`(?:\d+|\$|/(?:[^/\\]|\\.)*/)`;

/**
 * LIVE-4: a `sed` script that only prints: `p` commands, split by `;`, each
 * after at most an address or a range of two, and `!`. No two blank runs
 * touch, so a long script is read in one pass.
 */
const SED_PRINTS = new RegExp(
  String.raw`^(?:[ \t]*(?:${SED_ADDRESS}(?:[ \t]*,[ \t]*${SED_ADDRESS})?[ \t]*)?(?:![ \t]*)?p[ \t]*(?:;|$))+$`,
);

/** LIVE-4: `sed`'s options that only quiet it or pick its regex syntax, alone or in a cluster. */
const SED_FLAGS = /^(?:-[nEr]+|--quiet|--silent|--regexp-extended)$/;

/** LIVE-4: the `sed` options that quiet it, so it prints only what its script prints. */
const SED_QUIET = /^(?:-[Er]*n[nEr]*e?|--quiet|--silent)$/;

/** LIVE-4: `-e` alone or ending a cluster of flags: the next word is a script. */
const SED_TAKES_SCRIPT = /^-[nEr]*e$/;

/** One of `sed`'s options: the word, and the script an `-e` takes as the word after it. */
interface SedOption {
  word: string;
  script?: string;
}

/** `sed`'s options and operands: options end at the first word that is not one, or at `--`. */
interface SedCall {
  options: SedOption[];
  operands: readonly string[];
}

/**
 * `sed`'s words, read as POSIX and BSD sed read them: options only up to the
 * first operand or `--`, so a word after it is an operand even when it looks
 * like an option. A loop so no command is too long to read (LIVE-3).
 */
function sedCall(args: readonly string[]): SedCall {
  const options: SedOption[] = [];
  let at = 0;
  for (let arg = args[at] ?? ""; arg.startsWith("-") && arg !== "-"; arg = args[at] ?? "") {
    if (arg === "--") return { options, operands: args.slice(at + 1) };
    const takesScript = SED_TAKES_SCRIPT.test(arg);
    options.push(takesScript ? { word: arg, script: args[at + 1] ?? "" } : { word: arg });
    at += takesScript ? 2 : 1;
  }
  return { options, operands: args.slice(at) };
}

/**
 * LIVE-4: `sed` only prints: before its first operand it is quieted with
 * `-n` and takes no option but flags and `-e`; no operand looks like an
 * option, which GNU sed would still read as one; and its scripts (the `-e`
 * ones, else its first operand) are addresses and `p` only. Anything else
 * (`-i` in any spelling, `-f`, `w`, `e`, `r`, `s`) is not quick.
 */
function sedPrints(args: readonly string[]): boolean {
  const { options, operands } = sedCall(args);
  const given = options.flatMap(({ script }) => (script === undefined ? [] : [script]));
  const scripts = given.length > 0 ? given : operands.slice(0, 1);
  return (
    options.some(({ word }) => SED_QUIET.test(word)) &&
    options.every(({ word, script }) => script !== undefined || SED_FLAGS.test(word)) &&
    !operands.some((operand) => operand.startsWith("-")) &&
    scripts.length > 0 &&
    scripts.every((script) => SED_PRINTS.test(script))
  );
}

/** `printf -v <name>` sets a variable instead of printing, the name apart or attached. */
const ASSIGNS = /^-v/;

/**
 * LIVE-4: one piece of a `printf` format, in the three layers a format has:
 * plain text; the escapes `\n`, `\t` and `\\`, and no other, since zsh turns
 * one such as `\u0025` into a `%` before it formats; and `%%` or a
 * conversion: `%`, flags, a width and a precision written as digits (never
 * `*`, which takes them from the operands), and a listed letter. Not `%n`,
 * which stores a count in a variable, nor `%q`, `%(…)T` or any other. The
 * flags and the width share no character, so a run of zeros reads one way
 * only and a format is read in one pass.
 */
const PRINTF_PIECE = /[^%\\]+|\\[nt\\]|%%|%[-+ #0]*(?:[1-9]\d*)?(?:\.\d*)?([sbcdiouxXeEfFgG])/y;

/** LIVE-4: numeric conversions, whose operand zsh reads as arithmetic that may assign (`c=7`). */
const PRINTF_NUMERIC: ReadonlySet<string> = new Set("diouxXeEfFgG");

/** LIVE-4: an operand a numeric conversion may take: a plain number. */
const PLAIN_NUMBER = /^[-+]?\d+(?:\.\d+)?$/;

/** The letters of a `printf` format's conversions; null when a piece of it is not listed. */
function printfConversions(format: string): string[] | null {
  const letters: string[] = [];
  for (let at = 0; at < format.length; ) {
    PRINTF_PIECE.lastIndex = at;
    const piece = PRINTF_PIECE.exec(format);
    if (piece === null) return null;
    if (piece[1] !== undefined) letters.push(piece[1]);
    at += piece[0].length;
  }
  return letters;
}

/**
 * LIVE-4: `printf` only prints: no option (no first word starting with `-`,
 * no word starting with `-v`), a format of listed pieces only, and plain
 * numbers as every operand when the format holds a numeric conversion.
 */
function printfPrints(args: readonly string[]): boolean {
  const [format = "", ...operands] = args;
  const conversions = printfConversions(format);
  const numeric = conversions?.some((letter) => PRINTF_NUMERIC.has(letter)) ?? false;
  return (
    args.length > 0 &&
    !format.startsWith("-") &&
    !args.some((arg) => ASSIGNS.test(arg)) &&
    conversions !== null &&
    (!numeric || operands.every((operand) => PLAIN_NUMBER.test(operand)))
  );
}

/** LIVE-4: `git branch`'s options that only list, alone or with a value after `=`. */
const BRANCH_LISTS =
  /^(?:-[arlv]+|--(?:all|remotes|list|verbose|show-current|no-column|no-color)|--(?:column|color)(?:=.*)?|--(?:contains|no-contains|merged|no-merged|points-at|sort|format)=.*)$/;

/** LIVE-4: `git branch`'s listing options that take the next word as their value when no `=` gives one. */
const BRANCH_TAKES_VALUE: ReadonlySet<string> = new Set([
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
  "--points-at",
  "--sort",
  "--format",
]);

/** LIVE-4: `git branch`'s options that make it list, so the words left are patterns, not a branch to create. */
const BRANCH_LIST_MODE =
  /^(?:-[arv]*l[arlv]*|--list|--(?:no-)?(?:contains|merged)(?:=.*)?|--points-at(?:=.*)?)$/;

/** What a word of `git branch`'s is: a listing option, one that makes it list, a pattern, or anything else. */
type BranchWord = "option" | "lists" | "pattern" | "other";

/** What one word of `git branch`'s is. */
function branchWord(arg: string): BranchWord {
  if (BRANCH_LIST_MODE.test(arg)) return "lists";
  if (BRANCH_LISTS.test(arg) || BRANCH_TAKES_VALUE.has(arg)) return "option";
  return arg.startsWith("-") ? "other" : "pattern";
}

/**
 * `git branch`'s words, each read as git does; the value a listing option
 * takes is no word of its own. A loop, not a call per word, so no command is
 * long enough to make the hook fail, which would let it run (LIVE-3).
 */
function branchWords(args: readonly string[]): BranchWord[] {
  const words: BranchWord[] = [];
  for (let at = 0; at < args.length; at += BRANCH_TAKES_VALUE.has(args[at] ?? "") ? 2 : 1) {
    words.push(branchWord(args[at] ?? ""));
  }
  return words;
}

/** LIVE-4: `git branch` only lists: every option is a listing one, and a pattern comes only with one that makes it list. */
function branchLists(args: readonly string[]): boolean {
  const words = branchWords(args);
  return !words.includes("other") && (!words.includes("pattern") || words.includes("lists"));
}

/** LIVE-4: `git diff --no-index`, which git finds in any word before `--`, even another option's value. */
const DIFF_NO_INDEX = "--no-index";

/** LIVE-4: the quick `git` subcommands, each with the test its own words must pass. */
const QUICK_GIT: Readonly<Record<string, (args: readonly string[]) => boolean>> = {
  status: () => true,
  diff: (args) => listedOnly(GIT_READS, args) && !args.includes(DIFF_NO_INDEX),
  log: (args) => listedOnly(GIT_READS, args),
  show: (args) => listedOnly(GIT_READS, args),
  branch: branchLists,
  "rev-parse": () => true,
};

/** LIVE-4: git's subcommand and the words after it, after `-C <folder>` when the call starts with that. */
const gitCall = (args: readonly string[]): readonly string[] =>
  args.slice(args[0] === "-C" ? 2 : 0);

/** LIVE-4: a `git` call is quick by its subcommand's test. */
function quickGit(args: readonly string[]): boolean {
  const [subcommand = "", ...rest] = gitCall(args);
  const test = Object.hasOwn(QUICK_GIT, subcommand) ? QUICK_GIT[subcommand] : undefined;
  return test?.(rest) ?? false;
}

/** LIVE-4: the quick list, by first word; the test reads the words after it. */
const QUICK: Readonly<Record<string, QuickTest>> = {
  ls: always,
  cat: always,
  head: always,
  tail: asWritten((args) => listedOnly(TAIL, args) && !args.some((arg) => FOLLOWS.test(arg))),
  wc: always,
  grep: always,
  rg: unexpanded((args) => listedOnly(RG, args) && !args.some((arg) => PREPROCESSES.test(arg))),
  find: unexpanded((args) => listedOnly(FIND, args) && !args.some((arg) => FIND_ACTIONS.has(arg))),
  sed: asWritten(sedPrints),
  pwd: always,
  echo: always,
  printf: asWritten(printfPrints),
  which: always,
  bb: always,
  cd: always,
  git: asWritten((args) => quickGit(args) && !args.some(gitLeavesOut)),
};

/** LIVE-4: the last exit code, the one expansion a quick command may hold, and only in this program's part. */
const STATUS = "$?";
const READS_STATUS = "echo";

/**
 * What a quick command is made of (LIVE-4): each piece is a blank, a
 * separator, a redirection operator that takes a target word, one that
 * duplicates or closes a file descriptor and is whole, or (part of) a word.
 */
type PieceKind = "blank" | "separator" | "redirect" | "duplicate" | "word";

/**
 * LIVE-4: the only pieces a quick command may be made of, tried in this order
 * at each place: blanks; a pipe, `;`, `&&`, `||`, a line break or `&` between
 * parts; `>&` and one digit or `-`; `<`, `>`, `>>` or `&>`, the redirections
 * bash and zsh read the same way, followed by no other `<`, `>`, `&`, `|`, `!`
 * or `(`; single-quoted text with no line break; double-quoted text with no `$`
 * but `$?`, backtick, backslash or line break; and plain characters and `$?`.
 * Anything else (any other redirection, such as `>|`, `>!`, `<>`, `<<`, `<<<`,
 * `<&` or `&>>`; any other `$`, backtick, backslash or parenthesis; `<(` or
 * `>(`; a quote left open) makes the command not quick.
 */
const PIECES: readonly { kind: PieceKind; pattern: RegExp; plain?: true }[] = [
  { kind: "blank", pattern: /[ \t]+/y },
  { kind: "separator", pattern: /\|\||&&|\||;|\n|&(?!>)/y },
  { kind: "duplicate", pattern: />&([0-9-])/y },
  { kind: "redirect", pattern: /(?:&>|>>|>|<)(?![<>&|!(])/y },
  { kind: "word", pattern: /'([^'\n]*)'/y },
  { kind: "word", pattern: /"((?:[^"$`\\\n]|\$\?)*)"/y },
  { kind: "word", pattern: /((?:[\p{L}\p{N}_./:=@%+,*?~^[\]{}!#-]|\$\?)+)/uy, plain: true },
];

interface Piece {
  kind: PieceKind;
  /** A word piece's text, its quotes dropped. */
  text: string;
  length: number;
  /** The piece is unquoted text. */
  plain: boolean;
}

/** The piece at `at`; null when nothing a quick command is made of starts there. */
function pieceAt(command: string, at: number): Piece | null {
  for (const { kind, pattern, plain } of PIECES) {
    pattern.lastIndex = at;
    const found = pattern.exec(command);
    if (found) {
      return { kind, text: found[1] ?? found[0], length: found[0].length, plain: plain ?? false };
    }
  }
  return null;
}

/** The command as pieces; null when any of it is not one. */
function piecesOf(command: string): Piece[] | null {
  const pieces: Piece[] = [];
  for (let at = 0; at < command.length; ) {
    const piece = pieceAt(command, at);
    if (piece === null) return null;
    pieces.push(piece);
    at += piece.length;
  }
  return pieces;
}

/** A part as the shell builds it: the words its program gets, the targets of its redirections, and whether bash expands any of them. */
interface Part {
  words: string[];
  targets: string[];
  /** Some unquoted text holds a brace, a glob or a tilde, which bash expands after the check. */
  expands: boolean;
}

const emptyPart = (): Part => ({ words: [], targets: [], expands: false });

/**
 * What the word glued before the redirection at `at` is, the same in bash and
 * zsh: one unquoted digit alone names the file descriptor it opens and is no
 * word of the program's; any other word is the program's. Null when the
 * shells read it differently, or bash and zsh store the descriptor in a
 * variable (`{fd}>`): before `&>`, or digits alone that are more than one.
 */
function gluedBefore(
  pieces: readonly Piece[],
  at: number,
  word: string,
): "descriptor" | "word" | null {
  const glued = pieces[at - 1];
  const digitsAlone =
    glued?.kind === "word" &&
    glued.plain &&
    /^\d+$/.test(glued.text) &&
    pieces[at - 2]?.kind !== "word";
  if (pieces[at]?.text === "&>" || /^\{.*\}$/.test(word)) return null;
  if (!digitsAlone) return "word";
  return glued.text.length === 1 ? "descriptor" : null;
}

/**
 * LIVE-3, LIVE-4: the parts the separators split the pieces into, as the shell
 * builds them: word pieces with no blank between them are one word, and a
 * redirection's operator, its file descriptor and its target word are no
 * word of the program's. A duplication (`2>&1`) is whole: its digit or `-` is
 * its target. Null when a redirection has no target, follows another with no
 * blank, has a word glued after a duplication, or has a word glued before it
 * that the shells read differently.
 */
function partsOf(pieces: readonly Piece[]): Part[] | null {
  const parts: Part[] = [emptyPart()];
  let awaitsTarget = false;
  let gluesTo: "words" | "targets" | "closed" | null = null;
  for (const [at, piece] of pieces.entries()) {
    const part = parts.at(-1) ?? emptyPart();
    if (piece.kind === "blank") gluesTo = null;
    if (piece.kind === "separator") {
      if (awaitsTarget) return null;
      parts.push(emptyPart());
      gluesTo = null;
    }
    if (piece.kind === "redirect" || piece.kind === "duplicate") {
      if (awaitsTarget || gluesTo === "targets" || gluesTo === "closed") return null;
      const before =
        gluesTo === "words" ? gluedBefore(pieces, at, part.words.at(-1) ?? "") : "word";
      if (before === null) return null;
      if (before === "descriptor") part.words.pop();
      awaitsTarget = piece.kind === "redirect";
      if (piece.kind === "duplicate") part.targets.push(piece.text);
      gluesTo = piece.kind === "duplicate" ? "closed" : null;
    }
    if (piece.kind !== "word") continue;
    if (gluesTo === "closed") return null;
    if (piece.plain && EXPANDS.test(piece.text)) part.expands = true;
    const into: keyof Part = awaitsTarget ? "targets" : (gluesTo ?? "words");
    const list = part[into];
    if (gluesTo === null) list.push(piece.text);
    else list.push(`${list.pop() ?? ""}${piece.text}`);
    awaitsTarget = false;
    gluesTo = into;
  }
  return awaitsTarget ? null : parts;
}

/** LIVE-4: a part is on the quick list, and expands `$?` (a single-quoted one counts too) only in an `echo`. */
function quickPart(part: Part): boolean {
  const [first, ...args] = part.words;
  const test = first !== undefined && Object.hasOwn(QUICK, first) ? QUICK[first] : undefined;
  const statusFits =
    first === READS_STATUS ||
    ![...part.words, ...part.targets].some((word) => word.includes(STATUS));
  return statusFits && (test?.(args, part) ?? false);
}

/** LIVE-4: every part has a program on the quick list. */
const quickParts = (parts: readonly Part[]): boolean => parts.every(quickPart);

/** The script as the parts the shell builds; null when it is not made only of the pieces a quick command is made of. */
function partsIn(script: string): Part[] | null {
  const pieces = piecesOf(script);
  return pieces === null ? null : partsOf(pieces);
}

/** LIVE-4: the script, read only from the pieces a quick command is made of, is parts that are each quick. */
function readsQuick(script: string): boolean {
  const parts = partsIn(script);
  return parts !== null && quickParts(parts);
}

const RUN_PREFIX = "bb undershell run -- ";

/** The suggested form's one word: single-quoted parts and `\'`, as `singleQuoted` writes it. */
const SINGLE_QUOTED_START = /^(?:'[^']*'|\\')+/;

/**
 * LIVE-4: the longest command the check reads (approved by the user on
 * 2026-12-13). A longer one is never quick, unless it is the run the hook
 * gave for one, which is found with one pass of plain patterns, so the
 * agent is never denied in a loop (LIVE-3).
 */
const QUICK_MAX = 4_000;

/** LIVE-3, LIVE-4: the script the check reads: the command trimmed, out of Codex's `<shell> -lc` wrapper when it expands nothing. */
function scriptOf(command: string): string {
  const trimmed = command.trim();
  return literalShellScript(trimmed) ?? trimmed;
}

/** LIVE-3, LIVE-7: the suggested run at a command's start, as the shell builds it. */
export interface SuggestedRun {
  /** What `run` gets: its one single-quoted word, read. */
  command: string;
  /** What follows the run is nothing, or a separator and then parts that are each quick. */
  quickRest: boolean;
}

/**
 * LIVE-3, LIVE-7, LIVE-13: the command, bare or in Codex's `<shell> -lc`
 * wrapper, starts with the suggested run, `bb undershell run -- '<command>'`,
 * and nothing glued to or after its word gives `run` another word (`'x'y`,
 * `'x' 'y'`, `'x' --flag`); the run's own redirections (`2>&1`) may follow.
 * Null for any other command, and for one whose rest is longer than the check
 * reads. The hook and Commands both read the run with it.
 */
export function suggestedRun(command: string): SuggestedRun | null {
  const script = scriptOf(command);
  if (!script.startsWith(RUN_PREFIX)) return null;
  const word = SINGLE_QUOTED_START.exec(script.slice(RUN_PREFIX.length))?.[0];
  if (word === undefined) return null;
  const [first, ...after] = restParts(script.slice(RUN_PREFIX.length + word.length)) ?? [];
  if (first === undefined || first.words.length > 0) return null;
  return {
    command: singleQuotedWord(word) ?? word,
    quickRest: first.targets.length === 0 && quickParts(after),
  };
}

/**
 * LIVE-3: the parts of what follows the suggested run's word; null when a word
 * is glued to it (the same word to the shell), when it is longer than the
 * check reads, or when the check can't read it.
 */
function restParts(rest: string): Part[] | null {
  if (rest.length > QUICK_MAX) return null;
  const pieces = piecesOf(rest);
  if (pieces === null || pieces[0]?.kind === "word") return null;
  return partsOf(pieces);
}

/**
 * LIVE-3, LIVE-4: the command is quick: parts that are each on the quick
 * list, or the suggested `run` command followed only by such parts, bare or
 * in Codex's `<shell> -lc` wrapper.
 */
export function isQuick(command: string): boolean {
  const runsQuick = suggestedRun(command)?.quickRest === true;
  if (command.length > QUICK_MAX) return runsQuick;
  return readsQuick(scriptOf(command)) || runsQuick;
}

/**
 * LIVE-3: the exact command the hook gives the agent to run instead, its
 * command single-quoted as one word, so `run` gets it byte for byte from bash,
 * zsh or sh.
 */
export function runCommandFor(command: string): string {
  return `${RUN_PREFIX}${singleQuoted(command)}`;
}

/** bb's longest terminal title, in UTF-16 units as it counts them. */
const TITLE_MAX = 200;

/** The text's longest start of at most `max` UTF-16 units that splits no character. */
function startWithin(text: string, max: number): string {
  let start = "";
  for (const character of text) {
    if (start.length + character.length > max) break;
    start += character;
  }
  return start;
}

/**
 * LIVE-1, LIVE-12: a terminal's title for a command, on one line; a longer
 * one than bb takes is its start and `…`.
 */
export function terminalTitleFor(command: string): string {
  const line = command.replace(/\s+/g, " ").trim();
  return line.length <= TITLE_MAX ? line : `${startWithin(line, TITLE_MAX - 1)}…`;
}

/** LIVE-7: the command a recorded `bb undershell run -- <command>` ran; null for any other, or for more than that call. */
export function routedCommand(recorded: string): string | null {
  if (!recorded.startsWith(RUN_PREFIX)) return null;
  const argument = recorded.slice(RUN_PREFIX.length).trim();
  return argument === "" ? null : cliArgument(argument);
}

/** The deny reason's opening; LIVE-13 knows the hook's denial by it. */
const DENY_OPENING =
  "Undershell runs long commands in a bb terminal, so the user can watch them live. Run this instead: ";

/** LIVE-3, LIVE-13: the deny reason's first line for a command: its opening and the `run` command it gives. */
const denyLead = (command: string): string => `${DENY_OPENING}${runCommandFor(command)}`;

/** LIVE-3: a call the hook never suggests wrapping in another `run`. */
const RUN_CALL = "bb undershell run";

/** LIVE-3: the `run` call's words. */
const RUN_WORDS = RUN_CALL.split(" ");

/** The words hold the `run` call's words in a row. */
const holdsRunWords = (words: readonly string[]): boolean =>
  words.some((_, at) => RUN_WORDS.every((word, offset) => words[at + offset] === word));

/** The words hold the `run` call's words in order, with anything between them. */
const holdsRunWordsInOrder = (words: readonly string[]): boolean =>
  words.reduce((found, word) => found + (word === RUN_WORDS[found] ? 1 : 0), 0) ===
  RUN_WORDS.length;

/**
 * The text's words, loosely: joined lines, quotes, backslashes and `$`
 * dropped, split at blanks, shell operators and braces, so a call inside a
 * quoted script, or with any redirection between its words, counts too.
 */
const looseWords = (text: string): string[] =>
  text
    .replace(/\\\n/g, "")
    .replace(/['"\\$]/g, "")
    .split(/[\s;&|()<>`{},]+/);

/**
 * LIVE-3: the command holds a `run` call. Its words read loosely have
 * `bb undershell run` in a row, or the check reads it (LIVE-4) and some part's
 * words, as the shell builds them, hold the call in a row, or one of its
 * words does read as a command (a script quoted for `bash -lc`). A command
 * the check can't read, such as one with a redirection off its list
 * (`bb >|f undershell run`), holds one when its loose words have `bb`,
 * `undershell` and `run` in order, which errs only towards finding one.
 */
function holdsRunCall(command: string): boolean {
  const loose = looseWords(command);
  const parts = partsIn(command);
  if (parts === null) return holdsRunWordsInOrder(loose);
  return (
    holdsRunWords(loose) ||
    parts.some(
      ({ words, targets }) =>
        holdsRunWords(words) ||
        [...words, ...targets].some((word) => word !== command && holdsRunCall(word)),
    )
  );
}

/** LIVE-2, LIVE-3: the reason's opening for a command: the `run` command to use, and where it runs. */
const runLines = (command: string): readonly string[] => [
  denyLead(command),
  `It runs in this thread's terminal titled "${terminalTitleFor(command)}" and returns the output and exit code when it ends.`,
];

/** LIVE-2, LIVE-3: the reason's opening for a command that holds a `run` call, which no suggested `run` wraps. */
const SPLIT_LINES: readonly string[] = [
  `Undershell runs long commands in a bb terminal, so the user can watch them live. This command may hold a ${RUN_CALL}, and the hook never wraps one in another: run each ${RUN_CALL} call as its own command, and the rest through ${RUN_PREFIX}'<the rest>'.`,
  "Each runs in this thread's terminal titled with its command and returns the output and exit code when it ends.",
];

/** What the hook tells the agent (LIVE-2, LIVE-3, LIVE-16). */
function denyReason(command: string): string {
  return [
    ...(holdsRunCall(command) ? SPLIT_LINES : runLines(command)),
    "If your wait is cut off (a tool timeout), the command keeps running in that terminal; give the Bash tool a longer timeout for a long command.",
    "If another hook or a permission rule blocked this command, that block stands: do not run it through bb undershell run.",
  ].join("\n");
}

/**
 * LIVE-13: the recorded output is the hook's deny reason for the command: its
 * first line, after at most a prefix the agent adds (Claude Code's
 * `PreToolUse:Bash hook error: `), is the reason's opening and the `run`
 * command it gives for exactly this command.
 */
export function isDenyReason(output: string, command: string): boolean {
  const lead = denyLead(commandToRun(command));
  const at = output.indexOf(lead);
  if (at < 0 || output.slice(0, at).includes("\n")) return false;
  const after = output.charAt(at + lead.length);
  return after === "" || after === "\n";
}

export interface HookDenial {
  hookSpecificOutput: {
    hookEventName: "PreToolUse";
    permissionDecision: "deny";
    permissionDecisionReason: string;
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The Bash command in the hook's input, as the agent's shell gets it; null when there is none. */
function commandIn(input: string): string | null {
  try {
    const data: unknown = JSON.parse(input);
    const toolInput = isObject(data) ? data.tool_input : null;
    const command = isObject(toolInput) ? toolInput.command : null;
    return typeof command === "string" ? command : null;
  } catch {
    return null;
  }
}

/**
 * LIVE-3: whether the command is left to run as it is: when it is quick. A
 * part that goes through `bb undershell` is quick by its first word (LIVE-4),
 * so it lets only itself run, never the parts around it.
 */
const letsRun = (command: string): boolean => isQuick(command);

/**
 * LIVE-3: what the denial gives `run`: the script inside Codex's
 * `<shell> -lc '…'` wrapper, which the shell passes on as written, else the
 * command whole, a double-quoted wrapper too, so `run` gets byte for byte
 * what the agent's shell would have run, with nothing decoded.
 */
export const commandToRun = (command: string): string =>
  singleQuotedShellScript(command.trim()) ?? command;

/** LIVE-14: reads the calling thread's `executionOptions.permissionMode`; null when bb has none. */
export type PermissionModeOf = (threadId: string) => Promise<string | null>;

/** LIVE-14: the only mode whose agent shell runs unsandboxed, so the only one a command is redirected in. */
const UNSANDBOXED_MODE = "full";

/** LIVE-14, LIVE-17: the thread runs unsandboxed; false when its mode is anything else or can't be read. */
export async function runsUnsandboxed(
  threadId: string,
  modeOf: PermissionModeOf,
): Promise<boolean> {
  const mode = await modeOf(threadId).catch(() => null);
  return mode === UNSANDBOXED_MODE;
}

/** LIVE-17: what `run` and `up` say when they start nothing in a sandboxed thread. */
export const SANDBOXED = {
  run: "This thread's shell is sandboxed, and a bb terminal runs outside the sandbox, so run started nothing. Run the command directly in your own shell. (Live output needs the thread in Full Access.)\n",
  up: "This thread's shell is sandboxed, and a bb terminal runs outside the sandbox, so up started nothing. Start the server directly, detached, labelled with the agent service record (the undershell skill says how). (Live output needs the thread in Full Access.)\n",
} as const;

/**
 * LIVE-3, LIVE-14: the hook's answer to a `PreToolUse` Bash call, the same
 * for Claude Code and Codex: a denial that gives the `run` command, or null to
 * let the command run unchanged. It never rewrites, and it redirects only in a
 * thread whose shell is unsandboxed, so a sandboxed command stays sandboxed.
 */
export async function hookDecision(
  input: string,
  threadId: string | undefined,
  modeOf: PermissionModeOf,
): Promise<HookDenial | null> {
  const command = commandIn(input);
  if (!threadId || command === null || letsRun(command)) return null;
  if (!(await runsUnsandboxed(threadId, modeOf))) return null;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: denyReason(commandToRun(command)),
    },
  };
}

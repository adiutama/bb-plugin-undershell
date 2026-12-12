// Which agent commands run live in a bb terminal (ADR 202612120650): the quick
// list a command must be on to stay in the agent's own shell (LIVE-4), the
// `bb undershell run` command the hook redirects the rest to (LIVE-3), and how
// a routed command reads back (LIVE-7). Pure: strings in, plain values out.
import {
  cliArgument,
  literalShellScript,
  singleQuoted,
  singleQuotedShellScript,
} from "./shell-words";

type QuickTest = (args: readonly string[]) => boolean;

const always: QuickTest = () => true;

/** `tail` follows with `-f` or `-F`, alone or in a cluster of short flags, or any `--follow…`. */
const FOLLOWS = /^-[^-\s]*[fF]|^--follow(?:=|$)/;

/** What bash expands in a word after the check: braces, globs, a leading tilde. */
const EXPANDS = /[{}*?[]|^~/;

/** LIVE-4: a test that reads the arguments holds only when bash passes them on as written. */
const asWritten =
  (test: QuickTest): QuickTest =>
  (args) =>
    !args.some((arg) => EXPANDS.test(arg)) && test(args);

const QUICK_GIT: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "branch",
  "rev-parse",
]);

/** LIVE-4: git's subcommand, after `-C <folder>` when the call starts with that. */
const gitSubcommand = (args: readonly string[]): string | undefined =>
  args[0] === "-C" ? args[2] : args[0];

/** LIVE-4: the quick list, by first word; the test reads the words after it. */
const QUICK: Readonly<Record<string, QuickTest>> = {
  ls: always,
  cat: always,
  head: always,
  tail: asWritten((args) => !args.some((arg) => FOLLOWS.test(arg))),
  wc: always,
  grep: always,
  rg: always,
  find: always,
  sed: asWritten((args) => args.includes("-n")),
  pwd: always,
  echo: always,
  printf: always,
  which: always,
  bb: always,
  cd: always,
  git: asWritten((args) => QUICK_GIT.has(gitSubcommand(args) ?? "")),
};

/** LIVE-4: the last exit code, the one expansion a quick command may hold, and only in this program's part. */
const STATUS = "$?";
const READS_STATUS = "echo";

/** What a quick command is made of (LIVE-4): each piece is a blank, a separator, or (part of) a word. */
type PieceKind = "blank" | "separator" | "word";

/**
 * LIVE-4: the only pieces a quick command may be made of, tried in this order
 * at each place: blanks; a pipe, `;`, `&&`, `||`, a line break or `&` between
 * parts; single-quoted text with no line break; double-quoted text with no
 * `$` but `$?`, backtick, backslash or line break; and plain characters and
 * `$?`, with `<`, `>` and `&` only as redirections. Anything else (any other
 * `$`, backtick, backslash, parenthesis, `<(` or `>(`, a quote left open)
 * makes the command not quick.
 */
const PIECES: readonly { kind: PieceKind; pattern: RegExp }[] = [
  { kind: "blank", pattern: /[ \t]+/y },
  { kind: "separator", pattern: /\|\||&&|\||;|\n|&(?!>)/y },
  { kind: "word", pattern: /'([^'\n]*)'/y },
  { kind: "word", pattern: /"((?:[^"$`\\\n]|\$\?)*)"/y },
  {
    kind: "word",
    pattern: /((?:[\p{L}\p{N}_./:=@%+,*?~^[\]{}!#-]|[<>](?!\()&?|&>|\$\?)+)/uy,
  },
];

interface Piece {
  kind: PieceKind;
  /** A word piece's text, its quotes dropped. */
  text: string;
  length: number;
}

/** The piece at `at`; null when nothing a quick command is made of starts there. */
function pieceAt(command: string, at: number): Piece | null {
  for (const { kind, pattern } of PIECES) {
    pattern.lastIndex = at;
    const found = pattern.exec(command);
    if (found) return { kind, text: found[1] ?? found[0], length: found[0].length };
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

/** The parts the separators split the pieces into, each as its words; word pieces with no blank between them are one word. */
function partsOf(pieces: readonly Piece[]): string[][] {
  const parts: string[][] = [[]];
  pieces.forEach((piece, at) => {
    const words = parts.at(-1) ?? [];
    if (piece.kind === "separator") parts.push([]);
    if (piece.kind !== "word") return;
    if (pieces[at - 1]?.kind === "word") words.push(`${words.pop() ?? ""}${piece.text}`);
    else words.push(piece.text);
  });
  return parts;
}

/** LIVE-4: a part is on the quick list, and expands `$?` (a single-quoted one counts too) only in an `echo`. */
function quickPart(words: readonly string[]): boolean {
  const [first, ...args] = words;
  const test = first === undefined ? undefined : QUICK[first];
  const statusFits = first === READS_STATUS || !words.some((word) => word.includes(STATUS));
  return statusFits && (test?.(args) ?? false);
}

/** LIVE-4: every part is there and on the quick list. */
const quickParts = (parts: readonly string[][]): boolean =>
  parts.every((words) => words.length > 0 && quickPart(words));

/** LIVE-4: the script, read only from the pieces a quick command is made of, is parts that are each quick. */
function readsQuick(script: string): boolean {
  const pieces = piecesOf(script);
  return pieces !== null && quickParts(partsOf(pieces));
}

const RUN_PREFIX = "bb undershell run -- ";

/** The suggested form's one word: single-quoted parts and `\'`, as `singleQuoted` writes it. */
const SINGLE_QUOTED_START = /^(?:'[^']*'|\\')+/;

/** LIVE-3: what follows `bb undershell run -- '<command>'` at the script's start; null when it doesn't start so. */
function afterSuggestedRun(script: string): string | null {
  if (!script.startsWith(RUN_PREFIX)) return null;
  const word = SINGLE_QUOTED_START.exec(script.slice(RUN_PREFIX.length));
  return word ? script.slice(RUN_PREFIX.length + word[0].length) : null;
}

/** LIVE-3: what follows the suggested run is nothing, or a separator and then parts that are each quick. */
function followsQuick(rest: string): boolean {
  const pieces = piecesOf(rest);
  if (pieces === null) return false;
  const [first, ...parts] = partsOf(pieces);
  return first?.length === 0 && quickParts(parts);
}

/**
 * LIVE-3, LIVE-4: the command is quick: parts that are each on the quick
 * list, or the suggested `run` command followed only by such parts, bare or
 * in Codex's `<shell> -lc` wrapper.
 */
export function isQuick(command: string): boolean {
  const trimmed = command.trim();
  const script = literalShellScript(trimmed) ?? trimmed;
  const afterRun = afterSuggestedRun(script);
  return readsQuick(script) || (afterRun !== null && followsQuick(afterRun));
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

/** LIVE-2, LIVE-3: the reason's opening for a command: the `run` command to use, and where it runs. */
const runLines = (command: string): readonly string[] => [
  denyLead(command),
  `It runs in this thread's terminal titled "${terminalTitleFor(command)}" and returns the output and exit code when it ends.`,
];

/** LIVE-2, LIVE-3: the reason's opening for a command that holds a `run` call, which no suggested `run` wraps. */
const SPLIT_LINES: readonly string[] = [
  `Undershell runs long commands in a bb terminal, so the user can watch them live. This command already holds a ${RUN_CALL}, and the hook never wraps one in another: run each ${RUN_CALL} call as its own command, and the rest through ${RUN_PREFIX}'<the rest>'.`,
  "Each runs in this thread's terminal titled with its command and returns the output and exit code when it ends.",
];

/** What the hook tells the agent (LIVE-2, LIVE-3, LIVE-16). */
function denyReason(command: string): string {
  return [
    ...(command.includes(RUN_CALL) ? SPLIT_LINES : runLines(command)),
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

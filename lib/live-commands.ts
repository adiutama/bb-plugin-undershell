// Which agent commands run live in a bb terminal (ADR 202612120650): the quick
// list a command must be on to stay in the agent's own shell (LIVE-4), the
// `bb undershell run` command the hook redirects the rest to (LIVE-3), and how
// a routed command reads back (LIVE-7). Pure: strings in, plain values out.
import { cliArgument, shellArgument, unwrapShell } from "./shell-words";

type QuickTest = (args: readonly string[]) => boolean;

const always: QuickTest = () => true;

/** `tail` follows with `-f` or `-F`, alone or in a cluster of short flags, or any `--follow…`. */
const FOLLOWS = /^-[^-\s]*[fF]|^--follow(?:=|$)/;

const QUICK_GIT: ReadonlySet<string> = new Set([
  "status",
  "diff",
  "log",
  "show",
  "branch",
  "rev-parse",
]);

/** LIVE-4: the quick list, by first word; the test reads the words after it. */
const QUICK: Readonly<Record<string, QuickTest>> = {
  ls: always,
  cat: always,
  head: always,
  tail: (args) => !args.some((arg) => FOLLOWS.test(arg)),
  wc: always,
  grep: always,
  rg: always,
  find: always,
  sed: (args) => args.includes("-n"),
  pwd: always,
  echo: always,
  which: always,
  bb: always,
  git: (args) => QUICK_GIT.has(args[0] ?? ""),
};

/**
 * What separates a command's parts, outside quotes: a pipe, `;`, `&&`, `||`,
 * a line break, or `&` sending a part to the background (not `2>&1` or `&>`).
 */
const SEPARATOR = /\|\||&&|\||;|\n|(?<![<>])&(?!>)/y;

/** The separator starting at `at`, else null. */
function separatorAt(command: string, at: number): string | null {
  SEPARATOR.lastIndex = at;
  return SEPARATOR.exec(command)?.[0] ?? null;
}

/** Command and process substitution run a command inside a word, out of the quick list's sight. */
const SUBSTITUTION = /\$\(|`|[<>]\(/;

const QUOTES: Readonly<Record<string, string>> = { "'": "'", '"': '"' };

/** What a backslash escapes inside double quotes; before anything else it stays as written. */
const DOUBLE_QUOTE_ESCAPES: ReadonlySet<string> = new Set(["\\", '"', "$", "`", "\n"]);

/** The text a backslash at `at` stands for, inside `quote` (null outside quotes), and how many characters it takes. */
function escapeAt(command: string, at: number, quote: string | null) {
  const next = command.charAt(at + 1);
  const escapes = quote === null || (quote === '"' && DOUBLE_QUOTE_ESCAPES.has(next));
  return escapes ? { text: next, length: 2 } : { text: "\\", length: 1 };
}

/**
 * The command's parts and words, split outside quotes; quotes are dropped from
 * the words, and a backslash outside single quotes takes the next character
 * as written.
 */
function commandParts(command: string): string[][] {
  const parts: string[][] = [[]];
  let word: string | null = null;
  let quote: string | null = null;
  const endWord = () => {
    if (word !== null) parts.at(-1)?.push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command.charAt(i);
    if (char === "\\" && quote !== "'") {
      const escaped = escapeAt(command, i, quote);
      word = (word ?? "") + escaped.text;
      i += escaped.length - 1;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else word = (word ?? "") + char;
      continue;
    }
    const separator = separatorAt(command, i);
    if (separator) {
      endWord();
      parts.push([]);
      i += separator.length - 1;
    } else if (QUOTES[char]) {
      quote = QUOTES[char] ?? null;
      word = word ?? "";
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endWord();
  return parts;
}

function quickPart(words: readonly string[]): boolean {
  const [first, ...args] = words;
  const test = first === undefined ? undefined : QUICK[first];
  return test?.(args) ?? false;
}

/** LIVE-4: every part of the command is on the quick list, and nothing runs inside a word. */
export function isQuick(command: string): boolean {
  if (SUBSTITUTION.test(command)) return false;
  const parts = commandParts(command);
  return parts.every((words) => words.length > 0 && quickPart(words));
}

const RUN_PREFIX = "bb undershell run -- ";

/** LIVE-3: the exact command the hook gives the agent to run instead. */
export function runCommandFor(command: string): string {
  return `${RUN_PREFIX}${shellArgument(command)}`;
}

/** LIVE-1, LIVE-12: a terminal's title for a command, on one line. */
export function terminalTitleFor(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

/** LIVE-7: the command a recorded `bb undershell run -- <command>` ran; null for any other, or for more than that call. */
export function routedCommand(recorded: string): string | null {
  if (!recorded.startsWith(RUN_PREFIX)) return null;
  const argument = recorded.slice(RUN_PREFIX.length).trim();
  return argument === "" ? null : cliArgument(argument);
}

/** What the hook tells the agent (LIVE-2, LIVE-3, LIVE-16). */
function denyReason(command: string): string {
  const title = terminalTitleFor(command);
  return [
    `Undershell runs long commands in a bb terminal, so the user can watch them live. Run this instead: ${runCommandFor(command)}`,
    `It runs in this thread's terminal titled "${title}" and returns the output and exit code when it ends.`,
    "If your wait is cut off (a tool timeout), the command keeps running in that terminal; give the Bash tool a longer timeout for a long command.",
    "If another hook or a permission rule blocked this command, that block stands: do not run it through bb undershell run.",
  ].join("\n");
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

/** The Bash command in the hook's input, out of Codex's `<shell> -lc` wrapper; null when there is none. */
function commandIn(input: string): string | null {
  try {
    const data: unknown = JSON.parse(input);
    const toolInput = isObject(data) ? data.tool_input : null;
    const command = isObject(toolInput) ? toolInput.command : null;
    return typeof command === "string" ? unwrapShell(command) : null;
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
      permissionDecisionReason: denyReason(command),
    },
  };
}

// `bb undershell run -- <command>` (LIVE-1, LIVE-2, LIVE-11): runs the command
// in a new terminal of the calling thread, so the user sees it live, waits for
// it, and gives the agent its output made compact, and its exit code.
import { spawn } from "node:child_process";
import { terminalTitleFor } from "./live-commands";
import { posixShellArgv, shellWord } from "./shell-words";
import { chunkDecoder, terminalText } from "./terminal-text";

/** LIVE-11: the most of the output the agent gets without an rtk filter. */
export const AGENT_OUTPUT_MAX_BYTES = 64 * 1024;

/** The most of a command's output `run` holds while it waits; older output is dropped. */
const HELD_MAX_CHARS = 4 * 1024 * 1024;

/** LIVE-11: the runners rtk has a filter for, by their words. */
const RTK_FILTERS = [
  { runner: ["vitest"], filter: "vitest" },
  { runner: ["tsc"], filter: "tsc" },
  { runner: ["prettier"], filter: "prettier" },
  { runner: ["pytest"], filter: "pytest" },
  { runner: ["mypy"], filter: "mypy" },
  { runner: ["ruff", "check"], filter: "ruff-check" },
  { runner: ["ruff", "format"], filter: "ruff-format" },
  { runner: ["cargo", "test"], filter: "cargo-test" },
  { runner: ["go", "test"], filter: "go-test" },
  { runner: ["go", "build"], filter: "go-build" },
  { runner: ["ctest"], filter: "ctest" },
  { runner: ["phpunit"], filter: "phpunit" },
  { runner: ["pest"], filter: "pest" },
  { runner: ["phpstan"], filter: "phpstan" },
] as const;

/** LIVE-11: what may come before a runner's name. */
const LAUNCHERS = [["npx"], ["pnpm"], ["npm", "run"], ["bun"]] as const;

const startsWith = (words: readonly string[], prefix: readonly string[]) =>
  prefix.every((word, i) => words[i] === word);

/** The command's words after a launcher, when it has one. */
function runnerWords(command: string): readonly string[] {
  const words = command.trim().split(/\s+/);
  const launcher = LAUNCHERS.find((prefix) => startsWith(words, prefix));
  return launcher ? words.slice(launcher.length) : words;
}

/** LIVE-11: the rtk filter for the command's runner; null when rtk has none. */
export function rtkFilterFor(command: string): string | null {
  const words = runnerWords(command);
  return RTK_FILTERS.find(({ runner }) => startsWith(words, runner))?.filter ?? null;
}

/** LIVE-11: the text's last 64 KB, cut at a character, with a line that says it was cut. */
function lastBytes(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= AGENT_OUTPUT_MAX_BYTES) return text;
  let start = bytes.length - AGENT_OUTPUT_MAX_BYTES;
  // A UTF-8 continuation byte is inside a character: start at the next one.
  while (start < bytes.length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  const tail = bytes.subarray(start).toString("utf8");
  return `[… earlier output cut; the terminal has it all]\n${tail}`;
}

/** rtk's compact output, or null when rtk is missing, has no such filter, or fails. */
export type RtkPipe = (filter: string, input: string) => Promise<string | null>;

/** Runs a command in a shell of its own, its output and errors as one stream. */
export type ShellRun = (
  command: string,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
) => Promise<{ exitCode: number; output: string }>;

/** LIVE-11: the output for the agent: rtk's when the runner has a filter and rtk works, else the tail. */
async function agentOutput(command: string, text: string, rtk: RtkPipe): Promise<string> {
  const filter = rtkFilterFor(command);
  const compact = filter === null ? null : await rtk(filter, text).catch(() => null);
  return compact ?? lastBytes(text);
}

/** What `run` reads of bb's thread terminals: `bb.sdk.terminals`. */
export interface RunTerminals {
  create(args: {
    cols: number;
    rows: number;
    scope: { kind: "thread"; threadId: string };
    start: { mode: "argv"; argv: string[] };
    title: string;
  }): Promise<{ id: string }>;
  output(args: { terminalId: string; sinceSeq?: number; signal?: AbortSignal }): Promise<{
    chunks: { dataBase64: string; seq: number }[];
    nextSeq: number;
    status: string;
    exitCode: number | null;
  }>;
}

export interface RunInput {
  command: string;
  threadId: string | undefined;
  cwd: string | undefined;
  signal: AbortSignal | undefined;
}

export interface RunDeps {
  terminals: RunTerminals;
  rtk: RtkPipe;
  shell: ShellRun;
  pollMs: number;
}

const sleep = (ms: number, signal: AbortSignal | undefined) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** The command as the terminal's shell runs it: in the caller's folder, which the terminal does not start in. */
const inFolder = (command: string, cwd: string | undefined) =>
  cwd ? `cd ${shellWord(cwd)} && ${command}` : command;

/** A terminal's exit code; a terminal that closed with none (closed by hand) counts as failed. */
const EXIT_UNKNOWN = 1;

/** LIVE-1, LIVE-2: waits for the terminal's command, reading its output; stops waiting, and leaves it running, on abort. */
async function waitInTerminal(input: RunInput & { threadId: string }, deps: RunDeps) {
  const { id } = await deps.terminals.create({
    cols: 120,
    rows: 32,
    scope: { kind: "thread", threadId: input.threadId },
    start: { mode: "argv", argv: posixShellArgv(inFolder(input.command, input.cwd)) },
    title: terminalTitleFor(input.command),
  });
  const decode = chunkDecoder();
  let raw = "";
  let sinceSeq = 0;
  while (!input.signal?.aborted) {
    const read = await deps.terminals.output({ terminalId: id, sinceSeq, signal: input.signal });
    raw = (raw + decode(read.chunks)).slice(-HELD_MAX_CHARS);
    sinceSeq = read.nextSeq;
    if (read.status === "exited") return { exitCode: read.exitCode ?? EXIT_UNKNOWN, raw };
    if (read.chunks.length === 0) await sleep(deps.pollMs, input.signal);
  }
  return { exitCode: EXIT_UNKNOWN, raw };
}

/** LIVE-1: runs the command, in the thread's terminal when there is a thread; its exit code and the agent's output. */
export async function runLive(input: RunInput, deps: RunDeps) {
  const { exitCode, raw } = input.threadId
    ? await waitInTerminal({ ...input, threadId: input.threadId }, deps)
    : await deps.shell(input.command, input.cwd, input.signal).then((ran) => ({
        exitCode: ran.exitCode,
        raw: ran.output,
      }));
  const stdout = await agentOutput(input.command, terminalText(raw), deps.rtk);
  return { exitCode, stdout };
}

/** Runs a program with `input` on stdin; its stdout, or null when it is missing or fails. */
function pipeThrough(program: string, args: string[], input: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      output += data;
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 && output !== "" ? output : null));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** LIVE-11: `rtk pipe -f <filter>`, when rtk is on PATH. */
export const rtkPipe: RtkPipe = (filter, input) =>
  pipeThrough("rtk", ["pipe", "-f", filter], input);

/** LIVE-1: the command in `sh -c`, outside bb. */
export const shellRun: ShellRun = (command, cwd, signal) =>
  new Promise((resolve) => {
    const child = spawn("sh", ["-c", command], { cwd, signal, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const add = (data: string) => {
      output = (output + data).slice(-HELD_MAX_CHARS);
    };
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    child.on("error", (cause) => resolve({ exitCode: 127, output: `${output}${cause.message}\n` }));
    child.on("close", (code) => resolve({ exitCode: code ?? EXIT_UNKNOWN, output }));
  });

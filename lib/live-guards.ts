// The user's other guards, re-checked by `bb undershell run` (LIVE-15, ADR
// 202612120936): the `PreToolUse` Bash hooks of Claude Code's user and project
// settings and of Codex's hooks file, given the inner command as the agent's
// Bash tool input. Only their verdict counts, never their rewrites.
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { type FileHandle, open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HOOK_COMMAND } from "./live-setup";

/** LIVE-15: how long one hook may take before it is stopped; it then does not block. */
export const GUARD_TIMEOUT_MS = 5000;

/** LIVE-15: how long finding the hooks may take; past it, none is replayed, so none blocks. */
export const DISCOVERY_TIMEOUT_MS = 2000;

/** The most of a hook's stdout or stderr that is kept. */
const HELD_MAX_CHARS = 64 * 1024;

/** A hook to run: its shell command, its stdin, and where it runs. */
export interface GuardHook {
  command: string;
  input: string;
  cwd: string | undefined;
  projectDir: string | undefined;
}

/** How a hook ended; null when it could not start or ran out of time. */
export type HookRun = { exitCode: number | null; stdout: string; stderr: string } | null;

export type HookRunner = (hook: GuardHook, timeoutMs: number) => Promise<HookRun>;

/** The settings files whose hooks count, by the folder they are in (LIVE-15). */
const GUARD_FILES = [
  { in: "home", file: ".claude/settings.json" },
  { in: "project", file: ".claude/settings.json" },
  { in: "project", file: ".claude/settings.local.json" },
  { in: "home", file: ".codex/hooks.json" },
] as const;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const array = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Undershell's own hook (LIVE-3), exactly as `setup` installs it, which `run` skips. */
const isOwnHook = (command: string) => command === HOOK_COMMAND;

/** Matchers that match every tool. */
const ANY_TOOL: ReadonlySet<string> = new Set(["", "*"]);

/** A matcher of plain names: `Bash` or `Edit|Write`, matched whole; anything else is a pattern. */
const NAMES = /^[\w|]+$/;

/** Whether a hook group's matcher matches the Bash tool, the way both agents read it. */
function matchesBash(matcher: unknown): boolean {
  if (matcher === undefined || (typeof matcher === "string" && ANY_TOOL.has(matcher))) return true;
  if (typeof matcher !== "string") return false;
  if (NAMES.test(matcher)) return matcher.split("|").includes("Bash");
  try {
    return new RegExp(matcher).test("Bash");
  } catch {
    return false;
  }
}

/** The shell commands of a settings object's `PreToolUse` hooks that match Bash, its own left out. */
function bashHookCommands(config: unknown): string[] {
  const groups = array(isObject(config) && isObject(config.hooks) ? config.hooks.PreToolUse : []);
  return groups
    .filter((group): group is Json => isObject(group) && matchesBash(group.matcher))
    .flatMap((group) => array(group.hooks))
    .filter((hook): hook is Json => isObject(hook) && hook.type === "command")
    .map((hook) => hook.command)
    .filter((command): command is string => typeof command === "string" && !isOwnHook(command));
}

/** A settings file's text; null when there is none to read. */
export type SettingsReader = (path: string) => Promise<string | null>;

/**
 * LIVE-15: the text of the regular file at `path`, a symlink followed; null
 * for anything else. It opens without waiting on a FIFO, and checks what it
 * opened before reading it.
 */
export const readSettingsFile: SettingsReader = async (path) => {
  let file: FileHandle | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    return (await file.stat()).isFile() ? await file.readFile("utf8") : null;
  } catch {
    return null;
  } finally {
    await file?.close().catch(() => {});
  }
};

/** The file read as JSON; null when it can't be read or is not JSON. */
async function readJson(path: string, read: SettingsReader): Promise<unknown> {
  try {
    const text = await read(path);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/** The work's result, or `fallback` once `ms` have passed without one. */
async function withinTime<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

/**
 * The project the folder is in, as Claude Code finds its settings: the
 * nearest folder up from it that has a `.claude` folder, short of the home
 * (whose `.claude` holds the user's settings); null when there is none.
 */
async function projectOf(cwd: string | undefined, home: string): Promise<string | null> {
  let folder = cwd;
  while (folder && folder !== home && folder !== dirname(folder)) {
    if (await isFolder(join(folder, ".claude"))) return folder;
    folder = dirname(folder);
  }
  return null;
}

/** LIVE-15: every other Bash hook, in the order the files are listed, each once. */
async function guardCommands(
  home: string,
  project: string | null,
  read: SettingsReader,
): Promise<string[]> {
  const folders = { home, project } as const;
  const configs = await Promise.all(
    GUARD_FILES.map(({ in: base, file }) => {
      const folder = folders[base];
      return folder === null ? null : readJson(join(folder, file), read);
    }),
  );
  return [...new Set(configs.flatMap(bashHookCommands))];
}

/** The input both agents give a `PreToolUse` hook for a Bash call. */
const bashToolInput = (command: string, cwd: string | undefined) =>
  JSON.stringify({
    session_id: "undershell-run",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    cwd: cwd ?? "",
  });

/** The reason a hook said deny in JSON; null when it said anything else. */
function jsonDenial(stdout: string): string | null {
  try {
    const output: unknown = JSON.parse(stdout);
    const specific = isObject(output) ? output.hookSpecificOutput : null;
    if (!isObject(specific) || specific.permissionDecision !== "deny") return null;
    const reason = specific.permissionDecisionReason;
    return typeof reason === "string" && reason !== "" ? reason : "denied";
  } catch {
    return null;
  }
}

/** LIVE-15: the reason the hook denies the command (exit code 2, or deny in JSON); null when it does not. */
function denialOf(run: HookRun): string | null {
  if (run === null) return null;
  if (run.exitCode === 2) return run.stderr.trim() || "blocked";
  return run.exitCode === 0 ? jsonDenial(run.stdout) : null;
}

export interface GuardCheck {
  command: string;
  cwd: string | undefined;
  home: string;
  runHook: HookRunner;
  readSettings: SettingsReader;
}

/** LIVE-15: the hooks to replay and the project they run for, found within DISCOVERY_TIMEOUT_MS; none past it. */
async function discover(check: GuardCheck) {
  const found = async () => {
    const project = await projectOf(check.cwd, check.home);
    return { project, commands: await guardCommands(check.home, project, check.readSettings) };
  };
  return withinTime(found(), DISCOVERY_TIMEOUT_MS, { project: null, commands: [] });
}

/**
 * LIVE-15: why another of the user's Bash hooks denies the command, naming
 * the hook; null when none does. The hooks run at once, each for at most
 * GUARD_TIMEOUT_MS; the first denial, in the files' order, counts.
 */
export async function guardDenial(check: GuardCheck): Promise<string | null> {
  const { project, commands } = await discover(check);
  const input = bashToolInput(check.command, check.cwd);
  const runs = await Promise.all(
    commands.map((command) =>
      check
        .runHook(
          { command, input, cwd: check.cwd, projectDir: project ?? check.cwd },
          GUARD_TIMEOUT_MS,
        )
        .catch(() => null),
    ),
  );
  const denied = runs.findIndex((run) => denialOf(run) !== null);
  if (denied < 0) return null;
  return `A PreToolUse hook blocked this command (${commands[denied]}):\n${denialOf(runs[denied] ?? null)}\n`;
}

/** LIVE-15: runs the hook in `sh -c`, its input on stdin; stops it, and its children, once it runs out of time. */
export const runHookCommand: HookRunner = (hook, timeoutMs) =>
  new Promise((resolve) => {
    const child = spawn("sh", ["-c", hook.command], {
      cwd: hook.cwd,
      detached: true,
      env: { ...process.env, CLAUDE_PROJECT_DIR: hook.projectDir ?? hook.cwd ?? "" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
      resolve(null);
    }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (data: string) => {
      stdout = (stdout + data).slice(0, HELD_MAX_CHARS);
    });
    child.stderr.setEncoding("utf8").on("data", (data: string) => {
      stderr = (stderr + data).slice(0, HELD_MAX_CHARS);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(hook.input);
  });

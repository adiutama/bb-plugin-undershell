// `bb undershell setup` (LIVE-5): adds the hook (LIVE-3) to Claude Code's and
// Codex's user settings as a `PreToolUse` Bash hook, or takes it out, keeping
// everything else in those files. Runs on the server entry, against the
// server user's home.
import { chmod, lstat, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * The hook as both agents run it: outside a bb thread it never calls bb, and
 * when bb fails it exits 0 with nothing printed, which lets the command run.
 */
export const HOOK_COMMAND =
  '[ -z "$BB_THREAD_ID" ] || bb undershell hook --input-stdin 2>/dev/null || true';

/**
 * How long either agent waits for the hook, in seconds (Claude Code's and
 * Codex's `timeout`). A hook that runs out of time does not block the command,
 * so a hung bb CLI costs one Bash call this long instead of stalling it.
 */
export const HOOK_TIMEOUT_SECONDS = 10;

/** Where each agent keeps its user hooks, and how it matches the Bash tool. */
const TARGETS = [
  { agent: "Claude Code", file: ".claude/settings.json", matcher: "Bash" },
  { agent: "Codex", file: ".codex/hooks.json", matcher: "^Bash$" },
] as const;

type Target = (typeof TARGETS)[number];
type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const array = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const isOurs = (hook: unknown) => isObject(hook) && hook.command === HOOK_COMMAND;

const hasOurs = (group: unknown) => isObject(group) && array(group.hooks).some(isOurs);

const groupFor = (target: Target) => ({
  matcher: target.matcher,
  hooks: [{ type: "command", command: HOOK_COMMAND, timeout: HOOK_TIMEOUT_SECONDS }],
});

/** The settings with `PreToolUse` as given; an empty list and an empty `hooks` are left out. */
function withPreToolUse(config: Json, groups: readonly unknown[]): Json {
  const { PreToolUse: _, ...otherEvents } = isObject(config.hooks) ? config.hooks : {};
  const hooks = groups.length > 0 ? { ...otherEvents, PreToolUse: groups } : otherEvents;
  const { hooks: __, ...rest } = config;
  return Object.keys(hooks).length > 0 ? { ...rest, hooks } : rest;
}

const preToolUse = (config: Json) => array(isObject(config.hooks) ? config.hooks.PreToolUse : []);

/** The settings with the hook added as a group of its own; null when it is already there. */
export function addHook(config: Json, target: Target): Json | null {
  const groups = preToolUse(config);
  if (groups.some(hasOurs)) return null;
  return withPreToolUse(config, [...groups, groupFor(target)]);
}

/** The settings without the hook, and without a group left empty by it; null when it is not there. */
export function removeHook(config: Json): Json | null {
  const groups = preToolUse(config);
  if (!groups.some(hasOurs)) return null;
  const kept = groups.flatMap((group) => {
    if (!isObject(group) || !hasOurs(group)) return [group];
    const hooks = array(group.hooks).filter((hook) => !isOurs(hook));
    return hooks.length > 0 ? [{ ...group, hooks }] : [];
  });
  return withPreToolUse(config, kept);
}

export interface SetupOptions {
  home: string;
  remove: boolean;
  dryRun: boolean;
}

type Read = { kind: "missing" } | { kind: "json"; config: Json; mode: number } | { kind: "bad" };

async function readConfig(path: string): Promise<Read> {
  const text = await readFile(path, "utf8").catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return null;
    throw cause;
  });
  if (text === null) return { kind: "missing" };
  try {
    const config: unknown = JSON.parse(text);
    const { mode } = await stat(path);
    return isObject(config) ? { kind: "json", config, mode: mode & 0o777 } : { kind: "bad" };
  } catch {
    return { kind: "bad" };
  }
}

/**
 * The file to read and replace: the target of a symlinked settings file, so
 * the link (a dotfiles one, say) stays; the path itself when nothing is there.
 * A link to a missing file is refused, since replacing it would drop the link.
 */
async function realFile(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    const link = await lstat(path).catch(() => null);
    if (link?.isSymbolicLink()) throw new Error("it is a symlink to a file that is missing");
    return path;
  }
}

/** Replaces the file whole: a temporary file in the same folder, then a rename. */
async function writeConfig(path: string, config: Json, mode: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.undershell-${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

interface Outcome {
  line: string;
  failed: boolean;
}

/** What `setup` does to one file, in the words it prints. */
const VERBS = {
  add: { done: "added the hook", dry: "would add", same: "already set up" },
  remove: { done: "removed the hook", dry: "would remove", same: "not set up" },
} as const;

async function setUpTarget(target: Target, options: SetupOptions): Promise<Outcome> {
  const path = await realFile(join(options.home, target.file));
  const label = `${target.agent} (~/${target.file})`;
  const verbs = VERBS[options.remove ? "remove" : "add"];
  const read = await readConfig(path);
  if (read.kind === "bad") {
    return { line: `${label}: not changed, it is not a JSON object`, failed: true };
  }
  const config = read.kind === "json" ? read.config : {};
  const next = options.remove ? removeHook(config) : addHook(config, target);
  if (next === null) {
    return { line: `${label}: ${verbs.same}`, failed: false };
  }
  if (options.dryRun) {
    return {
      line: `${label}: ${verbs.dry} ${JSON.stringify(groupFor(target), null, 2)}`,
      failed: false,
    };
  }
  await writeConfig(path, next, read.kind === "json" ? read.mode : 0o644);
  const trust =
    !options.remove && target.agent === "Codex"
      ? "\nIn Codex, review and trust the new hook with /hooks before it runs."
      : "";
  return { line: `${label}: ${verbs.done}${trust}`, failed: false };
}

/** LIVE-5: sets up each agent's file, one at a time; a file that fails does not stop the other. */
export async function setUpHooks(options: SetupOptions): Promise<{ text: string; ok: boolean }> {
  const outcomes: Outcome[] = [];
  for (const target of TARGETS) {
    outcomes.push(
      await setUpTarget(target, options).catch((cause: Error) => ({
        line: `${target.agent} (~/${target.file}): not changed, ${cause.message}`,
        failed: true,
      })),
    );
  }
  return {
    text: `${outcomes.map((outcome) => outcome.line).join("\n")}\n`,
    ok: outcomes.every((outcome) => !outcome.failed),
  };
}

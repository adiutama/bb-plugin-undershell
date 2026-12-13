// The calling thread's bb variables, for the command `run` or `up` starts in a
// terminal (LIVE-19): bb gives a thread's terminal only its own variables.
import { withinTime } from "./live-guards";
import { shellWord } from "./shell-words";

/** How long bb has to report them; a slow answer must not hold up the command. */
export const THREAD_LOOKUP_TIMEOUT_MS = 1000;

/** What the variables are read from: `bb.sdk.threads`. */
export interface ContextSdk {
  threads: {
    get(args: { threadId: string }): Promise<{ projectId: string; environmentId: string | null }>;
    storageLocation(args: { threadId: string }): Promise<{ storageRootPath: string }>;
  };
}

/**
 * LIVE-19: the shell line that exports the thread's `BB_THREAD_ID`,
 * `BB_PROJECT_ID`, `BB_ENVIRONMENT_ID` and `BB_THREAD_STORAGE`; one bb can't
 * report, or doesn't in time, is unset.
 */
export async function threadExports(
  sdk: ContextSdk,
  threadId: string,
  timeoutMs = THREAD_LOOKUP_TIMEOUT_MS,
): Promise<string> {
  const [thread, storage] = await Promise.all([
    withinTime(sdk.threads.get({ threadId }), timeoutMs, null).catch(() => null),
    withinTime(sdk.threads.storageLocation({ threadId }), timeoutMs, null).catch(() => null),
  ]);
  const values = [
    ["BB_THREAD_ID", threadId],
    ["BB_PROJECT_ID", thread?.projectId],
    ["BB_ENVIRONMENT_ID", thread?.environmentId],
    ["BB_THREAD_STORAGE", storage?.storageRootPath],
  ] as const;
  const words = values.flatMap(([name, value]) => (value ? [`${name}=${shellWord(value)}`] : []));
  // A missing one is unset, or a value the terminal's shell already had survives.
  const missing = values.flatMap(([name, value]) => (value ? [] : [name]));
  const unset = missing.length > 0 ? `unset ${missing.join(" ")}; ` : "";
  return `${unset}export ${words.join(" ")}`;
}

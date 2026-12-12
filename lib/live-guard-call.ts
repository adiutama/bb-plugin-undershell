// `run` re-checks the user's other guards on the host of the calling thread's
// environment (LIVE-15, ADR 202612121011), through the plugin's host entry, as
// Services scans each host (ADR 202612111332). Whatever fails lets it run.
import { callHost, type HostClient } from "./host-call";
import { DISCOVERY_TIMEOUT_MS, GUARD_TIMEOUT_MS, withinTime } from "./live-guards";

/** How long `run` waits for a host's answer: finding the hooks, running them at once, and the call. */
export const GUARD_CALL_TIMEOUT_MS = DISCOVERY_TIMEOUT_MS + GUARD_TIMEOUT_MS + 3000;

/** What the check reads of bb: the thread's environment, and that environment's host. */
export interface GuardSdk {
  threads: { get(args: { threadId: string }): Promise<{ environmentId: string | null }> };
  environments: { get(args: { environmentId: string }): Promise<{ hostId: string }> };
}

export interface ThreadGuardCheck {
  threadId: string;
  command: string;
  cwd: string | undefined;
}

/** The host of the thread's environment; null when the thread has none. */
async function hostOfThread(sdk: GuardSdk, threadId: string): Promise<string | null> {
  const { environmentId } = await sdk.threads.get({ threadId });
  return environmentId === null ? null : (await sdk.environments.get({ environmentId })).hostId;
}

/**
 * LIVE-15: why another of the user's Bash hooks, on the thread's host, denies
 * the command; null when none does, and when bb or the host can't be asked or
 * doesn't answer in time, so the check never blocks on its own failure. One
 * time limit holds for the whole check: the lookups and the host's answer.
 */
export async function threadGuardDenial(
  sdk: GuardSdk,
  client: HostClient,
  check: ThreadGuardCheck,
  timeoutMs = GUARD_CALL_TIMEOUT_MS,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  try {
    const hostId = await withinTime(hostOfThread(sdk, check.threadId), timeoutMs, null);
    if (hostId === null) return null;
    const input = { command: check.command, cwd: check.cwd ?? null };
    const left = Math.max(deadline - Date.now(), 0);
    return (await callHost(client, hostId, "guards", input, left)).denial;
  } catch {
    return null;
  }
}

// A call to the plugin's host entry on one host (ADR 202612111332) that gives
// up after a time limit, aborting the call, as Services and `run` make it.
import type { ExperimentalHostClient, StandardSchemaV1InferInput } from "@get-bb/plugin-sdk";
import type { HostContract } from "./host-contract";

/** The host entry on each host, as the server reaches it. */
export type HostClient = Pick<ExperimentalHostClient<HostContract>, "call">;

/** Calls `method` on `hostId`'s host entry; rejects once `timeoutMs` pass without an answer. */
export async function callHost<Method extends keyof HostContract & string>(
  client: HostClient,
  hostId: string,
  method: Method,
  input: StandardSchemaV1InferInput<HostContract[Method]["input"]>,
  timeoutMs: number,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`the host didn't answer within ${Math.round(timeoutMs / 1000)} s`);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      client.call(method, input, { hostId, signal: controller.signal, timeoutMs }),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// The plugin's host entry (ADR 202612111332): bb runs it on every host the
// server calls, where it scans, reads and signals through a ProcessHost, the
// real one there or recorded output in tests, and replays the user's other
// hooks for `run` from that host's home (LIVE-15).
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./host-contract";
import { HostScanner } from "./host-scanner";
import { type GuardHost, guardDenial } from "./live-guards";
import type { ProcessHost } from "./processes";

export function createHostEntry(host: ProcessHost, guards: GuardHost) {
  const scanner = new HostScanner(host);
  return experimental_defineHostEntry({
    contract: hostContract,
    handlers: {
      scan: ({ environments }) => scanner.scan(environments),
      plan: ({ pid, startedAt }) => scanner.plan(pid, startedAt),
      stop: ({ pid, startedAt, force, expected }) => scanner.stop(pid, startedAt, force, expected),
      log: ({ pid, startedAt }) => scanner.log(pid, startedAt),
      connect: ({ pid, startedAt }) => scanner.connect(pid, startedAt),
      guards: async ({ command, cwd }) => ({
        denial: await guardDenial({ ...guards, command, cwd: cwd ?? undefined }),
      }),
    },
  });
}

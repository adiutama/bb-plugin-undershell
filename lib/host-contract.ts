// What the server asks each host's host entry (ADR 202612111332): scan that
// host's listening processes for its environments, and read, connect to,
// or signal one it listed; and, for `run`, replay the user's other hooks
// there (LIVE-15, ADR 202612121011). Every check that decides what is read or signalled
// runs on the host (SVC-8, SVC-13, SVC-22, SVC-33).
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  connectSchema,
  expectedSchema,
  hostIdentitySchema,
  hostServiceSchema,
  logSchema,
  stopPlanSchema,
  stopResultSchema,
} from "./services-contract";

/**
 * An environment on the host, by the folder bb gives it and, SVC-2, the ids
 * of its bb terminals.
 */
const hostEnvironmentSchema = z
  .object({ id: z.string(), path: z.string(), terminals: z.array(z.string()).max(10_000) })
  .strict();

export const hostContract = defineRpcContract({
  /** SVC-2, SVC-3, SVC-12, SVC-20, SVC-22, SVC-25 to SVC-27, SVC-33. */
  scan: {
    input: z.object({ environments: z.array(hostEnvironmentSchema).max(10_000) }).strict(),
    output: z.discriminatedUnion("available", [
      z.object({ available: z.literal(false) }),
      z.object({ available: z.literal(true), services: z.array(hostServiceSchema) }),
    ]),
  },
  /** SVC-19: what Stop would signal. */
  plan: { input: hostIdentitySchema, output: stopPlanSchema },
  /** SVC-8, SVC-9, SVC-13, SVC-19: signals, so it is never retried. */
  stop: {
    input: hostIdentitySchema.extend({ force: z.boolean(), expected: expectedSchema }).strict(),
    output: stopResultSchema,
  },
  /** SVC-5, SVC-16. */
  log: { input: hostIdentitySchema, output: logSchema },
  /** SVC-28. */
  connect: { input: hostIdentitySchema, output: connectSchema },
  /** LIVE-15: whether one of the user's other Bash hooks on this host denies the command, and why. */
  guards: {
    input: z
      .object({ command: z.string().max(1_000_000), cwd: z.string().max(4096).nullable() })
      .strict(),
    output: z.object({ denial: z.string().nullable() }).strict(),
  },
});

export type HostContract = typeof hostContract;
export type HostEnvironment = z.infer<typeof hostEnvironmentSchema>;
export type HostScan = z.infer<(typeof hostContract)["scan"]["output"]>;

// The Services page's plugin RPC: what the page asks the server entry, which
// has each host's host entry scan and signal processes there (ADR
// 202610171646, 202612111332). The page imports only the types; the schemas
// run on the server.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/**
 * SVC-25: the set a process belongs to, by its `AGENT_SERVICE_RECORD`. `id`,
 * `title` and `case` come from the record when it is readable (SVC-27); null
 * otherwise. Never a URL or a credential: those are only in
 * `services.connect`, for the selected row.
 */
export const serviceSetSchema = z.object({
  /** The variable's value: the set's identity, readable or not. */
  record: z.string(),
  id: z.string().nullable(),
  title: z.string().nullable(),
  case: z.string().nullable(),
});

/**
 * A process as a host entry lists it (SVC-2, SVC-33): only what bb's and the
 * agent service record's variables say leaves the host, never the rest of
 * its environment.
 */
export const hostServiceSchema = z.object({
  pid: z.number().int(),
  /** SVC-4: its TCP listening ports, ascending. */
  ports: z.array(z.number().int()),
  command: z.string(),
  /** When it started, in ms, to the second (`ps -o lstart`). */
  startedAt: z.number(),
  environmentId: z.string(),
  /** SVC-18: from `BB_THREAD_ID`. */
  threadId: z.string().nullable(),
  /** SVC-5: standard output, when it is a regular file. */
  logPath: z.string().nullable(),
  /**
   * SVC-5: when standard output is a terminal, with the bb terminal's id from
   * `BB_TERMINAL_SESSION_ID`, if it has one; null otherwise.
   */
  terminal: z.object({ sessionId: z.string().nullable() }).nullable(),
  /** SVC-26: from `AGENT_SERVICE_NAME`. */
  name: z.string().nullable(),
  /** SVC-25: null without `AGENT_SERVICE_RECORD`. */
  set: serviceSetSchema.nullable(),
});

/**
 * A listed process. `hostId` with `pid` and `startedAt` is its identity
 * (SVC-8): PIDs repeat across hosts.
 */
export const serviceSchema = hostServiceSchema.extend({
  /** SVC-11: the host it runs on, where its host entry listed it. */
  hostId: z.string(),
  /** SVC-18: the thread's title, when bb knows the thread. */
  threadTitle: z.string().nullable(),
  /** SVC-5: the bb terminal's title, when its output goes to one bb knows. */
  terminalTitle: z.string().nullable(),
});

/** SVC-14: one environment's processes; only environments with some are listed. */
export const serviceGroupSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  environmentId: z.string(),
  /** SVC-14: the name as Services shows it. */
  environmentName: z.string(),
  /** SVC-11: the host the environment is on. */
  hostId: z.string(),
  services: z.array(serviceSchema),
});

/**
 * SVC-6: how a host's ports open: on this host at `127.0.0.1`; on another,
 * through bb's shared-port tunnel for it, as `<label>--<port>.<baseDomain>`;
 * or not at all, with why.
 */
export const portLinkSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("loopback") }),
  z.object({ kind: z.literal("tunnel"), label: z.string(), baseDomain: z.string() }),
  z.object({ kind: z.literal("none"), reason: z.string() }),
]);

/** SVC-11, SVC-32: a host that has environments, and how its scan went. */
export const hostSchema = z.object({
  id: z.string(),
  /** As bb names it; null when bb gives no name. */
  name: z.string().nullable(),
  /** The host bb runs on. */
  local: z.boolean(),
  /**
   * SVC-12: "unavailable" where `lsof` is not; SVC-31: "failed" when its
   * scan failed or timed out, or it is waiting out a backoff.
   */
  scan: z.enum(["listed", "unavailable", "failed"]),
  /** SVC-6: how its ports open. */
  link: portLinkSchema,
});

export const servicesListSchema = z.object({
  /**
   * SVC-11, SVC-32: the hosts that have environments: bb's hosts in bb's
   * order, then any other, in the environments' order.
   */
  hosts: z.array(hostSchema),
  /** SVC-14: in bb's order of projects and environments. */
  groups: z.array(serviceGroupSchema),
  /** Why bb's projects or environments could not be listed, if they could not. */
  error: z.string().nullable(),
});

/** A process on a host, as its host entry knows it (SVC-8, SVC-13). */
export const hostIdentitySchema = z
  .object({ pid: z.number().int(), startedAt: z.number() })
  .strict();

const identitySchema = hostIdentitySchema.extend({ hostId: z.string().min(1) }).strict();

const changedSchema = z.object({ outcome: z.literal("changed") });

export const stopPlanSchema = z.discriminatedUnion("outcome", [
  changedSchema,
  z.object({
    outcome: z.literal("ready"),
    /** SVC-19: the listener's whole process group, or only the listener. */
    scope: z.enum(["group", "process"]),
    /** The process group, or the listener's PID when only it is signalled. */
    target: z.number().int(),
    /** SVC-19: how many processes will be signalled, and what they run. */
    commands: z.array(z.string()),
  }),
]);

/** SVC-19: what the confirmation said; Stop signals nothing else. */
export const expectedSchema = z
  .object({
    scope: z.enum(["group", "process"]),
    target: z.number().int(),
    count: z.number().int(),
  })
  .strict();

/** SVC-28: what the drawer's Connect section shows; full values, masked by the page (SVC-29). */
export const connectSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("ended") }),
  /** No readable record, or no entry with the process's name. */
  z.object({ outcome: z.literal("none") }),
  z.object({
    outcome: z.literal("connect"),
    urls: z.array(z.object({ label: z.string(), url: z.string() })),
    credentials: z.array(
      z.object({
        label: z.string(),
        username: z.string().nullable(),
        secret: z.string().nullable(),
      }),
    ),
  }),
]);

export const stopResultSchema = z.discriminatedUnion("outcome", [
  changedSchema,
  z.object({ outcome: z.literal("signalled"), count: z.number().int() }),
]);

/** SVC-5: the last 64 KB of the process's log file. */
export const logSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("ended") }),
  z.object({ outcome: z.literal("none") }),
  z.object({
    outcome: z.literal("log"),
    path: z.string(),
    text: z.string(),
    /** The file could not be read. */
    error: z.string().nullable(),
  }),
]);

/** SVC-6: where a port of a listed process opens, once bb routes it. */
export const openSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("ended") }),
  z.object({ outcome: z.literal("url"), url: z.string() }),
  z.object({ outcome: z.literal("none"), reason: z.string() }),
]);

export const servicesContract = defineRpcContract({
  "services.list": { input: z.null(), output: servicesListSchema },
  /** SVC-19: what Stop would signal, for its confirmation. */
  "services.plan": { input: identitySchema, output: stopPlanSchema },
  /** SVC-8, SVC-9: SIGTERM, or SIGKILL with `force`, after the identity check. */
  "services.stop": {
    input: identitySchema.extend({ force: z.boolean(), expected: expectedSchema }).strict(),
    output: stopResultSchema,
  },
  /** SVC-5: the last 64 KB of the process's log file. */
  "services.log": { input: identitySchema, output: logSchema },
  /** SVC-6: the URL a listed process's port opens at, routing it through bb's tunnel if needed. */
  "services.open": {
    input: identitySchema.extend({ port: z.number().int().min(1).max(65535) }).strict(),
    output: openSchema,
  },
  /** SVC-28: the selected process's URLs and its set's credentials, read from its record now. */
  "services.connect": { input: identitySchema, output: connectSchema },
});

export type HostService = z.infer<typeof hostServiceSchema>;
export type Service = z.infer<typeof serviceSchema>;
export type PortLink = z.infer<typeof portLinkSchema>;
export type ServiceLog = z.infer<typeof logSchema>;
export type StopResult = z.infer<typeof stopResultSchema>;
export type ServiceSet = z.infer<typeof serviceSetSchema>;
export type Connect = z.infer<typeof connectSchema>;
export type ServiceGroup = z.infer<typeof serviceGroupSchema>;
export type ServiceHost = z.infer<typeof hostSchema>;
export type ServicesList = z.infer<typeof servicesListSchema>;
export type StopPlan = z.infer<typeof stopPlanSchema>;
export type StopExpectation = z.infer<typeof expectedSchema>;
export type ServicesContract = typeof servicesContract;

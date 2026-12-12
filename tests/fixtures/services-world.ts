// A bb with two projects and a machine running the servers the findings
// describe: an agent's detached API server and its launch group, a Postgres
// whose folder is outside every environment, a vite in a bb terminal, one
// started by hand, and processes that belong to no environment.
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { createHostEntry } from "../../lib/host-entry";
import { type GuardHost, readSettingsFile } from "../../lib/live-guards";
import { createPlugin, type LiveOptions } from "../../server";
import { fakeSdk, thread, type World, world } from "./fake-bb";
import { agentEnv, type FakeFile, fakeHost, type Machine, machine } from "./fake-host";

export const WORKTREE = "/Users/me/worktrees/thr-1/repo";

export function servicesWorld(overrides: Partial<World> = {}): World {
  return world({
    projects: [
      { id: "proj_1", name: "kai-platform" },
      { id: "proj_2", name: "undershell" },
    ],
    environments: [
      {
        id: "env_a",
        projectId: "proj_1",
        name: null,
        branchName: "main",
        path: "/Users/me/repo",
        hostId: "host_1",
        status: "ready",
      },
      {
        id: "env_wt",
        projectId: "proj_1",
        name: null,
        branchName: "bb/map-all-page-urls",
        path: WORKTREE,
        hostId: "host_1",
        status: "ready",
      },
      {
        id: "env_remote",
        projectId: "proj_1",
        name: "remote-box",
        branchName: null,
        path: "/home/me/repo",
        hostId: "host_2",
        status: "ready",
      },
      {
        id: "env_b",
        projectId: "proj_2",
        name: null,
        branchName: "main",
        path: "/Users/me/hub",
        hostId: "host_1",
        status: "ready",
      },
    ],
    threads: [
      thread({
        id: "thr_map",
        title: "Map all page URLs",
        environmentId: "env_wt",
        permissionMode: "full",
      }),
    ],
    ...overrides,
  });
}

export function servicesMachine(): Machine {
  return machine(
    [
      // `nohup setsid … npm run dev`: the group's leader is gone.
      {
        pid: 48265,
        pgid: 48263,
        command: "npm run dev",
        cwd: WORKTREE,
        env: agentEnv("env_wt", "thr_map"),
      },
      {
        pid: 48304,
        ppid: 48265,
        pgid: 48263,
        command: "npm exec tsx watch apps/api/src/main.ts",
        cwd: WORKTREE,
        env: agentEnv("env_wt", "thr_map"),
      },
      {
        pid: 48345,
        pgid: 48263,
        start: "Sat Oct 17 20:19:50 2026",
        command: "/usr/local/bin/node apps/api/src/main.ts",
        cwd: WORKTREE,
        stdout: { type: "REG", path: "/Users/me/.agents/app.log" },
        env: agentEnv("env_wt", "thr_map"),
        ports: [55401],
      },
      // Daemonized by pg_ctl; its folder is its data folder.
      {
        pid: 33438,
        command: "/opt/homebrew/bin/postgres -D /Users/me/.agents/pg -p 55400",
        cwd: "/Users/me/.agents/pg",
        stdout: { type: "REG", path: "/Users/me/.agents/pg.log" },
        env: agentEnv("env_wt", "thr_map"),
        ports: [55400],
      },
      // In a bb terminal.
      {
        pid: 51000,
        pgid: 50990,
        tty: "ttys004",
        command: "node node_modules/.bin/vite --port 5174",
        cwd: "/Users/me/hub",
        stdout: { type: "CHR", path: "/dev/ttys004" },
        env: { BB_TERMINAL_SESSION_ID: "term_1", BB_ENVIRONMENT_ID: "env_b" },
        ports: [5174],
      },
      // Started by hand in a folder of the environment, writing to a TTY.
      {
        pid: 51002,
        pgid: 51002,
        start: "Sat Oct 17 23:40:00 2026",
        command: "node node_modules/.bin/vite",
        cwd: "/Users/me/hub/web",
        stdout: { type: "CHR", path: "/dev/ttys003" },
        env: {},
        ports: [5173, 24678],
      },
      // Belongs to no environment.
      { pid: 700, command: "/usr/libexec/rapportd", cwd: "/", env: {}, ports: [7000] },
      // Unix sockets only.
      { pid: 800, command: "node lsp-server.js", cwd: "/Users/me/repo", env: {} },
    ],
    {
      "/Users/me/.agents/app.log": "booting\nlistening on :55401\n",
      "/Users/me/.agents/pg.log": "LOG:  database system is ready to accept connections\n",
    },
  );
}

/**
 * lima-strata (host_2): a Linux host whose agent API server, in env_remote's
 * folder, has the same PID as desk-mac's Postgres, and a secret in its
 * environment.
 */
export function remoteMachine(): Machine {
  const m = machine(
    [
      {
        pid: 33438,
        command: "node server.js",
        cwd: "/home/me/repo",
        stdout: { type: "REG", path: "/home/me/repo/.agents/api.log" },
        env: { ...agentEnv("env_remote", "thr_map"), API_TOKEN: "s3cr3t-token" },
        ports: [8080],
      },
    ],
    { "/home/me/repo/.agents/api.log": "remote api ready\n" },
  );
  m.platform = "linux";
  return m;
}

/** An agent service record's path, as a producer sets `AGENT_SERVICE_RECORD`. */
export const RECORD = "/Users/me/.agents/throwaway-services/20261017-201623-d32d/services.json";

/** The record version 1 describes (throwaway-services `references/record.md`). */
export function recordJson(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    id: "20261017-201623-d32d",
    title: "kai-platform — multi-org access case",
    case: "adi@strata.co.jp is platform admin, writer at Demo AM Co, read-only at Contoso",
    worktree: WORKTREE,
    createdAt: "2026-10-17T20:16:23+09:00",
    credentials: [{ label: "Case login", username: "adi@strata.co.jp", secret: "abcd1234" }],
    services: [
      {
        name: "postgres",
        kind: "postgres 16",
        ports: [55400],
        urls: [
          { label: "Superuser", url: "postgres://postgres@127.0.0.1:55400/kai_platform" },
          { label: "App role", url: "postgres://kai_app:kai_app_dev@127.0.0.1:55400/kai_platform" },
        ],
        log: "/Users/me/.agents/throwaway-services/20261017-201623-d32d/pg.log",
      },
      {
        name: "api",
        kind: "app",
        ports: [55401],
        urls: [{ label: "App", url: "http://127.0.0.1:55401" }],
        log: "/Users/me/.agents/throwaway-services/20261017-201623-d32d/app-kai.log",
      },
    ],
    ...overrides,
  };
}

/** The variables a producer adds to each process it starts. */
export function labels(name: string, record = RECORD): Record<string, string> {
  return { AGENT_SERVICE_RECORD: record, AGENT_SERVICE_NAME: name };
}

/**
 * servicesMachine with its Postgres and API labelled as one set, whose record
 * is `record` (missing when null).
 */
export function labelledMachine(
  record: string | FakeFile | null = JSON.stringify(recordJson()),
): Machine {
  const m = servicesMachine();
  for (const p of m.processes) {
    if ([48265, 48304, 48345].includes(p.pid)) p.env = { ...p.env, ...labels("api") };
    if (p.pid === 33438) p.env = { ...p.env, ...labels("postgres") };
  }
  m.records = record === null ? {} : { [RECORD]: record };
  return m;
}

const disposers: (() => Promise<void>)[] = [];

/** Disposes every server started since the last call. */
export async function disposeServers(): Promise<void> {
  for (const dispose of disposers.splice(0)) await dispose();
}

/** How another host answers its host entry's calls, when it is not a pretend machine. */
export type HostState = Machine | "offline" | "hangs";

export interface ServerOptions {
  /**
   * The other hosts, by id; each host an environment is on that is not here
   * (nor host_1) answers with no servers.
   */
  hosts?: Record<string, HostState>;
  /** `bb.hosts.ensureSharedPortTunnel` by host; host_2 has one unless set. */
  tunnels?: Record<string, { label: string; baseDomain: string }>;
  /** Replaces `bb.hosts.ensureSharedPortTunnel`, for a lookup that throws or waits. */
  ensureTunnel?: (hostId: string) => Promise<{ label: string; baseDomain: string }>;
  /** Awaited before a host entry call is answered, for a call that is still on its way. */
  beforeCall?: (call: { hostId: string; method: string }) => Promise<void> | undefined;
  now?: () => number;
  scanTimeoutMs?: number;
  /** The live-output commands' home, terminals poll and `rtk` (ADR 202612120650). */
  live?: LiveOptions;
  /**
   * Each host's guard replay for `run` (LIVE-15), by id; a host not here reads
   * a home that does not exist, so no hook of the user's ever runs.
   */
  guards?: Record<string, GuardHost>;
}

/** A host's guard replay with no hooks to find: its home does not exist. */
export const NO_GUARDS: GuardHost = {
  home: "/nonexistent/undershell-test-home",
  runHook: async () => {
    throw new Error("no hook should run");
  },
  readSettings: readSettingsFile,
};

/**
 * The plugin's server over `w`, with `m` as host_1 (where bb runs), as the
 * page and the CLI reach it. Each host's calls go through the plugin's real
 * host entry over that host's pretend machine, with the daemon's validation.
 */
export async function startServer(w: World, m: Machine, options: ServerOptions = {}) {
  const bb = fakeSdk(w);
  // Read at each call, so a test can bring a host back.
  const stateOf = (hostId: string): HostState | undefined =>
    hostId === "host_1" ? m : options.hosts?.[hostId];
  const fakes = new Map<string, ReturnType<typeof fakeHost>>();
  const entries = new Map<string, ReturnType<typeof experimental_createHostEntryHarness>>();
  const harnessFor = (hostId: string) => {
    let entry = entries.get(hostId);
    if (!entry) {
      const state = stateOf(hostId) ?? machine([]);
      if (typeof state === "string") throw new Error(`unexpected state ${state}`);
      const fake = fakeHost(state);
      fakes.set(hostId, fake);
      entry = experimental_createHostEntryHarness(
        createHostEntry(fake.host, options.guards?.[hostId] ?? NO_GUARDS),
      );
      entries.set(hostId, entry);
    }
    return entry;
  };
  const { bb: api, harness } = createFakePluginHost({
    pluginId: "undershell",
    sdk: bb.sdk as any,
    sharedPortTunnelIdentities: options.tunnels ?? {
      host_2: { label: "lima-strata-gate", baseDomain: "getbb.app" },
    },
    experimental_callHostRpc: async (call) => {
      // As the host was when the call was sent.
      const state = stateOf(call.hostId);
      const entry = typeof state === "string" ? null : harnessFor(call.hostId);
      await options.beforeCall?.(call);
      if (state === "offline") {
        throw Object.assign(new Error("Host is not connected"), {
          status: 502,
          body: { code: "host_unavailable", retryable: false },
        });
      }
      if (state === "hangs") {
        return new Promise((_, reject) =>
          call.signal?.addEventListener("abort", () => reject(new Error("cancelled"))),
        );
      }
      return entry?.experimental_call(call.method as any, call.input as any);
    },
  });
  if (options.ensureTunnel) api.hosts.ensureSharedPortTunnel = options.ensureTunnel;
  await createPlugin(
    api,
    { now: options.now, scanTimeoutMs: options.scanTimeoutMs },
    {},
    options.live,
  );
  disposers.push(async () => {
    await harness.lifecycle.dispose();
    for (const entry of entries.values()) await entry.experimental_dispose();
  });
  harnessFor("host_1");
  const local = fakes.get("host_1") as ReturnType<typeof fakeHost>;
  const call = (method: string, input: unknown = null) =>
    harness.behavior.callRpc(method, input) as Promise<any>;
  /** The identity a call names a process by: host_1's unless `hostId` says. */
  const id = (pid: number, startedAt: number, hostId = "host_1") => ({ hostId, pid, startedAt });
  return {
    sdk: bb.sdk,
    machine: m,
    kills: local.kills,
    calls: local.calls,
    reads: local.reads,
    /** Another host's pretend machine, once it was asked something. */
    host: (hostId: string) => fakes.get(hostId),
    harness,
    call,
    id,
    runCli: harness.behavior.runCli.bind(harness.behavior),
    /**
     * Stop as the page does: plan, then stop expecting that plan. Without a
     * plan (the process changed), it expects the listener alone.
     */
    async stop(pid: number, startedAt: number, force: boolean, hostId = "host_1") {
      const plan = await call("services.plan", id(pid, startedAt, hostId));
      const expected =
        plan.outcome === "ready"
          ? { scope: plan.scope, target: plan.target, count: plan.commands.length }
          : { scope: "process", target: pid, count: 1 };
      return call("services.stop", { ...id(pid, startedAt, hostId), force, expected });
    },
  };
}

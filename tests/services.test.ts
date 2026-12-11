import { afterEach, describe, expect, it, vi } from "vitest";
import {
  distinguishingSegment,
  type EnvironmentRecord,
  environmentInfos,
} from "../lib/environments";
import { bbExecutableOf } from "../lib/process-host";
import { parseFiles, parseListeners, parseProcesses } from "../lib/processes";
import { LOG_TAIL_BYTES } from "../lib/services";
import { BB, machine, STARTED_AT } from "./fixtures/fake-host";
import {
  disposeServers,
  remoteMachine,
  servicesMachine,
  servicesWorld,
  startServer,
  WORKTREE,
} from "./fixtures/services-world";

afterEach(disposeServers);

const API_STARTED = Date.parse("Sat Oct 17 20:19:50 2026");

async function listed() {
  const server = await startServer(servicesWorld(), servicesMachine());
  const list = await server.call("services.list");
  return { server, list };
}

const byPid = (list: any, pid: number, hostId = "host_1") =>
  list.groups
    .flatMap((group: any) => group.services)
    .find((service: any) => service.pid === pid && service.hostId === hostId);

const pids = (list: any) =>
  list.groups.flatMap((group: any) => group.services.map((service: any) => service.pid));

describe("services: what is listed", () => {
  it("SVC-2: lists a listener by its BB_ENVIRONMENT_ID, else by the environment folder holding its working folder", async () => {
    const { list } = await listed();
    const wt = list.groups.find((g: any) => g.environmentId === "env_wt");
    // Postgres runs in its data folder, outside every environment: found by its variable.
    expect(wt.services.map((s: any) => s.pid)).toEqual([33438, 48345]);
    // Started by hand, without bb variables: found by its folder, inside the environment's.
    // The vite in a bb terminal: by its variable.
    const hub = list.groups.find((g: any) => g.environmentId === "env_b");
    expect(hub.services.map((s: any) => s.pid)).toEqual([51002, 51000]);
    // In no environment's folder, and no variable: not listed.
    expect(pids(list)).not.toContain(700);
  });

  it("SVC-2: a variable naming an environment bb does not know falls back to the folder", async () => {
    const m = servicesMachine();
    m.processes.push({
      pid: 900,
      command: "python3 -m http.server 8000",
      cwd: "/Users/me/repo/docs",
      env: { BB_ENVIRONMENT_ID: "env_gone", BB_THREAD_ID: "thr_gone" },
      ports: [8000],
    });
    const server = await startServer(servicesWorld(), m);
    const list = await server.call("services.list");
    const main = list.groups.find((g: any) => g.environmentId === "env_a");
    expect(main.services.map((s: any) => s.pid)).toEqual([900]);
  });

  it("SVC-2: when its environment cannot be read, only the folder applies", async () => {
    const m = servicesMachine();
    m.processes.push(
      {
        pid: 901,
        command: "ruby server.rb",
        cwd: `${WORKTREE}/api`,
        env: null,
        ports: [4567],
      },
      { pid: 902, command: "redis-server", cwd: "/opt/redis", env: null, ports: [6379] },
    );
    const server = await startServer(servicesWorld(), m);
    const list = await server.call("services.list");
    const wt = list.groups.find((g: any) => g.environmentId === "env_wt");
    expect(wt.services.map((s: any) => s.pid)).toContain(901);
    expect(pids(list)).not.toContain(902);
  });

  it("SVC-2: reads /proc/<pid>/environ on Linux, and the folder rule where it cannot", async () => {
    const m = servicesMachine();
    m.platform = "linux";
    const server = await startServer(servicesWorld(), m);
    const list = await server.call("services.list");
    expect(pids(list)).toEqual(expect.arrayContaining([33438, 48345, 51002]));
    expect(server.calls.some((call) => call.args[0] === "eww")).toBe(false);
  });

  /** A listener in a bb terminal, run from `cwd` with `env` besides its terminal's id. */
  const inTerminal = (
    pid: number,
    terminalId: string,
    cwd: string,
    env: Record<string, string> = {},
  ) => ({
    pid,
    tty: "ttys009",
    command: `node preview-${pid}.js`,
    cwd,
    stdout: { type: "CHR" as const, path: "/dev/ttys009" },
    env: { ...env, BB_TERMINAL_SESSION_ID: terminalId },
    ports: [pid],
  });
  const STORAGE = "/Users/me/.bb/thread-storage/thr_x/preview";

  it("SVC-2: else a process belongs to the environment of the bb terminal its BB_TERMINAL_SESSION_ID names; the terminal never moves one its variable or folder places", async () => {
    const m = servicesMachine();
    m.processes.push(
      // Outside every folder, no variable: its terminal's environment.
      inTerminal(4500, "term_wt", STORAGE),
      // A variable naming an environment bb doesn't know: still its terminal's.
      inTerminal(4501, "term_wt", STORAGE, { BB_ENVIRONMENT_ID: "env_gone" }),
      // Its folder wins over its terminal.
      inTerminal(4502, "term_wt", "/Users/me/repo/docs"),
      // Its variable wins over its terminal.
      inTerminal(4503, "term_wt", STORAGE, { BB_ENVIRONMENT_ID: "env_b" }),
    );
    const w = servicesWorld({
      terminals: [{ id: "term_wt", title: "preview :4500", environmentId: "env_wt" }],
    });
    const server = await startServer(w, m);
    const list = await server.call("services.list");
    expect([4500, 4501, 4502, 4503].map((pid) => byPid(list, pid)?.environmentId)).toEqual([
      "env_wt",
      "env_wt",
      "env_a",
      "env_b",
    ]);
    const scan = server.harness.experimental_hostRpcCalls.find((c) => c.method === "scan");
    expect((scan?.input as any)?.environments).toContainEqual({
      id: "env_wt",
      path: WORKTREE,
      terminals: ["term_wt"],
    });
    // SVC-8, SVC-13: Stop's checks on the host place it the same way.
    expect(await server.call("services.plan", server.id(4500, STARTED_AT))).toMatchObject({
      outcome: "ready",
      target: 4500,
    });
    // Once bb no longer has the terminal, nothing places it, and Stop finds it changed.
    w.terminals = [];
    const after = await server.call("services.list");
    expect(byPid(after, 4500)).toBeUndefined();
    expect(byPid(after, 4502)?.environmentId).toBe("env_a");
    expect(await server.stop(4500, STARTED_AT, false)).toEqual({ outcome: "changed" });
    expect(server.kills).toEqual([]);
  });

  it("SVC-2: a terminal bb doesn't know, or one in no environment, places nothing", async () => {
    const m = servicesMachine();
    m.processes.push(
      inTerminal(4510, "term_unknown", STORAGE),
      inTerminal(4511, "term_loose", STORAGE),
    );
    const w = servicesWorld({
      terminals: [{ id: "term_loose", title: "scratch", environmentId: null }],
    });
    const server = await startServer(w, m);
    const list = await server.call("services.list");
    expect(pids(list)).not.toContain(4510);
    expect(pids(list)).not.toContain(4511);
  });

  it("SVC-2: a terminal places a process only on its environment's host", async () => {
    const m = servicesMachine();
    // On desk-mac, naming a terminal of lima-strata's environment.
    m.processes.push(inTerminal(4520, "term_r", STORAGE));
    const remote = remoteMachine();
    remote.processes.push({ ...inTerminal(4521, "term_r", "/tmp/preview"), tty: "pts/3" });
    const w = servicesWorld({
      terminals: [{ id: "term_r", title: "remote preview", environmentId: "env_remote" }],
    });
    const server = await startServer(w, m, { hosts: { host_2: remote } });
    const list = await server.call("services.list");
    expect(byPid(list, 4520)).toBeUndefined();
    expect(byPid(list, 4521, "host_2")).toMatchObject({
      environmentId: "env_remote",
      terminalTitle: "remote preview",
    });
  });

  it("SVC-2: when an environment's terminals can't be listed, its scan goes ahead as if no terminal matched", async () => {
    const m = servicesMachine();
    m.processes.push(inTerminal(4530, "term_wt", STORAGE));
    const w = servicesWorld({
      terminals: [{ id: "term_wt", title: "preview", environmentId: "env_wt" }],
    });
    const server = await startServer(w, m);
    const listTerminals = server.sdk.terminals.list;
    const read = listTerminals.getMockImplementation()!;
    listTerminals.mockImplementation(async () => {
      throw new Error("bb is restarting");
    });
    const failed = await server.call("services.list");
    expect(failed.error).toBeNull();
    expect(byPid(failed, 4530)).toBeUndefined();
    expect(pids(failed)).toEqual(expect.arrayContaining([33438, 48345, 51002]));
    listTerminals.mockImplementation(read);
    expect(byPid(await server.call("services.list"), 4530)?.environmentId).toBe("env_wt");
  });

  it("SVC-3: a process is listed whether or not it has a controlling terminal or BB_TERMINAL_SESSION_ID, and its row is the same", async () => {
    const m = servicesMachine();
    m.processes.push(
      // python3 in a bb terminal: Apple-signed, so ps shows no environment; found by its folder.
      {
        pid: 3000,
        pgid: 3000,
        tty: "ttys005",
        command: "/usr/bin/python3 -m http.server 8000",
        cwd: "/Users/me/repo",
        stdout: { type: "CHR", path: "/dev/ttys005" },
        env: null,
        ports: [8000],
      },
      // Started from Terminal.app with an agent's variables, outside every folder.
      {
        pid: 3001,
        tty: "ttys006",
        command: "node g.js",
        cwd: "/tmp",
        env: agentEnv(),
        ports: [3080],
      },
      // Detached, for comparison.
      { pid: 3002, command: "node h.js", cwd: "/Users/me/repo", env: {}, ports: [3090] },
    );
    const server = await startServer(servicesWorld(), m);
    const list = await server.call("services.list");
    // The vite in a bb terminal (BB_TERMINAL_SESSION_ID and a terminal).
    expect(byPid(list, 51000)).toMatchObject({ environmentId: "env_b", ports: [5174] });
    expect(byPid(list, 3000)).toMatchObject({ environmentId: "env_a", ports: [8000] });
    expect(byPid(list, 3001)).toMatchObject({ environmentId: "env_a", threadId: "thr_x" });
    const keys = (pid: number) => Object.keys(byPid(list, pid)).sort();
    expect(keys(3000)).toEqual(keys(3002));
    expect(keys(51000)).toEqual(keys(3002));
  });

  it("SVC-22: bb's own processes are never listed nor signalled: the server, its ancestors, their groups, and bb's executable", async () => {
    const m = servicesMachine();
    m.selfPid = 1500;
    m.processes.push(
      // bb's app, its bridge, and the server running this plugin.
      { pid: 1480, pgid: 1480, command: BB, cwd: "/", env: {} },
      { pid: 1490, ppid: 1480, pgid: 1480, command: `${BB} bb-app-bridge.mjs`, env: {} },
      {
        pid: 1500,
        ppid: 1490,
        pgid: 1480,
        command: `${BB} server/dist/index.js`,
        cwd: "/Users/me",
        env: {},
        ports: [38886],
      },
      // The host daemon, in the same group.
      {
        pid: 1600,
        ppid: 1490,
        pgid: 1480,
        command: `${BB} host-daemon/daemon-bundle.mjs`,
        cwd: "/Users/me",
        env: {},
        ports: [38887],
      },
      // Not bb's executable, but in the ancestors' group.
      {
        pid: 1601,
        ppid: 1480,
        pgid: 1480,
        command: "/Applications/bb.app/Contents/Frameworks/bb Helper.app/Contents/MacOS/bb Helper",
        cwd: "/Users/me",
        env: {},
        ports: [38890],
      },
      // The provider bridge leading an agent's group in the environment's folder.
      {
        pid: 2000,
        ppid: 1600,
        pgid: 2000,
        command: `${BB} provider-bridge.mjs`,
        cwd: "/Users/me/repo",
        env: agentEnv(),
        ports: [38900],
      },
    );
    // An environment at the home folder holds them all.
    const w = servicesWorld();
    w.environments.push({
      id: "env_home",
      projectId: "proj_2",
      name: "home",
      branchName: null,
      path: "/Users/me",
      hostId: "host_1",
      status: "ready",
    });
    const server = await startServer(w, m);
    const list = await server.call("services.list");
    for (const pid of [1480, 1490, 1500, 1600, 1601, 2000]) {
      expect(pids(list)).not.toContain(pid);
      expect(await server.stop(pid, STARTED_AT, true)).toEqual({ outcome: "changed" });
    }
    // What runs at home that is not bb's is still listed.
    expect(pids(list)).toEqual(expect.arrayContaining([33438, 48345, 51002]));
    expect(server.kills).toEqual([]);
  });

  it("SVC-22: bb's executable is the server's own binary, unless that is a plain JavaScript runtime", () => {
    expect(bbExecutableOf("/Applications/bb.app/Contents/MacOS/bb")).toBe(
      "/Applications/bb.app/Contents/MacOS/bb",
    );
    expect(bbExecutableOf("/opt/bb/bb")).toBe("/opt/bb/bb");
    for (const runtime of ["/usr/local/bin/node", "/opt/homebrew/bin/node22", "/usr/bin/bun"]) {
      expect(bbExecutableOf(runtime)).toBeNull();
    }
  });

  it("SVC-22: bb's executable is only a rule when it is bb's own, not a plain Node", async () => {
    const m = servicesMachine();
    m.bbExecutable = null;
    m.processes.push({
      pid: 2100,
      command: "/usr/local/bin/node server.js",
      cwd: "/Users/me/repo",
      env: {},
      ports: [3090],
    });
    const server = await startServer(servicesWorld(), m);
    expect(pids(await server.call("services.list"))).toContain(2100);
  });

  it("SVC-20: a process listening only on Unix sockets is not listed; only TCP listeners are asked for", async () => {
    const { server, list } = await listed();
    expect(pids(list)).not.toContain(800);
    const scan = server.calls.find((call) => call.command === "lsof");
    expect(scan?.args).toEqual(["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]);
  });

  it("SVC-4: each process once, with its ports ascending, its command line, PID, and start time", async () => {
    const { list } = await listed();
    const hub = list.groups.find((g: any) => g.environmentId === "env_b");
    expect(hub.services).toEqual([
      {
        pid: 51002,
        ports: [5173, 24678],
        command: "node node_modules/.bin/vite",
        startedAt: Date.parse("Sat Oct 17 23:40:00 2026"),
        environmentId: "env_b",
        hostId: "host_1",
        threadId: null,
        threadTitle: null,
        logPath: null,
        terminal: { sessionId: null },
        terminalTitle: null,
        name: null,
        set: null,
      },
      expect.objectContaining({ pid: 51000, ports: [5174] }),
    ]);
  });

  it("SVC-18: a process whose BB_THREAD_ID names a thread bb knows carries its title; an unknown thread none", async () => {
    const m = servicesMachine();
    m.processes.push({
      pid: 903,
      command: "node old.js",
      cwd: "/Users/me/repo",
      env: { BB_THREAD_ID: "thr_deleted" },
      ports: [3001],
    });
    const server = await startServer(servicesWorld(), m);
    const list = await server.call("services.list");
    const all = list.groups.flatMap((g: any) => g.services);
    expect(all.find((s: any) => s.pid === 48345)).toMatchObject({
      threadId: "thr_map",
      threadTitle: "Map all page URLs",
    });
    expect(all.find((s: any) => s.pid === 903)).toMatchObject({
      threadId: "thr_deleted",
      threadTitle: null,
    });
  });

  it("SVC-14: groups follow bb's project and environment order, named as bb names them, and only environments with a process", async () => {
    const { list } = await listed();
    expect(list.groups.map((g: any) => [g.projectName, g.environmentName, g.hostId])).toEqual([
      ["kai-platform", "bb/map-all-page-urls", "host_1"],
      ["undershell", "main", "host_1"],
    ]);
  });

  it("SVC-11, SVC-2: every host with environments is scanned by its host entry, this one included, for that host's environments", async () => {
    const server = await startServer(servicesWorld(), servicesMachine(), {
      hosts: { host_2: remoteMachine() },
    });
    const list = await server.call("services.list");
    const scans = server.harness.experimental_hostRpcCalls.filter((c) => c.method === "scan");
    expect(scans.map((c) => [c.hostId, c.input])).toEqual([
      [
        "host_1",
        {
          environments: [
            { id: "env_a", path: "/Users/me/repo", terminals: [] },
            { id: "env_wt", path: WORKTREE, terminals: [] },
            { id: "env_b", path: "/Users/me/hub", terminals: [] },
          ],
        },
      ],
      ["host_2", { environments: [{ id: "env_remote", path: "/home/me/repo", terminals: [] }] }],
    ]);
    // The same PID on two hosts is two processes.
    expect(list.groups.find((g: any) => g.environmentId === "env_remote")).toMatchObject({
      hostId: "host_2",
      services: [{ pid: 33438, hostId: "host_2", ports: [8080], threadTitle: "Map all page URLs" }],
    });
    expect(byPid(list, 33438)).toMatchObject({ hostId: "host_1" });
    expect(list.hosts.map((h: any) => [h.id, h.scan])).toEqual([
      ["host_1", "listed"],
      ["host_2", "listed"],
    ]);
  });

  it("SVC-11, SVC-31: hosts are scanned in parallel, each with its own timeout; one that hangs fails alone", async () => {
    const server = await startServer(servicesWorld(), servicesMachine(), {
      hosts: { host_2: "hangs" },
      scanTimeoutMs: 50,
    });
    const started = Date.now();
    const list = await server.call("services.list");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(list.hosts.map((h: any) => [h.id, h.scan])).toEqual([
      ["host_1", "listed"],
      ["host_2", "failed"],
    ]);
    expect(byPid(list, 55401)).toBeUndefined();
    expect(byPid(list, 48345)).toMatchObject({ hostId: "host_1" });
  });

  it("SVC-31: a host that didn't answer is tried again only after a backoff, which doubles; the others keep their rows", async () => {
    let now = 1_000_000;
    const hosts: Record<string, any> = { host_2: "offline" };
    const server = await startServer(servicesWorld(), servicesMachine(), {
      hosts,
      now: () => now,
    });
    const asked = () =>
      server.harness.experimental_hostRpcCalls.filter((c) => c.hostId === "host_2").length;
    const state = async () => {
      const list = await server.call("services.list");
      expect(byPid(list, 48345)).toMatchObject({ hostId: "host_1" });
      return list.hosts.find((h: any) => h.id === "host_2").scan;
    };
    expect(await state()).toBe("failed");
    expect(asked()).toBe(1);
    now += 29_000;
    expect(await state()).toBe("failed");
    expect(asked()).toBe(1);
    now += 2_000;
    expect(await state()).toBe("failed");
    expect(asked()).toBe(2);
    // The second failure waits twice as long.
    now += 31_000;
    await state();
    expect(asked()).toBe(2);
    hosts.host_2 = remoteMachine();
    now += 30_000;
    expect(await state()).toBe("listed");
    expect(asked()).toBe(3);
    expect(await state()).toBe("listed");
    expect(asked()).toBe(4);
  });

  it("SVC-32: the hosts with environments, in bb's order and named as bb names them, then any other; bb's own is marked", async () => {
    const w = servicesWorld({
      hosts: [
        { id: "host_4", name: "spare" },
        { id: "host_3", name: "" },
        { id: "host_2", name: "lima-strata" },
        { id: "host_1", name: "desk-mac" },
      ],
    });
    const env = (id: string, hostId: string) => ({
      id,
      projectId: "proj_2",
      name: id,
      branchName: null,
      path: `/srv/${id}`,
      hostId,
      status: "ready",
    });
    w.environments.push(env("env_far", "host_9"), env("env_three", "host_3"));
    const server = await startServer(w, servicesMachine());
    const list = await server.call("services.list");
    // A host bb gives no name has none; one only an environment names comes last;
    // one without environments is not listed.
    expect(list.hosts.map(({ id, name, local }: any) => ({ id, name, local }))).toEqual([
      { id: "host_3", name: null, local: false },
      { id: "host_2", name: "lima-strata", local: false },
      { id: "host_1", name: "desk-mac", local: true },
      { id: "host_9", name: null, local: false },
    ]);
  });

  it("SVC-32: when bb's hosts cannot be listed, each host with environments is still listed, without a name", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    server.sdk.hosts.list.mockRejectedValue(new Error("offline"));
    const list = await server.call("services.list");
    expect(list.hosts.map(({ id, name, local }: any) => ({ id, name, local }))).toEqual([
      { id: "host_1", name: null, local: true },
      { id: "host_2", name: null, local: false },
    ]);
  });

  it("SVC-11: when bb does not say which host it runs on, every host is still scanned, none marked as bb's", async () => {
    const server = await startServer(servicesWorld({ localHostId: null }), servicesMachine());
    const list = await server.call("services.list");
    expect(list.hosts.map((h: any) => [h.id, h.local, h.scan])).toEqual([
      ["host_1", false, "listed"],
      ["host_2", false, "listed"],
    ]);
    expect(byPid(list, 48345)).toMatchObject({ hostId: "host_1" });
  });

  it("SVC-12: where lsof is not installed on a host, that host says detection is unavailable; the others list", async () => {
    const m = servicesMachine();
    m.lsof = false;
    const server = await startServer(servicesWorld(), m, { hosts: { host_2: remoteMachine() } });
    const list = await server.call("services.list");
    expect(list.hosts.map((h: any) => [h.id, h.name, h.scan])).toEqual([
      ["host_1", "desk-mac", "unavailable"],
      ["host_2", "lima-strata", "listed"],
    ]);
    expect(list.groups.map((g: any) => g.environmentId)).toEqual(["env_remote"]);
  });
});

describe("services: on other hosts", () => {
  async function withRemote(options: Parameters<typeof startServer>[2] = {}) {
    const server = await startServer(servicesWorld(), servicesMachine(), {
      hosts: { host_2: remoteMachine() },
      ...options,
    });
    const list = await server.call("services.list");
    return { server, list };
  }

  it("SVC-8, SVC-13: Stop goes to the process's own host, whose host entry checks and signals it there", async () => {
    const { server } = await withRemote();
    expect(await server.stop(33438, STARTED_AT, false, "host_2")).toEqual({
      outcome: "signalled",
      count: 1,
    });
    expect(server.host("host_2")?.kills).toEqual([{ target: -33438, signal: "SIGTERM" }]);
    // desk-mac's Postgres, with the same PID, is untouched.
    expect(server.kills).toEqual([]);
    const stops = server.harness.experimental_hostRpcCalls.filter((c) => c.method === "stop");
    expect(stops.map((c) => c.hostId)).toEqual(["host_2"]);
  });

  it("SVC-13: a stop names the host it was listed on; a PID that host did not list, or an unscanned host, is never asked to stop", async () => {
    const { server } = await withRemote();
    // host_1's PID 51002 was never listed on host_2.
    expect(
      await server.call("services.stop", {
        hostId: "host_2",
        pid: 51002,
        startedAt: Date.parse("Sat Oct 17 23:40:00 2026"),
        force: true,
        expected: { scope: "process", target: 51002, count: 1 },
      }),
    ).toEqual({ outcome: "changed" });
    // A host that is not scanned is never asked.
    expect(
      await server.call("services.stop", {
        hostId: "host_7",
        pid: 33438,
        startedAt: STARTED_AT,
        force: true,
        expected: { scope: "process", target: 33438, count: 1 },
      }),
    ).toEqual({ outcome: "changed" });
    expect(server.harness.experimental_hostRpcCalls.filter((c) => c.method === "stop")).toEqual([]);
    expect(server.host("host_2")?.kills).toEqual([]);
  });

  it("SVC-5, SVC-33: the log tail is read on the process's host", async () => {
    const { server } = await withRemote();
    expect(await server.call("services.log", server.id(33438, STARTED_AT, "host_2"))).toEqual({
      outcome: "log",
      path: "/home/me/repo/.agents/api.log",
      text: "remote api ready\n",
      error: null,
    });
  });

  it("SVC-3, SVC-5: a server in a terminal on another host is listed, with its bb terminal's title", async () => {
    const remote = remoteMachine();
    remote.processes.push({
      pid: 4400,
      pgid: 4390,
      tty: "pts/1",
      command: "node dev.js",
      cwd: "/home/me/repo",
      stdout: { type: "CHR", path: "/dev/pts/1" },
      env: { BB_TERMINAL_SESSION_ID: "term_r" },
      ports: [4400],
    });
    const server = await startServer(
      servicesWorld({ terminals: [{ id: "term_r", title: "remote dev :4400" }] }),
      servicesMachine(),
      { hosts: { host_2: remote } },
    );
    const list = await server.call("services.list");
    expect(byPid(list, 4400, "host_2")).toMatchObject({
      environmentId: "env_remote",
      terminal: { sessionId: "term_r" },
      terminalTitle: "remote dev :4400",
    });
  });

  it("SVC-33: of a process's environment, only bb's and the agent service variables reach the server", async () => {
    const { server, list } = await withRemote();
    const scans = server.harness.experimental_hostRpcCalls.filter((c) => c.method === "scan");
    expect(scans.length).toBeGreaterThan(0);
    expect(JSON.stringify(list)).not.toContain("s3cr3t-token");
    expect(JSON.stringify(list)).not.toContain("API_TOKEN");
  });

  it("SVC-6: another host's ports open through bb's shared-port tunnel, routed only when opened, and only while listed", async () => {
    const { server, list } = await withRemote();
    expect(list.hosts.find((h: any) => h.id === "host_2").link).toEqual({
      kind: "tunnel",
      label: "lima-strata-gate",
      baseDomain: "getbb.app",
    });
    expect(list.hosts.find((h: any) => h.id === "host_1").link).toEqual({ kind: "loopback" });
    // Listing routes nothing.
    expect(server.harness.sharedPortDeclarations).toEqual([]);
    expect(
      await server.call("services.open", { ...server.id(33438, STARTED_AT, "host_2"), port: 8080 }),
    ).toEqual({ outcome: "url", url: "https://lima-strata-gate--8080.getbb.app" });
    expect(server.harness.sharedPortDeclarations).toEqual([{ hostId: "host_2", ports: [8080] }]);
    // A port the process does not list is not routed.
    expect(
      await server.call("services.open", { ...server.id(33438, STARTED_AT, "host_2"), port: 22 }),
    ).toEqual({ outcome: "ended" });
    // This host's ports open on 127.0.0.1, with nothing routed.
    expect(
      await server.call("services.open", { ...server.id(33438, STARTED_AT), port: 55400 }),
    ).toEqual({ outcome: "url", url: "http://127.0.0.1:55400" });
    expect(server.harness.sharedPortDeclarations).toHaveLength(1);
    // Once the server is gone from the list, its port is no longer routed.
    server.host("host_2")?.host.kill(33438, "SIGKILL");
    await server.call("services.list");
    expect(server.harness.sharedPortDeclarations.at(-1)).toEqual({ hostId: "host_2", ports: [] });
  });

  it("SVC-6: when bb cannot tunnel to a host, its ports do not open, and the list says why", async () => {
    const { server, list } = await withRemote({ tunnels: {} });
    const link = list.hosts.find((h: any) => h.id === "host_2").link;
    expect(link.kind).toBe("none");
    expect(link.reason).toMatch(/^bb can't open this host's ports here: /);
    expect(
      await server.call("services.open", { ...server.id(33438, STARTED_AT, "host_2"), port: 8080 }),
    ).toEqual({ outcome: "none", reason: link.reason });
    expect(server.harness.sharedPortDeclarations).toEqual([]);
  });
  it("SVC-31, SVC-6: a tunnel lookup that throws, at once or later, leaves that host listed with ports that don't open", async () => {
    const fails = (hostId: string) => new Error(`host ${hostId} has no machine credential`);
    const lookups = [
      (hostId: string) => {
        throw fails(hostId);
      },
      async (hostId: string) => {
        throw fails(hostId);
      },
    ];
    for (const ensureTunnel of lookups) {
      const { server, list } = await withRemote({ ensureTunnel });
      expect(list.hosts.map((h: any) => [h.id, h.scan])).toEqual([
        ["host_1", "listed"],
        ["host_2", "listed"],
      ]);
      expect(byPid(list, 33438, "host_2")).toMatchObject({ ports: [8080] });
      const link = list.hosts.find((h: any) => h.id === "host_2").link;
      expect(link).toEqual({
        kind: "none",
        reason: "bb can't open this host's ports here: host host_2 has no machine credential",
      });
      expect(
        await server.call("services.open", {
          ...server.id(33438, STARTED_AT, "host_2"),
          port: 8080,
        }),
      ).toEqual({ outcome: "none", reason: link.reason });
      expect(server.harness.sharedPortDeclarations).toEqual([]);
      await disposeServers();
    }
  });

  it("SVC-6: a host that no longer has environments stops routing what was opened on it, and is not asked about its processes", async () => {
    const w = servicesWorld();
    const server = await startServer(w, servicesMachine(), { hosts: { host_2: remoteMachine() } });
    await server.call("services.list");
    await server.call("services.open", { ...server.id(33438, STARTED_AT, "host_2"), port: 8080 });
    expect(server.harness.sharedPortDeclarations).toEqual([{ hostId: "host_2", ports: [8080] }]);
    // One environment's list scans only its host, and leaves the others' routes.
    await server.runCli(["services", "--environment", "env_a"]);
    expect(server.harness.sharedPortDeclarations).toHaveLength(1);
    w.environments = w.environments.filter((env) => env.hostId !== "host_2");
    const list = await server.call("services.list");
    expect(list.hosts.map((h: any) => h.id)).toEqual(["host_1"]);
    expect(server.harness.sharedPortDeclarations.at(-1)).toEqual({ hostId: "host_2", ports: [] });
    expect(await server.call("services.plan", server.id(33438, STARTED_AT, "host_2"))).toEqual({
      outcome: "changed",
    });
    expect(server.harness.experimental_hostRpcCalls.filter((c) => c.method === "plan")).toEqual([]);
  });

  it("SVC-6: a port its host stops listing while it is being opened is not routed", async () => {
    let now = 1_000_000;
    let slow = false;
    let release: (() => void) | undefined;
    const server = await startServer(servicesWorld(), servicesMachine(), {
      hosts: { host_2: remoteMachine() },
      now: () => now,
      ensureTunnel: async () => {
        if (slow) await new Promise<void>((resolve) => (release = resolve));
        return { label: "lima-strata-gate", baseDomain: "getbb.app" };
      },
    });
    await server.call("services.list");
    // Past the tunnel's reuse, so opening looks it up again.
    now += 600_001;
    slow = true;
    const opening = server.call("services.open", {
      ...server.id(33438, STARTED_AT, "host_2"),
      port: 8080,
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    server.host("host_2")?.host.kill(33438, "SIGKILL");
    const list = await server.call("services.list");
    expect(byPid(list, 33438, "host_2")).toBeUndefined();
    release?.();
    expect(await opening).toEqual({ outcome: "ended" });
    expect(server.harness.sharedPortDeclarations).toEqual([]);
  });

  it("SVC-31: lists that overlap share one scan of a host, so a failure's backoff holds", async () => {
    let now = 1_000_000;
    const hosts: Record<string, any> = { host_2: remoteMachine() };
    let release: (() => void) | undefined;
    const server = await startServer(servicesWorld(), servicesMachine(), {
      hosts,
      now: () => now,
      // host_2's first scan is still on its way.
      beforeCall: (call) =>
        call.hostId === "host_2" && !release
          ? new Promise<void>((resolve) => (release = resolve))
          : undefined,
    });
    const asked = () =>
      server.harness.experimental_hostRpcCalls.filter((c) => c.hostId === "host_2").length;
    const scanOf = (list: any) => list.hosts.find((h: any) => h.id === "host_2").scan;
    const first = server.call("services.list");
    await vi.waitFor(() => expect(release).toBeDefined());
    hosts.host_2 = "offline";
    const second = server.call("services.list");
    release?.();
    expect([scanOf(await first), scanOf(await second)]).toEqual(["listed", "listed"]);
    expect(asked()).toBe(1);
    expect(scanOf(await server.call("services.list"))).toBe("failed");
    expect(asked()).toBe(2);
    now += 29_000;
    expect(scanOf(await server.call("services.list"))).toBe("failed");
    expect(asked()).toBe(2);
  });

  it("SVC-2: a list made after a host's environments changed scans with them, even while a scan for the old ones is on its way", async () => {
    const w = servicesWorld();
    const remote = remoteMachine();
    remote.processes.push({
      pid: 4200,
      command: "node new.js",
      cwd: "/home/me/new",
      env: {},
      ports: [9090],
    });
    let release: (() => void) | undefined;
    const server = await startServer(w, servicesMachine(), {
      hosts: { host_2: remote },
      // host_2's first scan is still on its way.
      beforeCall: (call) =>
        call.hostId === "host_2" && !release
          ? new Promise<void>((resolve) => (release = resolve))
          : undefined,
    });
    const first = server.call("services.list");
    await vi.waitFor(() => expect(release).toBeDefined());
    w.environments.push({
      id: "env_new",
      projectId: "proj_1",
      name: "new-box",
      branchName: null,
      path: "/home/me/new",
      hostId: "host_2",
      status: "ready",
    });
    const cli = server.runCli(["services", "--environment", "env_new"]);
    // The CLI has asked for its scan (its index and host reads are immediate).
    await new Promise((resolve) => setTimeout(resolve, 20));
    release?.();
    await first;
    const listed = await cli;
    expect(listed.stdout).toContain("  :9090  pid 4200");
    const scans = server.harness.experimental_hostRpcCalls.filter(
      (c) => c.hostId === "host_2" && c.method === "scan",
    );
    expect(scans.map((c: any) => c.input.environments.map((env: any) => env.id))).toEqual([
      ["env_remote"],
      ["env_remote", "env_new"],
    ]);
  });

  it("SVC-2, SVC-19: a list whose index arrives after a newer one's never asks the host about the older environments, so Stop's plan follows the newer ones", async () => {
    const remote = (path: string) => ({
      id: "env_remote",
      projectId: "proj_1",
      name: "remote-box",
      branchName: null,
      path,
      hostId: "host_2",
      status: "ready",
    });
    const w = servicesWorld();
    w.environments = [remote("/home/me")];
    const m = machine([
      // The group's leader, only in the older environment's folder.
      { pid: 4300, command: "sh run.sh", cwd: "/home/me/lead", env: { HOME: "/home/me" } },
      {
        pid: 4375,
        pgid: 4300,
        command: "node server.js",
        cwd: "/home/me/repo",
        env: { HOME: "/home/me" },
        ports: [8080],
      },
    ]);
    m.platform = "linux";
    const server = await startServer(w, servicesMachine(), { hosts: { host_2: m } });
    // The older list's index is read now and arrives last.
    const read = server.sdk.environments.list.getMockImplementation()!;
    let late: Promise<void> | null = null;
    let release: (() => void) | undefined;
    server.sdk.environments.list.mockImplementation(async (args) => {
      const waits = late;
      const answer = await read(args);
      if (waits) await waits;
      return answer;
    });
    late = new Promise<void>((resolve) => (release = resolve));
    const older = server.call("services.list");
    // Once per project.
    await vi.waitFor(() => expect(server.sdk.environments.list).toHaveBeenCalledTimes(2));
    late = null;
    w.environments = [remote("/home/me/repo")];
    await server.call("services.list");
    release?.();
    await older;
    const scans = server.harness.experimental_hostRpcCalls.filter(
      (c) => c.hostId === "host_2" && c.method === "scan",
    );
    // Each list scanned; the host was only ever asked about the newer environments.
    expect(scans.map((c: any) => c.input.environments)).toEqual([
      [{ id: "env_remote", path: "/home/me/repo", terminals: [] }],
      [{ id: "env_remote", path: "/home/me/repo", terminals: [] }],
    ]);
    expect(await server.call("services.plan", server.id(4375, STARTED_AT, "host_2"))).toEqual({
      outcome: "ready",
      scope: "process",
      target: 4375,
      commands: ["node server.js"],
    });
  });

  it("SVC-2, SVC-13: a host that loses its environments while its first scan is on its way is not listed by that scan, nor stopped", async () => {
    const w = servicesWorld();
    let release: (() => void) | undefined;
    const server = await startServer(w, servicesMachine(), {
      hosts: { host_2: remoteMachine() },
      beforeCall: (call) =>
        call.hostId === "host_2" && !release
          ? new Promise<void>((resolve) => (release = resolve))
          : undefined,
    });
    const older = server.call("services.list");
    await vi.waitFor(() => expect(release).toBeDefined());
    w.environments = w.environments.filter((env) => env.hostId !== "host_2");
    const newer = await server.call("services.list");
    expect(newer.hosts.map((h: any) => h.id)).toEqual(["host_1"]);
    release?.();
    await older;
    expect(await server.call("services.plan", server.id(33438, STARTED_AT, "host_2"))).toEqual({
      outcome: "changed",
    });
    expect(
      await server.call("services.stop", {
        ...server.id(33438, STARTED_AT, "host_2"),
        force: false,
        expected: { scope: "group", target: 33438, count: 1 },
      }),
    ).toEqual({ outcome: "changed" });
    expect(server.harness.experimental_hostRpcCalls.filter((c) => c.method !== "scan")).toEqual([]);
    expect(server.host("host_2")?.kills).toEqual([]);
  });

  it("SVC-13: a list that finishes after a newer one never brings back a process the newer one dropped", async () => {
    const w = servicesWorld();
    w.environments = w.environments.filter((env) => env.id === "env_remote");
    const server = await startServer(w, servicesMachine(), { hosts: { host_2: remoteMachine() } });
    let release: (() => void) | undefined;
    server.sdk.threads.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ title: "Map all page URLs" } as any);
        }),
    );
    const older = server.call("services.list");
    await vi.waitFor(() => expect(release).toBeDefined());
    server.host("host_2")?.host.kill(33438, "SIGKILL");
    const newer = await server.call("services.list");
    expect(byPid(newer, 33438, "host_2")).toBeUndefined();
    release?.();
    await older;
    expect(await server.call("services.plan", server.id(33438, STARTED_AT, "host_2"))).toEqual({
      outcome: "changed",
    });
    expect(server.harness.experimental_hostRpcCalls.filter((c) => c.method === "plan")).toEqual([]);
  });
});

describe("services: stopping", () => {
  it("SVC-8: re-checks the PID's start time, then sends SIGTERM", async () => {
    const { server } = await listed();
    expect(await server.stop(33438, STARTED_AT, false)).toEqual({ outcome: "signalled", count: 1 });
    // Postgres leads its own group (SVC-19).
    expect(server.kills).toEqual([{ target: -33438, signal: "SIGTERM" }]);
  });

  it("SVC-8: a PID now running something that started at another time is not signalled", async () => {
    const { server } = await listed();
    // The PID was reused after the scan.
    const pg = server.machine.processes.find((p) => p.pid === 33438)!;
    pg.start = "Sun Oct 18 09:00:00 2026";
    expect(await server.stop(33438, STARTED_AT, false)).toEqual({ outcome: "changed" });
    expect(
      await server.call("services.plan", { hostId: "host_1", pid: 33438, startedAt: STARTED_AT }),
    ).toEqual({
      outcome: "changed",
    });
    expect(server.kills).toEqual([]);
  });

  it("SVC-13: a PID the latest scan did not list is never signalled", async () => {
    const { server } = await listed();
    for (const pid of [700, 800, 51000, 48265, 12345]) {
      expect(
        // Even with an expectation that matches what a signal would reach.
        await server.call("services.stop", {
          hostId: "host_1",
          pid,
          startedAt: STARTED_AT,
          force: true,
          expected: { scope: "group", target: pid, count: 1 },
        }),
      ).toEqual({ outcome: "changed" });
    }
    // Listed once, but not by the latest scan.
    server.machine.processes = server.machine.processes.filter((p) => p.pid !== 33438);
    await server.call("services.list");
    server.machine.processes.push({ pid: 33438, command: "postgres", env: {} });
    expect(await server.stop(33438, STARTED_AT, false)).toEqual({ outcome: "changed" });
    expect(server.kills).toEqual([]);
  });

  it("SVC-13: nothing is signalled before a scan has listed it", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    expect(await server.stop(33438, STARTED_AT, false)).toEqual({ outcome: "changed" });
    expect(server.kills).toEqual([]);
  });

  it("SVC-19: a launch whose group leader is gone is stopped as a group, launcher and watcher included", async () => {
    const { server } = await listed();
    expect(
      await server.call("services.plan", { hostId: "host_1", pid: 48345, startedAt: API_STARTED }),
    ).toEqual({
      outcome: "ready",
      scope: "group",
      target: 48263,
      commands: [
        "npm run dev",
        "npm exec tsx watch apps/api/src/main.ts",
        "/usr/local/bin/node apps/api/src/main.ts",
      ],
    });
    expect(await server.stop(48345, API_STARTED, false)).toEqual({
      outcome: "signalled",
      count: 3,
    });
    expect(server.kills).toEqual([{ target: -48263, signal: "SIGTERM" }]);
    expect(server.machine.processes.some((p) => p.pgid === 48263)).toBe(false);
  });

  it("SVC-19: a listener leading its own group signals the group", async () => {
    const { server } = await listed();
    const plan = await server.call("services.plan", {
      hostId: "host_1",
      pid: 51002,
      startedAt: Date.parse("Sat Oct 17 23:40:00 2026"),
    });
    expect(plan).toMatchObject({
      outcome: "ready",
      scope: "group",
      commands: [expect.any(String)],
    });
  });

  it("SVC-19: a server started in a terminal is stopped alone; the terminal's shell and the launcher keep running", async () => {
    const m = servicesMachine();
    const terminal = { BB_TERMINAL_SESSION_ID: "term_1" };
    m.processes.push(
      // A bb terminal's shell, and `pnpm preview` in it, whose job group the server is in.
      {
        pid: 4000,
        pgid: 4000,
        tty: "ttys001",
        command: "/opt/homebrew/bin/fish",
        cwd: "/Users/me/repo",
        env: terminal,
      },
      {
        pid: 4001,
        ppid: 4000,
        pgid: 4001,
        tty: "ttys001",
        command: "pnpm preview",
        cwd: "/Users/me/repo",
        env: terminal,
      },
      {
        pid: 4002,
        ppid: 4001,
        pgid: 4001,
        tty: "ttys001",
        command: "node astro.mjs preview --port 4500",
        cwd: "/Users/me/repo",
        stdout: { type: "CHR", path: "/dev/ttys001" },
        env: terminal,
        ports: [4500],
      },
      // Run straight from a shell: the job's group is the server's own.
      {
        pid: 4101,
        ppid: 4100,
        pgid: 4101,
        tty: "ttys002",
        command: "python3 -m http.server 8000",
        cwd: "/Users/me/repo",
        env: {},
        ports: [8000],
      },
      { pid: 4100, pgid: 4100, tty: "ttys002", command: "-zsh", cwd: "/Users/me/repo", env: {} },
    );
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    for (const [pid, command] of [
      [4002, "node astro.mjs preview --port 4500"],
      [4101, "python3 -m http.server 8000"],
    ] as const) {
      expect(await server.call("services.plan", server.id(pid, STARTED_AT))).toEqual({
        outcome: "ready",
        scope: "process",
        target: pid,
        commands: [command],
      });
      expect(await server.stop(pid, STARTED_AT, false)).toEqual({ outcome: "signalled", count: 1 });
    }
    expect(server.kills).toEqual([
      { target: 4002, signal: "SIGTERM" },
      { target: 4101, signal: "SIGTERM" },
    ]);
    const running = server.machine.processes.map((p) => p.pid);
    expect(running).toEqual(expect.arrayContaining([4000, 4001, 4100]));
    expect(running).not.toContain(4002);
  });

  it("SVC-19: a group whose leader belongs to the same environment is signalled whole", async () => {
    const m = servicesMachine();
    m.processes.push(
      { pid: 960, pgid: 960, command: "zsh -c pnpm dev", env: agentEnv(), cwd: "/tmp" },
      {
        pid: 961,
        pgid: 960,
        command: "node dev.js",
        env: agentEnv(),
        cwd: "/Users/me/repo",
        ports: [3000],
      },
    );
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    expect(
      await server.call("services.plan", { hostId: "host_1", pid: 961, startedAt: STARTED_AT }),
    ).toMatchObject({
      scope: "group",
      commands: ["zsh -c pnpm dev", "node dev.js"],
    });
  });

  it("SVC-19: only the listener when the leader is in another environment, unknown, or a group member has BB_TERMINAL_SESSION_ID", async () => {
    const m = servicesMachine();
    m.processes.push(
      // Leader belongs to another environment.
      { pid: 970, pgid: 970, command: "make dev", cwd: "/Users/me/hub", env: {} },
      { pid: 971, pgid: 970, command: "node a.js", cwd: "/Users/me/repo", env: {}, ports: [3010] },
      // Leader belongs to no environment.
      { pid: 980, pgid: 980, command: "login shell", cwd: "/", env: {} },
      { pid: 981, pgid: 980, command: "node b.js", cwd: "/Users/me/repo", env: {}, ports: [3020] },
      // A member runs in a bb terminal.
      {
        pid: 991,
        pgid: 990,
        command: "node c.js",
        cwd: "/Users/me/repo",
        env: {},
        ports: [3030],
      },
      { pid: 992, pgid: 990, command: "tail -f log", env: { BB_TERMINAL_SESSION_ID: "term_9" } },
    );
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    for (const pid of [971, 981, 991]) {
      expect(
        await server.call("services.plan", { hostId: "host_1", pid, startedAt: STARTED_AT }),
      ).toEqual({
        outcome: "ready",
        scope: "process",
        target: pid,
        commands: [expect.stringMatching(/^node /)],
      });
    }
    expect(await server.stop(991, STARTED_AT, false)).toEqual({ outcome: "signalled", count: 1 });
    expect(server.kills).toEqual([{ target: 991, signal: "SIGTERM" }]);
  });

  it("SVC-19: only the listener when a group member's environment cannot be read, or it has a terminal", async () => {
    const m = servicesMachine();
    m.processes.push(
      // Apple-signed programs hide their environment from ps.
      { pid: 1100, pgid: 1100, command: "/bin/zsh -c make dev", cwd: "/Users/me/repo", env: null },
      {
        pid: 1101,
        pgid: 1100,
        command: "node d.js",
        cwd: "/Users/me/repo",
        env: {},
        ports: [3050],
      },
      // A member with a terminal (a job started from a shell).
      {
        pid: 1201,
        pgid: 1200,
        command: "node e.js",
        cwd: "/Users/me/repo",
        env: {},
        ports: [3060],
      },
      { pid: 1202, pgid: 1200, command: "tail -f x.log", tty: "ttys007", env: {} },
    );
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    for (const pid of [1101, 1201]) {
      expect(
        await server.call("services.plan", { hostId: "host_1", pid, startedAt: STARTED_AT }),
      ).toMatchObject({
        scope: "process",
        target: pid,
      });
    }
    // The launch's own group, every member read: still the whole group.
    expect(
      await server.call("services.plan", { hostId: "host_1", pid: 48345, startedAt: API_STARTED }),
    ).toMatchObject({ scope: "group", target: 48263 });
  });

  it("SVC-19: only the listener when a group member is protected", async () => {
    const m = servicesMachine();
    m.processes.push(
      // The provider bridge, running bb's executable, leads its agent's group.
      { pid: 2000, ppid: 1600, pgid: 2000, command: `${BB} provider-bridge.mjs`, env: agentEnv() },
      {
        pid: 2001,
        ppid: 2000,
        pgid: 2000,
        command: "claude",
        cwd: "/Users/me/repo",
        env: agentEnv(),
      },
      {
        pid: 2002,
        ppid: 2001,
        pgid: 2000,
        command: "node f.js",
        cwd: "/Users/me/repo",
        env: agentEnv(),
        ports: [3070],
      },
    );
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    expect(
      await server.call("services.plan", { hostId: "host_1", pid: 2002, startedAt: STARTED_AT }),
    ).toEqual({
      outcome: "ready",
      scope: "process",
      target: 2002,
      commands: ["node f.js"],
    });
  });

  it("SVC-9: Force stop sends SIGKILL after the same identity check", async () => {
    const m = servicesMachine();
    m.processes.find((p) => p.pid === 33438)!.ignoresTerm = true;
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    await server.stop(33438, STARTED_AT, false);
    await server.call("services.list");
    expect(await server.stop(33438, STARTED_AT, true)).toEqual({ outcome: "signalled", count: 1 });
    expect(server.kills).toEqual([
      { target: -33438, signal: "SIGTERM" },
      { target: -33438, signal: "SIGKILL" },
    ]);
    expect(await server.stop(33438, STARTED_AT + 1000, true)).toEqual({ outcome: "changed" });
  });
});

describe("services: stopping what was confirmed", () => {
  it("SVC-19: when the group changed between the confirmation and Stop, nothing is signalled", async () => {
    const { server } = await listed();
    const plan = await server.call("services.plan", {
      hostId: "host_1",
      pid: 48345,
      startedAt: API_STARTED,
    });
    const expected = { scope: plan.scope, target: plan.target, count: plan.commands.length };
    expect(expected).toEqual({ scope: "group", target: 48263, count: 3 });
    // The watcher started another process in the group meanwhile.
    server.machine.processes.push({ pid: 48373, pgid: 48263, command: "esbuild --service" });
    expect(
      await server.call("services.stop", {
        hostId: "host_1",
        pid: 48345,
        startedAt: API_STARTED,
        force: false,
        expected,
      }),
    ).toEqual({ outcome: "changed" });
    // A member now runs in a bb terminal: only the listener would be signalled.
    server.machine.processes = server.machine.processes.filter((p) => p.pid !== 48373);
    server.machine.processes.find((p) => p.pid === 48304)!.env = {
      BB_TERMINAL_SESSION_ID: "term_2",
    };
    expect(
      await server.call("services.stop", {
        hostId: "host_1",
        pid: 48345,
        startedAt: API_STARTED,
        force: false,
        expected,
      }),
    ).toEqual({ outcome: "changed" });
    expect(server.kills).toEqual([]);
  });

  it("SVC-9: a process sent SIGTERM that closed its port but still runs stays listed and can be force-stopped", async () => {
    const m = servicesMachine();
    const pg = m.processes.find((p) => p.pid === 33438)!;
    pg.ignoresTerm = true;
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    expect(await server.stop(33438, STARTED_AT, false)).toEqual({
      outcome: "signalled",
      count: 1,
    });
    // Shutting down: the port is closed, the process lives on.
    pg.ports = [];
    const list = await server.call("services.list");
    expect(pids(list)).toContain(33438);
    expect(await server.stop(33438, STARTED_AT, true)).toEqual({
      outcome: "signalled",
      count: 1,
    });
    expect(server.kills.at(-1)).toEqual({ target: -33438, signal: "SIGKILL" });
    // Gone: no longer listed, and nothing more is signalled.
    expect(pids(await server.call("services.list"))).not.toContain(33438);
    expect(await server.stop(33438, STARTED_AT, true)).toEqual({ outcome: "changed" });
    expect(server.kills).toHaveLength(2);
  });

  it("SVC-9, SVC-2: a process sent SIGTERM that still listens but is no longer placed is not kept, and Force stop signals nothing", async () => {
    const m = servicesMachine();
    const placedBy = (pid: number, terminalId: string) => ({
      pid,
      tty: "ttys009",
      command: `node preview-${pid}.js`,
      cwd: "/Users/me/.bb/thread-storage/thr_x/preview",
      env: { BB_TERMINAL_SESSION_ID: terminalId },
      ports: [pid],
      ignoresTerm: true,
    });
    m.processes.push(placedBy(4600, "term_a"), placedBy(4601, "term_b"));
    const w = servicesWorld({
      terminals: [
        { id: "term_a", title: "a", environmentId: "env_a" },
        { id: "term_b", title: "b", environmentId: "env_a" },
      ],
    });
    const server = await startServer(w, m);
    await server.call("services.list");
    for (const pid of [4600, 4601]) {
      expect(await server.stop(pid, STARTED_AT, false)).toEqual({ outcome: "signalled", count: 1 });
    }
    // Its terminal is gone: still listening, but nothing places it.
    w.terminals = w.terminals!.filter((t) => t.id !== "term_a");
    const list = await server.call("services.list");
    expect(pids(list)).not.toContain(4600);
    expect(pids(list)).toContain(4601);
    // The terminal list can't be read: as if no terminal matched.
    server.sdk.terminals.list.mockImplementation(async () => {
      throw new Error("bb is restarting");
    });
    expect(pids(await server.call("services.list"))).not.toContain(4601);
    for (const pid of [4600, 4601]) {
      expect(await server.stop(pid, STARTED_AT, true)).toEqual({ outcome: "changed" });
    }
    expect(server.kills).toEqual([
      { target: 4600, signal: "SIGTERM" },
      { target: 4601, signal: "SIGTERM" },
    ]);
  });

  it("SVC-9, SVC-13: a stopped process whose PID now runs something else is not kept nor signalled", async () => {
    const m = servicesMachine();
    m.processes.find((p) => p.pid === 33438)!.ignoresTerm = true;
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    await server.stop(33438, STARTED_AT, false);
    m.processes = m.processes.filter((p) => p.pid !== 33438);
    m.processes.push({ pid: 33438, start: "Sun Oct 18 09:00:00 2026", command: "other", env: {} });
    expect(pids(await server.call("services.list"))).not.toContain(33438);
    expect(await server.stop(33438, STARTED_AT, true)).toEqual({ outcome: "changed" });
    expect(server.kills).toEqual([{ target: -33438, signal: "SIGTERM" }]);
  });
});

describe("services: logs", () => {
  it("SVC-5: reads the last 64 KB of the listed process's log file, starting at a whole line", async () => {
    const m = servicesMachine();
    const line = `${"x".repeat(99)}\n`;
    m.files["/Users/me/.agents/pg.log"] = `${line.repeat(700)}last line\n`;
    const server = await startServer(servicesWorld(), m);
    await server.call("services.list");
    const log = await server.call("services.log", {
      hostId: "host_1",
      pid: 33438,
      startedAt: STARTED_AT,
    });
    expect(log.outcome).toBe("log");
    expect(log.path).toBe("/Users/me/.agents/pg.log");
    expect(log.text.length).toBeLessThanOrEqual(LOG_TAIL_BYTES);
    expect(log.text.startsWith("x")).toBe(true);
    expect(log.text.endsWith("last line\n")).toBe(true);
  });

  it("SVC-5: a process whose standard output is not a regular file has no log", async () => {
    const { server } = await listed();
    expect(
      await server.call("services.log", {
        hostId: "host_1",
        pid: 51002,
        startedAt: Date.parse("Sat Oct 17 23:40:00 2026"),
      }),
    ).toEqual({ outcome: "none" });
  });

  it("SVC-5: a process whose output goes to a terminal carries it, with the bb terminal's title when bb knows it, looked up once per terminal", async () => {
    const m = servicesMachine();
    const inTerminal = (pid: number, terminalId: string) => ({
      pid,
      tty: "ttys008",
      command: `node t${pid}.js`,
      cwd: "/Users/me/repo",
      stdout: { type: "CHR" as const, path: "/dev/ttys008" },
      env: { BB_TERMINAL_SESSION_ID: terminalId },
      ports: [pid],
    });
    m.processes.push(
      inTerminal(3100, "term_gone"),
      inTerminal(3102, "term_throws"),
      // In a bb terminal, but writing to a file: its log, no lookup.
      {
        ...inTerminal(3101, "term_file"),
        stdout: { type: "REG", path: "/Users/me/repo/t.log" },
      },
    );
    const server = await startServer(
      servicesWorld({ terminals: [{ id: "term_1", title: "hub vite :5174" }] }),
      m,
    );
    const get = server.sdk.terminals.get;
    const lookup = get.getMockImplementation()!;
    // A lookup that throws before it returns a promise.
    get.mockImplementation(((args: { terminalId: string }) => {
      if (args.terminalId === "term_throws") throw new Error("not connected");
      return lookup(args);
    }) as typeof lookup);
    await server.call("services.list");
    const list = await server.call("services.list");
    expect(byPid(list, 51000)).toMatchObject({
      terminal: { sessionId: "term_1" },
      terminalTitle: "hub vite :5174",
    });
    // A terminal bb doesn't know, a lookup that fails, or no bb terminal: no title.
    for (const pid of [3100, 3102]) {
      expect(byPid(list, pid)).toMatchObject({
        terminal: { sessionId: expect.any(String) },
        terminalTitle: null,
      });
    }
    expect(byPid(list, 51002)).toMatchObject({
      terminal: { sessionId: null },
      terminalTitle: null,
    });
    expect(byPid(list, 3101)).toMatchObject({
      logPath: "/Users/me/repo/t.log",
      terminal: null,
      terminalTitle: null,
    });
    expect(byPid(list, 33438)).toMatchObject({ terminal: null, terminalTitle: null });
    expect(get.mock.calls.map(([args]) => args.terminalId).sort()).toEqual([
      "term_1",
      "term_gone",
      "term_throws",
    ]);
  });

  it("SVC-16: a process the latest scan no longer lists has ended", async () => {
    const { server } = await listed();
    server.machine.processes = server.machine.processes.filter((p) => p.pid !== 33438);
    await server.call("services.list");
    expect(
      await server.call("services.log", { hostId: "host_1", pid: 33438, startedAt: STARTED_AT }),
    ).toEqual({
      outcome: "ended",
    });
  });
});

describe("services: reading lsof and ps", () => {
  it("SVC-2, SVC-4: parses listeners, processes, and files as lsof and ps print them", () => {
    expect(
      parseListeners("p947\ncrapportd\nf12\nn*:61183\nf13\nn*:61183\nf22\nn127.0.0.1:50480\n"),
    ).toEqual(new Map([[947, new Set([61183, 50480])]]));
    expect(
      parseProcesses(
        "33438     1 33438 ??       Sat Oct 17 20:16:31 2026     /opt/postgres -D /pg\n 7809  7767  7767 ttys001  Thu Oct  1 22:23:04 2026     node x\n 900   899   899 pts/2    Thu Oct  1 22:23:04 2026     vim\n 901     1   901 ?        Thu Oct  1 22:23:04 2026     sshd\n",
      ),
    ).toEqual([
      {
        pid: 33438,
        ppid: 1,
        pgid: 33438,
        tty: null,
        startedAt: Date.parse("Sat Oct 17 20:16:31 2026"),
        command: "/opt/postgres -D /pg",
      },
      {
        pid: 7809,
        ppid: 7767,
        pgid: 7767,
        tty: "ttys001",
        startedAt: Date.parse("Thu Oct 1 22:23:04 2026"),
        command: "node x",
      },
      expect.objectContaining({ pid: 900, tty: "pts/2" }),
      expect.objectContaining({ pid: 901, tty: null }),
    ]);
    expect(
      parseFiles(
        "p33438\nfcwd\ntDIR\nD0x100000f\ni7\nn/pg\nf1\ntREG\nD0x100000f\ni8\nn/pg.log\np48345\nfcwd\ntDIR\nn/wt\nf1\ntCHR\nD0x3000000\ni9\nn/dev/null\n",
      ),
    ).toEqual(
      new Map([
        // The device as fstat gives it, in decimal.
        [
          33438,
          { cwd: "/pg", log: "/pg.log", logFile: { dev: "16777231", ino: "8" }, terminal: false },
        ],
        [48345, { cwd: "/wt", log: null, logFile: null, terminal: false }],
      ]),
    );
  });

  it("SVC-5: standard output is a terminal when lsof names a TTY or a pseudo-terminal; /dev/null and a pipe are not", () => {
    const files = parseFiles(
      [
        "p1\nf1\ntCHR\nD0xb3715b69\ni3689\nn/dev/ttys001",
        "p2\nf1\ntCHR\nD0x88\ni5\nn/dev/pts/2",
        "p3\nf1\ntCHR\nD0x3000000\ni9\nn/dev/null",
        "p4\nf1\ntFIFO\nn->0x1234",
      ].join("\n"),
    );
    expect([1, 2, 3, 4].map((pid) => files.get(pid)?.terminal)).toEqual([true, true, false, false]);
  });
});

function agentEnv() {
  return { BB_ENVIRONMENT_ID: "env_a", BB_THREAD_ID: "thr_x" };
}

describe("services: environment names", () => {
  const env = (
    id: string,
    name: string | null,
    branchName: string | null,
    path: string,
  ): EnvironmentRecord => ({ id, name, branchName, path, hostId: "host_1", status: "ready" });

  it("SVC-14: a unique name stands alone; shared names get the last path segment that differs", () => {
    const names = environmentInfos([
      env("a", null, "main", "/Users/me/repo"),
      env("b", null, "feature/review", "/T/review-pr-CuiApF/repo"),
      env("c", null, "feature/review", "/T/review-pr-Pn4Tl8/repo"),
      env("d", "feature/review", null, "/T/review-pr-BYxDhc/repo"),
      env("e", null, null, "/Users/me/checkouts/scratch"),
    ]).map((info) => info.name);
    expect(names).toEqual([
      "main",
      "feature/review · review-pr-CuiApF",
      "feature/review · review-pr-Pn4Tl8",
      "feature/review · review-pr-BYxDhc",
      "scratch",
    ]);
  });

  it("SVC-14: the differing segment is the last one that differs from every other path", () => {
    expect(distinguishingSegment("/a/x/repo", ["/a/y/repo"])).toBe("x");
    expect(distinguishingSegment("/a/x/one", ["/a/x/two"])).toBe("one");
    // Shorter paths count as differing where they have no segment.
    expect(distinguishingSegment("/deep/a/repo", ["/a/repo"])).toBe("deep");
    // Identical paths have nothing to tell them apart.
    expect(distinguishingSegment("/same/repo", ["/same/repo"])).toBeNull();
    expect(
      environmentInfos([
        env("x", null, "dup", "/same/repo"),
        env("y", null, "dup", "/same/repo"),
      ]).map((info) => info.name),
    ).toEqual(["dup", "dup"]);
  });
});

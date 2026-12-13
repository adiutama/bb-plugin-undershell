// The host entry on its own, as bb's daemon runs it on a host: its scan, and
// the checks it makes before it reads or signals anything (SVC-13, SVC-22,
// SVC-33), over a pretend machine.
import { execFileSync } from "node:child_process";
import { renameSync, statSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostEntry } from "../lib/host-entry";
import { nodeProcessHost } from "../lib/process-host";
import type { ProcessHost } from "../lib/processes";
import { BB, fakeHost, type Machine, machine, START, STARTED_AT } from "./fixtures/fake-host";
import { NO_GUARDS, remoteMachine } from "./fixtures/services-world";

const ENVIRONMENTS = [{ id: "env_remote", path: "/home/me/repo", terminals: [] }];

const harnesses: { experimental_dispose(): Promise<void> }[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.experimental_dispose();
});

/** A process's standard output, as lsof gives the real file it has open. */
function stdoutOf(path: string) {
  const { dev, ino } = statSync(path, { bigint: true });
  return { type: "REG", path, dev: `0x${dev.toString(16)}`, ino: String(ino) } as const;
}

function hostEntry(m: Machine, host: (fake: ProcessHost) => ProcessHost = (fake) => fake) {
  const fake = fakeHost(m);
  const harness = experimental_createHostEntryHarness(createHostEntry(host(fake.host), NO_GUARDS));
  harnesses.push(harness);
  return { ...fake, harness };
}

describe("host entry", () => {
  it("SVC-33: a scan carries only what bb's and the agent service variables say, never the rest of the environment", async () => {
    const { harness } = hostEntry(remoteMachine());
    const scan = await harness.experimental_call("scan", { environments: ENVIRONMENTS });
    expect(scan).toEqual({
      available: true,
      services: [
        {
          pid: 33438,
          ports: [8080],
          command: "node server.js",
          startedAt: STARTED_AT,
          environmentId: "env_remote",
          threadId: "thr_map",
          logPath: "/home/me/repo/.agents/api.log",
          terminal: null,
          name: null,
          set: null,
        },
      ],
    });
    expect(JSON.stringify(scan)).not.toMatch(/s3cr3t|API_TOKEN|PATH|HOME/);
  });

  it("SVC-2: only the environments it is asked about count, by variable or folder", async () => {
    const { harness } = hostEntry(remoteMachine());
    expect(
      await harness.experimental_call("scan", {
        environments: [{ id: "env_other", path: "/srv/other", terminals: [] }],
      }),
    ).toEqual({ available: true, services: [] });
  });

  it("SVC-12: without lsof, the host says detection is unavailable", async () => {
    const m = remoteMachine();
    m.lsof = false;
    const { harness } = hostEntry(m);
    expect(await harness.experimental_call("scan", { environments: ENVIRONMENTS })).toEqual({
      available: false,
    });
  });

  it("SVC-13: a host entry signals only PIDs its own latest scan listed, whatever it is asked", async () => {
    const m = remoteMachine();
    m.processes.push({ pid: 4100, command: "node worker.js", cwd: "/home/me/repo", env: {} });
    const { harness, kills } = hostEntry(m);
    const stop = (pid: number) =>
      harness.experimental_call("stop", {
        pid,
        startedAt: STARTED_AT,
        force: true,
        expected: { scope: "group", target: pid, count: 1 },
      });
    // Nothing scanned yet.
    expect(await stop(33438)).toEqual({ outcome: "changed" });
    await harness.experimental_call("scan", { environments: ENVIRONMENTS });
    // Running in the environment, but not listening: never listed.
    expect(await stop(4100)).toEqual({ outcome: "changed" });
    // Listed once, then not by the latest scan.
    await harness.experimental_call("scan", { environments: [] });
    expect(await stop(33438)).toEqual({ outcome: "changed" });
    expect(kills).toEqual([]);
    for (const method of ["log", "connect"] as const) {
      expect(
        await harness.experimental_call(method, { pid: 33438, startedAt: STARTED_AT }),
      ).toEqual({ outcome: "ended" });
    }
  });

  it("SVC-13: a scan that drops a PID while its Stop is being checked keeps the signal from being sent", async () => {
    const m = remoteMachine();
    // A group whose leader is gone: the listener is all of it.
    m.processes[0]!.pgid = 33400;
    let hold = false;
    let release: (() => void) | undefined;
    const { harness, kills } = hostEntry(m, (fake) => ({
      ...fake,
      // The group's environment read is still on its way.
      async readFile(path) {
        if (hold && !release) await new Promise<void>((resolve) => (release = resolve));
        return fake.readFile(path);
      },
    }));
    await harness.experimental_call("scan", { environments: ENVIRONMENTS });
    hold = true;
    const stopping = harness.experimental_call("stop", {
      pid: 33438,
      startedAt: STARTED_AT,
      force: false,
      expected: { scope: "group", target: 33400, count: 1 },
    });
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await harness.experimental_call("scan", { environments: [] })).toEqual({
      available: true,
      services: [],
    });
    release?.();
    expect(await stopping).toEqual({ outcome: "changed" });
    expect(kills).toEqual([]);
  });

  it("SVC-33: a log tail is read only from a regular file, never through a symlink nor from a FIFO, even when its path changed after the scan", async () => {
    const dir = await mkdtemp(join(tmpdir(), "th-log-"));
    try {
      const log = join(dir, "api.log");
      const other = join(dir, "other.txt");
      await writeFile(log, "remote api ready\n");
      await writeFile(other, "s3cr3t\n");
      const m = remoteMachine();
      m.processes[0]!.stdout = stdoutOf(log);
      const real = nodeProcessHost();
      const { harness } = hostEntry(m, (fake) => ({
        ...fake,
        lstat: real.lstat,
        readTail: real.readTail,
      }));
      await harness.experimental_call("scan", { environments: ENVIRONMENTS });
      const read = () => harness.experimental_call("log", { pid: 33438, startedAt: STARTED_AT });
      expect(await read()).toEqual({
        outcome: "log",
        path: log,
        text: "remote api ready\n",
        error: null,
      });
      await rm(log);
      await symlink(other, log);
      expect(await read()).toEqual({
        outcome: "log",
        path: log,
        text: "",
        error: expect.any(String),
      });
      await rm(log);
      execFileSync("mkfifo", [log]);
      expect(await read()).toEqual({
        outcome: "log",
        path: log,
        text: "",
        error: expect.any(String),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("SVC-33: a log tail is read only from the file the scan found, not from another one its path reaches through a folder replaced since", async () => {
    const dir = await mkdtemp(join(tmpdir(), "th-log-"));
    try {
      const logs = join(dir, "logs");
      const elsewhere = join(dir, "elsewhere");
      await mkdir(logs);
      await mkdir(elsewhere);
      const log = join(logs, "api.log");
      await writeFile(log, "remote api ready\n");
      await writeFile(join(elsewhere, "api.log"), "s3cr3t\n");
      const m = remoteMachine();
      m.processes[0]!.stdout = stdoutOf(log);
      const real = nodeProcessHost();
      const { harness } = hostEntry(m, (fake) => ({
        ...fake,
        lstat: real.lstat,
        readTail: real.readTail,
      }));
      await harness.experimental_call("scan", { environments: ENVIRONMENTS });
      const read = () => harness.experimental_call("log", { pid: 33438, startedAt: STARTED_AT });
      expect(await read()).toMatchObject({ text: "remote api ready\n", error: null });
      await rename(logs, join(dir, "logs-old"));
      await symlink(elsewhere, logs);
      expect(await read()).toEqual({
        outcome: "log",
        path: log,
        text: "",
        error: expect.any(String),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("SVC-5, SVC-33: a log tail is read only from the file the process's standard output has open, even when a folder above its path is replaced during the scan", async () => {
    const dir = await mkdtemp(join(tmpdir(), "th-log-"));
    try {
      const logs = join(dir, "logs");
      const elsewhere = join(dir, "elsewhere");
      await mkdir(logs);
      await mkdir(elsewhere);
      const log = join(logs, "api.log");
      await writeFile(log, "remote api ready\n");
      await writeFile(join(elsewhere, "api.log"), "s3cr3t\n");
      const m = remoteMachine();
      m.processes[0]!.stdout = stdoutOf(log);
      const real = nodeProcessHost();
      let swapped = false;
      const { harness } = hostEntry(m, (fake) => ({
        ...fake,
        // Right after lsof said which file standard output has open.
        async exec(command, args) {
          const output = await fake.exec(command, args);
          if (command === "lsof" && args.includes("cwd,1") && !swapped) {
            swapped = true;
            renameSync(logs, join(dir, "logs-old"));
            symlinkSync(elsewhere, logs);
          }
          return output;
        },
        lstat: real.lstat,
        readTail: real.readTail,
      }));
      await harness.experimental_call("scan", { environments: ENVIRONMENTS });
      expect(swapped).toBe(true);
      expect(await harness.experimental_call("log", { pid: 33438, startedAt: STARTED_AT })).toEqual(
        { outcome: "log", path: log, text: "", error: expect.any(String) },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("SVC-22: the host entry, bb's daemon above it, their groups, and bb's executable are never listed nor signalled", async () => {
    const env = { BB_ENVIRONMENT_ID: "env_remote" };
    const m = machine([
      // bb's daemon on the host, and the host entry it runs.
      {
        pid: 500,
        pgid: 500,
        command: "/home/me/.bb/bin/bb-daemon",
        cwd: "/home/me/repo",
        env,
        ports: [7777],
      },
      {
        pid: 99_999,
        ppid: 500,
        pgid: 500,
        command: "node host.js",
        cwd: "/home/me/repo",
        env,
        ports: [7778],
      },
      // A provider bridge on bb's executable.
      { pid: 600, command: `${BB} bridge`, cwd: "/home/me/repo", env, ports: [7779] },
      { pid: 700, command: "node app.js", cwd: "/home/me/repo", env, ports: [3000], start: START },
    ]);
    m.platform = "linux";
    const { harness, kills } = hostEntry(m);
    const scan = await harness.experimental_call("scan", { environments: ENVIRONMENTS });
    expect(scan.available && scan.services.map((service) => service.pid)).toEqual([700]);
    for (const pid of [500, 99_999, 600]) {
      expect(
        await harness.experimental_call("stop", {
          pid,
          startedAt: STARTED_AT,
          force: true,
          expected: { scope: "process", target: pid, count: 1 },
        }),
      ).toEqual({ outcome: "changed" });
    }
    expect(kills).toEqual([]);
  });
});

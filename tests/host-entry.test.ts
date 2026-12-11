// The host entry on its own, as bb's daemon runs it on a host: its scan, and
// the checks it makes before it reads or signals anything (SVC-13, SVC-22,
// SVC-33), over a pretend machine.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { afterEach, describe, expect, it } from "vitest";
import { createHostEntry } from "../lib/host-entry";
import { BB, fakeHost, type Machine, machine, START, STARTED_AT } from "./fixtures/fake-host";
import { remoteMachine } from "./fixtures/services-world";

const ENVIRONMENTS = [{ id: "env_remote", path: "/home/me/repo" }];

const harnesses: { experimental_dispose(): Promise<void> }[] = [];
afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.experimental_dispose();
});

function hostEntry(m: Machine) {
  const fake = fakeHost(m);
  const harness = experimental_createHostEntryHarness(createHostEntry(fake.host));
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
        environments: [{ id: "env_other", path: "/srv/other" }],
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

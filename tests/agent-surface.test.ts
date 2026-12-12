import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STARTED_AT } from "./fixtures/fake-host";
import {
  disposeServers,
  labelledMachine,
  RECORD,
  remoteMachine,
  servicesMachine,
  servicesWorld,
  startServer,
} from "./fixtures/services-world";

afterEach(async () => {
  await disposeServers();
});

describe("agent surface: live output", () => {
  it("LIVE-10: the skill says to run long commands with run when no hook did, and to start servers with up", async () => {
    const skill = await readFile("skills/undershell/SKILL.md", "utf8");
    const long = skill.slice(skill.indexOf("## Long commands"));
    expect(long).toContain("bb undershell run -- npm test");
    expect(long).toMatch(/run long commands[\s\S]*with `run`/);
    expect(long).toMatch(/When the Undershell hook is set up[\s\S]*run that/);
    expect(skill).toContain("bb undershell up --name web -- npm run dev");
    expect(skill).toMatch(/Otherwise start it with `up`/);
    // Only in Full Access; in any other thread, directly, and servers detached and labelled.
    const servers = skill.slice(
      skill.indexOf("## Before starting a server"),
      skill.indexOf("## Long commands"),
    );
    expect(servers).toMatch(/only in a thread running in Full Access/i);
    expect(servers).toMatch(/In any other thread[\s\S]*detached[\s\S]*Labelling a detached server/);
    expect(long).toMatch(/only in a thread running in Full Access/i);
    expect(long).toMatch(/In any other thread[\s\S]*run (long )?commands directly/);
  });

  it("LIVE-16: the skill says not to run a command another hook or a permission rule blocked through run", async () => {
    const skill = await readFile("skills/undershell/SKILL.md", "utf8");
    const long = skill.slice(skill.indexOf("## Long commands"), skill.indexOf("## Labelling"));
    expect(long).toMatch(
      /another hook or a permission rule[\s\S]*never[\s\S]*`bb undershell run`/i,
    );
  });

  it("AGENT-11: the CLI lists run, up, setup and hook, each with its own help", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    const help = await server.runCli(["--help"]);
    for (const command of ["run", "up", "setup", "hook"]) {
      expect(help.stdout).toMatch(new RegExp(`^\\s+bb undershell ${command}\\s`, "m"));
      const own = await server.runCli([command, "--help"]);
      expect(own.exitCode).toBe(0);
      expect(own.stdout).toContain(`undershell ${command}`);
    }
  });
});

describe("agent surface: services", () => {
  it("AGENT-9: the skill says to run services before starting a server, and reuse a listed one", async () => {
    const skill = await readFile("skills/undershell/SKILL.md", "utf8");
    const section = skill.slice(
      skill.indexOf("## Before starting"),
      skill.indexOf("## Labelling a detached server"),
    );
    expect(section).toContain("bb undershell services");
    expect(section).toMatch(
      /If `services` lists a server with the command or port you need, reuse it/,
    );
    expect(section).toMatch(/Do not start a\s+duplicate/);
  });

  it("AGENT-7: prints the processes the Services view lists for the environment, with ports, PID, command line, thread, and log path", async () => {
    vi.setSystemTime(STARTED_AT + 2 * 3_600_000);
    const server = await startServer(servicesWorld(), servicesMachine());
    const page = await server.call("services.list");
    const result = await server.runCli(["services", "--environment", "env_wt"]);
    expect(result.exitCode).toBe(0);
    const lines = (result.stdout ?? "").split("\n");
    expect(lines[0]).toBe("Services in environment env_wt (kai-platform › bb/map-all-page-urls)");
    expect(result.stdout).toContain(
      "  :55400  pid 33438  up 2h  /opt/homebrew/bin/postgres -D /Users/me/.agents/pg -p 55400",
    );
    expect(result.stdout).toContain('    started by thread "Map all page URLs" (thr_map)');
    expect(result.stdout).toContain("    log /Users/me/.agents/pg.log");
    const listed = lines.flatMap((line) => line.match(/pid (\d+)/)?.[1] ?? []).map(Number);
    const shown = page.groups
      .find((g: any) => g.environmentId === "env_wt")
      .services.map((s: any) => s.pid);
    expect(listed).toEqual(shown);
    vi.useRealTimers();
  });

  it("AGENT-7: chooses the calling thread's environment or --environment, and says when it has none", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    const own = await server.runCli(["services"], { threadId: "thr_map" });
    expect(own.stdout).toContain("Services in environment env_wt");
    const main = await server.runCli(["services", "--environment", "env_a"], {
      threadId: "thr_map",
    });
    expect(main.stdout).toContain("Services in environment env_a");
    expect(main.stdout).toContain("(none running)");
    const none = await server.runCli(["services"]);
    expect(none.exitCode).not.toBe(0);
    expect(none.stderr).toContain("--environment");
  });

  it("AGENT-7: an environment on another host is listed without waiting on bb's tunnel to it, even one that throws", async () => {
    const lookups = [
      () => {
        throw new Error("host host_2 has no machine credential");
      },
      () => new Promise<never>(() => {}),
    ];
    for (const ensureTunnel of lookups) {
      const server = await startServer(servicesWorld(), servicesMachine(), {
        hosts: { host_2: remoteMachine() },
        ensureTunnel,
      });
      const remote = await server.runCli(["services", "--environment", "env_remote"]);
      expect(remote.exitCode).toBe(0);
      expect(remote.stdout).toContain("  :8080  pid 33438");
      await disposeServers();
    }
  });

  it("AGENT-7: an environment on another host is listed from that host, scanning only it; one that didn't answer says so", async () => {
    const hosts: Record<string, any> = { host_2: remoteMachine() };
    const server = await startServer(servicesWorld(), servicesMachine(), { hosts });
    const remote = await server.runCli(["services", "--environment", "env_remote"]);
    expect(remote.stdout).toContain(
      "Services in environment env_remote (kai-platform › remote-box)",
    );
    expect(remote.stdout).toContain("  :8080  pid 33438");
    expect(remote.stdout).toContain("    log /home/me/repo/.agents/api.log");
    expect(remote.stdout).not.toContain("s3cr3t");
    expect(server.harness.experimental_hostRpcCalls.map((c) => c.hostId)).toEqual(["host_2"]);
    hosts.host_2 = "offline";
    const down = await startServer(servicesWorld(), servicesMachine(), { hosts });
    const result = await down.runCli(["services", "--environment", "env_remote", "--json"]);
    expect(JSON.parse(result.stdout ?? "")).toMatchObject({ checked: false, services: [] });
    expect((await down.runCli(["services", "--environment", "env_remote"])).stdout).toContain(
      "  Not checked: lima-strata didn't answer.",
    );
  });

  it("AGENT-8: --json prints each process's pid, ports, command, startedAt, threadId, logPath, environmentId, name, and set", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    const result = await server.runCli(["services", "--environment", "env_b", "--json"]);
    expect(JSON.parse(result.stdout ?? "")).toEqual({
      environmentId: "env_b",
      available: true,
      checked: true,
      services: [
        {
          pid: 51002,
          ports: [5173, 24678],
          command: "node node_modules/.bin/vite",
          startedAt: Date.parse("Sat Oct 17 23:40:00 2026"),
          threadId: null,
          logPath: null,
          environmentId: "env_b",
          name: null,
          set: null,
        },
        // vite in a bb terminal (SVC-3).
        expect.objectContaining({ pid: 51000, ports: [5174], logPath: null }),
      ],
    });
  });

  it("AGENT-7: prints each labelled process's service name and set title, or the record's path when it has none; never URLs or credentials", async () => {
    const server = await startServer(servicesWorld(), labelledMachine());
    const result = await server.runCli(["services", "--environment", "env_wt"]);
    const lines = (result.stdout ?? "").split("\n");
    const lineAfter = (pid: number) => lines[lines.findIndex((l) => l.includes(`pid ${pid} `)) + 1];
    expect(lineAfter(33438)).toBe(
      '    service postgres, set "kai-platform — multi-org access case"',
    );
    expect(lineAfter(48345)).toBe('    service api, set "kai-platform — multi-org access case"');
    expect(result.stdout).not.toMatch(/abcd1234|kai_app_dev|postgres:\/\/|Case login/);

    const unreadable = await startServer(servicesWorld(), labelledMachine(null));
    const text = (await unreadable.runCli(["services", "--environment", "env_wt"])).stdout ?? "";
    expect(text).toContain(`    service api, set record ${RECORD}`);
    // Unlabelled processes print as before.
    const plain = await server.runCli(["services", "--environment", "env_b"]);
    expect(plain.stdout).not.toContain("service ");
  });

  it("AGENT-7: an environment on another host is listed from that host, scanning only it; one that didn't answer says so", async () => {
    const hosts: Record<string, any> = { host_2: remoteMachine() };
    const server = await startServer(servicesWorld(), servicesMachine(), { hosts });
    const remote = await server.runCli(["services", "--environment", "env_remote"]);
    expect(remote.stdout).toContain(
      "Services in environment env_remote (kai-platform › remote-box)",
    );
    expect(remote.stdout).toContain("  :8080  pid 33438");
    expect(remote.stdout).toContain("    log /home/me/repo/.agents/api.log");
    expect(remote.stdout).not.toContain("s3cr3t");
    expect(server.harness.experimental_hostRpcCalls.map((c) => c.hostId)).toEqual(["host_2"]);
    hosts.host_2 = "offline";
    const down = await startServer(servicesWorld(), servicesMachine(), { hosts });
    const result = await down.runCli(["services", "--environment", "env_remote", "--json"]);
    expect(JSON.parse(result.stdout ?? "")).toMatchObject({ checked: false, services: [] });
    expect((await down.runCli(["services", "--environment", "env_remote"])).stdout).toContain(
      "  Not checked: lima-strata didn't answer.",
    );
  });

  it("AGENT-8: --json adds each process's name and set (record, id, title); never URLs or credentials", async () => {
    const server = await startServer(servicesWorld(), labelledMachine());
    const result = await server.runCli(["services", "--environment", "env_wt", "--json"]);
    const parsed = JSON.parse(result.stdout ?? "");
    expect(parsed.services.map((s: any) => [s.pid, s.name, s.set])).toEqual([
      [
        33438,
        "postgres",
        {
          record: RECORD,
          id: "20261017-201623-d32d",
          title: "kai-platform — multi-org access case",
        },
      ],
      [
        48345,
        "api",
        {
          record: RECORD,
          id: "20261017-201623-d32d",
          title: "kai-platform — multi-org access case",
        },
      ],
    ]);
    expect(result.stdout).not.toMatch(/abcd1234|kai_app_dev|postgres:\/\/|"case"|credentials|urls/);
  });

  it("AGENT-10: the skill tells agents that start a detached server to label it with the agent service record", async () => {
    const skill = await readFile("skills/undershell/SKILL.md", "utf8");
    const section = skill.slice(skill.indexOf("## Labelling a detached server"));
    expect(section).toContain("agent service record, version 1");
    expect(section).toContain("AGENT_SERVICE_RECORD=");
    expect(section).toContain("AGENT_SERVICE_NAME=");
    expect(section).toContain("services.json");
    expect(section).toContain('"version": 1');
    for (const field of [
      "title",
      "case",
      "credentials",
      "services",
      "name",
      "ports",
      "urls",
      "log",
    ]) {
      expect(section).toContain(`\`${field}\``);
    }
    expect(section).not.toContain("throwaway-services");
  });
});

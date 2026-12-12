import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRecord } from "../lib/service-record";
import {
  disposeServers,
  labelledMachine,
  servicesMachine,
  servicesWorld,
  startServer,
} from "./fixtures/services-world";

afterEach(async () => {
  await disposeServers();
});

const ctx = { threadId: "thr_map", cwd: "/Users/me/worktrees/thr-1/repo/apps/web" };

/**
 * The server, with bb's terminals for `up`: each created terminal is listed
 * and read back with the status in `statuses` (running unless set), next to
 * the environment's terminals in `others`.
 */
async function upServer(
  m = servicesMachine(),
  others: { id: string; title: string; status: string }[] = [],
) {
  const server = await startServer(servicesWorld(), m);
  const statuses = new Map<string, string>();
  let made = 0;
  const create = vi.fn(async (args: any) => {
    // A turn of the event loop, as a call to bb takes.
    await new Promise((resolve) => setTimeout(resolve, 1));
    const id = `term_up${String(++made).padStart(8, "0")}`;
    statuses.set(id, "running");
    return { id, title: args.title };
  });
  const sessions = () => [
    ...others,
    ...[...statuses].map(([id, status]) => ({ id, title: "web", status })),
  ];
  server.harness.sdk.stub("terminals.create", create as any);
  server.harness.sdk.stub("terminals.list", (async () => ({ sessions: sessions() })) as any);
  server.harness.sdk.stub("terminals.get", (async ({ terminalId }: { terminalId: string }) => {
    const found = sessions().find((t) => t.id === terminalId);
    if (!found) throw Object.assign(new Error("Terminal not found"), { status: 404 });
    return found;
  }) as any);
  return { server, create, statuses };
}

/** The record the terminal's shell writes, read back from its start command. */
function recordIn(command: string) {
  const json = /printf '%s\\n' '([^']*)'/.exec(command)?.[1];
  return json === undefined ? null : parseRecord(json);
}

describe("live output: up", () => {
  it("LIVE-6: starts the command in a terminal of the calling thread, titled with the name, labelled with the agent service record", async () => {
    const { server, create } = await upServer();
    const result = await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"], ctx);
    expect(result.exitCode).toBe(0);
    const args = create.mock.calls[0]?.[0];
    expect(args.scope).toEqual({ kind: "thread", threadId: "thr_map" });
    expect(args.title).toBe("web");
    expect(args.start.argv.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    const command: string = args.start.argv.at(-1);
    expect(command).toContain("AGENT_SERVICE_NAME=web");
    expect(command).toContain(
      'AGENT_SERVICE_RECORD="$HOME/.local/state/undershell/env_wt/web/services.json"',
    );
    expect(command).toContain("umask 077");
    expect(
      command.endsWith("cd /Users/me/worktrees/thr-1/repo/apps/web || exit 1\nnpm run dev"),
    ).toBe(true);
    const record = recordIn(command);
    expect(record?.services.map((s) => s.name)).toEqual(["web"]);
    expect(result.stdout).toContain('terminal "web"');
  });

  it("LIVE-19: gives the server the calling thread's bb variables and keeps the terminal's own", async () => {
    const { server, create } = await upServer();
    const home = mkdtempSync(join(tmpdir(), "undershell-up-"));
    const names = ["BB_THREAD_ID", "BB_PROJECT_ID", "BB_ENVIRONMENT_ID", "BB_THREAD_STORAGE"];
    const command = [...names, "BB_TERMINAL_SESSION_ID"]
      .map((name) => `printenv ${name}`)
      .join("; ");
    await server.runCli(["up", "--name", "web", "--", command], { ...ctx, cwd: home });
    const ran = spawnSync("/bin/sh", ["-c", create.mock.calls[0]?.[0].start.argv.at(-1)], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: home, BB_TERMINAL_SESSION_ID: "term_own" },
    });
    rmSync(home, { recursive: true, force: true });
    expect(ran.stdout).toBe(
      "thr_map\nproj_1\nenv_wt\n/Users/me/.bb/thread-storage/thr_map\nterm_own\n",
    );
  });

  it("LIVE-19: a variable bb can't report is left unset, even when the terminal's shell had it", async () => {
    const { server, create } = await upServer();
    server.harness.sdk.stub("threads.storageLocation", (async () => {
      throw Object.assign(new Error("unavailable"), { status: 503 });
    }) as any);
    const home = mkdtempSync(join(tmpdir(), "undershell-up-"));
    await server.runCli(["up", "--name", "web", "--", "printenv BB_THREAD_STORAGE || echo unset"], {
      ...ctx,
      cwd: home,
    });
    const ran = spawnSync("/bin/sh", ["-c", create.mock.calls[0]?.[0].start.argv.at(-1)], {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: home, BB_THREAD_STORAGE: "/example/inherited" },
    });
    rmSync(home, { recursive: true, force: true });
    expect(ran.stdout).toBe("unset\n");
  });

  it("LIVE-6: a server whose folder is gone runs none of its command's parts", async () => {
    const { server, create } = await upServer();
    await server.runCli(["up", "--name", "web", "--", "printf first; printf second"], {
      threadId: "thr_map",
      cwd: "/nonexistent/undershell",
    });
    const script: string = create.mock.calls[0]?.[0].start.argv.at(-1);
    // Only the folder's part: the record is written under $HOME, a temp one here.
    const home = mkdtempSync(join(tmpdir(), "undershell-up-"));
    const ran = spawnSync("/bin/sh", ["-c", script], {
      encoding: "utf8",
      env: { ...process.env, HOME: home },
    });
    rmSync(home, { recursive: true, force: true });
    expect(ran.stdout).toBe("");
    expect(ran.status).not.toBe(0);
  });

  it("LIVE-6: reuses a server with that name already running in the environment, and says where it is", async () => {
    const { server, create } = await upServer(labelledMachine());
    const result = await server.runCli(
      ["up", "--name", "postgres", "--", "postgres", "-D", "pg"],
      ctx,
    );
    expect(result.exitCode).toBe(0);
    expect(create).not.toHaveBeenCalled();
    expect(result.stdout).toContain("postgres is already running");
    expect(result.stdout).toContain(":55400");
    expect(result.stdout).toContain("pid 33438");
  });

  it("LIVE-6: a terminal that up did not start is not the server, even with its name", async () => {
    const { server, create } = await upServer(servicesMachine(), [
      { id: "term_webwebwebw", title: "web", status: "running" },
    ]);
    const result = await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"], ctx);
    expect(create).toHaveBeenCalledTimes(1);
    expect(result.stdout).toContain("Started web");
  });

  it("LIVE-6: reuses the terminal up started for that name while it still runs", async () => {
    const { server, create, statuses } = await upServer();
    await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"], ctx);
    const again = await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"], ctx);
    expect(create).toHaveBeenCalledTimes(1);
    expect(again.stdout).toContain('web is already running in terminal "web" (term_up00000001)');
    // Once it has exited, up starts it again.
    statuses.set("term_up00000001", "exited");
    const after = await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"], ctx);
    expect(create).toHaveBeenCalledTimes(2);
    expect(after.stdout).toContain("Started web");
  });

  it("LIVE-6: two up calls at once start the server once", async () => {
    const { server, create } = await upServer();
    const args = ["up", "--name", "web", "--", "npm", "run", "dev"];
    const [first, second] = await Promise.all([server.runCli(args, ctx), server.runCli(args, ctx)]);
    expect(create).toHaveBeenCalledTimes(1);
    expect([first.stdout, second.stdout].join("\n")).toContain("web is already running");
  });

  it("LIVE-6: needs a thread, a service name the record accepts, and a command", async () => {
    const { server } = await upServer();
    const noThread = await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"]);
    expect(noThread.exitCode).not.toBe(0);
    expect(noThread.stderr).toMatch(/bb thread/);
    const badName = await server.runCli(["up", "--name", "Web App", "--", "npm", "start"], ctx);
    expect(badName.exitCode).not.toBe(0);
    const noCommand = await server.runCli(["up", "--name", "web"], ctx);
    expect(noCommand.exitCode).not.toBe(0);
  });
});

describe("live output: up in a sandboxed thread", () => {
  it.each(["accept-edits", "auto", null])(
    "LIVE-17: with the thread's mode %s, up starts nothing, says to start the server directly, and exits 2",
    async (mode) => {
      const { server, create } = await upServer();
      server.harness.sdk.stub("threads.defaultExecutionOptions", (async () =>
        mode === null ? null : { permissionMode: mode }) as any);
      const result = await server.runCli(["up", "--name", "web", "--", "npm", "run", "dev"], ctx);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/sandboxed/);
      expect(result.stderr).toMatch(/directly/);
      expect(create).not.toHaveBeenCalled();
    },
  );
});

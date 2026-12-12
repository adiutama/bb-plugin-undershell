import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_OUTPUT_MAX_BYTES, rtkFilterFor } from "../lib/live-run";
import { terminalText } from "../lib/terminal-text";
import type { LiveOptions } from "../server";
import {
  disposeServers,
  servicesMachine,
  servicesWorld,
  startServer,
} from "./fixtures/services-world";

afterEach(async () => {
  await disposeServers();
});

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

/**
 * bb's thread terminals for `run`: the command prints `chunks`, one per
 * output read, then exits with `exitCode`; it never exits when that is
 * "never".
 */
function terminalsFor(chunks: string[], exitCode: number | "never") {
  let read = 0;
  return {
    create: vi.fn(async (args: any) => ({
      id: "term_23456789ab",
      title: args.title,
      status: "running",
      createdAt: 1,
      threadId: args.scope.threadId,
    })),
    output: vi.fn(async ({ sinceSeq = 0 }: { sinceSeq?: number }) => {
      const fresh = chunks.slice(sinceSeq, sinceSeq + 1);
      read = sinceSeq + fresh.length;
      const done = exitCode !== "never" && read >= chunks.length;
      return {
        chunks: fresh.map((text, i) => ({ dataBase64: b64(text), seq: sinceSeq + i })),
        nextSeq: read,
        status: done ? "exited" : "running",
        exitCode: done ? exitCode : null,
        closeReason: done ? "process-exit" : null,
        truncated: false,
      };
    }),
    close: vi.fn(async () => ({})),
  };
}

async function runServer(terminals: ReturnType<typeof terminalsFor>, live: LiveOptions = {}) {
  const server = await startServer(servicesWorld(), servicesMachine(), {
    live: { pollMs: 0, rtk: async () => null, ...live },
  });
  for (const [name, fn] of Object.entries(terminals)) {
    server.harness.sdk.stub(`terminals.${name}`, fn as any);
  }
  return server;
}

const ctx = { threadId: "thr_map", cwd: "/Users/me/kai/apps/api" };

describe("live output: run", () => {
  it("LIVE-1: runs the command in the caller's folder in a new terminal of its thread, titled with it, and exits with its exit code", async () => {
    const terminals = terminalsFor(["\x1b[32m✓\x1b[0m one\r\n", "✗ two\r\n"], 3);
    const server = await runServer(terminals);
    const result = await server.runCli(["run", "--", "npm", "test"], ctx);
    expect(terminals.create).toHaveBeenCalledTimes(1);
    const args = terminals.create.mock.calls[0]?.[0];
    expect(args.scope).toEqual({ kind: "thread", threadId: "thr_map" });
    expect(args.title).toBe("npm test");
    // Through /bin/sh, so a fish user's terminal still reads the command as agents wrote it.
    expect(args.start.mode).toBe("argv");
    expect(args.start.argv.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(args.start.argv.at(-1)).toBe("cd /Users/me/kai/apps/api || exit 1\nnpm test");
    expect(result.exitCode).toBe(3);
    expect(result.stdout).toBe("✓ one\n✗ two\n");
    expect(terminals.close).not.toHaveBeenCalled();
  });

  it("LIVE-1: a quoted command runs whole, and a folder with spaces is quoted", async () => {
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals);
    await server.runCli(["run", "--", "npm test 2>&1 | tail -5"], {
      threadId: "thr_map",
      cwd: "/Users/me/my repo",
    });
    const args = terminals.create.mock.calls[0]?.[0];
    expect(args.start.argv.at(-1)).toBe(
      "cd '/Users/me/my repo' || exit 1\nnpm test 2>&1 | tail -5",
    );
    expect(args.title).toBe("npm test 2>&1 | tail -5");
  });

  it("LIVE-1: a command whose folder is gone runs none of its parts", async () => {
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals);
    await server.runCli(["run", "--", "printf first; printf second"], {
      threadId: "thr_map",
      cwd: "/nonexistent/undershell",
    });
    const script: string = terminals.create.mock.calls[0]?.[0].start.argv.at(-1);
    const ran = spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });
    expect(ran.stdout).toBe("");
    expect(ran.status).not.toBe(0);
  });

  it("LIVE-1: without a thread, runs the command in its own shell, with the same result", async () => {
    const terminals = terminalsFor([], 0);
    const shell = vi.fn(async () => ({ exitCode: 2, output: "\x1b[1mfailed\x1b[0m\n" }));
    const server = await runServer(terminals, { shell });
    const result = await server.runCli(["run", "--", "npm", "test"], { cwd: "/Users/me/kai" });
    expect(shell).toHaveBeenCalledWith("npm test", "/Users/me/kai", undefined);
    expect(terminals.create).not.toHaveBeenCalled();
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("failed\n");
  });

  it("LIVE-2: when the caller is cut off, the command keeps running in its terminal", async () => {
    const terminals = terminalsFor(["tick\n"], "never");
    const server = await runServer(terminals);
    const abort = new AbortController();
    const running = server.runCli(["run", "--", "npm", "run", "dev"], {
      ...ctx,
      signal: abort.signal,
    });
    await vi.waitFor(() => expect(terminals.output).toHaveBeenCalled());
    abort.abort();
    await running;
    expect(terminals.close).not.toHaveBeenCalled();
  });

  it("LIVE-2: run --help says where the command runs, that it keeps running, and to wait longer", async () => {
    const server = await runServer(terminalsFor([], 0));
    const help = await server.runCli(["run", "--help"]);
    expect(help.stdout).toMatch(/thread's terminal titled with the command/);
    expect(help.stdout).toMatch(/keeps running/);
    expect(help.stdout).toMatch(/longer (Bash )?timeout/i);
  });

  it("LIVE-11: makes the output compact with rtk when the runner has a filter", async () => {
    const terminals = terminalsFor([" ✓ a.test.ts (3)\n", " ✓ b.test.ts (2)\n"], 0);
    const rtk = vi.fn(async () => "PASS (5) 2 files\n");
    const server = await runServer(terminals, { rtk });
    const result = await server.runCli(["run", "--", "npx", "vitest", "run"], ctx);
    expect(rtk).toHaveBeenCalledWith("vitest", " ✓ a.test.ts (3)\n ✓ b.test.ts (2)\n");
    expect(result.stdout).toBe("PASS (5) 2 files\n");
  });

  it("LIVE-11: else, or when rtk fails, prints the output's last 64 KB", async () => {
    const long = `${"x".repeat(100 * 1024)}\nEND\n`;
    for (const command of [["npm", "test"], ["vitest"]]) {
      const rtk = vi.fn(async () => null);
      const server = await runServer(terminalsFor([long], 1), { rtk });
      const result = await server.runCli(["run", "--", ...command], ctx);
      const stdout = result.stdout ?? "";
      expect(stdout.endsWith("x\nEND\n")).toBe(true);
      expect(stdout).toMatch(/^\[… earlier output cut; the terminal has it all\]\n/);
      const body = stdout.slice(stdout.indexOf("\n") + 1);
      expect(Buffer.byteLength(body)).toBe(AGENT_OUTPUT_MAX_BYTES);
      expect(result.exitCode).toBe(1);
    }
  });

  it.each([
    ["vitest run", "vitest"],
    ["npx vitest run lib", "vitest"],
    ["pnpm vitest", "vitest"],
    ["npm run tsc", "tsc"],
    ["bun tsc --noEmit", "tsc"],
    ["pytest -x", "pytest"],
    ["cargo test --all", "cargo-test"],
    ["go test ./...", "go-test"],
    ["npm test", null],
    ["jest", null],
    ["cargo build", null],
  ])("LIVE-11: %s uses the rtk filter %s", (command, filter) => {
    expect(rtkFilterFor(command)).toBe(filter);
  });

  it("LIVE-11: the terminal's escapes and rewritten lines read as plain text", () => {
    expect(terminalText("\x1b[1;31mFAIL\x1b[0m a\r\nload 10%\rload 99%\rdone\r\n")).toBe(
      "FAIL a\ndone\n",
    );
    expect(terminalText("\x1b]0;title\x07ok\x1b[?25h\n")).toBe("ok\n");
  });
});

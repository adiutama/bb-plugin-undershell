import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { terminalTitleFor } from "../lib/live-commands";
import type { GuardHost } from "../lib/live-guards";
import {
  DISCOVERY_TIMEOUT_MS,
  GUARD_TIMEOUT_MS,
  guardDenial,
  type HookRunner,
  readSettingsFile,
  runHookCommand,
} from "../lib/live-guards";
import { AGENT_OUTPUT_MAX_BYTES, rtkFilterFor } from "../lib/live-run";
import { HOOK_COMMAND } from "../lib/live-setup";
import { terminalText } from "../lib/terminal-text";
import type { LiveOptions } from "../server";
import { thread } from "./fixtures/fake-bb";
import {
  disposeServers,
  type ServerOptions,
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

/** A home of the test's own, so `run` never reads the user's agent settings (LIVE-15). */
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "undershell-run-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

/** A guard hook that never runs: every test sets its own when it needs one. */
const noHooks: HookRunner = async () => {
  throw new Error("no hook should run");
};

/** What a run test changes: the live options, and the hooks the thread's host (host_1) replays. */
type RunOptions = LiveOptions & { runHook?: HookRunner };

/** A host's guard replay (LIVE-15) over `home`, its hooks run by `runHook`. */
const guardsIn = (home: string, runHook: HookRunner = noHooks): GuardHost => ({
  home,
  runHook,
  readSettings: readSettingsFile,
});

async function runServer(
  terminals: ReturnType<typeof terminalsFor>,
  { runHook, ...live }: RunOptions = {},
  w = servicesWorld(),
  options: ServerOptions = {},
) {
  const server = await startServer(w, servicesMachine(), {
    guards: { host_1: guardsIn(home, runHook) },
    ...options,
    live: { pollMs: 0, rtk: async () => null, home, ...live },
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
    expect(args.start.argv.at(-1)).toMatch(/^cd \/Users\/me\/kai\/apps\/api \|\| exit 1\n/);
    expect(args.start.argv.at(-1)).toMatch(/\nnpm test$/);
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
    const script: string = args.start.argv.at(-1);
    expect(script.startsWith("cd '/Users/me/my repo' || exit 1\n")).toBe(true);
    expect(script.endsWith("\nnpm test 2>&1 | tail -5")).toBe(true);
    expect(args.title).toBe("npm test 2>&1 | tail -5");
  });

  it("LIVE-1: a command longer than bb's title limit is titled with its first 199 characters and …, and runs whole", async () => {
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals);
    // Over 200 UTF-16 units, with a character outside the BMP right at the cut.
    const command = `echo ${"a".repeat(193)}😀 ${"b".repeat(100)}`;
    const result = await server.runCli(["run", "--", command], ctx);
    const args = terminals.create.mock.calls[0]?.[0];
    expect(result.exitCode).toBe(0);
    expect(args.title).toBe(`echo ${"a".repeat(193)}…`);
    expect(args.title.length).toBeLessThanOrEqual(200);
    expect(args.start.argv.at(-1).endsWith(`\n${command}`)).toBe(true);
    // A 200-character command is its own title.
    expect(terminalTitleFor("x".repeat(200))).toBe("x".repeat(200));
    expect(terminalTitleFor(`${"x".repeat(199)}  y`)).toBe(`${"x".repeat(199)}…`);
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

  it("LIVE-18: gives the command and its children non-interactive pagers and editors", async () => {
    const terminals = terminalsFor([], 0);
    const server = await runServer(terminals);
    const command =
      "printenv PAGER; printenv GIT_PAGER; printenv GIT_EDITOR; printenv EDITOR; printenv VISUAL";
    await server.runCli(["run", "--", command], { ...ctx, cwd: home });
    const args = terminals.create.mock.calls[0]?.[0];
    const ran = spawnSync("/bin/sh", ["-c", args.start.argv.at(-1)], {
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        PAGER: "less",
        GIT_PAGER: "less",
        GIT_EDITOR: "vim",
        EDITOR: "vim",
        VISUAL: "vim",
      },
    });
    expect(args.title).toBe(command);
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("cat\ncat\ntrue\ntrue\ntrue\n");
  });

  it("LIVE-19: gives the command the calling thread's bb variables and keeps the terminal's own", async () => {
    const terminals = terminalsFor([], 0);
    const server = await runServer(terminals);
    // A storage folder the shell must not split or expand.
    server.harness.sdk.stub("threads.storageLocation", (async () => ({
      hostId: "host_1",
      storageRootPath: "/Users/me/bb data/it's $HOME",
    })) as any);
    const names = ["BB_THREAD_ID", "BB_PROJECT_ID", "BB_ENVIRONMENT_ID", "BB_THREAD_STORAGE"];
    const command = `${names.map((name) => `printenv ${name}`).join("; ")}; printenv BB_TERMINAL_SESSION_ID`;
    await server.runCli(["run", "--", command], { ...ctx, cwd: home });
    const ran = spawnSync(
      "/bin/sh",
      ["-c", terminals.create.mock.calls[0]?.[0].start.argv.at(-1)],
      {
        encoding: "utf8",
        env: {
          PATH: "/usr/bin:/bin",
          BB_TERMINAL_SESSION_ID: "term_own",
          BB_THREAD_ID: "thr_other",
        },
      },
    );
    expect(ran.stdout).toBe("thr_map\nproj_1\nenv_wt\n/Users/me/bb data/it's $HOME\nterm_own\n");
  });

  it("LIVE-19: a variable bb can't report, or doesn't in time, is left unset, and the command still runs", async () => {
    const terminals = terminalsFor([], 0);
    const server = await runServer(terminals, {
      guardCallTimeoutMs: 50,
      threadLookupTimeoutMs: 50,
    });
    server.harness.sdk.stub("threads.storageLocation", (async () => {
      throw Object.assign(new Error("unavailable"), { status: 503 });
    }) as any);
    server.harness.sdk.stub("threads.get", (() => new Promise(() => {})) as any);
    const command =
      "printenv BB_THREAD_ID; printenv BB_PROJECT_ID || echo unset; printenv BB_ENVIRONMENT_ID || echo unset; printenv BB_THREAD_STORAGE || echo unset";
    const result = await server.runCli(["run", "--", command], { ...ctx, cwd: home });
    const ran = spawnSync(
      "/bin/sh",
      ["-c", terminals.create.mock.calls[0]?.[0].start.argv.at(-1)],
      {
        encoding: "utf8",
        // Values the terminal's shell already had, from another thread.
        env: {
          PATH: "/usr/bin:/bin",
          BB_PROJECT_ID: "proj_inherited",
          BB_ENVIRONMENT_ID: "env_inherited",
          BB_THREAD_STORAGE: "/example/inherited",
        },
      },
    );
    expect(result.exitCode).toBe(0);
    expect(ran.stdout).toBe("thr_map\nunset\nunset\nunset\n");
  });

  it("LIVE-1: without a thread, starts nothing, says to run the command directly, and exits 2", async () => {
    const terminals = terminalsFor([], 0);
    const runHook = vi.fn<HookRunner>(async () => null);
    await hooksFile(join(home, ".claude", "settings.json"), [bashHook("sh guard.sh")]);
    const server = await runServer(terminals, { runHook });
    const result = await server.runCli(["run", "--", "npm", "test"], { cwd: "/Users/me/kai" });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/no bb thread/i);
    expect(result.stderr).toMatch(/run (the command|it) directly/i);
    expect(result.stdout ?? "").toBe("");
    expect(terminals.create).not.toHaveBeenCalled();
    expect(runHook).not.toHaveBeenCalled();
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

  it("LIVE-11: an OSC string ends only at BEL, ST, CAN or SUB, and a stray ESC ] drops just itself", () => {
    // Terminated: the whole string goes, whichever terminator ends it.
    expect(terminalText("\x1b]0;title\x07ok\n")).toBe("ok\n");
    expect(terminalText("\x1b]0;title\x1b\\ok\n")).toBe("ok\n");
    expect(terminalText("a\x1b]0;x\x18b\n")).toBe("ab\n");
    expect(terminalText("a\x1b]0;x\x1ab\n")).toBe("ab\n");
    // No terminator: only the two characters go, so the failure summary after them stays.
    expect(terminalText("FAIL a.test\n\x1b]\nAssertionError: x\n2 failed\n")).toBe(
      "FAIL a.test\n\nAssertionError: x\n2 failed\n",
    );
    expect(terminalText("before\x1b]0;t\x1b[31mafter\n")).toBe("before0;tafter\n");
  });
});

/** Writes a settings file with these PreToolUse groups. */
async function hooksFile(path: string, groups: unknown[]) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, JSON.stringify({ model: "opus", hooks: { PreToolUse: groups } }));
}

const bashHook = (command: string, matcher = "Bash") => ({
  matcher,
  hooks: [{ type: "command", command }],
});

/** A hook runner that answers each hook by its command, and records what it was given. */
function hookRunner(answers: Record<string, Awaited<ReturnType<HookRunner>>>) {
  return vi.fn<HookRunner>(
    async (hook) => answers[hook.command] ?? { exitCode: 0, stdout: "", stderr: "" },
  );
}

describe("live output: run checks the user's other guards", () => {
  it("LIVE-15: a Bash hook that exits 2 stops the command, with its reason, and exit code 2", async () => {
    await hooksFile(join(home, ".claude", "settings.json"), [
      bashHook("~/.claude/scripts/block-pattern-kill.sh"),
    ]);
    const runHook = hookRunner({
      "~/.claude/scripts/block-pattern-kill.sh": {
        exitCode: 2,
        stdout: "",
        stderr: "Kill by PID, not by pattern.\n",
      },
    });
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals, { runHook });
    const result = await server.runCli(["run", "--", "pkill -f vite"], ctx);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Kill by PID, not by pattern.");
    expect(terminals.create).not.toHaveBeenCalled();
    // Given the inner command as the agent's Bash tool input.
    const [hook, timeoutMs] = runHook.mock.calls[0] ?? [];
    expect(timeoutMs).toBe(GUARD_TIMEOUT_MS);
    expect(GUARD_TIMEOUT_MS).toBe(5000);
    expect(JSON.parse(hook?.input ?? "")).toMatchObject({
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command: "pkill -f vite" },
      cwd: ctx.cwd,
    });
  });

  it("LIVE-15: a hook in Codex's hooks.json that answers deny stops the command", async () => {
    const deny = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "No force pushes.",
      },
    });
    await hooksFile(join(home, ".codex", "hooks.json"), [bashHook("sh guard.sh", "^Bash$")]);
    const runHook = hookRunner({ "sh guard.sh": { exitCode: 0, stdout: deny, stderr: "" } });
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals, { runHook });
    const result = await server.runCli(["run", "--", "git push -f"], ctx);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("No force pushes.");
    expect(terminals.create).not.toHaveBeenCalled();
  });

  it("LIVE-15: reads only the user-level files, never a project's hook files", async () => {
    const project = join(home, "work", "kai");
    await hooksFile(join(project, ".claude", "settings.json"), [bashHook("sh project.sh")]);
    await hooksFile(join(project, ".claude", "settings.local.json"), [bashHook("sh local.sh")]);
    await hooksFile(join(project, ".codex", "hooks.json"), [bashHook("sh codex-project.sh")]);
    await hooksFile(join(home, ".claude", "settings.json"), [bashHook("sh user.sh")]);
    const runHook = hookRunner({});
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals, { runHook });
    const cwd = join(project, "apps", "api");
    const result = await server.runCli(["run", "--", "npm", "test"], { threadId: "thr_map", cwd });
    expect(runHook.mock.calls.map(([hook]) => hook.command)).toEqual(["sh user.sh"]);
    expect(result.exitCode).toBe(0);
  });

  it("LIVE-15: skips its own hook and hooks for other tools; a hook that allows, rewrites, fails or times out does not block", async () => {
    await hooksFile(join(home, ".claude", "settings.json"), [
      bashHook(HOOK_COMMAND),
      bashHook("sh edits.sh", "Edit|Write"),
      bashHook("sh allow.sh"),
      bashHook("sh rewrite.sh"),
      bashHook("sh broken.sh"),
      bashHook("sh slow.sh", "*"),
    ]);
    const rewrite = JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { command: "echo hi" } },
    });
    const runHook = hookRunner({
      "sh rewrite.sh": { exitCode: 0, stdout: rewrite, stderr: "" },
      "sh broken.sh": { exitCode: 1, stdout: "", stderr: "oops" },
      "sh slow.sh": null,
    });
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals, { runHook });
    const result = await server.runCli(["run", "--", "npm", "test"], ctx);
    expect(runHook.mock.calls.map(([hook]) => hook.command).sort()).toEqual([
      "sh allow.sh",
      "sh broken.sh",
      "sh rewrite.sh",
      "sh slow.sh",
    ]);
    expect(result.exitCode).toBe(0);
    expect(terminals.create.mock.calls[0]?.[0].title).toBe("npm test");
  });

  it("LIVE-15: skips only the exact hook setup installs, not another that mentions it", async () => {
    const lookalike = "sh my-guard.sh; bb undershell hook --input-stdin";
    await hooksFile(join(home, ".claude", "settings.json"), [
      bashHook(HOOK_COMMAND),
      bashHook(lookalike),
    ]);
    const runHook = hookRunner({ [lookalike]: { exitCode: 2, stdout: "", stderr: "mine" } });
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals, { runHook });
    const result = await server.runCli(["run", "--", "npm", "test"], ctx);
    expect(runHook.mock.calls.map(([hook]) => hook.command)).toEqual([lookalike]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("mine");
    expect(terminals.create).not.toHaveBeenCalled();
  });

  it("LIVE-15: a settings path that is not a regular file is skipped, not waited on", async () => {
    const fifo = join(home, ".claude", "settings.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    await hooksFile(join(home, ".codex", "hooks.json"), [bashHook("sh guard.sh")]);
    const runHook = hookRunner({
      "sh guard.sh": { exitCode: 2, stdout: "", stderr: "codex says no" },
    });
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals, { runHook });
    const result = await server.runCli(["run", "--", "npm", "test"], ctx);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("codex says no");
  });

  it("LIVE-15: finding the hooks has a time limit; past it, none blocks", async () => {
    vi.useFakeTimers();
    try {
      const runHook = vi.fn<HookRunner>(async () => null);
      const denial = guardDenial({
        command: "npm test",
        cwd: home,
        home,
        runHook,
        readSettings: () => new Promise(() => {}),
      });
      await vi.advanceTimersByTimeAsync(DISCOVERY_TIMEOUT_MS);
      await expect(denial).resolves.toBeNull();
      expect(runHook).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** A world whose thread thr_remote runs in env_remote, on host_2. */
  const remoteWorld = () => {
    const w = servicesWorld();
    w.threads.push(
      thread({ id: "thr_remote", environmentId: "env_remote", permissionMode: "full" }),
    );
    return w;
  };

  it("LIVE-15: replays the hooks of the thread's environment's host, not the server's", async () => {
    const remoteHome = await mkdtemp(join(tmpdir(), "undershell-remote-"));
    try {
      await hooksFile(join(home, ".claude", "settings.json"), [bashHook("sh server.sh")]);
      await hooksFile(join(remoteHome, ".codex", "hooks.json"), [bashHook("sh remote.sh")]);
      const serverHooks = hookRunner({
        "sh server.sh": { exitCode: 2, stdout: "", stderr: "server" },
      });
      const remoteHooks = hookRunner({
        "sh remote.sh": { exitCode: 2, stdout: "", stderr: "remote" },
      });
      const terminals = terminalsFor(["ok\n"], 0);
      const server = await runServer(terminals, { runHook: serverHooks }, remoteWorld(), {
        guards: { host_1: guardsIn(home, serverHooks), host_2: guardsIn(remoteHome, remoteHooks) },
      });
      const result = await server.runCli(["run", "--", "npm", "test"], {
        threadId: "thr_remote",
        cwd: "/home/me/repo",
      });
      expect(serverHooks).not.toHaveBeenCalled();
      expect(remoteHooks.mock.calls.map(([hook]) => [hook.command, hook.cwd])).toEqual([
        ["sh remote.sh", "/home/me/repo"],
      ]);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("remote");
      expect(terminals.create).not.toHaveBeenCalled();
    } finally {
      await rm(remoteHome, { recursive: true, force: true });
    }
  });

  it.each(["offline", "hangs"] as const)(
    "LIVE-15: when the thread's host is %s, the check does not block",
    async (state) => {
      const terminals = terminalsFor(["ok\n"], 0);
      const server = await runServer(terminals, { guardCallTimeoutMs: 50 }, remoteWorld(), {
        hosts: { host_2: state },
      });
      const result = await server.runCli(["run", "--", "npm", "test"], {
        threadId: "thr_remote",
        cwd: "/home/me/repo",
      });
      expect(result.exitCode).toBe(0);
      expect(terminals.create).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["threads.get", "environments.get"])(
    "LIVE-15: when bb's %s never answers, the check does not block",
    async (lookup) => {
      const terminals = terminalsFor(["ok\n"], 0);
      const server = await runServer(terminals, {
        guardCallTimeoutMs: 50,
        threadLookupTimeoutMs: 50,
      });
      server.harness.sdk.stub(lookup, (() => new Promise(() => {})) as any);
      const result = await server.runCli(["run", "--", "npm", "test"], ctx);
      expect(result.exitCode).toBe(0);
      expect(terminals.create).toHaveBeenCalledTimes(1);
    },
    2000,
  );

  it("LIVE-15: a hook runs in a shell with the input on stdin, and one that runs too long is stopped", async () => {
    const input = JSON.stringify({ tool_input: { command: "npm test" } });
    const blocked = await runHookCommand(
      { command: "cat; echo nope >&2; exit 2", input, cwd: home },
      GUARD_TIMEOUT_MS,
    );
    expect(blocked).toEqual({ exitCode: 2, stdout: input, stderr: "nope\n" });
    const started = Date.now();
    const slow = await runHookCommand({ command: "sleep 10", input, cwd: home }, 100);
    expect(slow).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

/** The thread's mode, as bb reports it; null when bb has none. */
const modeIs = (permissionMode: string | null) =>
  (async () => (permissionMode === null ? null : { permissionMode })) as any;

describe("live output: run in a sandboxed thread", () => {
  it.each(["accept-edits", "auto", null])(
    "LIVE-17: with the thread's mode %s, run starts nothing, says to run the command directly, and exits 2",
    async (mode) => {
      const terminals = terminalsFor(["ok\n"], 0);
      const runHook = vi.fn<HookRunner>(async () => null);
      await hooksFile(join(home, ".claude", "settings.json"), [bashHook("sh guard.sh")]);
      const server = await runServer(terminals, { runHook });
      server.harness.sdk.stub("threads.defaultExecutionOptions", modeIs(mode));
      const result = await server.runCli(["run", "--", "npm", "test"], ctx);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toMatch(/sandboxed/);
      expect(result.stderr).toMatch(/run (the command|it) directly/i);
      expect(terminals.create).not.toHaveBeenCalled();
      expect(runHook).not.toHaveBeenCalled();
    },
  );

  it("LIVE-17: run starts nothing when bb can't say the thread's mode", async () => {
    const terminals = terminalsFor(["ok\n"], 0);
    const server = await runServer(terminals);
    server.harness.sdk.stub("threads.defaultExecutionOptions", (async () => {
      throw Object.assign(new Error("boom"), { status: 500 });
    }) as any);
    const result = await server.runCli(["run", "--", "npm", "test"], ctx);
    expect(result.exitCode).toBe(2);
    expect(terminals.create).not.toHaveBeenCalled();
  });
});

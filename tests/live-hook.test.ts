import { afterEach, describe, expect, it } from "vitest";
import { isQuick, runCommandFor } from "../lib/live-commands";
import type { FakeThread } from "./fixtures/fake-bb";
import {
  disposeServers,
  servicesMachine,
  servicesWorld,
  startServer,
} from "./fixtures/services-world";

afterEach(async () => {
  await disposeServers();
});

/** The hook's stdin, as Claude Code and Codex send it for a Bash call. */
const hookInput = (command: unknown) =>
  JSON.stringify({
    session_id: "s1",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    cwd: "/Users/me/kai",
  });

async function hook(
  command: unknown,
  threadId: string | null = "thr_map",
  permissionMode: FakeThread["permissionMode"] | null = "full",
) {
  const w = servicesWorld();
  for (const t of w.threads) t.permissionMode = permissionMode ?? undefined;
  const server = await startServer(w, servicesMachine());
  return server.runCli(["hook", "--input", hookInput(command)], threadId ? { threadId } : {});
}

describe("live output: the quick list", () => {
  it.each([
    "ls -la",
    "cat package.json",
    "head -20 README.md",
    "tail -n 50 log.txt",
    "tail -qn 5 a.txt b.txt",
    "wc -l lib/*.ts",
    'grep -rn "foo|bar" lib',
    "rg useSdk components",
    "find . -name '*.ts'",
    "sed -n 1,40p lib/commands.ts",
    "pwd",
    "echo hi",
    "which node",
    "bb status",
    "git status --short",
    "git diff docs",
    "git log --oneline -5",
    "git show HEAD",
    "git branch -a",
    "git rev-parse HEAD",
    "git status && git diff | head -40",
    "ls; pwd",
    "cat a.txt || echo missing",
    "cat a.txt 2>&1 | head",
  ])("LIVE-4: %s is quick", (command) => {
    expect(isQuick(command)).toBe(true);
  });

  it.each([
    "npm test",
    "tail -f server.log",
    "tail -F server.log",
    "tail -fn 50 server.log",
    "tail -n 50 -qF server.log",
    "tail --follow=name server.log",
    "tail --follow server.log",
    "sed -i s/a/b/ file",
    "git commit -m wip",
    "git push",
    "git status && npm test",
    "ls | xargs npm test",
    "cat package.json; npm run build",
    "pnpm vitest run",
    "ls & npm test",
    "echo $(npm test)",
    "echo `npm test`",
    "cat <(npm test)",
    "echo hi > >(npm test)",
    "",
  ])("LIVE-4: %s is not quick", (command) => {
    expect(isQuick(command)).toBe(false);
  });

  it("LIVE-4: a pipe, ; or && inside quotes does not split the command", () => {
    expect(isQuick("grep 'a; npm test' file")).toBe(true);
    expect(isQuick('echo "x && npm test"')).toBe(true);
  });

  it("LIVE-4: a backslash takes the next character as written, so an escaped quote opens no quote", () => {
    expect(isQuick("echo it\\'s; npm test")).toBe(false);
    expect(isQuick('echo a \\"; npm test')).toBe(false);
    expect(isQuick("echo a\\; npm test")).toBe(true);
    // Inside double quotes, \" does not close them.
    expect(isQuick('echo "a \\" ; npm test"')).toBe(true);
    expect(isQuick("echo 'a\\'; npm test")).toBe(false);
  });
});

describe("live output: the hook", () => {
  it("LIVE-3: denies a command that is not quick, with the exact run command and how to wait", async () => {
    const result = await hook("npm test");
    expect(result.exitCode).toBe(0);
    const output = JSON.parse(result.stdout ?? "");
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    const reason: string = output.hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain("bb undershell run -- npm test");
    // LIVE-2: what the agent needs to know before it waits.
    expect(reason).toContain('terminal titled "npm test"');
    expect(reason).toMatch(/keeps running/);
    expect(reason).toMatch(/longer (Bash )?timeout/i);
    // LIVE-16: another guard's block stands.
    expect(reason).toMatch(/another hook or a permission rule blocked/);
    expect(reason).toMatch(/do not run it through bb undershell run/i);
    expect(output.hookSpecificOutput).not.toHaveProperty("updatedInput");
  });

  it("LIVE-3: quotes a command with shell syntax as one argument, so it runs whole", async () => {
    const command = "npm test 2>&1 | tail -5";
    const result = await hook(command);
    const reason = JSON.parse(result.stdout ?? "").hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain(runCommandFor(command));
    expect(runCommandFor(command)).toBe("bb undershell run -- 'npm test 2>&1 | tail -5'");
    expect(runCommandFor("echo 'it'")).toBe("bb undershell run -- 'echo '\\''it'\\'''");
  });

  it("LIVE-3: a bb undershell call lets only its own part run, not the parts after it", async () => {
    const command = "bb undershell services && npm run build";
    const result = await hook(command);
    const output = JSON.parse(result.stdout ?? "");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain(runCommandFor(command));
  });

  it("LIVE-3: reads a command Codex sends as <shell> -lc '…' as the command inside", async () => {
    const result = await hook("/bin/zsh -lc 'npm test'");
    const reason = JSON.parse(result.stdout ?? "").hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain("Run this instead: bb undershell run -- npm test\n");
    // The suggested command, wrapped the same way, is let through: no deny loop.
    for (const command of [
      `bash -lc "bb undershell run -- 'npm test'"`,
      `/bin/bash -lc 'bb undershell run -- '\\''npm test 2>&1 | tail'\\'''`,
      "/bin/zsh -lc 'git status'",
    ]) {
      expect((await hook(command)).stdout ?? "").toBe("");
    }
  });

  it.each([
    ["outside bb", "npm test", null],
    ["a quick command", "git status", "thr_map"],
    ["a command already through bb undershell", "bb undershell run -- npm test", "thr_map"],
    ["a command that is not a string", 42, "thr_map"],
  ])("LIVE-3: lets %s run unchanged", async (_name, command, threadId) => {
    const result = await hook(command, threadId);
    expect(result.exitCode).toBe(0);
    expect(result.stdout ?? "").toBe("");
  });

  it.each([
    ["Accept Edits", "accept-edits"],
    ["Approve for me", "auto"],
    ["unknown", null],
  ] as const)(
    "LIVE-14: lets a long command run where the agent runs it when the thread's mode is %s",
    async (_name, mode) => {
      const result = await hook("npm test", "thr_map", mode);
      expect(result.exitCode).toBe(0);
      expect(result.stdout ?? "").toBe("");
    },
  );

  it("LIVE-14: lets the command run when bb cannot say the thread's mode", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    server.harness.sdk.stub("threads.defaultExecutionOptions", (async () => {
      throw Object.assign(new Error("boom"), { status: 500 });
    }) as any);
    const result = await server.runCli(["hook", "--input", hookInput("npm test")], {
      threadId: "thr_map",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout ?? "").toBe("");
  });

  it("LIVE-3: lets the command run when the hook's input is not what it expects", async () => {
    const server = await startServer(servicesWorld(), servicesMachine());
    for (const input of ["not json", "[]", "{}", JSON.stringify({ tool_input: null })]) {
      const result = await server.runCli(["hook", "--input", input], { threadId: "thr_map" });
      expect(result.exitCode).toBe(0);
      expect(result.stdout ?? "").toBe("");
    }
  });
});

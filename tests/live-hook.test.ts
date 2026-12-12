import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isQuick, runCommandFor } from "../lib/live-commands";
import { shellWord } from "../lib/shell-words";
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

  it("LIVE-4: a command it can't read as plain words, quoted words and separators is not quick", () => {
    for (const command of [
      // A backslash, anywhere outside single quotes: an escape or a line joined back up.
      "echo it\\'s; npm test",
      'echo a \\"; npm test',
      "echo a\\; npm test",
      'echo "a \\" ; npm test"',
      "tail --fol\\\nlow=name f",
      "tail -\\\nf f",
      // ANSI-C quoting, and any other $.
      "echo $'\\'' ; npm test",
      "echo $HOME",
      'echo "$(npm test)"',
      // Command and process substitution, quoted or not.
      "echo `date`",
      'echo "`date`"',
      "cat <(printf ok)",
      // A quote left open, and a line break inside a quoted word.
      "echo 'open",
      "echo 'a\nb'",
      'echo "a\nb"',
      // Parentheses: a subshell or a function, never a quick-list program.
      "(npm test)",
    ]) {
      expect(isQuick(command), command).toBe(false);
    }
    // Braces, globs and a leading tilde on an argument of tail, sed or git, which bash expands after the check.
    for (const command of [
      "tail {-f,} app.log",
      "tail -n 5 *",
      "tail -n 5 ?",
      "tail -n 5 [-]f",
      "tail ~-f",
      "sed -n p *.txt",
      "sed -n 1p '{a,b}'",
      "git log {--output=x,}",
      "git diff -- *.ts",
      "git show ~",
      "git status && tail {-f,} app.log",
    ]) {
      expect(isQuick(command), command).toBe(false);
    }
    // The commands whose arguments the check does not test may have them.
    expect(isQuick("cat ~/a.txt lib/*.ts {a,b}.md")).toBe(true);
    expect(isQuick("tail -n 5 a~b")).toBe(true);
    expect(isQuick("echo 'a\\'; npm test")).toBe(false);
    // Inside single quotes anything goes but the quote itself.
    expect(isQuick("grep '$(x) `y` \\z' file")).toBe(true);
  });

  /** Commands that tripped earlier quick checks, and ones agents often write. */
  const TRICKY = [
    "npm test",
    "echo $(printf ok)",
    "cat <(printf ok)",
    "echo `date`",
    "echo $'\\'' ; npm test",
    "tail --fol\\\nlow=name f",
    "echo it's",
    "printf '%s\\n' \"a b\" | sort",
    "npm test 2>&1 | tail -5",
    'for f in *.ts; do wc -l "$f"; done',
    "cat <<'EOF'\nhello\nEOF",
    "line one\nline two",
    'echo "it\'s \\"quoted\\""',
    "  npm run build  ",
  ];

  it.each(TRICKY)(
    "LIVE-3, LIVE-4: the run command suggested for %j is quick, bare and as Codex wraps it",
    (command) => {
      const run = runCommandFor(command);
      expect(isQuick(run)).toBe(true);
      expect(isQuick(`/bin/bash -lc ${shellWord(run)}`)).toBe(true);
      expect(isQuick(`/bin/zsh -lc ${doubleQuoted(run)}`)).toBe(true);
    },
  );

  it("LIVE-4: a double-quoted wrapper the shell would expand is not read as the suggested form", () => {
    expect(isQuick(`bash -lc "bb undershell run -- '$(npm test)'"`)).toBe(false);
    expect(isQuick("bash -lc \"bb undershell run -- '`npm test`'\"")).toBe(false);
  });

  /** Ones meant to slip a second command past the quick check. */
  const ESCAPES = [
    ...TRICKY,
    ...TRICKY.map(runCommandFor),
    "echo $'\\'' ; ls",
    "echo a\\; npm test",
    "ls\nnpm test",
    "ls & npm test",
    "ls &>/dev/null; pwd",
    "cat a 2>&1 | head",
    "echo hi > >(npm test)",
    "ls #; npm test",
    "echo 'a;' \"b|c\" && pwd",
    "git status; git log --oneline -1",
    "tail -n 5 log.txt || cat log.txt",
    "ls|wc -l",
    "echo ''\"\"x",
    "bb undershell run -- 'npm test'\\''x'",
    "bb undershell run -- 'a'\\'' ; npm test ; '\\''b'",
    "ls; { npm test; }",
    "ls {a,b}",
  ];

  it.each(ESCAPES)(
    "LIVE-4: when %j is quick, bash runs nothing but quick-list commands",
    (command) => {
      if (!isQuick(command)) return;
      for (const words of runInBash(command)) expect(ranQuick(words), words.join(" ")).toBe(true);
    },
  );
});

/** The text as one double-quoted shell word. */
const doubleQuoted = (text: string) => `"${text.replace(/[\\"$`]/g, "\\$&")}"`;

/** A word as the quick check reads it whole: single-quoted, else double-quoted; null when neither holds it. */
function quoted(word: string): string | null {
  if (!/['\n]/.test(word)) return `'${word}'`;
  return /["$`\\\n]/.test(word) ? null : `"${word}"`;
}

/** A program bash ran, by its words, is quick: written with plain quotes, or as `run`'s suggested form. */
const ranQuick = (words: readonly string[]) =>
  isQuick(words.map((word) => quoted(word) ?? "$unreadable").join(" ")) ||
  isQuick(words.map(shellWord).join(" "));

/**
 * What bash runs for `command`, each program by its words: every
 * quick-list program and any other command is a stub that writes its words to
 * a log, so nothing really runs.
 */
function runInBash(command: string): string[][] {
  const bin = mkdtempSync(join(tmpdir(), "undershell-quick-"));
  try {
    const log = join(bin, "ran.log");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template.
    const record = '#!/bin/sh\nprintf "%s\\0" "${0##*/}" "$@" >>"$LOG"; printf "\\036" >>"$LOG"\n';
    for (const name of [
      "ls",
      "cat",
      "head",
      "tail",
      "wc",
      "grep",
      "rg",
      "find",
      "sed",
      "which",
      "bb",
      "git",
    ]) {
      writeFileSync(join(bin, name), record, { mode: 0o755 });
    }
    // Builtins and unknown commands record themselves the same way.
    const prelude = [
      'command_not_found_handle() { printf "%s\\0" "$@" >>"$LOG"; printf "\\036" >>"$LOG"; return 127; }',
      'echo() { printf "%s\\0" echo "$@" >>"$LOG"; printf "\\036" >>"$LOG"; }',
      'pwd() { printf "%s\\0" pwd "$@" >>"$LOG"; printf "\\036" >>"$LOG"; }',
      "",
    ].join("\n");
    const bash = spawnSync("/bin/bash", ["-c", prelude + command], {
      cwd: bin,
      encoding: "utf8",
      env: { PATH: bin, LOG: log },
      timeout: 5000,
    });
    const text = existsSync(log) ? readFileSync(log, "utf8") : "";
    const recorded = text
      .split("\x1e")
      .filter((line) => line !== "")
      .map((line) => line.split("\0").slice(0, -1));
    // bash before 4 has no command_not_found_handle: it says so on stderr.
    const missing = [...bash.stderr.matchAll(/: ([^:\n]+): command not found/g)].map(([, name]) => [
      name ?? "",
    ]);
    return [...recorded, ...missing];
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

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

  it("LIVE-3: denies a double-quoted <shell> -lc wrapper the shell would expand, and suggests running it whole", async () => {
    for (const command of [
      `bash -lc "bb undershell run -- '$(printf x >&2)'"`,
      'bash -lc "git status; echo `npm test`"',
      `/bin/zsh -lc "ls $(npm test)"`,
    ]) {
      const output = JSON.parse((await hook(command)).stdout || "null");
      expect(output?.hookSpecificOutput.permissionDecision, command).toBe("deny");
      expect(output.hookSpecificOutput.permissionDecisionReason).toContain(
        `Run this instead: ${runCommandFor(command)}\n`,
      );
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

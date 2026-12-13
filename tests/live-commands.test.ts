import { afterEach, describe, expect, it } from "vitest";
import type { CommandRow } from "../lib/commands-contract";
import { isRedirectedAttempt, runCommandOf, unwrapCommand } from "../lib/commands-item";
import { narrowRows } from "../lib/commands-view";
import {
  hookDecision,
  isDenyReason,
  routedCommand,
  runCommandFor,
  SANDBOXED,
  suggestedRun,
  terminalTitleFor,
} from "../lib/live-commands";
import { HOOK_BLOCKED } from "../lib/live-guards";
import { isLinkable, linkTerminal, linkTerminals } from "../lib/live-output";
import { NO_THREAD } from "../lib/live-run";
import { singleQuoted } from "../lib/shell-words";
import {
  commandsWorld,
  completed,
  disposeCommands,
  NOW,
  ran,
  startCommands,
  started,
  turn,
} from "./fixtures/commands-world";
import { commandRow, commandThread } from "./fixtures/fake-commands";

afterEach(async () => {
  await disposeCommands();
});

const T = NOW - 60 * 60 * 1000;

/** The hook's denial, as bb records it: completed, no exit code, denied. */
const denied = (seq: number, id: string, command: string) => {
  const spec = { id, command, status: "declined", approvalStatus: "denied" };
  return [started(seq, T, spec), completed(seq + 1, T, spec)];
};

/** The hook's deny reason for a command, from the hook itself. */
async function reasonFor(command: string): Promise<string> {
  const input = JSON.stringify({ tool_input: { command } });
  const decision = await hookDecision(input, "thr_1", async () => "full");
  return decision?.hookSpecificOutput.permissionDecisionReason ?? "";
}

/** How Claude Code records the hook's denial: failed, exit 1, its reason as the output. */
const hookError = async (seq: number, id: string, command: string) => {
  const spec = {
    id,
    command,
    exitCode: 1,
    aggregatedOutput: `PreToolUse:Bash hook error: ${await reasonFor(command)}`,
  };
  return [started(seq, T, spec), completed(seq + 1, T, spec)];
};

/** LIVE-3: the builder's run, the suggested form followed by quick parts. */
const PIPED_RUN = "bb undershell run -- 'bash /tmp/us-demo/colours.sh' 2>&1 | tail -1";

describe("live output: Commands", () => {
  it("LIVE-7, CMD-22: a command run through run reads as the command, unquoted, also from Codex", () => {
    expect(unwrapCommand("bb undershell run -- npm test")).toBe("npm test");
    expect(unwrapCommand("bb undershell run -- 'npm test 2>&1 | tail -5'")).toBe(
      "npm test 2>&1 | tail -5",
    );
    expect(unwrapCommand("bb undershell run -- 'echo '\\''hi'\\'''")).toBe("echo 'hi'");
    expect(unwrapCommand(`/bin/zsh -lc "bb undershell run -- 'npm test'"`)).toBe("npm test");
    // Anything else stays as recorded.
    expect(unwrapCommand("bb undershell services")).toBe("bb undershell services");
    expect(routedCommand("bb undershell run --")).toBeNull();
  });

  it("LIVE-7: the wrapper's argument reads as the CLI receives it: one quoted word, or plain words", () => {
    expect(routedCommand('bb undershell run -- "npm test"')).toBe("npm test");
    expect(routedCommand('bb undershell run -- "echo \\"hi\\""')).toBe('echo "hi"');
    expect(routedCommand("bb undershell run --  npm   test")).toBe("npm test");
    // More than the wrapper's call: not a routed command.
    expect(routedCommand("bb undershell run -- npm test | cat")).toBeNull();
    expect(routedCommand("bb undershell run -- 'npm test' && ls")).toBeNull();
    expect(routedCommand("bb undershell run -- 'npm test' extra")).toBeNull();
    // A line break ends the wrapper's call: the CLI got only the words before it.
    expect(routedCommand("bb undershell run -- npm\ntest")).toBeNull();
    expect(routedCommand("bb undershell run -- npm\ttest")).toBe("npm test");
    // zsh expands a word that starts with `=`, so the CLI got other words.
    expect(routedCommand("bb undershell run -- npm test =ls")).toBeNull();
    expect(routedCommand("bb undershell run -- 'npm test =ls'")).toBe("npm test =ls");
    expect(isRedirectedAttempt("npm test", "bb undershell run -- npm\ntest", true)).toBe(false);
    expect(unwrapCommand("bb undershell run -- npm test | cat")).toBe(
      "bb undershell run -- npm test | cat",
    );
  });

  it("LIVE-7, CMD-22: the row's command is the unwrapped command, and the row says it was routed", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T, { id: "run", command: "bb undershell run -- 'npm test'", exitCode: 0 }),
        ...ran(6, T, { id: "ls", command: "ls", exitCode: 0 }),
        ...ran(8, T, { id: "piped", command: PIPED_RUN, exitCode: 0 }),
        ...ran(10, T, { id: "then", command: "bb undershell run -- 'npm test' && rm -rf x" }),
        ...ran(12, T, { id: "spaced", command: "  bb undershell run -- 'npm test' | tail -1" }),
        ...ran(14, T, { id: "more", command: "bb undershell run -- 'npm test' --watch | tail -1" }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("run")).toMatchObject({ command: "npm test", runs: "npm test" });
    expect(view.row("ls")).toMatchObject({ command: "ls", runs: null });
    // The run followed only by quick parts, as LIVE-3 lets it through: a run, shown as recorded.
    expect(view.row("piped")).toMatchObject({
      command: PIPED_RUN,
      runs: "bash /tmp/us-demo/colours.sh",
    });
    // Followed by anything else (which the hook denies): not a run.
    expect(view.row("then")).toMatchObject({ runs: null });
    expect(view.row("spaced")).toMatchObject({ runs: "npm test" });
    // run got more than the quoted word: not the suggested run.
    expect(view.row("more")).toMatchObject({ runs: null });
  });

  it("LIVE-3, LIVE-7, LIVE-12: the hook and Commands read a run followed by quick parts the same way, as the command run got", async () => {
    const lets = async (command: string) => (await reasonFor(command)) === "";
    // Recorded; the hook lets it run; the suggested run it reads; what Commands says it ran.
    const cases: [string, boolean, ReturnType<typeof suggestedRun>, string | null][] = [
      [
        "bb undershell run -- 'npm test' | tail -1",
        true,
        { command: "npm test", quickRest: true },
        "npm test",
      ],
      [
        PIPED_RUN,
        true,
        { command: "bash /tmp/us-demo/colours.sh", quickRest: false },
        "bash /tmp/us-demo/colours.sh",
      ],
      [
        "bb undershell run -- 'npm test' > out.txt",
        true,
        { command: "npm test", quickRest: false },
        "npm test",
      ],
      // Leading blanks, and Codex's wrapper, as the hook reads past them.
      [
        "   bb undershell run -- 'npm test' | tail -1",
        true,
        { command: "npm test", quickRest: true },
        "npm test",
      ],
      [
        `/bin/zsh -lc "bb undershell run -- 'npm test' | tail -1"`,
        true,
        { command: "npm test", quickRest: true },
        "npm test",
      ],
      // run got more than the quoted word: the hook lets it through as a `bb` call (LIVE-4), not as the suggested run.
      ["bb undershell run -- 'x' 'y'", true, null, null],
      ["bb undershell run -- 'x'y", true, null, null],
      [`bb undershell run -- 'x'"y"`, true, null, null],
      ["bb undershell run -- 'x' --flag", true, null, null],
      ["bb undershell run -- 'npm test' --watch | tail -1", true, null, null],
      ["bb undershell run -- 'npm test'2>&1 | tail -1", true, null, null],
      // Followed by a part that is not quick: denied, and no run.
      [
        "bb undershell run -- 'npm test' && rm -rf x",
        false,
        { command: "npm test", quickRest: false },
        null,
      ],
      [
        "bb undershell run -- 'npm test' | tail -f",
        false,
        { command: "npm test", quickRest: false },
        null,
      ],
    ];
    for (const [recorded, allowed, run, runs] of cases) {
      expect(await lets(recorded), recorded).toBe(allowed);
      expect(suggestedRun(recorded), recorded).toEqual(run);
      expect(runCommandOf(recorded), recorded).toBe(runs);
    }
    // `run` titled its terminal with all it got, so the row takes neither terminal.
    const watch = {
      runs: runCommandOf("bb undershell run -- 'npm test' --watch | tail -1"),
      createdAt: T,
    };
    const terminals = ["npm test", "npm test --watch"].map((title) => ({
      id: title,
      title,
      status: "running",
      createdAt: T + 200,
    }));
    expect(linkTerminals([watch], terminals).size).toBe(0);
    // A bare run whose command is itself a piped run links by its whole command, as run titled it.
    const inner = "bb undershell run -- 'x' | tail -1";
    const bare = { runs: runCommandOf(runCommandFor(inner)), createdAt: T };
    const byTitle = (title: string) => ({
      id: title,
      title,
      status: "running",
      createdAt: T + 200,
    });
    expect(linkTerminal(bare, [byTitle("x")])).toBeNull();
    expect(linkTerminal(bare, [byTitle(inner)])?.id).toBe(inner);
  });

  it("LIVE-7, CMD-22: Find matches the unwrapped command", () => {
    const thread = commandThread({ id: "thr_1" });
    const row = commandRow({ itemId: "run", createdAt: T, command: "npm test", runs: "npm test" });
    const found = narrowRows([row], new Map([[thread.id, thread]]), {
      where: { kind: "everywhere" },
      threadId: null,
      failed: false,
      running: false,
      words: ["npm", "test"],
    });
    expect(found).toEqual([row]);
  });

  it("LIVE-13: a denied command is the redirected attempt only when the next command in its turn runs it through run", () => {
    for (const recorded of [true, false]) {
      expect(isRedirectedAttempt("npm test", "bb undershell run -- npm test", recorded)).toBe(true);
      expect(
        isRedirectedAttempt("npm test | tail", "bb undershell run -- 'npm test | tail'", recorded),
      ).toBe(true);
      expect(isRedirectedAttempt("npm test", "bb undershell run -- npm run build", recorded)).toBe(
        false,
      );
      expect(isRedirectedAttempt("npm test", "npm test", recorded)).toBe(false);
      expect(
        isRedirectedAttempt("npm test | cat", "bb undershell run -- npm test | cat", recorded),
      ).toBe(false);
      expect(isRedirectedAttempt("npm test", 'bb undershell run -- "npm test"', recorded)).toBe(
        true,
      );
      expect(isRedirectedAttempt("npm test", null, recorded)).toBe(false);
      // Its suggested run followed only by quick parts, read as LIVE-7 reads it.
      for (const piped of [
        "bb undershell run -- 'npm test' | tail -1",
        "bb undershell run -- 'npm test' 2>&1 | tail -1",
      ])
        expect(isRedirectedAttempt("npm test", piped, recorded), piped).toBe(true);
      for (const other of [
        "bb undershell run -- 'npm test' --watch | tail -1",
        "bb undershell run -- 'npm test' | tail -f",
      ])
        expect(isRedirectedAttempt("npm test", other, recorded), other).toBe(false);
    }
    // A double-quoted wrapper is given to run whole; older rows ran its script.
    const wrapped = 'bash -lc "npm test"';
    expect(isRedirectedAttempt(wrapped, runCommandFor(wrapped), true)).toBe(true);
    expect(isRedirectedAttempt(wrapped, "bb undershell run -- npm test", true)).toBe(true);
    expect(isRedirectedAttempt("bash -lc 'npm test'", runCommandFor("npm test"), true)).toBe(true);
    expect(isRedirectedAttempt(wrapped, "bb undershell run -- npm run build", true)).toBe(false);
  });

  it("LIVE-13: an attempt known only by its deny reason is redirected only by the exact run that reason gave", () => {
    // Its script can expand differently from the wrapper ($HOME here), so it is not the same command.
    const wrapped = 'bash -lc "echo $HOME; npm test"';
    expect(isRedirectedAttempt(wrapped, runCommandFor(wrapped), false)).toBe(true);
    expect(isRedirectedAttempt(wrapped, runCommandFor("echo $HOME; npm test"), false)).toBe(false);
    // A single-quoted wrapper's reason gives its script, as written.
    expect(isRedirectedAttempt("bash -lc 'npm test'", runCommandFor("npm test"), false)).toBe(true);
    expect(
      isRedirectedAttempt("bash -lc 'npm test'", runCommandFor("bash -lc 'npm test'"), false),
    ).toBe(false);
  });

  it("LIVE-13: an output is the hook's deny reason only when it gives that command's run, on its first line", async () => {
    for (const command of ["npm test", "npm test\nnpm run build", "bash -lc 'npm test'"]) {
      const reason = await reasonFor(command);
      expect(isDenyReason(reason, command), command).toBe(true);
      expect(isDenyReason(`PreToolUse:Bash hook error: ${reason}`, command), command).toBe(true);
      expect(isDenyReason(`log line\n${reason}`, command), command).toBe(false);
    }
    const reason = await reasonFor("npm test");
    expect(isDenyReason(reason, "npm run build")).toBe(false);
    expect(isDenyReason(reason, "npm tes")).toBe(false);
    expect(isDenyReason("npm ERR! Test failed.", "npm test")).toBe(false);
    expect(isDenyReason("", "npm test")).toBe(false);
  });

  it("LIVE-12, LIVE-7: the row of a suggested run, bare or as Codex wraps it, links to the terminal run titles with its command", () => {
    const long = `node scripts/check.js ${"--flag ".repeat(40)}`;
    for (const command of [
      "npm test",
      "npm test =ls",
      'bash -lc "npm test"',
      "echo 'it' | tail",
      long,
    ]) {
      const terminal = {
        id: "term",
        title: terminalTitleFor(command),
        status: "running",
        createdAt: T,
      };
      expect(terminal.title.length).toBeLessThanOrEqual(200);
      for (const recorded of [
        runCommandFor(command),
        `/bin/bash -lc ${singleQuoted(runCommandFor(command))}`,
      ]) {
        expect(unwrapCommand(recorded), recorded).toBe(command);
        const row = { runs: runCommandOf(recorded), createdAt: T };
        expect(linkTerminal(row, [terminal]), recorded).toBe(terminal);
      }
    }
  });

  it("LIVE-12: a terminal links only rows it started no more than 2 s before, and at most one row, the one started closest before it", () => {
    const at = (id: string, createdAt: number, status = "running") => ({
      id,
      title: "npm test",
      status,
      createdAt,
    });
    const first = { runs: "npm test", createdAt: T };
    const second = { runs: "npm test", createdAt: T + 60_000 };
    // A terminal that started 2 s before the command still links; 3 s before doesn't.
    expect(linkTerminal(first, [at("lead", T - 2_000)])?.id).toBe("lead");
    expect(linkTerminal(first, [at("early", T - 3_000)])).toBeNull();
    // Two runs of the same command, the first backgrounded and still running,
    // the second already ended: the first's terminal never links the second.
    const links = linkTerminals(
      [first, second],
      [at("t1", T + 300), at("t2", T + 60_300, "exited")],
    );
    expect(links.get(first)?.id).toBe("t1");
    expect(links.has(second)).toBe(false);
    // Both running: each row gets its own terminal, never both the same one.
    const both = linkTerminals([first, second], [at("t1", T + 300), at("t2", T + 60_300)]);
    expect(both.get(first)?.id).toBe("t1");
    expect(both.get(second)?.id).toBe("t2");
  });

  it("LIVE-12: a terminal goes to the row that started closest before it, not a later row that started nearer, and never to a row Undershell refused", () => {
    const terminal = { id: "t1", title: "npm test", status: "running", createdAt: T + 200 };
    const ran = { runs: "npm test", createdAt: T };
    const later = { runs: "npm test", createdAt: T + 300 };
    const links = linkTerminals([ran, later], [terminal]);
    expect(links.get(ran)?.id).toBe("t1");
    expect(links.has(later)).toBe(false);
    // A refused run of the same command, recorded between the two, takes nothing.
    const refused = { runs: "npm test", createdAt: T + 150, notStarted: "sandboxed" as const };
    const withRefused = linkTerminals([ran, refused], [terminal]);
    expect(withRefused.get(ran)?.id).toBe("t1");
    expect(withRefused.has(refused)).toBe(false);
    expect(linkTerminal(refused, [terminal])).toBeNull();
    // With no row started before it, the 2 s lead lets a terminal whose clock runs early link.
    expect(linkTerminals([later], [terminal]).get(later)?.id).toBe("t1");
  });

  it("LIVE-12, LIVE-7: a run followed only by quick parts links by the run's command, as the builder ran it", () => {
    const terminal = {
      id: "term",
      title: terminalTitleFor("bash /tmp/us-demo/colours.sh"),
      status: "running",
      createdAt: T + 400,
    };
    const piped = { runs: runCommandOf(PIPED_RUN), createdAt: T };
    expect(linkTerminal(piped, [terminal])).toBe(terminal);
    const unwrapped = runCommandOf("bash /tmp/us-demo/colours.sh | tail -1");
    expect(linkTerminal({ runs: unwrapped, createdAt: T }, [terminal])).toBeNull();
  });

  it("LIVE-12: a terminal links a row only when it started no more than 60 s after it", () => {
    const terminal = {
      id: "new",
      title: "bash /tmp/us-demo/colours.sh",
      status: "running",
      createdAt: T,
    };
    const stale = { runs: "bash /tmp/us-demo/colours.sh", createdAt: T - 33 * 60_000 };
    const recent = { runs: "bash /tmp/us-demo/colours.sh", createdAt: T - 30_000 };
    expect(linkTerminal(stale, [terminal])).toBeNull();
    expect(linkTerminal(recent, [terminal])).toBe(terminal);
    expect(linkTerminal({ ...recent, createdAt: T - 60_000 }, [terminal])).toBe(terminal);
    expect(linkTerminal({ ...recent, createdAt: T - 60_001 }, [terminal])).toBeNull();
    // The old row never takes the new run's terminal, even as the only row with its title.
    const piped = { runs: runCommandOf(PIPED_RUN), createdAt: T - 200 };
    const links = linkTerminals([stale, piped], [terminal]);
    expect(links.has(stale)).toBe(false);
    expect([...links.values()]).toEqual([terminal]);
  });

  it("LIVE-12: running routed rows link, and completed routed rows link only when they started in the last 24 hours", () => {
    const row = (outcome: CommandRow["outcome"], createdAt: number, runs: string | null = "x") =>
      commandRow({ itemId: "r", outcome, createdAt, runs });
    const now = T + 25 * 60 * 60 * 1000;
    expect(isLinkable(row({ kind: "running" }, T), now)).toBe(true);
    expect(isLinkable(row({ kind: "exit", code: 0 }, now - 60_000), now)).toBe(true);
    expect(isLinkable(row({ kind: "status", status: "interrupted" }, now - 60_000), now)).toBe(
      true,
    );
    expect(isLinkable(row({ kind: "exit", code: 0 }, T), now)).toBe(false);
    expect(isLinkable(row({ kind: "running" }, now, null), now)).toBe(false);
  });

  it("LIVE-13, CMD-23: the redirected attempt is hidden, other denied commands are listed", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...denied(4, "attempt", "npm test"),
        ...ran(6, T, { id: "routed", command: "bb undershell run -- npm test", exitCode: 0 }),
        ...denied(8, "rm", "rm -rf /tmp/x"),
        ...ran(10, T, { id: "other", command: "ls", exitCode: 0 }),
        ...denied(12, "late", "npm run build"),
        ...turn(14, T),
        ...ran(17, T, { id: "next-turn", command: "bb undershell run -- npm run build" }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("attempt").redirected).toBe(true);
    expect(view.row("rm")).toMatchObject({ redirected: false, outcome: { kind: "denied" } });
    // The run came in another turn: not this attempt's redirect.
    expect(view.row("late").redirected).toBe(false);
    const rows = [...view.rows.values()];
    const threads = new Map([...view.threads.entries()]);
    const shown = narrowRows(rows, threads, {
      where: { kind: "everywhere" },
      threadId: null,
      failed: false,
      running: false,
      words: [],
    }).map((row) => row.itemId);
    expect(shown).not.toContain("attempt");
    expect(shown).toContain("rm");
  });

  it("CMD-28: a run whose recorded output starts with one of run's refusals is not started, and says which; Failed leaves it out", async () => {
    const w = commandsWorld();
    const refused = (seq: number, id: string, output: string) =>
      ran(seq, T, {
        id,
        command: `bb undershell run -- ${id}`,
        exitCode: 2,
        aggregatedOutput: output,
      });
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...refused(4, "sandboxed", SANDBOXED.run),
        ...refused(6, "blocked", `${HOOK_BLOCKED} (guard.sh):\nno deploys on Friday\n`),
        // As Claude Code records a failed command: its exit code first.
        ...refused(16, "claude-code", `Exit code 2\n${SANDBOXED.run}`),
        ...refused(8, "no-thread", NO_THREAD),
        // Its own command printed it, after starting: not a refusal.
        ...refused(10, "later", `building…\n${SANDBOXED.run}`),
        // Not run through run: what it printed is its own.
        ...ran(12, T, {
          id: "echo",
          command: "cat notes.txt",
          exitCode: 2,
          aggregatedOutput: NO_THREAD,
        }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("sandboxed").notStarted).toBe("sandboxed");
    expect(view.row("blocked").notStarted).toBe("blocked");
    expect(view.row("no-thread").notStarted).toBe("no-thread");
    expect(view.row("claude-code").notStarted).toBe("sandboxed");
    expect(view.row("later").notStarted).toBeNull();
    expect(view.row("echo").notStarted).toBeNull();
    const rows = ["sandboxed", "blocked", "no-thread", "later", "echo"].map((id) => view.row(id));
    const failed = narrowRows(rows, new Map(), {
      where: { kind: "everywhere" },
      failed: true,
      running: false,
      threadId: null,
      words: [],
    }).map((row) => row.itemId);
    expect(failed).toEqual(["later", "echo"]);
  });

  it("CMD-28: a refused run followed by quick parts is not started when its recorded output still starts with the refusal; a refusal tail cut is not seen", async () => {
    const blocked = `${HOOK_BLOCKED} (guard.sh):\nno deploys on Friday\n`;
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        // run refuses on stderr; `2>&1 | tail -1` keeps a one-line refusal whole.
        ...ran(4, T, {
          id: "sandboxed",
          command: "bb undershell run -- 'npm test' 2>&1 | tail -1",
          exitCode: 0,
          aggregatedOutput: SANDBOXED.run,
        }),
        // Without `2>&1`, the refusal reaches the agent past tail.
        ...ran(6, T, {
          id: "blocked",
          command: "bb undershell run -- 'npm test' | tail -1",
          exitCode: 0,
          aggregatedOutput: blocked,
        }),
        // tail keeps only the blocking hook's reason: the recorded output starts with no refusal.
        ...ran(8, T, {
          id: "cut",
          command: "bb undershell run -- 'npm test' 2>&1 | tail -1",
          exitCode: 0,
          aggregatedOutput: blocked.split("\n").at(-2) ?? "",
        }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("sandboxed").notStarted).toBe("sandboxed");
    expect(view.row("blocked").notStarted).toBe("blocked");
    expect(view.row("cut")).toMatchObject({ notStarted: null, outcome: { kind: "exit", code: 0 } });
  });

  it("LIVE-13, CMD-23: an attempt recorded as exit 1 with the hook's deny reason is hidden, any other exit 1 is listed", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...(await hookError(4, "attempt", "npm test")),
        ...ran(6, T, { id: "routed", command: "bb undershell run -- npm test", exitCode: 0 }),
        ...ran(8, T, {
          id: "failed",
          command: "npm run build",
          exitCode: 1,
          aggregatedOutput: "npm ERR! Build failed.",
        }),
        ...ran(10, T, { id: "rerun", command: "bb undershell run -- npm run build", exitCode: 0 }),
        ...ran(12, T, {
          id: "other-reason",
          command: "npm run lint",
          exitCode: 1,
          aggregatedOutput: `PreToolUse:Bash hook error: ${await reasonFor("npm test")}`,
        }),
        ...ran(14, T, { id: "lint", command: "bb undershell run -- npm run lint", exitCode: 0 }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("attempt").redirected).toBe(true);
    expect(view.row("failed")).toMatchObject({
      redirected: false,
      outcome: { kind: "exit", code: 1 },
    });
    // Another command's reason is not this command's denial.
    expect(view.row("other-reason").redirected).toBe(false);
  });

  it("LIVE-13, CMD-23: an exit-1 attempt with a double-quoted wrapper is hidden by the exact suggested run, not by a run of its script", async () => {
    const wrapped = 'bash -lc "echo $HOME; npm test"';
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...(await hookError(4, "script-run", wrapped)),
        ...ran(6, T, { id: "script", command: runCommandFor("echo $HOME; npm test"), exitCode: 0 }),
        ...turn(8, T),
        ...(await hookError(11, "exact-run", wrapped)),
        ...ran(13, T, { id: "exact", command: runCommandFor(wrapped), exitCode: 0 }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("script-run")).toMatchObject({
      redirected: false,
      outcome: { kind: "exit", code: 1 },
    });
    expect(view.row("exact-run").redirected).toBe(true);
  });

  it("LIVE-13, CMD-23: a denied attempt retried as its run followed by quick parts is hidden; a retry of another shape leaves it listed", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...denied(4, "piped", "npm test"),
        ...ran(6, T, { id: "piped-run", command: "bb undershell run -- 'npm test' | tail -1" }),
        ...turn(8, T),
        ...(await hookError(11, "reason", "npm test")),
        ...ran(13, T, { id: "reason-run", command: "bb undershell run -- 'npm test' | tail -1" }),
        ...turn(15, T),
        ...denied(18, "watch", "npm test"),
        ...ran(20, T, {
          id: "watch-run",
          command: "bb undershell run -- 'npm test' --watch | tail -1",
        }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("piped").redirected).toBe(true);
    expect(view.row("reason").redirected).toBe(true);
    // run got more than the denied command: not its redirect, so both rows are listed.
    expect(view.row("watch").redirected).toBe(false);
    expect(view.row("watch-run").runs).toBeNull();
  });

  it("LIVE-13, CMD-23: an attempt read before its run is hidden once the run is read", async () => {
    const w = commandsWorld();
    w.events = { thr_1: [...turn(1, T), ...denied(4, "attempt", "npm test")] };
    const { page, emit } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("attempt").redirected).toBe(false);
    w.events.thr_1?.push(started(6, T, { id: "routed", command: "bb undershell run -- npm test" }));
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("attempt").redirected).toBe(true);
    // The same for an attempt recorded as exit 1 with the hook's deny reason.
    w.events.thr_1?.push(...(await hookError(8, "exit-1", "npm run build")));
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("exit-1").redirected).toBe(false);
    w.events.thr_1?.push(
      started(10, T, { id: "rerun", command: "bb undershell run -- npm run build" }),
    );
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("exit-1").redirected).toBe(true);
  });
});

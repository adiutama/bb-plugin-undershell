import { afterEach, describe, expect, it } from "vitest";
import { MIGRATIONS } from "../lib/commands";
import {
  applyCommandEvent,
  type CommandRecord,
  commandDuration,
  commandFolder,
  commandOutcome,
  unwrapCommand,
} from "../lib/commands-item";
import {
  accepted,
  commandsWorld,
  completed,
  DAY,
  deferred,
  disposeCommands,
  NOW,
  notice,
  Page,
  ran,
  request,
  SINCE,
  said,
  startCommands,
  started,
  steer,
  turn,
  turnStarted,
} from "./fixtures/commands-world";
import { thread } from "./fixtures/fake-bb";

afterEach(disposeCommands);

const T = NOW - 60 * 60 * 1000;

/** The `threads.events.list` calls made for a thread. */
const readsOf = (sdk: any, threadId: string) =>
  sdk.threads.events.list.mock.calls
    .map(([args]: any[]) => args)
    .filter((args: any) => args.threadId === threadId);

/** A command item as bb records it, with the fields the index reads. */
const commandItemOf = (status: string) => ({
  id: "dev",
  command: "npm run dev",
  cwd: "",
  status,
  approvalStatus: null,
  exitCode: null,
  durationMs: null,
  truncated: false,
  denyReason: false,
  notStarted: null,
});

const record = (overrides: Partial<CommandRecord>): CommandRecord => ({
  itemId: "i1",
  startedSeq: 10,
  startedAt: T,
  completedSeq: 11,
  completedAt: T + 4200,
  command: "npm test",
  cwd: "",
  status: "completed",
  approvalStatus: null,
  exitCode: 0,
  durationMs: null,
  messageSeq: 9,
  turnId: "t1",
  truncated: false,
  denyReason: false,
  notStarted: null,
  ...overrides,
});

describe("commands: what is listed", () => {
  it("CMD-2: lists commandExecution items only, never file edits, tool or MCP calls, or messages", async () => {
    const w = commandsWorld();
    const item = (seq: number, type: string) => ({
      seq,
      createdAt: T + seq,
      type: "item/completed",
      data: { item: { type, id: `x-${seq}`, command: "not a command" } },
    });
    w.events = {
      thr_1: [
        ...turn(1, T),
        item(4, "fileChange"),
        item(5, "toolCall"),
        item(6, "mcpToolCall"),
        said(7, T + 7),
        ...ran(8, T + 8, { id: "c1", command: "ls", exitCode: 0 }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["c1"]);
  });

  it("CMD-3: reads every thread bb lists, archived and hidden ones and those on another machine", async () => {
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_live", updatedAt: NOW - 1000 }),
        thread({ id: "thr_archived", archivedAt: NOW - 500, updatedAt: NOW - 400 }),
        thread({ id: "thr_side", visibility: "hidden", updatedAt: NOW - 300 }),
        thread({
          id: "thr_remote",
          environmentId: "env_remote",
          projectId: "proj_2",
          updatedAt: NOW - 200,
        }),
      ],
    });
    w.events = Object.fromEntries(
      w.threads.map((t) => [
        t.id,
        [...turn(1, T), ...ran(4, T + 1, { id: t.id, command: "ls", exitCode: 0 })],
      ]),
    );
    const { page, sdk } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(
      view
        .list()
        .map((row) => row.threadId)
        .sort(),
    ).toEqual(["thr_archived", "thr_live", "thr_remote", "thr_side"]);
    expect(view.threads.get("thr_archived")).toMatchObject({ archived: true, hidden: false });
    expect(view.threads.get("thr_side")).toMatchObject({ archived: false, hidden: true });
    expect(view.threads.get("thr_remote")).toMatchObject({
      projectName: "undershell",
      environmentName: "bb/fold-rows",
      hostId: "host_2",
    });
    const asked = sdk.threads.list.mock.calls.map(([args]: any[]) => args);
    expect(asked).toContainEqual(expect.objectContaining({ includeHidden: true }));
    expect(asked).toContainEqual(expect.objectContaining({ includeHidden: true, archived: true }));
  });

  it("CMD-3: pages through the thread list past its page size", async () => {
    const threads = Array.from({ length: 501 }, (_, i) =>
      thread({ id: `thr_${i}`, updatedAt: SINCE - DAY }),
    );
    threads[500] = thread({ id: "thr_500", updatedAt: NOW - 1000 });
    const w = commandsWorld({ threads });
    w.events = { thr_500: [...turn(1, T), ...ran(4, T, { id: "c", command: "ls", exitCode: 0 })] };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.list().map((row) => row.threadId)).toEqual(["thr_500"]);
  });
});

describe("commands: how a command reads", () => {
  it("CMD-5: unwraps `<shell> -lc '<command>'`, quotes and all, and leaves anything else as recorded", () => {
    expect(unwrapCommand("/bin/zsh -lc 'npm run check'")).toBe("npm run check");
    expect(unwrapCommand("/bin/bash -lc 'echo '\\''hi there'\\'' | wc -c'")).toBe(
      "echo 'hi there' | wc -c",
    );
    expect(unwrapCommand("/bin/zsh -lc 'line one\nline two'")).toBe("line one\nline two");
    expect(unwrapCommand("bash -lc 'ls'")).toBe("ls");
    // Not one single-quoted word: shown as recorded.
    expect(unwrapCommand("/bin/zsh -lc 'ls' extra")).toBe("/bin/zsh -lc 'ls' extra");
    expect(unwrapCommand("/bin/zsh -lc ls")).toBe("/bin/zsh -lc ls");
    expect(unwrapCommand("npm test -- -lc 'x'")).toBe("npm test -- -lc 'x'");
    expect(unwrapCommand("git status")).toBe("git status");
  });

  it('CMD-5: unwraps `<shell> -lc "<command>"`, reading `\\"`, `\\\\`, `` \\` `` and `\\$` as the character', () => {
    // Codex double-quotes a command that holds a single quote.
    expect(unwrapCommand(`/bin/zsh -lc "rg -n 'CMD-5' docs"`)).toBe("rg -n 'CMD-5' docs");
    expect(unwrapCommand(`/bin/zsh -lc "echo \\"hi\\""`)).toBe('echo "hi"');
    expect(unwrapCommand(`/bin/zsh -lc "printf 'a\\\\nb'"`)).toBe("printf 'a\\nb'");
    expect(unwrapCommand('/bin/zsh -lc "echo \\`date\\`"')).toBe("echo `date`");
    expect(unwrapCommand(`/bin/zsh -lc "echo \\$HOME"`)).toBe("echo $HOME");
    // Any other backslash is kept, as the shell keeps it.
    expect(unwrapCommand(`/bin/zsh -lc "sed 's/\\t/ /' f"`)).toBe("sed 's/\\t/ /' f");
    expect(unwrapCommand(`/bin/bash -lc "line one\nline two"`)).toBe("line one\nline two");
    // Not one double-quoted word: shown as recorded.
    expect(unwrapCommand(`/bin/zsh -lc "ls" extra`)).toBe(`/bin/zsh -lc "ls" extra`);
    expect(unwrapCommand(`/bin/zsh -lc "a"b"`)).toBe(`/bin/zsh -lc "a"b"`);
    expect(unwrapCommand(`/bin/zsh -lc "ls\\"`)).toBe(`/bin/zsh -lc "ls\\"`);
  });

  it("CMD-5, CMD-21: rows carry the unwrapped command, nothing masked", async () => {
    const w = commandsWorld();
    const secret = "curl -H 'Authorization: Bearer sk-live-123' https://api.example.com";
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T + 1, { id: "codex", command: "/bin/zsh -lc 'npm run check'", exitCode: 0 }),
        ...ran(6, T + 2, { id: "token", command: secret, exitCode: 0 }),
        ...ran(8, T + 3, { id: "quoted", command: `/bin/zsh -lc "${secret}"`, exitCode: 0 }),
      ],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("codex").command).toBe("npm run check");
    expect(view.row("token").command).toBe(secret);
    expect(view.row("quoted").command).toBe(secret);
  });

  it("CMD-6: a command's message is the request that started its turn, not the agent's message before it", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T + 1, { id: "first", command: "ls", exitCode: 0 }),
        said(6, T + 2),
        ...ran(7, T + 3, { id: "second", command: "pwd", exitCode: 0 }),
      ],
    };
    const { page, emit } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("first").messageSeq).toBe(1);
    // The agent spoke mid-turn: bb folds that message away, so the link is the request.
    expect(view.row("second").messageSeq).toBe(1);
    // Read later, after the newest seq read: the request comes from what was read before.
    w.events.thr_1?.push(...ran(9, T + 4, { id: "third", command: "date", exitCode: 0 }));
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("third").messageSeq).toBe(1);
    expect(view.row("third").seq).toBe(9);
    // A new turn: its commands link to its own request.
    w.events.thr_1?.push(
      ...turn(11, T + 5),
      ...ran(14, T + 6, { id: "fourth", command: "whoami", exitCode: 0 }),
    );
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("fourth").messageSeq).toBe(11);
  });

  it("CMD-6: an index stored before commands linked to their turn's request is emptied and read again", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T + 1, { id: "first", command: "ls", exitCode: 0 }),
        said(6, T + 2),
        ...ran(7, T + 3, { id: "second", command: "pwd", exitCode: 0 }),
      ],
    };
    // As the earlier version left it: its 3 migrations, every event read, and
    // "second" linked to the agent's message, plus a row no event backs.
    const stale = (db: any) => {
      db.prepare(
        `INSERT INTO command_threads VALUES ('thr_1', 8, 1, NULL, 1, 6, 1, ${NOW - 1000})`,
      ).run();
      const row = db.prepare(
        `INSERT INTO command_rows VALUES ('thr_1', ?, ${T}, ?, ${T}, ?, ${T}, ?, '', 'completed',
          NULL, 0, NULL, ?, 0, ?)`,
      );
      row.run("second", 7, 8, "pwd", 6, 1);
      row.run("ghost", 9, 10, "rm -rf build", 6, 2);
    };
    const server = await startCommands(w, {}, (storage) => {
      const db = storage.database();
      storage.migrate(db, MIGRATIONS.slice(0, 3));
      stale(db);
    });
    const view = server.page();
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["second", "first"]);
    expect(view.row("second").messageSeq).toBe(1);
    // Read again from the start.
    expect(readsOf(server.sdk, "thr_1").length).toBeGreaterThan(0);
  });

  it("CMD-6: a request accepted into the running turn (a steer) never becomes the link", async () => {
    const w = commandsWorld();
    // The first read ends between the turn's start and its first input.
    w.events = { thr_1: [request(1, T), turnStarted(2, T, "t1")] };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    w.events.thr_1?.push(
      accepted(3, T, "t1", 1),
      ...ran(4, T + 1, { id: "before", command: "ls", exitCode: 0 }),
      request(6, T + 2),
      accepted(7, T + 2, "t1", 6),
      ...ran(8, T + 3, { id: "after", command: "pwd", exitCode: 0 }),
    );
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("before").messageSeq).toBe(1);
    expect(view.row("after").messageSeq).toBe(1);
    // Read in one backward pass, as a fresh index reads it.
    const fresh = (await startCommands(w)).page();
    await fresh.settle();
    expect(fresh.row("after").messageSeq).toBe(1);
  });

  it("CMD-6: a request sent during a turn that bb starts a new turn with links that turn's commands only", async () => {
    const w = commandsWorld();
    // An `auto` request: sent while t1 runs, accepted when t2 starts.
    w.events = {
      thr_1: [
        ...turn(1, T, "t1"),
        request(4, T + 1),
        started(5, T + 2, { id: "slow", command: "npm test" }),
      ],
    };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    w.events.thr_1?.push(
      turnStarted(6, T + 3, "t2"),
      accepted(7, T + 3, "t2", 4),
      // t1's command completes after t2 started.
      {
        ...completed(8, T + 4, { id: "slow", command: "npm test", exitCode: 0 }),
        scope: { kind: "turn", turnId: "t1" },
      },
      ...ran(9, T + 5, { id: "next", command: "ls", exitCode: 0 }),
    );
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("slow").messageSeq).toBe(1);
    expect(view.row("next").messageSeq).toBe(4);
    const fresh = (await startCommands(w)).page();
    await fresh.settle();
    expect(fresh.row("slow").messageSeq).toBe(1);
    expect(fresh.row("next").messageSeq).toBe(4);
  });

  it("CMD-6: a backward read past a steer before the window goes on to the request that started the turn", async () => {
    const old = SINCE - DAY;
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, old - DAY, "t1"),
        ...ran(4, old - DAY, { id: "ancient", command: "ls", exitCode: 0 }),
        ...turn(6, old, "t6"),
        ...ran(9, old, { id: "early", command: "ls", exitCode: 0 }),
        request(11, old),
        accepted(12, old, "t6", 11),
        ...ran(13, T, { id: "late", command: "pwd", exitCode: 0 }),
      ],
    };
    const { page, sdk } = await startCommands(w, { pageSize: 2 });
    const view = page();
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["late"]);
    expect(view.row("late").messageSeq).toBe(6);
    // Past the steer at 11, back to t6's request at 6 (the page before 7), and no further.
    expect(readsOf(sdk, "thr_1").map((args: any) => args.beforeSeq)).toEqual([
      undefined,
      "13",
      "11",
      "9",
      "7",
    ]);
  });

  it("CMD-6: a turn a system notice started links to its final top-level agent reply", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T, "t1", notice),
        ...ran(4, T + 1, { id: "first", command: "ls", exitCode: 0 }),
        said(6, T + 2),
        ...ran(7, T + 3, { id: "second", command: "pwd", exitCode: 0 }),
      ],
    };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    // bb shows the notice as no message: the link is the reply so far.
    expect(view.row("first").messageSeq).toBe(6);
    expect(view.row("second").messageSeq).toBe(6);
    w.events.thr_1?.push(
      // A subagent's message is not a reply of the turn.
      {
        seq: 9,
        createdAt: T + 4,
        type: "item/completed",
        data: { item: { type: "agentMessage", id: "sub", text: "x", parentToolCallId: "task" } },
      },
      said(10, T + 5),
      {
        seq: 11,
        createdAt: T + 6,
        type: "item/completed",
        data: { item: { type: "agentMessage", id: "sub2", text: "y", parentToolCallId: "task" } },
      },
    );
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("first").messageSeq).toBe(10);
    expect(view.row("second").messageSeq).toBe(10);
    const fresh = (await startCommands(w)).page();
    await fresh.settle();
    expect(fresh.row("first").messageSeq).toBe(10);
  });

  it("CMD-6: a running turn a system notice started links to the thread only until its first reply", async () => {
    const w = commandsWorld({
      threads: [thread({ id: "thr_1", status: "active", updatedAt: NOW - 1000 })],
    });
    w.events = {
      thr_1: [
        ...turn(1, T, "t1", notice),
        started(4, T + 1, { id: "dev", command: "npm run dev" }),
      ],
    };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    expect(view.row("dev").messageSeq).toBeNull();
    w.events.thr_1?.push(said(5, T + 2));
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("dev").messageSeq).toBe(5);
  });

  it("CMD-6: a turn bb started with no request links to its final reply, never to a steer accepted into it", async () => {
    // thr_2bs52h5erd's turn t7: a background task finished and bb started the
    // turn with no request; an agent's steer came while the second command ran.
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(800, T, "t6"),
        said(803, T),
        turnStarted(807, T + 1, "t7"),
        ...ran(809, T + 2, { id: "c809", command: "ls", exitCode: 0 }),
        said(825, T + 3),
        started(827, T + 4, { id: "c827", command: "npm test" }),
      ],
    };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    w.events.thr_1?.push(
      steer(828, T + 5, "t7"),
      accepted(829, T + 5, "t7", 828),
      completed(830, T + 6, { id: "c827", command: "npm test", exitCode: 0 }),
      said(840, T + 7),
      ...ran(842, T + 8, { id: "c842", command: "pwd", exitCode: 0 }),
      said(868, T + 9),
    );
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    for (const id of ["c809", "c827", "c842"]) expect(view.row(id).messageSeq).toBe(868);
    const fresh = (await startCommands(w)).page();
    await fresh.settle();
    for (const id of ["c809", "c827", "c842"]) expect(fresh.row(id).messageSeq).toBe(868);
  });

  it("CMD-6: a running turn bb started with no request links to the thread only until its first reply", async () => {
    const w = commandsWorld({
      threads: [thread({ id: "thr_1", status: "active", updatedAt: NOW - 1000 })],
    });
    w.events = {
      thr_1: [
        ...turn(1, T, "t1"),
        turnStarted(4, T + 1, "t4"),
        started(5, T + 2, { id: "dev", command: "npm run dev" }),
      ],
    };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    expect(view.row("dev").messageSeq).toBeNull();
    // A request accepted after the turn's first command did not start it.
    w.events.thr_1?.push(request(6, T + 3), accepted(7, T + 3, "t4", 6));
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("dev").messageSeq).toBeNull();
    w.events.thr_1?.push(said(8, T + 4));
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("dev").messageSeq).toBe(8);
  });

  it("CMD-6: a backward read across a turn bb started with no request stops at the first request before the window", async () => {
    const old = SINCE - DAY;
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, old - DAY, "t1"),
        ...ran(4, old - DAY, { id: "ancient", command: "ls", exitCode: 0 }),
        // Sent and never accepted: where the read can stop.
        request(6, old),
        turnStarted(7, old, "t7"),
        // A steer accepted before anything else of the turn still didn't start it.
        steer(8, old, "t7"),
        accepted(9, old, "t7", 8),
        ...ran(10, T, { id: "late", command: "pwd", exitCode: 0 }),
        said(12, T + 1),
      ],
    };
    const { page, sdk } = await startCommands(w, { pageSize: 2 });
    const view = page();
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["late"]);
    expect(view.row("late").messageSeq).toBe(12);
    // Past the turn's start at 7 to the request at 6, and no further.
    expect(readsOf(sdk, "thr_1").map((args: any) => args.beforeSeq)).toEqual([
      undefined,
      "11",
      "9",
      "7",
    ]);
  });

  it("CMD-6: a command that started with no link keeps none when it completes", () => {
    const start = applyCommandEvent(
      undefined,
      { kind: "started", seq: 5, createdAt: T, turnId: "t4", item: commandItemOf("pending") },
      null,
    );
    const done = applyCommandEvent(
      start,
      {
        kind: "completed",
        seq: 9,
        createdAt: T + 1,
        turnId: "t4",
        item: commandItemOf("completed"),
      },
      7,
    );
    expect(done.messageSeq).toBeNull();
  });

  it("CMD-6: an index stored before steers were told apart is emptied and read again", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        request(4, T + 1),
        accepted(5, T + 1, "t1", 4),
        ...ran(6, T + 2, { id: "after", command: "pwd", exitCode: 0 }),
      ],
    };
    // As the earlier version left it: its 4 migrations, every event read, and
    // "after" linked to the steer.
    const server = await startCommands(w, {}, (storage) => {
      const db = storage.database();
      storage.migrate(db, MIGRATIONS.slice(0, 4));
      db.prepare(
        `INSERT INTO command_threads VALUES ('thr_1', 7, 1, NULL, 1, 4, 4, ${NOW - 1000})`,
      ).run();
      db.prepare(
        `INSERT INTO command_rows VALUES ('thr_1', 'after', ${T}, 6, ${T}, 7, ${T}, 'pwd', '',
          'completed', NULL, 0, NULL, 4, 0, 1)`,
      ).run();
    });
    const view = server.page();
    await view.settle();
    expect(view.row("after").messageSeq).toBe(1);
    expect(readsOf(server.sdk, "thr_1").length).toBeGreaterThan(0);
  });

  it("CMD-6: an index stored before turns with no request were told apart is emptied and read again", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        turnStarted(1, T, "t1"),
        started(2, T + 1, { id: "c2", command: "npm test" }),
        steer(3, T + 2, "t1"),
        accepted(4, T + 2, "t1", 3),
        completed(5, T + 3, { id: "c2", command: "npm test", exitCode: 0 }),
        said(6, T + 4),
      ],
    };
    // As the earlier version left it: its 5 migrations, every event read, and
    // "c2" linked to the steer.
    const server = await startCommands(w, {}, (storage) => {
      const db = storage.database();
      storage.migrate(db, MIGRATIONS.slice(0, 5));
      db.prepare(
        `INSERT INTO command_threads VALUES ('thr_1', 6, 1, NULL, 1, 6, 't1', 1, NULL, 0, NULL,
          '{}', ${NOW - 1000})`,
      ).run();
      db.prepare(
        `INSERT INTO command_rows VALUES ('thr_1', 'c2', ${T}, 2, ${T}, 5, ${T}, 'npm test', '',
          'completed', NULL, 0, NULL, 3, 0, 1, 't1')`,
      ).run();
    });
    const view = server.page();
    await view.settle();
    expect(view.row("c2").messageSeq).toBe(6);
  });

  it("CMD-7: the outcome is the exit code, else running, no result recorded, denied, or the status", () => {
    const idle = { turnActive: false, turnId: "t1" };
    const active = { turnActive: true, turnId: "t1" };
    const unfinished = record({ completedSeq: null, completedAt: null, exitCode: null });
    expect(commandOutcome(record({ exitCode: 1 }), idle)).toEqual({ kind: "exit", code: 1 });
    expect(commandOutcome(unfinished, active)).toEqual({ kind: "running" });
    expect(commandOutcome(unfinished, idle)).toEqual({ kind: "no-result" });
    // Its turn is over once a later turn started, even while that one runs.
    expect(commandOutcome(unfinished, { turnActive: true, turnId: "t2" })).toEqual({
      kind: "no-result",
    });
    const noExit = { exitCode: null, status: "interrupted" };
    expect(commandOutcome(record({ ...noExit, approvalStatus: "denied" }), idle)).toEqual({
      kind: "denied",
    });
    expect(commandOutcome(record(noExit), idle)).toEqual({
      kind: "status",
      status: "interrupted",
    });
  });

  it("CMD-7: a running command shows no result recorded once its thread's turn ends", async () => {
    const w = commandsWorld({
      threads: [thread({ id: "thr_1", status: "active", updatedAt: NOW - 1000 })],
    });
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T + 1, { id: "done", command: "ls", exitCode: 2 }),
        started(6, T + 2, { id: "dev", command: "npm run dev" }),
      ],
    };
    const { page, emit } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("done").outcome).toEqual({ kind: "exit", code: 2 });
    expect(view.row("dev").outcome).toEqual({ kind: "running" });
    expect(view.threads.get("thr_1").turnActive).toBe(true);
    const [t] = w.threads;
    if (t) t.status = "idle";
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["status-changed"] });
    await view.settle();
    await view.settle();
    expect(view.row("dev").outcome).toEqual({ kind: "no-result" });
  });

  it("CMD-7: a command stays running across a steer, and shows no result recorded once a new turn starts", async () => {
    const w = commandsWorld({
      threads: [thread({ id: "thr_1", status: "active", updatedAt: NOW - 1000 })],
    });
    w.events = {
      thr_1: [
        ...turn(1, T, "t1"),
        started(4, T + 1, { id: "dev", command: "npm run dev" }),
        request(5, T + 2),
        accepted(6, T + 2, "t1", 5),
      ],
    };
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    expect(view.row("dev").outcome).toEqual({ kind: "running" });
    // A new turn while the thread stays active: dev's turn is over.
    w.events.thr_1?.push(...turn(7, T + 3, "t2"));
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.row("dev").outcome).toEqual({ kind: "no-result" });
  });

  it("CMD-7: a denied command with no exit code shows denied", async () => {
    const w = commandsWorld();
    const denied = {
      id: "rm",
      command: "rm -rf /tmp/x",
      status: "interrupted",
      approvalStatus: "denied",
    };
    w.events = { thr_1: [...turn(1, T), started(4, T, denied), completed(5, T, denied)] };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("rm").outcome).toEqual({ kind: "denied" });
  });

  it("CMD-9: the folder is the cwd, else the environment's path, else unknown", async () => {
    expect(commandFolder("/repo/apps", "/repo")).toBe("/repo/apps");
    expect(commandFolder("", "/repo")).toBe("/repo");
    expect(commandFolder("", null)).toBeNull();
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_1", updatedAt: NOW - 1000 }),
        thread({ id: "thr_gone", environmentId: "env_removed", updatedAt: NOW - 1000 }),
      ],
    });
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T, { id: "codex", command: "ls", cwd: "/Users/me/kai/apps", exitCode: 0 }),
        ...ran(6, T, { id: "claude", command: "ls", exitCode: 0 }),
      ],
      thr_gone: [...turn(1, T), ...ran(4, T, { id: "lost", command: "ls", exitCode: 0 })],
    };
    const { page } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("codex").folder).toBe("/Users/me/kai/apps");
    expect(view.row("claude").folder).toBe("/Users/me/kai");
    expect(view.row("lost").folder).toBeNull();
  });

  it("CMD-13: the duration is durationMs when recorded, else from start to completion", () => {
    expect(commandDuration(record({ durationMs: 0 }))).toBe(0);
    expect(commandDuration(record({ durationMs: null }))).toBe(4200);
    expect(commandDuration(record({ completedAt: null, completedSeq: null }))).toBeNull();
  });

  it("CMD-13: rows carry no output; the drawer reads one command's output, with where bb cut it", async () => {
    const w = commandsWorld();
    const truncation = {
      aggregatedOutput: {
        originalLength: 9000,
        retainedHeadLength: 2048,
        retainedTailLength: 2048,
        truncatedAt: 2048,
      },
    };
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...ran(4, T, {
          id: "big",
          command: "npm test",
          exitCode: 1,
          durationMs: 3100,
          aggregatedOutput: "FAIL cost-sheet.test.ts",
          truncation,
        }),
        ...ran(6, T, { id: "small", command: "ls", exitCode: 0, aggregatedOutput: "a\nb" }),
        started(8, T, { id: "dev", command: "npm run dev" }),
      ],
    };
    const { page, call } = await startCommands(w);
    const view = page();
    await view.settle();
    expect(view.row("big")).toMatchObject({ durationMs: 3100, truncated: true });
    expect(view.row("small")).toMatchObject({ durationMs: 1000, truncated: false });
    expect(JSON.stringify(view.last.rows)).not.toContain("FAIL cost-sheet");
    expect(await call("commands.output", { threadId: "thr_1", itemId: "big" })).toEqual({
      outcome: "output",
      text: "FAIL cost-sheet.test.ts",
      truncation: truncation.aggregatedOutput,
    });
    expect(await call("commands.output", { threadId: "thr_1", itemId: "small" })).toEqual({
      outcome: "output",
      text: "a\nb",
      truncation: null,
    });
    expect(await call("commands.output", { threadId: "thr_1", itemId: "dev" })).toEqual({
      outcome: "none",
    });
    expect(await call("commands.output", { threadId: "thr_9", itemId: "x" })).toEqual({
      outcome: "gone",
    });
  });
});

describe("commands: reading threads", () => {
  it("CMD-15: the first load reads the last 7 days, stopping at the turn before the window", async () => {
    const w = commandsWorld();
    const old = NOW - 9 * DAY;
    w.events = {
      thr_1: [
        ...turn(1, old - DAY),
        ...ran(4, old - DAY, { id: "ancient", command: "ls", exitCode: 0 }),
        ...turn(6, old),
        ...ran(9, old, { id: "old", command: "ls", exitCode: 0 }),
        ...turn(11, NOW - 2 * DAY),
        ...ran(14, NOW - 2 * DAY, { id: "recent", command: "ls", exitCode: 0 }),
      ],
    };
    const { page, sdk } = await startCommands(w, { pageSize: 2 });
    const view = page();
    const answer = await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["recent"]);
    // Newest first, and never further back than the turn that began before the window.
    const reads = readsOf(sdk, "thr_1");
    expect(reads.every((args: any) => args.order === "desc")).toBe(true);
    expect(reads.map((args: any) => args.beforeSeq)).toEqual([undefined, "14", "12", "10", "8"]);
    expect(answer.progress).toMatchObject({ total: 1, read: 1, failed: [], reading: false });
    expect(answer.earliest).toBe(NOW - DAY);
  });

  it("CMD-15: skips threads not updated in the window, and reads the newest threads first", async () => {
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_stale", updatedAt: SINCE - 1 }),
        thread({ id: "thr_older", updatedAt: NOW - 2 * DAY }),
        thread({ id: "thr_newest", updatedAt: NOW - 1000 }),
        thread({ id: "thr_middle", updatedAt: NOW - DAY }),
      ],
    });
    const { page, sdk } = await startCommands(w, { concurrency: 1 });
    const view = page();
    const answer = await view.settle();
    const order = sdk.threads.events.list.mock.calls.map(([args]: any[]) => args.threadId);
    expect(order).toEqual(["thr_newest", "thr_middle", "thr_older"]);
    expect(answer.progress.total).toBe(3);
    expect([...view.threads.keys()].sort()).toEqual(["thr_middle", "thr_newest", "thr_older"]);
  });

  it("CMD-15: reads a thread of thousands of events in pages bb accepts, back and forward", async () => {
    const commands = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) =>
        ran(from + 2 * i, T + i, { id: `c${from + 2 * i}`, command: "ls", exitCode: 0 }),
      ).flat();
    const w = commandsWorld({ events: { thr_1: [...turn(1, T), ...commands(4, 1500)] } });
    const { page, sdk, emit } = await startCommands(w);
    const view = page();
    const answer = await view.settle();
    expect(answer.progress).toMatchObject({ total: 1, read: 1, failed: [] });
    expect(view.rows.size).toBe(1500);
    const back = readsOf(sdk, "thr_1");
    // Newest first from seq 3003, each page before the last seq of the one before.
    expect(back.map((args: any) => args.beforeSeq)).toEqual([
      undefined,
      ...Array.from({ length: 30 }, (_, i) => String(2904 - 100 * i)),
    ]);
    // Forward from the newest seq read, a page at a time.
    w.events?.thr_1.push(...commands(3004, 150));
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    await view.settle();
    expect(view.rows.size).toBe(1650);
    const forward = readsOf(sdk, "thr_1").slice(back.length);
    expect(forward.map((args: any) => [args.order, args.afterSeq])).toEqual([
      ["asc", "3003"],
      ["asc", "3103"],
      ["asc", "3203"],
      ["asc", "3303"],
    ]);
    expect(readsOf(sdk, "thr_1").every((args: any) => args.limit === "100")).toBe(true);
  });

  it("CMD-15: Load older reads the 7 days before the window's start", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, NOW - 10 * DAY),
        ...ran(4, NOW - 10 * DAY, { id: "older", command: "ls", exitCode: 0 }),
        ...turn(6, NOW - 2 * DAY),
        ...ran(9, NOW - 2 * DAY, { id: "recent", command: "ls", exitCode: 0 }),
      ],
    };
    const { call } = await startCommands(w);
    const view = new Page(call);
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["recent"]);
    view.since -= 7 * DAY;
    const answer = await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["recent", "older"]);
    expect(answer.progress).toMatchObject({ total: 1, read: 1 });
  });

  it("CMD-15: a large load arrives over several answers, the rows found so far first", async () => {
    const w = commandsWorld();
    w.events = {
      thr_1: [
        ...turn(1, T),
        ...[4, 6, 8, 10, 12].flatMap((seq) =>
          ran(seq, T + seq, { id: `c${seq}`, command: "ls", exitCode: 0 }),
        ),
      ],
    };
    const { page } = await startCommands(w, { rowsPerSync: 2 });
    await page().settle();
    const view = page();
    const first = await view.sync();
    expect(first).toMatchObject({ reset: true, more: true });
    expect(first.rows).toHaveLength(2);
    const second = await view.sync();
    expect(second).toMatchObject({ reset: false, more: true });
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["c12", "c10", "c8", "c6", "c4"]);
  });

  it("CMD-16: later reads start after the newest seq read, across restarts", async () => {
    const w = commandsWorld();
    w.events = { thr_1: [...turn(1, T), ...ran(4, T, { id: "a", command: "ls", exitCode: 0 })] };
    const server = await startCommands(w);
    await server.page().settle();
    w.events.thr_1?.push(...ran(6, T + 10, { id: "b", command: "pwd", exitCode: 0 }));
    const [t] = w.threads;
    if (t) t.updatedAt = NOW;
    const call = await server.restart();
    server.sdk.threads.events.list.mockClear();
    const view = new Page(call);
    await view.settle();
    expect(view.list().map((row) => row.itemId)).toEqual(["b", "a"]);
    const reads = readsOf(server.sdk, "thr_1");
    expect(reads).toEqual([expect.objectContaining({ order: "asc", afterSeq: "5" })]);
  });

  it("CMD-16: a thread bb no longer lists is dropped with its rows", async () => {
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_1", updatedAt: NOW - 1000 }),
        thread({ id: "thr_2", updatedAt: NOW - 1000 }),
      ],
    });
    w.events = {
      thr_1: [...turn(1, T), ...ran(4, T, { id: "a", command: "ls", exitCode: 0 })],
      thr_2: [...turn(1, T), ...ran(4, T, { id: "b", command: "ls", exitCode: 0 })],
    };
    const { page, emit, call } = await startCommands(w);
    const view = page();
    await view.settle();
    w.threads = w.threads.filter((t) => t.id !== "thr_2");
    emit("thread:changed", { entity: "thread", id: "thr_2", changes: ["thread-deleted"] });
    expect((await view.sync()).removedThreadIds).toEqual(["thr_2"]);
    expect(view.list().map((row) => row.itemId)).toEqual(["a"]);
    expect([...view.threads.keys()]).toEqual(["thr_1"]);
    // Gone from the index too: a new page gets only thr_1's rows.
    const fresh = new Page(call);
    await fresh.settle();
    expect(fresh.list().map((row) => row.itemId)).toEqual(["a"]);
    expect(await call("commands.output", { threadId: "thr_2", itemId: "b" })).toEqual({
      outcome: "gone",
    });
  });

  it("CMD-17: a thread bb reports changed is read again at the next sync, and only new rows are sent", async () => {
    const w = commandsWorld();
    w.events = { thr_1: [...turn(1, T), ...ran(4, T, { id: "a", command: "ls", exitCode: 0 })] };
    const { page, emit, sdk } = await startCommands(w);
    const view = page();
    await view.settle();
    w.events.thr_1?.push(...ran(6, T + 10, { id: "b", command: "pwd", exitCode: 0 }));
    sdk.threads.events.list.mockClear();
    emit("thread:changed", {
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
      metadata: { eventTypes: ["item/completed"] },
    });
    await view.sync();
    await view.settle();
    expect(readsOf(sdk, "thr_1")).toEqual([expect.objectContaining({ afterSeq: "5" })]);
    expect(view.list().map((row) => row.itemId)).toEqual(["b", "a"]);
    // Nothing changed since: an empty answer.
    const quiet = await view.sync();
    expect(quiet).toMatchObject({ reset: false, rows: [], threads: [], removedThreadIds: [] });
  });

  it.each([
    {
      name: "bb's thread_not_found code without a status",
      error: Object.assign(new Error("HTTP 404: Thread not found"), { code: "thread_not_found" }),
      removed: ["thr_old"],
      expected: ["new"],
    },
    {
      name: "a transient 503",
      error: Object.assign(new Error("HTTP 503: Service unavailable"), { status: 503 }),
      removed: [],
      expected: ["new", "old"],
    },
  ])(
    "CMD-16: $name on one thread lookup leaves the rest of the listing usable",
    async ({ error, removed, expected }) => {
      const w = commandsWorld({
        threads: [thread({ id: "thr_old", updatedAt: NOW })],
        events: { thr_old: ran(1, T, { id: "old", command: "ls" }) },
      });
      const server = await startCommands(w);
      const view = server.page();
      await view.settle();
      w.threads = [thread({ id: "thr_new", updatedAt: NOW })];
      w.events = { ...w.events, thr_new: ran(1, T + 2000, { id: "new", command: "pwd" }) };
      server.sdk.threads.get.mockRejectedValue(error);
      server.clock.now += 30_000;

      expect(await view.sync()).toMatchObject({ error: null, removedThreadIds: removed });
      await view.settle();
      expect(view.list().map((row) => row.itemId)).toEqual(expected);
    },
  );

  it("CMD-16: a failed lookup after restart keeps history until the thread's metadata returns", async () => {
    const w = commandsWorld({
      events: { thr_1: ran(1, T, { id: "cached", command: "ls" }) },
    });
    const server = await startCommands(w);
    await server.page().settle();
    const [cached] = w.threads;
    w.threads = [];
    const view = new Page(await server.restart());
    server.sdk.threads.get.mockRejectedValueOnce(new Error("lookup unavailable"));
    server.sdk.threads.events.list.mockClear();

    expect(await view.sync()).toMatchObject({ error: null, threads: [], rows: [] });
    w.threads = [cached];
    server.clock.now += 30_000;
    await view.settle();
    expect(view.row("cached")).toBeDefined();
    expect(readsOf(server.sdk, "thr_1")).toEqual([]);
  });

  it("CMD-17: only events a command or message can come from mark a thread changed", async () => {
    const w = commandsWorld();
    const { page, emit, sdk } = await startCommands(w);
    const view = page();
    await view.settle();
    sdk.threads.events.list.mockClear();
    emit("thread:changed", {
      entity: "thread",
      id: "thr_1",
      changes: ["events-appended"],
      metadata: { eventTypes: ["item/agentMessage/delta"] },
    });
    await view.settle();
    expect(readsOf(sdk, "thr_1")).toEqual([]);
  });

  it("CMD-17: nothing is read while no page calls", async () => {
    const w = commandsWorld();
    const { page, emit, sdk, clock } = await startCommands(w);
    const view = page();
    await view.settle();
    sdk.threads.events.list.mockClear();
    sdk.threads.list.mockClear();
    clock.now += 60_000;
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["events-appended"] });
    emit("thread:changed", { entity: "thread", id: "thr_1", changes: ["title-changed"] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sdk.threads.events.list).not.toHaveBeenCalled();
    expect(sdk.threads.list).not.toHaveBeenCalled();
  });

  it("CMD-17: reads at most 6 threads at a time", async () => {
    const threads = Array.from({ length: 20 }, (_, i) =>
      thread({ id: `thr_${i}`, updatedAt: NOW - i }),
    );
    const w = commandsWorld({ threads });
    const { page, sdk } = await startCommands(w);
    let open = 0;
    let most = 0;
    const list = sdk.threads.events.list.getMockImplementation();
    sdk.threads.events.list.mockImplementation(async (args: any) => {
      open++;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open--;
      return list?.(args) ?? [];
    });
    const view = page();
    const answer = await view.settle();
    expect(answer.progress).toMatchObject({ total: 20, read: 20 });
    expect(most).toBe(6);
  });

  it("CMD-19: reports progress, keeps the rows found when a thread fails, and Retry reads it again", async () => {
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_ok", updatedAt: NOW - 1000 }),
        thread({ id: "thr_bad", updatedAt: NOW - 2000 }),
      ],
    });
    w.events = {
      thr_ok: [...turn(1, T), ...ran(4, T, { id: "a", command: "ls", exitCode: 0 })],
      thr_bad: [...turn(1, T), ...ran(4, T, { id: "b", command: "ls", exitCode: 0 })],
    };
    const { page, sdk, call } = await startCommands(w);
    const list = sdk.threads.events.list.getMockImplementation();
    let failing = true;
    sdk.threads.events.list.mockImplementation(async (args: any) => {
      if (failing && args.threadId === "thr_bad") throw new Error("bb is busy");
      return list?.(args) ?? [];
    });
    const view = page();
    const answer = await view.settle();
    expect(answer.progress).toEqual({ total: 2, read: 1, failed: ["thr_bad"], reading: false });
    expect(view.threads.get("thr_bad").read).toBe("failed");
    expect(view.list().map((row) => row.itemId)).toEqual(["a"]);
    failing = false;
    expect(await call("commands.retry")).toBeNull();
    const after = await view.settle();
    expect(after.progress).toEqual({ total: 2, read: 2, failed: [], reading: false });
    expect(
      view
        .list()
        .map((row) => row.itemId)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(view.threads.get("thr_bad").read).toBe("read");
  });

  it("CMD-19: logs a failed read once per distinct error, naming the thread", async () => {
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_busy1", updatedAt: NOW - 1000 }),
        thread({ id: "thr_busy2", updatedAt: NOW - 2000 }),
        thread({ id: "thr_gone", updatedAt: NOW - 3000 }),
      ],
    });
    const { page, sdk, call, harness } = await startCommands(w, { concurrency: 1 });
    sdk.threads.events.list.mockImplementation(async (args: any) => {
      throw new Error(args.threadId === "thr_gone" ? "Thread is gone" : "bb is busy");
    });
    const view = page();
    expect((await view.settle()).progress.failed).toHaveLength(3);
    await call("commands.retry");
    expect((await view.settle()).progress.failed).toHaveLength(3);
    expect(harness.logEntries.filter((entry) => entry.level === "warn")).toEqual([
      { level: "warn", message: "Commands: couldn't read thread thr_busy1: bb is busy" },
      { level: "warn", message: "Commands: couldn't read thread thr_gone: Thread is gone" },
    ]);
  });
});

describe("commands: sync regressions", () => {
  it("CMD-19: Retry reads a failed forward update with unchanged listing metadata", async () => {
    const w = commandsWorld({
      events: { thr_1: [...turn(1, T), ...ran(4, T, { id: "first", command: "pwd" })] },
    });
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    w.events?.thr_1.push(...ran(6, T + 2000, { id: "second", command: "ls" }));
    server.sdk.threads.events.list.mockRejectedValueOnce(new Error("bb is busy"));
    server.emit("thread:changed", { id: "thr_1", changes: ["events-appended"] });
    await view.sync();
    expect((await view.settle()).progress.failed).toEqual(["thr_1"]);

    await server.call("commands.retry");
    await view.settle();
    expect(view.row("second")).toBeDefined();
    expect(readsOf(server.sdk, "thr_1").at(-1)).toMatchObject({ afterSeq: "5" });
  });

  it("CMD-17: reads a previously out-of-window thread when an append is reported", async () => {
    const old = SINCE - DAY;
    const dormant = thread({ id: "thr_1", updatedAt: old, createdAt: old });
    const w = commandsWorld({ threads: [dormant], events: { thr_1: turn(1, old) } });
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    expect(readsOf(server.sdk, "thr_1")).toEqual([]);

    dormant.updatedAt = NOW;
    w.events?.thr_1.push(...turn(4, T), ...ran(7, T, { id: "fresh", command: "pwd" }));
    server.emit("thread:changed", {
      id: dormant.id,
      changes: ["events-appended"],
      metadata: { eventTypes: ["item/completed"] },
    });
    server.clock.now += 1000;
    await view.sync();
    expect(readsOf(server.sdk, "thr_1")).toHaveLength(1);
    await view.settle();
    expect(view.row("fresh")).toMatchObject({ threadId: dormant.id });
  });

  it("CMD-17: a completed read cannot start another thread after the last sync", async () => {
    const w = commandsWorld({
      threads: [
        thread({ id: "thr_1", updatedAt: NOW }),
        thread({ id: "thr_2", updatedAt: NOW - 1000 }),
      ],
    });
    const server = await startCommands(w, { concurrency: 1 });
    const view = server.page();
    const gate = deferred<[]>();
    server.sdk.threads.events.list.mockReturnValueOnce(gate.promise);
    await view.sync();
    expect(readsOf(server.sdk, "thr_1")).toHaveLength(1);
    server.clock.now += 1000;
    gate.resolve([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readsOf(server.sdk, "thr_2")).toEqual([]);

    await view.settle();
    expect(readsOf(server.sdk, "thr_2")).toHaveLength(1);
  });

  it("CMD-15: overlapping syncs with a narrower window still read the older window", async () => {
    const old = SINCE - DAY;
    const w = commandsWorld({
      threads: [thread({ id: "thr_1", updatedAt: old, createdAt: old })],
      events: { thr_1: [...turn(1, old), ...ran(4, old, { id: "older", command: "pwd" })] },
    });
    const server = await startCommands(w);
    const deep = server.page(old - DAY);
    const shallow = server.page();
    for (let round = 0; round < 4; round++) await Promise.all([deep.sync(), shallow.sync()]);
    expect(deep.row("older")).toBeDefined();
    expect(shallow.list()).toEqual([]);
    expect(shallow.last.progress).toMatchObject({ total: 0, read: 0, reading: false });
  });

  it("CMD-16: keeps the command history of a thread skipped by shifting list offsets", async () => {
    const target = thread({ id: "thr_boundary", archivedAt: NOW - 2, updatedAt: NOW - 1 });
    const filler = Array.from({ length: 500 }, (_, index) =>
      thread({ id: `thr_old_${index}`, archivedAt: SINCE - 1, updatedAt: SINCE - 1 }),
    );
    const w = commandsWorld({
      threads: [...filler, target],
      events: {
        thr_boundary: [...turn(1, T), ...ran(4, T, { id: "history", command: "pwd" })],
      },
    });
    const server = await startCommands(w);
    const view = server.page();
    await view.settle();
    expect(view.row("history")).toBeDefined();
    const list = server.sdk.threads.list.getMockImplementation()!;
    server.sdk.threads.list.mockImplementation(async (args) => {
      const page = await list(args);
      if (args?.archived && args.offset === 0) w.threads = [...filler.slice(1), target];
      return page;
    });

    server.clock.now += 30_000;
    expect((await view.sync()).removedThreadIds).not.toContain(target.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await view.sync()).removedThreadIds).not.toContain(target.id);
    expect(view.row("history")).toBeDefined();
    const fresh = server.page();
    await fresh.settle();
    expect(fresh.row("history")).toBeDefined();
    expect(readsOf(server.sdk, target.id)).toHaveLength(1);
  });

  it("CMD-18: a failed first listing after restart withholds rows until their thread arrives", async () => {
    const w = commandsWorld({
      events: { thr_1: [...turn(1, T), ...ran(4, T, { id: "cached", command: "pwd" })] },
    });
    const server = await startCommands(w);
    await server.page().settle();
    const call = await server.restart();
    const view = new Page(call);
    server.sdk.threads.list.mockRejectedValueOnce(new Error("listing offline"));
    expect(await view.sync()).toMatchObject({ error: "listing offline", rows: [], threads: [] });

    await view.settle();
    expect(view.row("cached")).toMatchObject({ folder: "/Users/me/kai" });
    expect(view.threads.get("thr_1")).toMatchObject({ projectName: "kai-platform" });
  });
});

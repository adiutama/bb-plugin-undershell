// A bb whose threads ran commands, and a page that syncs the Commands view the
// way the real one does: it keeps the rows and threads each answer sends.
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { CommandsOptions } from "../../lib/commands";
import { COMMANDS_WINDOW_MS } from "../../lib/commands-contract";
import { createPlugin } from "../../server";
import { type FakeEvent, fakeSdk, thread, type World, world } from "./fake-bb";

export const DAY = 24 * 60 * 60 * 1000;
/** Now, in every Commands test. */
export const NOW = Date.parse("2026-12-12T10:00:00Z");
/** The first load's window start (CMD-15). */
export const SINCE = NOW - COMMANDS_WINDOW_MS;

/** Pauses a fake SDK response at a known point in a read. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export interface CommandSpec {
  id: string;
  command: string;
  cwd?: string;
  exitCode?: number;
  status?: string;
  approvalStatus?: string | null;
  durationMs?: number;
  aggregatedOutput?: string;
  truncation?: unknown;
}

const commandItem = (spec: CommandSpec, status: string) => ({
  type: "commandExecution",
  id: spec.id,
  command: spec.command,
  cwd: spec.cwd ?? "",
  status,
  approvalStatus: spec.approvalStatus ?? null,
});

/** A request sent to the thread, as `req-<seq>`; bb accepts it into a turn later, or never. */
export const request = (seq: number, createdAt: number): FakeEvent => ({
  seq,
  createdAt,
  type: "client/turn/requested",
  data: { requestId: `req-${seq}`, initiator: "user", input: [{ type: "text", text: "do it" }] },
});

/** A notice bb sends as `req-<seq>`, such as a child thread finishing; bb shows it as no message. */
export const notice = (seq: number, createdAt: number): FakeEvent => ({
  seq,
  createdAt,
  type: "client/turn/requested",
  data: {
    requestId: `req-${seq}`,
    initiator: "system",
    systemMessageKind: "child-completed",
    input: [{ type: "text", text: "[bb system]\n\n@thread:thr_child completed" }],
  },
});

/** An agent's request, as `req-<seq>`, sent to steer the running turn `turnId`. */
export const steer = (seq: number, createdAt: number, turnId: string): FakeEvent => ({
  seq,
  createdAt,
  type: "client/turn/requested",
  data: {
    requestId: `req-${seq}`,
    initiator: "agent",
    target: { kind: "steer", expectedTurnId: turnId },
    input: [{ type: "text", text: "also check this" }],
  },
});

/** bb starts turn `turnId`; turn and item events after it are scoped to it. */
export const turnStarted = (seq: number, createdAt: number, turnId: string): FakeEvent => ({
  seq,
  createdAt,
  type: "turn/started",
  scope: { kind: "turn", turnId },
  data: {},
});

/** bb accepts the request sent at `requestSeq` into turn `turnId`. */
export const accepted = (
  seq: number,
  createdAt: number,
  turnId: string,
  requestSeq: number,
): FakeEvent => ({
  seq,
  createdAt,
  type: "turn/input/accepted",
  scope: { kind: "turn", turnId },
  data: { clientRequestId: `req-${requestSeq}` },
});

/** A request (or `notice`) that starts turn `t<seq>`: it, the turn's start and its acceptance, at `seq` to `seq + 2`. */
export const turn = (
  seq: number,
  createdAt: number,
  turnId = `t${seq}`,
  first = request,
): FakeEvent[] => [
  first(seq, createdAt),
  turnStarted(seq + 1, createdAt, turnId),
  accepted(seq + 2, createdAt, turnId, seq),
];

/** The agent's completed message. */
export const said = (seq: number, createdAt: number): FakeEvent => ({
  seq,
  createdAt,
  type: "item/completed",
  data: { item: { type: "agentMessage", id: `msg-${seq}`, text: "On it." } },
});

export const started = (seq: number, createdAt: number, spec: CommandSpec): FakeEvent => ({
  seq,
  createdAt,
  type: "item/started",
  data: { item: commandItem(spec, "pending") },
});

export const completed = (seq: number, createdAt: number, spec: CommandSpec): FakeEvent => ({
  seq,
  createdAt,
  type: "item/completed",
  data: {
    item: {
      ...commandItem(spec, spec.status ?? (spec.exitCode === 0 ? "completed" : "failed")),
      aggregatedOutput: spec.aggregatedOutput ?? "",
      ...(spec.exitCode !== undefined ? { exitCode: spec.exitCode } : {}),
      ...(spec.durationMs !== undefined ? { durationMs: spec.durationMs } : {}),
      ...(spec.truncation !== undefined ? { truncation: spec.truncation } : {}),
    },
  },
});

/** A command started at `seq` and completed a second later at `seq + 1`. */
export const ran = (seq: number, createdAt: number, spec: CommandSpec): FakeEvent[] => [
  started(seq, createdAt, spec),
  completed(seq + 1, createdAt + 1000, spec),
];

/** A world of one project, environments on two machines, and threads updated just now. */
export function commandsWorld(overrides: Partial<World> = {}): World {
  return world({
    projects: [
      { id: "proj_1", name: "kai-platform" },
      { id: "proj_2", name: "undershell" },
    ],
    environments: [
      {
        id: "env_a",
        projectId: "proj_1",
        name: null,
        branchName: "main",
        path: "/Users/me/kai",
        hostId: "host_1",
        status: "ready",
      },
      {
        id: "env_remote",
        projectId: "proj_2",
        name: null,
        branchName: "bb/fold-rows",
        path: "/home/me/undershell",
        hostId: "host_2",
        status: "ready",
      },
    ],
    threads: [thread({ id: "thr_1", updatedAt: NOW - 1000, createdAt: NOW - DAY })],
    events: {},
    ...overrides,
  });
}

/** The page's copy of the view, applied from each `commands.sync` answer. */
export class Page {
  rows = new Map<string, any>();
  threads = new Map<string, any>();
  cursor: string | null = null;
  last: any = null;

  constructor(
    private readonly call: (method: string, input?: unknown) => Promise<any>,
    public since = SINCE,
  ) {}

  async sync() {
    const answer = await this.call("commands.sync", { since: this.since, cursor: this.cursor });
    if (answer.reset) {
      this.rows.clear();
      this.threads.clear();
    }
    for (const row of answer.rows) this.rows.set(`${row.threadId}/${row.itemId}`, row);
    for (const t of answer.threads) this.threads.set(t.id, t);
    for (const id of answer.removedThreadIds) {
      this.threads.delete(id);
      for (const key of [...this.rows.keys()]) if (key.startsWith(`${id}/`)) this.rows.delete(key);
    }
    this.cursor = answer.cursor;
    this.last = answer;
    return answer;
  }

  /** Syncs until nothing is left to read or send. */
  async settle() {
    for (let round = 0; round < 200; round++) {
      const answer = await this.sync();
      const pending = [...this.threads.values()].some((thread) => thread.pending);
      if (!answer.more && !answer.progress.reading && !pending) return answer;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    throw new Error("never settled");
  }

  /** Rows newest first, as the table orders them (CMD-4). */
  list() {
    return [...this.rows.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  row(itemId: string) {
    return [...this.rows.values()].find((row) => row.itemId === itemId);
  }
}

const disposers: (() => Promise<void>)[] = [];

export async function disposeCommands() {
  for (const dispose of disposers.splice(0)) await dispose();
}

export async function startCommands(
  w: World,
  options: CommandsOptions = {},
  /** Fills the plugin's storage before it starts, as an earlier version left it. */
  seed?: (storage: { database(): any; migrate(db: any, statements: string[]): void }) => void,
) {
  const clock = { now: NOW };
  const bb = fakeSdk(w);
  const { bb: api, harness } = createFakePluginHost({ pluginId: "undershell", sdk: bb.sdk as any });
  seed?.(api.storage as any);
  const commandsOptions = { now: () => clock.now, ...options };
  await createPlugin(api, {}, commandsOptions);
  disposers.push(() => harness.lifecycle.dispose());
  const call = (method: string, input: unknown = null) =>
    harness.behavior.callRpc(method, input) as Promise<any>;
  return {
    sdk: bb.sdk,
    emit: bb.emit,
    clock,
    harness,
    call,
    page: (since = SINCE) => new Page(call, since),
    /** The plugin loaded again over the same database, as after a restart. */
    async restart() {
      const next = await harness.lifecycle.reload((reloaded) =>
        createPlugin(reloaded, {}, commandsOptions),
      );
      return (method: string, input: unknown = null) =>
        next.harness.behavior.callRpc(method, input) as Promise<any>;
    },
  };
}

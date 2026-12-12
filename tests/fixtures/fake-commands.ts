// A stand-in for the server's Commands RPC, for the page's tests: it answers
// `commands.sync` with deltas by rev as the real index does (reset on a null
// cursor or another window), and `commands.output` from a map.
import { vi } from "vitest";
import type {
  CommandOutput,
  CommandRow,
  CommandsProgress,
  CommandsSync,
  CommandsSyncInput,
  CommandThread,
} from "../../lib/commands-contract";
import { NOW } from "./commands-world";

export function commandThread(overrides: Partial<CommandThread> & { id: string }): CommandThread {
  return {
    title: `Thread ${overrides.id}`,
    projectId: "proj_1",
    projectName: "kai-platform",
    environmentId: "env_a",
    environmentName: "main",
    environmentPath: "/Users/me/kai",
    hostId: "host_1",
    archived: false,
    hidden: false,
    turnActive: false,
    read: "read",
    updatedAt: NOW - 1000,
    ...overrides,
  };
}

export function commandRow(
  overrides: Partial<CommandRow> & { itemId: string; createdAt: number },
): CommandRow {
  return {
    threadId: "thr_1",
    seq: 10,
    command: "npm test",
    folder: "/Users/me/kai",
    outcome: { kind: "exit", code: 0 },
    durationMs: 4200,
    messageSeq: 9,
    truncated: false,
    routed: false,
    redirected: false,
    notStarted: null,
    ...overrides,
  };
}

export class FakeCommands {
  private rev = 0;
  private rows = new Map<string, { row: CommandRow; rev: number }>();
  private threads = new Map<string, { thread: CommandThread; rev: number }>();
  private removed: { id: string; rev: number }[] = [];
  private lastSince: number | null = null;
  progress: CommandsProgress = { total: 1, read: 1, failed: [], reading: false };
  earliest: number | null = null;
  error: string | null = null;
  outputs = new Map<string, CommandOutput>();

  readonly rpc = {
    "commands.sync": vi.fn((input: unknown) => this.sync(input as CommandsSyncInput)),
    "commands.retry": vi.fn(() => null),
    "commands.output": vi.fn((input: unknown) => {
      const { threadId, itemId } = input as { threadId: string; itemId: string };
      return this.outputs.get(`${threadId}/${itemId}`) ?? { outcome: "none" };
    }),
  };

  constructor(threads: CommandThread[] = [], rows: CommandRow[] = []) {
    for (const thread of threads) this.thread(thread);
    for (const row of rows) this.row(row);
  }

  thread(thread: CommandThread): this {
    this.threads.set(thread.id, { thread, rev: ++this.rev });
    return this;
  }

  row(row: CommandRow): this {
    this.rows.set(`${row.threadId}/${row.itemId}`, { row, rev: ++this.rev });
    return this;
  }

  remove(threadId: string): this {
    this.threads.delete(threadId);
    for (const [key, { row }] of this.rows) if (row.threadId === threadId) this.rows.delete(key);
    this.removed.push({ id: threadId, rev: ++this.rev });
    return this;
  }

  /** The `since` of each sync call. */
  get sinces(): number[] {
    return this.rpc["commands.sync"].mock.calls.map(
      ([input]) => (input as CommandsSyncInput).since,
    );
  }

  private sync({ since, cursor }: CommandsSyncInput): CommandsSync {
    const reset = cursor === null || since !== this.lastSince;
    this.lastSince = since;
    const from = reset ? 0 : Number(cursor);
    return {
      cursor: String(this.rev),
      reset,
      more: false,
      busy: this.progress.reading,
      rows: [...this.rows.values()]
        .filter(({ row, rev }) => rev > from && row.createdAt >= since)
        .map(({ row }) => row),
      threads: [...this.threads.values()].filter(({ rev }) => rev > from).map((t) => t.thread),
      removedThreadIds: this.removed.filter(({ rev }) => rev > from).map(({ id }) => id),
      progress: this.progress,
      earliest: this.earliest,
      error: this.error,
    };
  }
}

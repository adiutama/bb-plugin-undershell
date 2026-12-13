// The index behind the Commands view (ADR 202612110819): the commands agents
// ran, read from each thread's events and kept in the plugin's SQLite without
// their output, so a refresh reads only what is new (CMD-16).
//
// bb has no query across threads, so the index lists threads, then reads each
// one's events. bb's `thread:changed` signal only marks a thread dirty; threads
// are read only while a page calls `commands.sync` (CMD-17), at most
// `concurrency` at a time, newest first (CMD-15).
import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginStorage } from "@get-bb/plugin-sdk";
import type BetterSqlite3 from "better-sqlite3";
import type {
  CommandOutput,
  CommandRow,
  CommandsProgress,
  CommandsSync,
  CommandThread,
} from "./commands-contract";
import { COMMANDS_WINDOW_MS } from "./commands-contract";
import {
  backwardEdge,
  COMMAND_EVENT_TYPES,
  type CommandRecord,
  commandDuration,
  commandFolder,
  commandOutcome,
  foldEvents,
  isHookDenial,
  isRecordedDenial,
  isRedirectedAttempt,
  isRouted,
  NO_TURNS,
  notStartedOf,
  type PendingRequest,
  type RawEvent,
  runCommandOf,
  type SlimEvent,
  slimEvent,
  type Truncation,
  type TurnLog,
  unwrapCommand,
} from "./commands-item";
import { environmentInfos, environmentName } from "./environments";
import { message } from "./errors";

type Sdk = Pick<BbPluginApi["sdk"], "threads" | "projects" | "environments" | "subscribe">;
type Storage = Pick<PluginStorage, "database" | "migrate">;
type Log = Pick<BbPluginApi["log"], "warn">;
type Database = BetterSqlite3.Database;

export interface CommandsOptions {
  now?: () => number;
  /** Threads read at a time. */
  concurrency?: number;
  /** How long a window request is included when planning reads at another sync. */
  leaseMs?: number;
  /** The thread list is listed again at least this often while a page calls. */
  listMaxAgeMs?: number;
  /** Events per `threads.events.list` call; at most `EVENTS_PER_PAGE`. */
  pageSize?: number;
  /** Rows per `commands.sync` answer; more wait for the next call. */
  rowsPerSync?: number;
}

/** Append-only: `bb.storage.migrate` rejects an edited or reordered statement. */
export const MIGRATIONS = [
  `CREATE TABLE command_threads (
    thread_id TEXT PRIMARY KEY,
    newest_seq INTEGER NOT NULL,
    oldest_seq INTEGER,
    reached_at INTEGER,
    complete INTEGER NOT NULL,
    last_message_seq INTEGER,
    last_request_seq INTEGER,
    read_updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE command_rows (
    thread_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    started_seq INTEGER,
    started_at INTEGER,
    completed_seq INTEGER,
    completed_at INTEGER,
    command TEXT NOT NULL,
    cwd TEXT NOT NULL,
    status TEXT NOT NULL,
    approval_status TEXT,
    exit_code INTEGER,
    duration_ms INTEGER,
    message_seq INTEGER,
    truncated INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    PRIMARY KEY (thread_id, item_id)
  )`,
  "CREATE INDEX command_rows_rev ON command_rows (rev)",
  // CMD-6: rows stored before a command linked to its turn's request held
  // another message's seq. The tables only cache bb's events: empty them and
  // reset every thread's cursor, so each thread is read again once.
  "DELETE FROM command_rows; DELETE FROM command_threads",
  // CMD-6, CMD-7: a steer moved the link and ended the turn, and a turn a
  // system notice started linked to a request bb shows as no message. A row
  // keeps its turn, a thread its newest turn and the requests not yet
  // accepted. Emptied, so each thread is read again once.
  `DELETE FROM command_rows;
  ALTER TABLE command_rows ADD COLUMN turn_id TEXT;
  DROP TABLE command_threads;
  CREATE TABLE command_threads (
    thread_id TEXT PRIMARY KEY,
    newest_seq INTEGER NOT NULL,
    oldest_seq INTEGER,
    reached_at INTEGER,
    complete INTEGER NOT NULL,
    last_message_seq INTEGER,
    turn_id TEXT,
    turn_opened INTEGER NOT NULL,
    turn_request_seq INTEGER,
    turn_system INTEGER NOT NULL,
    turn_reply_seq INTEGER,
    pending_requests TEXT NOT NULL,
    read_updated_at INTEGER NOT NULL
  )`,
  // CMD-6: a turn bb started with no request linked to a steer accepted into
  // it. Emptied, so each thread is read again once.
  "DELETE FROM command_rows; DELETE FROM command_threads",
  // LIVE-13: a row keeps whether its output is Undershell's deny reason, which
  // is read only from the output. Emptied, so each thread is read again once.
  `DELETE FROM command_rows; DELETE FROM command_threads;
  ALTER TABLE command_rows ADD COLUMN deny_reason INTEGER NOT NULL DEFAULT 0`,
  // CMD-28: a row keeps which of run's refusals its output starts with, which
  // is read only from the output. Emptied, so each thread is read again once.
  `DELETE FROM command_rows; DELETE FROM command_threads;
  ALTER TABLE command_rows ADD COLUMN not_started TEXT`,
];

/** What the index read of a thread, kept across restarts (CMD-16). */
interface ThreadState {
  /** The newest seq read: later reads start after it. */
  newestSeq: number;
  /** The oldest seq read; null before the first read. */
  oldestSeq: number | null;
  /** Every event at or after this time is read; null before the first read. */
  reachedAt: number | null;
  /** Read back to the thread's first event. */
  complete: boolean;
  lastMessageSeq: number | null;
  /** The newest turn and the requests not yet accepted (CMD-6, CMD-7). */
  turns: TurnLog;
  /** The thread's `updatedAt` when it was last read. */
  readUpdatedAt: number;
}

/** A thread as `threads.list` lists it, reduced to what the view shows. */
interface ListedThread {
  id: string;
  title: string | null;
  projectId: string;
  environmentId: string | null;
  environmentName: string | null;
  environmentBranchName: string | null;
  environmentPath: string | null;
  environmentHostId: string | null;
  archived: boolean;
  hidden: boolean;
  turnActive: boolean;
  createdAt: number;
  updatedAt: number;
}

interface Listing {
  threads: ReadonlyMap<string, ListedThread>;
  /** Stored threads whose lookup failed and whose metadata is not cached after restart. */
  unconfirmed: ReadonlySet<string>;
  projectNames: ReadonlyMap<string, string>;
  /** SVC-14 names by environment id. */
  environmentNames: ReadonlyMap<string, string>;
}

interface StoredRow {
  thread_id: string;
  item_id: string;
  created_at: number;
  started_seq: number | null;
  started_at: number | null;
  completed_seq: number | null;
  completed_at: number | null;
  command: string;
  cwd: string;
  status: string;
  approval_status: string | null;
  exit_code: number | null;
  duration_ms: number | null;
  message_seq: number | null;
  turn_id: string | null;
  truncated: number;
  deny_reason: number;
  not_started: string | null;
  rev: number;
}

interface StoredState {
  thread_id: string;
  newest_seq: number;
  oldest_seq: number | null;
  reached_at: number | null;
  complete: number;
  last_message_seq: number | null;
  turn_id: string | null;
  turn_opened: number;
  turn_request_seq: number | null;
  turn_system: number;
  turn_reply_seq: number | null;
  pending_requests: string;
  read_updated_at: number;
}

/** Thread changes that the thread list answers: titles, status, archiving, environments. */
const LIST_CHANGES: ReadonlySet<string> = new Set([
  "status-changed",
  "title-changed",
  "thread-created",
  "thread-deleted",
  "archived-changed",
  "environment-changed",
]);

const READ_EVENT_TYPES: ReadonlySet<string> = new Set(COMMAND_EVENT_TYPES);

const THREADS_PER_PAGE = 500;

/** bb answers 400 to a `threads.events.list` limit over 100. */
const EVENTS_PER_PAGE = 100;

/** CMD-15: every event of a thread from `since` on is read. */
function covers(state: ThreadState | undefined, since: number): boolean {
  if (!state) return false;
  return state.complete || (state.reachedAt !== null && state.reachedAt <= since);
}

function recordOf(row: StoredRow): CommandRecord {
  return {
    itemId: row.item_id,
    startedSeq: row.started_seq,
    startedAt: row.started_at,
    completedSeq: row.completed_seq,
    completedAt: row.completed_at,
    command: row.command,
    cwd: row.cwd,
    status: row.status,
    approvalStatus: row.approval_status,
    exitCode: row.exit_code,
    durationMs: row.duration_ms,
    messageSeq: row.message_seq,
    turnId: row.turn_id,
    truncated: row.truncated === 1,
    denyReason: row.deny_reason === 1,
    notStarted: notStartedOf(row.not_started),
  };
}

function stateOf(row: StoredState): ThreadState {
  return {
    newestSeq: row.newest_seq,
    oldestSeq: row.oldest_seq,
    reachedAt: row.reached_at,
    complete: row.complete === 1,
    lastMessageSeq: row.last_message_seq,
    turns: {
      turnId: row.turn_id,
      opened: row.turn_opened === 1,
      requestSeq: row.turn_request_seq,
      // The column dates from when only a system notice's turn linked to its reply.
      byReply: row.turn_system === 1,
      replySeq: row.turn_reply_seq,
      pending: pendingOf(row.pending_requests),
    },
    readUpdatedAt: row.read_updated_at,
  };
}

/** The stored requests not yet accepted; none when the text is not what the index wrote. */
function pendingOf(text: string): Record<string, PendingRequest> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, PendingRequest] =>
        isPendingRequest(entry[1]),
      ),
    );
  } catch {
    return {};
  }
}

function isPendingRequest(value: unknown): value is PendingRequest {
  if (typeof value !== "object" || value === null) return false;
  const { seq, system, steerOf } = value as Record<string, unknown>;
  const steer = steerOf === null || typeof steerOf === "string";
  return typeof seq === "number" && typeof system === "boolean" && steer;
}

/** What one read of a thread found: events oldest first, and how far back it got. */
interface ThreadRead {
  /** Events after the stored newest seq. */
  newer: readonly SlimEvent[];
  /** Events before the stored oldest seq, back to `since`'s turn. */
  older: readonly SlimEvent[];
  /** The backward read's end; null when there was none. */
  back: { oldestSeq: number | null; reachedAt: number | null; complete: boolean } | null;
  /** The newest seq seen. */
  newestSeq: number;
}

type FoldEnd = { lastMessageSeq: number | null; turns: TurnLog };

/** The thread's state after a read: cursors moved, message seq and turns from the newest events. */
function nextState(
  before: ThreadState | undefined,
  read: ThreadRead,
  newerFold: FoldEnd,
  olderFold: FoldEnd,
  updatedAt: number,
): ThreadState {
  const latest = before ? newerFold : olderFold;
  return {
    newestSeq: Math.max(before?.newestSeq ?? 0, read.newestSeq),
    oldestSeq: read.back ? read.back.oldestSeq : (before?.oldestSeq ?? null),
    reachedAt: read.back ? read.back.reachedAt : (before?.reachedAt ?? null),
    complete: read.back ? read.back.complete : (before?.complete ?? false),
    lastMessageSeq: latest.lastMessageSeq,
    turns: latest.turns,
    readUpdatedAt: updatedAt,
  };
}

export class Commands {
  private readonly now: () => number;
  private readonly concurrency: number;
  private readonly leaseMs: number;
  private readonly listMaxAgeMs: number;
  private readonly pageSize: number;
  private readonly rowsPerSync: number;
  private readonly epoch = randomUUID().slice(0, 8);
  private readonly unsubscribes: (() => void)[] = [];

  private database: Database | null = null;
  private states = new Map<string, ThreadState>();
  private rev = 0;

  private listing: Listing | null = null;
  private listedAt = 0;
  private listStale = false;
  private listError: string | null = null;
  private listingNow: Promise<void> | null = null;

  private readonly recentWindows = new Map<number, number>();
  private readonly dirty = new Set<string>();
  private readonly failed = new Map<string, string>();
  /** Read failure messages already logged, so a repeated failure is logged once. */
  private readonly loggedFailures = new Set<string>();
  private readonly inFlight = new Set<string>();
  private disposed = false;

  /** Each thread's view as last sent, with the rev it changed at. */
  private readonly sent = new Map<string, { json: string; rev: number; meta: CommandThread }>();
  /** Threads dropped (CMD-16), with the rev they were dropped at. */
  private readonly dropped = new Map<string, number>();

  constructor(
    private readonly sdk: Sdk,
    private readonly storage: Storage,
    options: CommandsOptions = {},
    private readonly log: Log = { warn: () => {} },
  ) {
    this.now = options.now ?? Date.now;
    this.concurrency = options.concurrency ?? 6;
    this.leaseMs = options.leaseMs ?? 5000;
    this.listMaxAgeMs = options.listMaxAgeMs ?? 30_000;
    this.pageSize = options.pageSize ?? EVENTS_PER_PAGE;
    this.rowsPerSync = options.rowsPerSync ?? 5000;
    this.unsubscribes.push(
      sdk.subscribe({
        event: "thread:changed",
        callback: (event) =>
          this.threadChanged(event.id, event.changes, event.metadata?.eventTypes),
      }),
      sdk.subscribe({ event: "environment:changed", callback: () => this.markListStale() }),
      sdk.subscribe({ event: "project:changed", callback: () => this.markListStale() }),
      sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.reconnected) this.markListStale();
        },
      }),
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const unsubscribe of this.unsubscribes) unsubscribe();
  }

  /** CMD-17: a changed thread is only marked; it is read at the next sync. */
  private threadChanged(
    threadId: string | undefined,
    changes: readonly string[],
    eventTypes: readonly string[] | undefined,
  ): void {
    if (!threadId) {
      this.markListStale();
      return;
    }
    const readable = !eventTypes || eventTypes.some((type) => READ_EVENT_TYPES.has(type));
    if (changes.includes("events-appended") && readable) {
      this.dirty.add(threadId);
      const cached = this.listing?.threads.get(threadId);
      const newestSince = Math.max(this.now() - COMMANDS_WINDOW_MS, ...this.recentWindows.keys());
      if (!cached || cached.updatedAt < newestSince) this.markListStale();
    }
    if (changes.some((change) => LIST_CHANGES.has(change))) this.markListStale();
  }

  private markListStale(): void {
    this.listStale = true;
  }

  private db(): Database {
    if (!this.database) {
      const db = this.storage.database();
      this.storage.migrate(db, MIGRATIONS);
      const states = db.prepare("SELECT * FROM command_threads").all() as StoredState[];
      this.states = new Map(states.map((row) => [row.thread_id, stateOf(row)]));
      const top = db.prepare("SELECT MAX(rev) AS rev FROM command_rows").get() as {
        rev: number | null;
      };
      this.rev = top.rev ?? 0;
      this.database = db;
    }
    return this.database;
  }

  // ── Sync ────────────────────────────────────────────────────────────────

  /** CMD-15, CMD-17, CMD-19: starts needed reads and returns what changed since `cursor`. */
  async sync(since: number, cursor: string | null): Promise<CommandsSync> {
    const db = this.db();
    this.recentWindows.set(since, this.now());
    await this.refreshListIfDue();
    const busy = this.pump(this.oldestRequestedWindow(since));
    this.updateThreads(since);
    const position = this.parseCursor(cursor, since);
    const rows = this.listing
      ? (db
          .prepare(
            "SELECT * FROM command_rows WHERE rev > ? AND created_at >= ? ORDER BY rev LIMIT ?",
          )
          .all(position.rowRev, since, this.rowsPerSync + 1) as StoredRow[])
      : [];
    const more = rows.length > this.rowsPerSync;
    const sentRows = rows.slice(0, this.rowsPerSync);
    const rowRev = this.listing && !more ? this.rev : (sentRows.at(-1)?.rev ?? position.rowRev);
    return {
      cursor: `${this.epoch}:${since}:${rowRev}:${this.rev}`,
      reset: position.reset,
      more,
      busy,
      rows: sentRows
        .filter((row) => !this.listing?.unconfirmed.has(row.thread_id))
        .map((row) => this.rowView(row)),
      threads: [...this.sent.values()]
        .filter((entry) => entry.rev > position.metaRev && entry.meta.updatedAt >= since)
        .map((entry) => entry.meta),
      removedThreadIds:
        cursor === null
          ? []
          : [...this.dropped].filter(([, rev]) => rev > position.removedAfter).map(([id]) => id),
      progress: this.progress(since),
      earliest: this.earliest(),
      error: this.listError,
    };
  }

  /** A cursor from another window or another server run starts over. */
  private parseCursor(cursor: string | null, since: number) {
    const [epoch, cursorSince, rowRev, metaRev] = (cursor ?? "").split(":");
    const currentEpoch = epoch === this.epoch && Number.isInteger(Number(metaRev));
    const removedAfter = currentEpoch ? Number(metaRev) : 0;
    const valid = currentEpoch && Number(cursorSince) === since && Number.isInteger(Number(rowRev));
    if (!valid) return { reset: true, rowRev: 0, metaRev: 0, removedAfter };
    return { reset: false, rowRev: Number(rowRev), metaRev: Number(metaRev), removedAfter };
  }

  private rowView(row: StoredRow): CommandRow {
    const record = recordOf(row);
    const thread = this.listing?.threads.get(row.thread_id);
    const turn = {
      turnActive: thread?.turnActive ?? false,
      turnId: this.states.get(row.thread_id)?.turns.turnId ?? null,
    };
    const outcome = commandOutcome(record, turn);
    const runs = runCommandOf(row.command);
    return {
      threadId: row.thread_id,
      itemId: row.item_id,
      seq: row.started_seq ?? row.completed_seq ?? 0,
      createdAt: row.created_at,
      command: unwrapCommand(row.command),
      folder: commandFolder(row.cwd, thread?.environmentPath ?? null),
      outcome,
      durationMs: commandDuration(record),
      messageSeq: row.message_seq,
      truncated: record.truncated,
      runs,
      notStarted: runs !== null ? record.notStarted : null,
      redirected:
        isHookDenial(record) &&
        isRedirectedAttempt(
          row.command,
          this.nextInTurn(row)?.command ?? null,
          isRecordedDenial(record),
        ),
    };
  }

  /** LIVE-13: the thread's next command in the same turn, by when it was recorded. */
  private nextInTurn(row: StoredRow): StoredRow | undefined {
    return this.db()
      .prepare(
        `SELECT * FROM command_rows WHERE thread_id = ? AND turn_id IS ?
          AND COALESCE(started_seq, completed_seq) > ?
          ORDER BY COALESCE(started_seq, completed_seq) LIMIT 1`,
      )
      .get(row.thread_id, row.turn_id, row.started_seq ?? row.completed_seq ?? 0) as
      | StoredRow
      | undefined;
  }

  /** Threads in the window: listed and updated since its start (CMD-15). */
  private inScope(since: number): ListedThread[] {
    return [...(this.listing?.threads.values() ?? [])].filter((t) => t.updatedAt >= since);
  }

  private readStatus(threadId: string, since: number): CommandThread["read"] {
    if (this.failed.has(threadId)) return "failed";
    return covers(this.states.get(threadId), since) ? "read" : "unread";
  }

  /** A thread whose lookup failed after a restart may be in the window, and is not read. */
  private progress(since: number): CommandsProgress {
    const scope = this.inScope(since);
    const statuses = scope.map((t) => ({ id: t.id, read: this.readStatus(t.id, since) }));
    const unconfirmed = [...(this.listing?.unconfirmed ?? [])];
    return {
      total: scope.length + unconfirmed.length,
      read: statuses.filter((s) => s.read === "read").length,
      failed: [...statuses.filter((s) => s.read === "failed").map((s) => s.id), ...unconfirmed],
      reading: statuses.some((s) => s.read === "unread"),
    };
  }

  private earliest(): number | null {
    const created = [...(this.listing?.threads.values() ?? [])].map((t) => t.createdAt);
    return created.length > 0 ? Math.min(...created) : null;
  }

  private threadView(thread: ListedThread, since: number): CommandThread {
    const listing = this.listing;
    const read = this.readStatus(thread.id, since);
    return {
      id: thread.id,
      title: thread.title,
      projectId: thread.projectId,
      projectName: listing?.projectNames.get(thread.projectId) ?? thread.projectId,
      environmentId: thread.environmentId,
      environmentName: this.environmentNameOf(thread),
      environmentPath: thread.environmentPath,
      hostId: thread.environmentHostId,
      archived: thread.archived,
      hidden: thread.hidden,
      turnActive: thread.turnActive,
      read,
      pending: read === "read" && (this.inFlight.has(thread.id) || this.needsRead(thread, since)),
      updatedAt: thread.updatedAt,
    };
  }

  /** SVC-14, as Services names it; a removed environment by what the thread still says of it. */
  private environmentNameOf(thread: ListedThread): string | null {
    if (!thread.environmentId) return null;
    const known = this.listing?.environmentNames.get(thread.environmentId);
    if (known) return known;
    return environmentName({
      id: thread.environmentId,
      name: thread.environmentName,
      branchName: thread.environmentBranchName,
      path: thread.environmentPath,
      hostId: thread.environmentHostId ?? "",
      status: "",
    });
  }

  /**
   * Each thread's view in the window, with a new rev when it changed. A
   * change that changes how its rows read (turn ended: CMD-7; environment
   * path: CMD-9) gives those rows a new rev too.
   */
  private updateThreads(since: number): void {
    for (const thread of this.inScope(since)) {
      const meta = this.threadView(thread, since);
      const json = JSON.stringify(meta);
      const before = this.sent.get(thread.id);
      if (before?.json === json) continue;
      if (before && before.meta.turnActive !== meta.turnActive) {
        this.touchRows(thread.id, "unfinished");
      }
      if (before && before.meta.environmentPath !== meta.environmentPath) {
        this.touchRows(thread.id, "all");
      }
      this.sent.set(thread.id, { json, rev: ++this.rev, meta });
      this.dropped.delete(thread.id);
    }
  }

  /** Gives a thread's rows new revs, so the next sync sends them again. */
  private touchRows(threadId: string, which: "all" | "unfinished"): void {
    const db = this.db();
    const query = {
      all: "SELECT item_id FROM command_rows WHERE thread_id = ?",
      unfinished: "SELECT item_id FROM command_rows WHERE thread_id = ? AND completed_seq IS NULL",
    }[which];
    const ids = db.prepare(query).all(threadId) as { item_id: string }[];
    const update = db.prepare(
      "UPDATE command_rows SET rev = ? WHERE thread_id = ? AND item_id = ?",
    );
    db.transaction(() => {
      for (const { item_id } of ids) update.run(++this.rev, threadId, item_id);
    })();
  }

  /** CMD-19: read the failed threads again. */
  retry(): void {
    for (const id of this.failed.keys()) this.dirty.add(id);
    this.failed.clear();
    if (this.listing?.unconfirmed.size) this.markListStale();
  }

  // ── Thread list ─────────────────────────────────────────────────────────

  private async refreshListIfDue(): Promise<void> {
    if (this.listingNow) await this.listingNow;
    else if (!this.listing || this.listStale || this.now() - this.listedAt >= this.listMaxAgeMs) {
      await this.refreshList();
    }
  }

  private refreshList(): Promise<void> {
    if (!this.listingNow) {
      this.listStale = false;
      this.listingNow = this.loadListing()
        .then((listing) => {
          // Send stored rows again once their thread metadata is available.
          for (const id of this.listing?.unconfirmed ?? []) {
            if (listing.threads.has(id)) this.touchRows(id, "all");
          }
          this.listing = listing;
          this.listedAt = this.now();
          this.listError = null;
          this.dropUnlisted(listing);
        })
        .catch((error) => {
          this.listError = message(error);
        })
        .finally(() => {
          this.listingNow = null;
        });
    }
    return this.listingNow;
  }

  /** CMD-3: every thread bb lists, archived and hidden ones included, on every machine. */
  private async loadListing(): Promise<Listing> {
    const [current, archived, projects] = await Promise.all([
      this.listAll({ includeHidden: true }),
      this.listAll({ includeHidden: true, archived: true }),
      this.sdk.projects.list(),
    ]);
    const byProject = await Promise.all(
      projects.map((project) => this.sdk.environments.list({ projectId: project.id })),
    );
    const environments = new Map(byProject.flat().map((env) => [env.id, env]));
    const names = byProject.flatMap((records) =>
      environmentInfos(records.filter((env) => env.status !== "destroyed")),
    );
    const listed = [...current, ...archived].filter((t) => t.deletedAt === null);
    const ids = new Set(listed.map((t) => t.id));
    const known = new Set([
      ...(this.listing?.threads.keys() ?? []),
      ...this.states.keys(),
      ...this.sent.keys(),
    ]);
    // Offset pages can shift. Confirm a missing thread by ID before dropping its history.
    const missing = [...known].filter((id) => !ids.has(id));
    const unconfirmed = new Set<string>();
    const recovered = await Promise.all(
      missing.map(async (id) => {
        const thread = await this.getUnlisted(id);
        if (thread === undefined) {
          const previous = this.listing?.threads.get(id);
          if (previous) return previous;
          unconfirmed.add(id);
          return null;
        }
        if (!thread || thread.deletedAt !== null) return null;
        const env = thread.environmentId ? environments.get(thread.environmentId) : undefined;
        return listedThread({
          ...thread,
          environmentName: env?.name ?? null,
          environmentBranchName: env?.branchName ?? null,
          environmentHostId: env?.hostId ?? null,
          environmentPath: env?.status === "destroyed" ? null : (env?.path ?? null),
        });
      }),
    );
    const threads = [...listed.map(listedThread), ...recovered.filter((thread) => thread !== null)];
    return {
      threads: new Map(threads.map((t) => [t.id, t])),
      unconfirmed,
      projectNames: new Map(projects.map((project) => [project.id, project.name])),
      environmentNames: new Map(names.map((info) => [info.id, info.name])),
    };
  }

  /** A missing lookup returns null when gone, undefined when it could not be confirmed. */
  private async getUnlisted(threadId: string) {
    try {
      return await this.sdk.threads.get({ threadId });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        (("status" in error && error.status === 404) ||
          ("code" in error && error.code === "thread_not_found"))
      ) {
        return null;
      }
      return undefined;
    }
  }

  private async listAll(args: { includeHidden: true; archived?: true }) {
    const pages: Awaited<ReturnType<Sdk["threads"]["list"]>>[] = [];
    for (let offset = 0; ; offset += THREADS_PER_PAGE) {
      const page = await this.sdk.threads.list({ ...args, limit: THREADS_PER_PAGE, offset });
      pages.push(page);
      if (page.length < THREADS_PER_PAGE) return pages.flat();
    }
  }

  /** CMD-16: a thread bb no longer lists is dropped with its rows. */
  private dropUnlisted({ threads, unconfirmed }: Listing): void {
    const known = new Set([...this.states.keys(), ...this.sent.keys()]);
    const gone = [...known].filter((id) => !threads.has(id) && !unconfirmed.has(id));
    if (gone.length === 0) return;
    const db = this.db();
    const deleteRows = db.prepare("DELETE FROM command_rows WHERE thread_id = ?");
    const deleteState = db.prepare("DELETE FROM command_threads WHERE thread_id = ?");
    db.transaction(() => {
      for (const id of gone) {
        deleteRows.run(id);
        deleteState.run(id);
      }
    })();
    for (const id of gone) {
      this.states.delete(id);
      this.sent.delete(id);
      this.dirty.delete(id);
      this.failed.delete(id);
      this.dropped.set(id, ++this.rev);
    }
  }

  // ── Reading ─────────────────────────────────────────────────────────────

  /** A thread with events in the window not yet read, or with events after the newest read. */
  private needsRead(thread: ListedThread, since: number): boolean {
    const state = this.states.get(thread.id);
    if (!covers(state, since)) return true;
    return this.dirty.has(thread.id) || thread.updatedAt > (state?.readUpdatedAt ?? 0);
  }

  /** Threads waiting to be read: changed ones first, then unread ones, newest first. */
  private queue(since: number): ListedThread[] {
    const waiting = this.inScope(since).filter(
      (t) => !this.inFlight.has(t.id) && !this.failed.has(t.id) && this.needsRead(t, since),
    );
    const rank = (t: ListedThread) => (covers(this.states.get(t.id), since) ? 0 : 1);
    return waiting.sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  }

  private oldestRequestedWindow(since: number): number {
    const cutoff = this.now() - this.leaseMs;
    for (const [start, lastAsked] of this.recentWindows) {
      if (lastAsked < cutoff) this.recentWindows.delete(start);
    }
    return Math.min(since, ...this.recentWindows.keys());
  }

  /** Starts reads up to `concurrency`; only a sync can start a new thread read. */
  private pump(since: number): boolean {
    if (this.disposed || !this.listing) return false;
    const free = this.concurrency - this.inFlight.size;
    if (free > 0) {
      for (const thread of this.queue(since).slice(0, free)) void this.readThread(thread, since);
    }
    // Work can remain queued only while the read slots are occupied.
    return this.inFlight.size > 0;
  }

  private async readThread(thread: ListedThread, since: number): Promise<void> {
    this.inFlight.add(thread.id);
    this.dirty.delete(thread.id);
    try {
      const read = await this.readEvents(thread.id, since);
      if (!this.disposed && this.listing?.threads.has(thread.id)) {
        this.store(thread.id, read, thread.updatedAt);
      }
    } catch (error) {
      this.readFailed(thread.id, message(error));
    } finally {
      this.inFlight.delete(thread.id);
    }
  }

  /** CMD-19: marks the thread failed, and logs each distinct failure message once. */
  private readFailed(threadId: string, reason: string): void {
    this.failed.set(threadId, reason);
    if (this.loggedFailures.has(reason)) return;
    this.loggedFailures.add(reason);
    this.log.warn(`Commands: couldn't read thread ${threadId}: ${reason}`);
  }

  /** The thread's new events, and its older ones back to `since` when not yet read. */
  private async readEvents(threadId: string, since: number): Promise<ThreadRead> {
    const state = this.states.get(threadId);
    const newer = state ? await this.readNewer(threadId, state.newestSeq) : [];
    const older = covers(state, since)
      ? null
      : await this.readOlder(threadId, state?.oldestSeq ?? null, since);
    const seqs = [...newer, ...(older?.events ?? [])].map((event) => event.seq);
    return {
      newer,
      older: older?.events ?? [],
      back: older?.back ?? null,
      newestSeq: Math.max(state?.newestSeq ?? 0, older?.newestSeq ?? 0, ...seqs),
    };
  }

  private async page(
    threadId: string,
    order: "asc" | "desc",
    from: { afterSeq?: number; beforeSeq?: number },
  ): Promise<RawEvent[]> {
    return this.sdk.threads.events.list({
      threadId,
      order,
      types: COMMAND_EVENT_TYPES,
      limit: String(this.pageSize),
      ...(from.afterSeq !== undefined ? { afterSeq: String(from.afterSeq) } : {}),
      ...(from.beforeSeq !== undefined ? { beforeSeq: String(from.beforeSeq) } : {}),
    });
  }

  /** CMD-16: every event after `afterSeq`, oldest first. */
  private async readNewer(threadId: string, afterSeq: number): Promise<SlimEvent[]> {
    const slim: SlimEvent[] = [];
    for (let cursor = afterSeq; ; ) {
      const page = await this.page(threadId, "asc", { afterSeq: cursor });
      slim.push(...page.map(slimEvent).filter((event) => event !== null));
      const last = page.at(-1);
      if (page.length < this.pageSize || !last) return slim;
      cursor = last.seq;
    }
  }

  /**
   * CMD-15: events before `beforeSeq`, newest first, until a request older
   * than `since` with the request that started every turn read so far read
   * too (so every command read also has its message, CMD-6), or the
   * thread's first event. Returned oldest first.
   */
  private async readOlder(threadId: string, beforeSeq: number | null, since: number) {
    const slim: SlimEvent[] = [];
    const isEdge = backwardEdge(since);
    let newestSeq = 0;
    for (let cursor = beforeSeq; ; ) {
      const page = await this.page(threadId, "desc", cursor === null ? {} : { beforeSeq: cursor });
      newestSeq = Math.max(newestSeq, page[0]?.seq ?? 0);
      for (const raw of page) {
        const event = slimEvent(raw);
        if (!event) continue;
        slim.push(event);
        if (isEdge(event)) {
          const back = { oldestSeq: raw.seq, reachedAt: raw.createdAt, complete: false };
          return { events: slim.reverse(), back, newestSeq };
        }
      }
      const last = page.at(-1);
      if (page.length < this.pageSize || !last) {
        const back = { oldestSeq: last?.seq ?? cursor, reachedAt: null, complete: true };
        return { events: slim.reverse(), back, newestSeq };
      }
      cursor = last.seq;
    }
  }

  /** Writes a read's commands and the thread's cursors in one transaction. */
  private store(threadId: string, read: ThreadRead, updatedAt: number): void {
    const db = this.db();
    const before = this.states.get(threadId);
    const ids = [...read.older, ...read.newer].flatMap((e) => ("item" in e ? [e.item.id] : []));
    const known = this.storedRecords(threadId, [...new Set(ids)]);
    const olderFold = foldEvents(read.older, known, { lastMessageSeq: null, turns: NO_TURNS });
    const merged = new Map([...known, ...olderFold.records]);
    const newerFold = foldEvents(read.newer, merged, {
      lastMessageSeq: before?.lastMessageSeq ?? null,
      turns: before?.turns ?? NO_TURNS,
    });
    const records = [...new Map([...olderFold.records, ...newerFold.records]).values()];
    const state = nextState(before, read, newerFold, olderFold, updatedAt);
    const newTurn = before !== undefined && state.turns.turnId !== before.turns.turnId;
    const relinked = new Map([...olderFold.relinked, ...newerFold.relinked]);
    const upsert = db.prepare(
      `INSERT OR REPLACE INTO command_rows (thread_id, item_id, created_at, started_seq,
        started_at, completed_seq, completed_at, command, cwd, status, approval_status,
        exit_code, duration_ms, message_seq, turn_id, truncated, deny_reason, not_started, rev)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const saveState = db.prepare(
      `INSERT OR REPLACE INTO command_threads (thread_id, newest_seq, oldest_seq, reached_at,
        complete, last_message_seq, turn_id, turn_opened, turn_request_seq, turn_system,
        turn_reply_seq, pending_requests, read_updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const turnRows = db.prepare(
      "SELECT item_id FROM command_rows WHERE thread_id = ? AND turn_id = ?",
    );
    const relink = db.prepare(
      "UPDATE command_rows SET message_seq = ?, rev = ? WHERE thread_id = ? AND item_id = ?",
    );
    const touchAttempt = db.prepare(
      `UPDATE command_rows SET rev = ?
        WHERE (approval_status = 'denied' OR (exit_code = 1 AND deny_reason = 1)) AND rowid = (
        SELECT rowid FROM command_rows WHERE thread_id = ? AND turn_id IS ?
          AND COALESCE(started_seq, completed_seq) < ?
          ORDER BY COALESCE(started_seq, completed_seq) DESC LIMIT 1)`,
    );
    db.transaction(() => {
      // A new turn ends the old turn's unfinished commands (CMD-7): send them again.
      if (newTurn) this.touchRows(threadId, "unfinished");
      // A later reply moves the link of the turn's rows read before (CMD-6).
      for (const [turnId, link] of relinked) {
        const ids = turnRows.all(threadId, turnId) as { item_id: string }[];
        for (const { item_id } of ids) relink.run(link, ++this.rev, threadId, item_id);
      }
      for (const r of records) {
        upsert.run(
          threadId,
          r.itemId,
          r.startedAt ?? r.completedAt ?? 0,
          r.startedSeq,
          r.startedAt,
          r.completedSeq,
          r.completedAt,
          r.command,
          r.cwd,
          r.status,
          r.approvalStatus,
          r.exitCode,
          r.durationMs,
          r.messageSeq,
          r.turnId,
          r.truncated ? 1 : 0,
          r.denyReason ? 1 : 0,
          r.notStarted,
          ++this.rev,
        );
      }
      // LIVE-13: a run read after its denied attempt hides that attempt: send it again.
      for (const r of records)
        if (isRouted(r.command))
          touchAttempt.run(++this.rev, threadId, r.turnId, r.startedSeq ?? r.completedSeq ?? 0);
      saveState.run(
        threadId,
        state.newestSeq,
        state.oldestSeq,
        state.reachedAt,
        state.complete ? 1 : 0,
        state.lastMessageSeq,
        state.turns.turnId,
        state.turns.opened ? 1 : 0,
        state.turns.requestSeq,
        state.turns.byReply ? 1 : 0,
        state.turns.replySeq,
        JSON.stringify(state.turns.pending),
        state.readUpdatedAt,
      );
    })();
    this.states.set(threadId, state);
  }

  private storedRecords(threadId: string, itemIds: readonly string[]) {
    const get = this.db().prepare("SELECT * FROM command_rows WHERE thread_id = ? AND item_id = ?");
    const rows = itemIds.flatMap((id) => {
      const row = get.get(threadId, id) as StoredRow | undefined;
      return row ? [recordOf(row)] : [];
    });
    return new Map(rows.map((record) => [record.itemId, record]));
  }

  // ── Output ──────────────────────────────────────────────────────────────

  /** CMD-13: a command's recorded output, read from its completion event. */
  async output(threadId: string, itemId: string): Promise<CommandOutput> {
    const row = this.db()
      .prepare("SELECT completed_seq FROM command_rows WHERE thread_id = ? AND item_id = ?")
      .get(threadId, itemId) as { completed_seq: number | null } | undefined;
    if (!row) return { outcome: "gone" };
    if (row.completed_seq === null) return { outcome: "none" };
    try {
      const [event] = await this.sdk.threads.events.list({
        threadId,
        afterSeq: String(row.completed_seq - 1),
        limit: "1",
        types: ["item/completed"],
      });
      return outputOf(event as RawEvent | undefined, row.completed_seq, itemId);
    } catch (error) {
      return { outcome: "error", message: message(error) };
    }
  }
}

function outputOf(event: RawEvent | undefined, seq: number, itemId: string): CommandOutput {
  const data = event?.data as { item?: Record<string, unknown> } | undefined;
  const item = data?.item;
  if (!event || event.seq !== seq || !item || item.id !== itemId) return { outcome: "gone" };
  const truncation = (item.truncation as { aggregatedOutput?: Truncation } | undefined)
    ?.aggregatedOutput;
  return {
    outcome: "output",
    text: typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : "",
    truncation: truncation ?? null,
  };
}

type ApiThread = Awaited<ReturnType<Sdk["threads"]["list"]>>[number];
type ApiThreadDetails = Awaited<ReturnType<Sdk["threads"]["get"]>>;
type ApiThreadEnvironment = Pick<
  ApiThread,
  "environmentName" | "environmentBranchName" | "environmentPath" | "environmentHostId"
>;

function listedThread(t: ApiThread | (ApiThreadDetails & ApiThreadEnvironment)): ListedThread {
  return {
    id: t.id,
    title: t.title ?? t.titleFallback ?? null,
    projectId: t.projectId,
    environmentId: t.environmentId,
    environmentName: t.environmentName,
    environmentBranchName: t.environmentBranchName,
    environmentPath: t.environmentPath,
    environmentHostId: t.environmentHostId,
    archived: t.archivedAt !== null,
    hidden: t.visibility === "hidden",
    turnActive: t.status === "active",
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

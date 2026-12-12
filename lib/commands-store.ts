// The page's copy of the Commands index, built from `commands.sync` answers
// (CMD-15, CMD-16, CMD-17). Kept per bb app until it reloads, so switching to
// Services and back keeps the rows and the cursor; never in the URL.
import type {
  CommandRow,
  CommandsProgress,
  CommandsSync,
  CommandThread,
} from "./commands-contract";
import { rowKey, sortRows } from "./commands-view";

export interface CommandsSnapshot {
  /** Newest first (CMD-4). */
  rows: readonly CommandRow[];
  threads: ReadonlyMap<string, CommandThread>;
  /** The cursor at which each removed thread was dropped from the log. */
  removals: ReadonlyMap<string, string>;
  /** A reset is buffered until its final, successful page arrives. */
  holdingReset: boolean;
  /** The window's start the page asks for; null before the first sync. */
  since: number | null;
  cursor: string | null;
  /** null until the first answer. */
  progress: CommandsProgress | null;
  /** CMD-15: the oldest thread's creation time. */
  earliest: number | null;
  /** bb could not list threads (the answer's `error`). */
  error: string | null;
  /** The sync call itself failed. */
  failure: string | null;
}

interface Index {
  rows: ReadonlyMap<string, CommandRow>;
  threads: ReadonlyMap<string, CommandThread>;
}

type Listener = () => void;

const EMPTY: Index = { rows: new Map(), threads: new Map() };

/** The index after one answer's rows, threads and removals; the same index when it brings none. */
function applyAnswer(
  index: Index,
  answer: Pick<CommandsSync, "rows" | "threads" | "removedThreadIds">,
): Index {
  const empty =
    answer.rows.length === 0 && answer.threads.length === 0 && answer.removedThreadIds.length === 0;
  if (empty) return index;
  const rows = new Map(index.rows);
  const threads = new Map(index.threads);
  for (const row of answer.rows) rows.set(rowKey(row), row);
  for (const thread of answer.threads) threads.set(thread.id, thread);
  const removed = new Set(answer.removedThreadIds);
  for (const id of removed) threads.delete(id);
  for (const [key, row] of rows) if (removed.has(row.threadId)) rows.delete(key);
  return { rows, threads };
}

/**
 * A failed thread missing from a complete reset is not confirmed gone (CMD-16):
 * it keeps the rows and thread shown before, marked failed (CMD-19).
 */
function keepFailed(shown: Index, next: Index, failed: readonly string[]): Index {
  const kept = new Set(failed.filter((id) => !next.threads.has(id) && shown.threads.has(id)));
  if (kept.size === 0) return next;
  const threads = new Map(next.threads);
  for (const [id, thread] of shown.threads) {
    if (kept.has(id)) threads.set(id, { ...thread, read: "failed" });
  }
  const rows = new Map(next.rows);
  for (const [key, row] of shown.rows) if (kept.has(row.threadId)) rows.set(key, row);
  return { rows, threads };
}

function sameProgress(a: CommandsProgress | null, b: CommandsProgress): boolean {
  return (
    a !== null &&
    a.total === b.total &&
    a.read === b.read &&
    a.reading === b.reading &&
    a.failed.length === b.failed.length &&
    a.failed.every((id, index) => id === b.failed[index])
  );
}

export class CommandsStore {
  private shown: Index = EMPTY;
  /** A reset's answers, held until the replacement is complete. */
  private pending: Index | null = null;
  private snapshot: CommandsSnapshot = {
    rows: [],
    threads: new Map(),
    removals: new Map(),
    holdingReset: false,
    since: null,
    cursor: null,
    progress: null,
    earliest: null,
    error: null,
    failure: null,
  };
  private listeners = new Set<Listener>();

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CommandsSnapshot => this.snapshot;

  /** The window's start for the next sync: the first one's is `start`. */
  since(start: number): number {
    if (this.snapshot.since === null) this.update({ since: start });
    return this.snapshot.since ?? start;
  }

  /** Applies a `commands.sync` answer. */
  synced(answer: CommandsSync): void {
    const base = answer.reset ? EMPTY : (this.pending ?? this.shown);
    const applied = applyAnswer(base, answer);
    const resetting = answer.reset || this.pending !== null;
    const holding = resetting && (answer.more || answer.error !== null);
    const next =
      resetting && !holding ? keepFailed(this.shown, applied, answer.progress.failed) : applied;
    this.pending = holding ? next : null;
    const removedIds = new Set(answer.removedThreadIds);
    if (resetting && !holding) {
      // A restart may have lost removal notices. The complete snapshot confirms what's gone.
      for (const id of this.shown.threads.keys()) {
        if (!next.threads.has(id)) removedIds.add(id);
      }
    }
    const dropping = removedIds.size > 0;
    const shownBefore = this.shown;
    const removals = dropping
      ? new Map([
          ...this.snapshot.removals,
          ...Array.from(removedIds, (id) => [id, answer.cursor] as const),
        ])
      : this.snapshot.removals;
    if (!holding) this.shown = next;
    else if (dropping) {
      this.shown = applyAnswer(this.shown, {
        rows: [],
        threads: [],
        removedThreadIds: answer.removedThreadIds,
      });
    }
    this.update({
      ...(this.shown === shownBefore
        ? {}
        : { rows: sortRows(this.shown.rows.values()), threads: this.shown.threads }),
      removals,
      holdingReset: holding,
      cursor: answer.cursor,
      progress: sameProgress(this.snapshot.progress, answer.progress)
        ? this.snapshot.progress
        : answer.progress,
      earliest: answer.earliest,
      error: answer.error,
      failure: null,
    });
  }

  failed(failure: string): void {
    this.update({ failure });
  }

  /** CMD-15: Load older asks for a window starting at `since`; the server answers with a reset. */
  loadOlder(since: number): void {
    this.update({ since });
  }

  /** Publishes a new snapshot only when the patch changes it, so a quiet sync renders nothing. */
  private update(patch: Partial<CommandsSnapshot>): void {
    const current: Partial<CommandsSnapshot> = this.snapshot;
    const changed = Object.entries(patch).some(
      ([key, value]) => !Object.is(current[key as keyof CommandsSnapshot], value),
    );
    if (!changed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

const stores = new WeakMap<object, CommandsStore>();

/** The store for this bb app; `useSdk()` is stable for the plugin's lifetime. */
export function commandsStoreFor(sdk: object): CommandsStore {
  let store = stores.get(sdk);
  if (!store) {
    store = new CommandsStore();
    stores.set(sdk, store);
  }
  return store;
}

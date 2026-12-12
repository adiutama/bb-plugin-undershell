// What a thread's events say about the commands agents ran: which events are
// commands (CMD-2), how a command reads (CMD-5), how it ended (CMD-7), where it
// ran (CMD-9), how long it took (CMD-13) and which message ran it (CMD-6).
// Pure: events in, plain values out. lib/commands.ts reads and stores them.

/** The event types the index reads; everything else in a thread is skipped. */
export const COMMAND_EVENT_TYPES = [
  "item/started",
  "item/completed",
  "client/turn/requested",
] as const;

/** An event as `threads.events.list` returns it, loosely typed: only what is read here. */
export interface RawEvent {
  seq: number;
  createdAt: number;
  type: string;
  data?: unknown;
}

export interface Truncation {
  originalLength: number;
  retainedHeadLength: number;
  retainedTailLength: number;
  truncatedAt: number;
}

/** A `commandExecution` item, as bb records it on `item/started` and `item/completed`. */
interface CommandItem {
  id: string;
  command: string;
  cwd: string;
  status: string;
  approvalStatus: string | null;
  exitCode: number | null;
  durationMs: number | null;
  truncated: boolean;
}

/** One event, reduced to what the index keeps; the output is never kept. */
export type SlimEvent =
  | { kind: "message"; seq: number; createdAt: number; request: boolean }
  | CommandEvent;

/** A command's `item/started` or `item/completed`. */
export interface CommandEvent {
  kind: "started" | "completed";
  seq: number;
  createdAt: number;
  item: CommandItem;
}

/** A command as the index stores it: no output (outputs reach 250 KB). */
export interface CommandRecord {
  itemId: string;
  startedSeq: number | null;
  startedAt: number | null;
  completedSeq: number | null;
  completedAt: number | null;
  /** As recorded, still wrapped; CMD-5 unwraps it when shown. */
  command: string;
  cwd: string;
  status: string;
  approvalStatus: string | null;
  exitCode: number | null;
  durationMs: number | null;
  /** CMD-6: the seq of the request that started its turn. */
  messageSeq: number | null;
  truncated: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const stringOr = (value: unknown, fallback: string): string =>
  typeof value === "string" ? value : fallback;

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function itemOf(event: RawEvent): Record<string, unknown> | null {
  if (!isObject(event.data)) return null;
  const item = event.data.item;
  return isObject(item) ? item : null;
}

function commandItem(item: Record<string, unknown>): CommandItem {
  const truncation = isObject(item.truncation) ? item.truncation : null;
  return {
    id: stringOr(item.id, ""),
    command: stringOr(item.command, ""),
    cwd: stringOr(item.cwd, ""),
    status: stringOr(item.status, ""),
    approvalStatus: typeof item.approvalStatus === "string" ? item.approvalStatus : null,
    exitCode: numberOrNull(item.exitCode),
    durationMs: numberOrNull(item.durationMs),
    truncated: isObject(truncation?.aggregatedOutput),
  };
}

const COMMAND_KIND: Readonly<Record<string, "started" | "completed">> = {
  "item/started": "started",
  "item/completed": "completed",
};

/**
 * CMD-2, CMD-6: a command event, a message event (the turn's request or the
 * agent's completed message), or null for anything else.
 */
export function slimEvent(event: RawEvent): SlimEvent | null {
  const { seq, createdAt } = event;
  if (event.type === "client/turn/requested") {
    return { kind: "message", seq, createdAt, request: true };
  }
  const item = itemOf(event);
  if (!item) return null;
  if (item.type === "agentMessage" && event.type === "item/completed") {
    return { kind: "message", seq, createdAt, request: false };
  }
  if (item.type !== "commandExecution" || typeof item.id !== "string") return null;
  const kind = COMMAND_KIND[event.type];
  if (!kind) return null;
  return { kind, seq, createdAt, item: commandItem(item) };
}

/** The item's fields from its completion, which are final; else from its start. */
function itemFields(item: CommandItem) {
  return {
    command: item.command,
    cwd: item.cwd,
    status: item.status,
    approvalStatus: item.approvalStatus,
    exitCode: item.exitCode,
    durationMs: item.durationMs,
    truncated: item.truncated,
  };
}

function startRecord(event: CommandEvent, messageSeq: number | null): CommandRecord {
  return {
    itemId: event.item.id,
    startedSeq: event.seq,
    startedAt: event.createdAt,
    completedSeq: null,
    completedAt: null,
    messageSeq,
    ...itemFields(event.item),
  };
}

/** Folds one command event into what was known of its command. */
export function applyCommandEvent(
  known: CommandRecord | undefined,
  event: CommandEvent,
  messageSeq: number | null,
): CommandRecord {
  if (event.kind === "started") {
    if (!known) return startRecord(event, messageSeq);
    // A start read after its completion (a newest-first read) only adds when it began.
    return { ...known, startedSeq: event.seq, startedAt: event.createdAt };
  }
  return {
    itemId: event.item.id,
    startedSeq: known?.startedSeq ?? null,
    startedAt: known?.startedAt ?? null,
    completedSeq: event.seq,
    completedAt: event.createdAt,
    messageSeq: known?.messageSeq ?? messageSeq,
    ...itemFields(event.item),
  };
}

export interface Fold {
  /** The commands the events touched, by item id, merged with `known`. */
  records: ReadonlyMap<string, CommandRecord>;
  /** The newest message seq after the events, for the next read. */
  lastMessageSeq: number | null;
  /** The newest turn request seq after the events. */
  lastRequestSeq: number | null;
}

/**
 * Folds events, oldest first, into command records. `known` holds what was
 * stored of the commands they touch. A command's message is the request that
 * started its turn, the last one at or before its start (CMD-6); `start`
 * holds the messages before the first event.
 */
export function foldEvents(
  events: readonly SlimEvent[],
  known: ReadonlyMap<string, CommandRecord>,
  start: { lastMessageSeq: number | null; lastRequestSeq: number | null },
): Fold {
  // Local to this fold; the caller gets a fresh map.
  const records = new Map<string, CommandRecord>();
  let { lastMessageSeq, lastRequestSeq } = start;
  for (const event of events) {
    if (event.kind === "message") {
      lastMessageSeq = event.seq;
      if (event.request) lastRequestSeq = event.seq;
      continue;
    }
    const previous = records.get(event.item.id) ?? known.get(event.item.id);
    records.set(event.item.id, applyCommandEvent(previous, event, lastRequestSeq));
  }
  return { records, lastMessageSeq, lastRequestSeq };
}

const SHELL_WRAP = /^(?:\/[\w.+-]+)*\/?(?:ba|z)?sh -lc (.+)$/s;

/** A shell word made only of single-quoted parts and `\'`; null when it is anything else. */
function singleQuotedWord(word: string): string | null {
  const parts = word.match(/'[^']*'|\\'/g);
  if (!parts || parts.join("") !== word) return null;
  return parts.map((part) => (part === "\\'" ? "'" : part.slice(1, -1))).join("");
}

const DOUBLE_QUOTED = /^"((?:[^"\\]|\\[\s\S])*)"$/;

/** A shell word that is one double-quoted string; `\"`, `\\`, `` \` `` and `\$` read as the character. */
function doubleQuotedWord(word: string): string | null {
  const quoted = DOUBLE_QUOTED.exec(word);
  if (quoted?.[1] === undefined) return null;
  return quoted[1].replace(/\\([\\"`$])/g, "$1");
}

/** CMD-5: `<shell> -lc '<command>'` or `"<command>"` (Codex) as `<command>`; anything else as recorded. */
export function unwrapCommand(command: string): string {
  const wrapped = SHELL_WRAP.exec(command);
  if (!wrapped?.[1]) return command;
  return singleQuotedWord(wrapped[1]) ?? doubleQuotedWord(wrapped[1]) ?? command;
}

/** CMD-9: the command's `cwd`, else its environment's path; null when neither is known. */
export function commandFolder(cwd: string, environmentPath: string | null): string | null {
  if (cwd) return cwd;
  return environmentPath || null;
}

/** CMD-13: `durationMs` when recorded, else from its start to its completion. */
export function commandDuration(record: CommandRecord): number | null {
  if (record.durationMs !== null) return record.durationMs;
  if (record.startedAt === null || record.completedAt === null) return null;
  return record.completedAt - record.startedAt;
}

export const OUTCOME_KIND = {
  exit: "exit",
  running: "running",
  noResult: "no-result",
  denied: "denied",
  status: "status",
} as const;

/** CMD-7: how a command ended, as the Exit cell shows it. */
export type CommandOutcome =
  | { kind: typeof OUTCOME_KIND.exit; code: number }
  | { kind: typeof OUTCOME_KIND.running }
  | { kind: typeof OUTCOME_KIND.noResult }
  | { kind: typeof OUTCOME_KIND.denied }
  | { kind: typeof OUTCOME_KIND.status; status: string };

/** What CMD-7 needs to know of the command's thread. */
export interface TurnState {
  /** The thread's status is `active`. */
  turnActive: boolean;
  /** The seq of the thread's newest turn request. */
  lastRequestSeq: number | null;
}

/** A command never completed: still running only while its own turn is the active one. */
function unfinishedOutcome(record: CommandRecord, turn: TurnState): CommandOutcome {
  const seq = record.startedSeq ?? 0;
  const inNewestTurn = turn.lastRequestSeq === null || seq > turn.lastRequestSeq;
  if (turn.turnActive && inNewestTurn) return { kind: OUTCOME_KIND.running };
  return { kind: OUTCOME_KIND.noResult };
}

/**
 * CMD-7: the exit code; with none, "running" or "no result recorded" for a
 * command that never completed, else "denied" when bb recorded it as denied,
 * else its status.
 */
export function commandOutcome(record: CommandRecord, turn: TurnState): CommandOutcome {
  if (record.exitCode !== null) return { kind: OUTCOME_KIND.exit, code: record.exitCode };
  if (record.completedSeq === null) return unfinishedOutcome(record, turn);
  if (record.approvalStatus === "denied") return { kind: OUTCOME_KIND.denied };
  return { kind: OUTCOME_KIND.status, status: record.status };
}

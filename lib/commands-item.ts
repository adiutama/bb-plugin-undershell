// What a thread's events say about the commands agents ran: which events are
// commands (CMD-2), how a command reads (CMD-5), how it ended (CMD-7), where it
// ran (CMD-9), how long it took (CMD-13) and which message ran it (CMD-6).
// Pure: events in, plain values out. lib/commands.ts reads and stores them.
import {
  commandToRun,
  isDenyReason,
  isQuick,
  routedCommand,
  SANDBOXED,
  suggestedRun,
} from "./live-commands";
import { HOOK_BLOCKED } from "./live-guards";
import { NO_THREAD } from "./live-run";
import { unwrapShell } from "./shell-words";

/**
 * The event types the index reads; everything else in a thread is skipped.
 * The turn events say which request started a turn (CMD-6) and which turn is
 * the newest (CMD-7).
 */
export const COMMAND_EVENT_TYPES = [
  "item/started",
  "item/completed",
  "client/turn/requested",
  "turn/started",
  "turn/input/accepted",
] as const;

/** An event as `threads.events.list` returns it, loosely typed: only what is read here. */
export interface RawEvent {
  seq: number;
  createdAt: number;
  type: string;
  data?: unknown;
  scope?: unknown;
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
  /** LIVE-13: its output is Undershell's deny reason for it. */
  denyReason: boolean;
  /** CMD-28: its output starts with one of `run`'s refusals. */
  notStarted: NotStarted | null;
}

/** One event, reduced to what the index keeps; the output is never kept. */
export type SlimEvent =
  /** The agent's completed message; a reply is top-level, not a subagent's. */
  | { kind: "message"; seq: number; createdAt: number; turnId: string | null; reply: boolean }
  /** A request sent to the thread; bb accepts it into a turn later, or never. */
  | {
      kind: "request";
      seq: number;
      createdAt: number;
      requestId: string;
      /** bb sent it as a system notice (`initiator: "system"`), which bb shows as no message. */
      system: boolean;
      /** The turn it was sent to steer (`target.kind` `steer`); null for any other target. */
      steerOf: string | null;
    }
  /** bb started a turn. */
  | { kind: "turn"; seq: number; createdAt: number; turnId: string }
  /** bb accepted a request into a turn; it started the turn only when nothing of the turn came before it. */
  | { kind: "accepted"; seq: number; createdAt: number; turnId: string; requestId: string }
  | CommandEvent;

/** A command's `item/started` or `item/completed`. */
export interface CommandEvent {
  kind: "started" | "completed";
  seq: number;
  createdAt: number;
  /** The turn bb scoped the event to; null when unscoped. */
  turnId: string | null;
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
  /** The turn it ran in (CMD-7). */
  turnId: string | null;
  truncated: boolean;
  /** LIVE-13: its recorded output is Undershell's deny reason for it. */
  denyReason: boolean;
  /** CMD-28: its recorded output starts with one of `run`'s refusals. */
  notStarted: NotStarted | null;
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

function turnIdOf(event: RawEvent): string | null {
  if (!isObject(event.scope) || event.scope.kind !== "turn") return null;
  return typeof event.scope.turnId === "string" ? event.scope.turnId : null;
}

function dataString(event: RawEvent, key: string): string | null {
  if (!isObject(event.data)) return null;
  const value = event.data[key];
  return typeof value === "string" ? value : null;
}

const at = (event: RawEvent) => ({ seq: event.seq, createdAt: event.createdAt });

/** The turn a request names as the one it steers; null for any other target. */
function steerTarget(event: RawEvent): string | null {
  const target = isObject(event.data) ? event.data.target : null;
  if (!isObject(target) || target.kind !== "steer") return null;
  return typeof target.expectedTurnId === "string" ? target.expectedTurnId : null;
}

/** The turn events, each slimmed from what it carries; null when a field is missing. */
const TURN_EVENTS: Readonly<Record<string, (event: RawEvent) => SlimEvent | null>> = {
  "client/turn/requested": (event) => {
    const requestId = dataString(event, "requestId");
    if (requestId === null) return null;
    const system = dataString(event, "initiator") === "system";
    return { ...at(event), kind: "request", requestId, system, steerOf: steerTarget(event) };
  },
  "turn/started": (event) => {
    const turnId = turnIdOf(event);
    return turnId === null ? null : { ...at(event), kind: "turn", turnId };
  },
  "turn/input/accepted": (event) => {
    const turnId = turnIdOf(event);
    const requestId = dataString(event, "clientRequestId");
    if (turnId === null || requestId === null) return null;
    return { ...at(event), kind: "accepted", turnId, requestId };
  },
};

function commandItem(item: Record<string, unknown>): CommandItem {
  const truncation = isObject(item.truncation) ? item.truncation : null;
  const command = stringOr(item.command, "");
  return {
    id: stringOr(item.id, ""),
    command,
    cwd: stringOr(item.cwd, ""),
    status: stringOr(item.status, ""),
    approvalStatus: typeof item.approvalStatus === "string" ? item.approvalStatus : null,
    exitCode: numberOrNull(item.exitCode),
    durationMs: numberOrNull(item.durationMs),
    truncated: isObject(truncation?.aggregatedOutput),
    denyReason: isDenyReason(stringOr(item.aggregatedOutput, ""), command),
    notStarted: refusalOf(stringOr(item.aggregatedOutput, "")),
  };
}

const COMMAND_KIND: Readonly<Record<string, "started" | "completed">> = {
  "item/started": "started",
  "item/completed": "completed",
};

/**
 * CMD-2, CMD-6: a command event, a turn event, the agent's completed message,
 * or null for anything else.
 */
export function slimEvent(event: RawEvent): SlimEvent | null {
  const turnEvent = TURN_EVENTS[event.type];
  if (turnEvent) return turnEvent(event);
  const item = itemOf(event);
  if (!item) return null;
  if (item.type === "agentMessage" && event.type === "item/completed") {
    const reply = item.parentToolCallId === undefined || item.parentToolCallId === null;
    return { ...at(event), kind: "message", turnId: turnIdOf(event), reply };
  }
  if (item.type !== "commandExecution" || typeof item.id !== "string") return null;
  const kind = COMMAND_KIND[event.type];
  if (!kind) return null;
  return { ...at(event), kind, turnId: turnIdOf(event), item: commandItem(item) };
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
    denyReason: item.denyReason,
    notStarted: item.notStarted,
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
    turnId: event.turnId,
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
    // A command that started with no link keeps none; only a later reply relinks it.
    messageSeq: known?.startedSeq != null ? known.messageSeq : messageSeq,
    turnId: known?.turnId ?? event.turnId,
    ...itemFields(event.item),
  };
}

/** A turn as a fold sees it (CMD-6). */
interface TurnStart {
  /** Its first event after `turn/started` was read, so what started it is known. */
  opened: boolean;
  /** The seq of the request that started it; null when none did or it was not read. */
  requestSeq: number | null;
  /** No request bb shows as a message started it (a system notice, or none): it links to its reply. */
  byReply: boolean;
  /** The seq of its latest top-level agent reply; null before one. */
  replySeq: number | null;
}

/** A request read and not yet accepted. */
export interface PendingRequest {
  seq: number;
  system: boolean;
  /** The turn it was sent to steer; null for any other target. */
  steerOf: string | null;
}

/** What the index keeps of a thread's turns between reads (CMD-6, CMD-7): its newest turn. */
export interface TurnLog extends TurnStart {
  /** The newest turn; null before any. */
  turnId: string | null;
  /** Requests read and not yet accepted, by request id, newest last. */
  pending: Readonly<Record<string, PendingRequest>>;
}

const NEW_TURN: TurnStart = { opened: false, requestSeq: null, byReply: false, replySeq: null };

export const NO_TURNS: TurnLog = { ...NEW_TURN, turnId: null, pending: {} };

/**
 * CMD-6: where a turn's commands link. bb shows a system notice as no
 * message, so a turn one started, or one no request started, links to its
 * latest top-level agent reply, the final one once the turn ends; none before
 * its first.
 */
function turnLink(turn: TurnStart): number | null {
  return turn.byReply ? turn.replySeq : turn.requestSeq;
}

/** CMD-6: a turn's event read before any request was accepted into it: no request started it. */
function openedWithout(turn: TurnStart): TurnStart {
  return turn.opened ? turn : { ...turn, opened: true, byReply: true };
}

/**
 * CMD-6: a turn after bb accepted `request` into it. The request started it
 * only when it is the turn's first event and was not sent to steer this very
 * turn; later, it steers the turn and never becomes the link.
 */
function openedBy(turn: TurnStart, turnId: string, request: PendingRequest | undefined): TurnStart {
  if (turn.opened) return turn;
  if (request?.steerOf === turnId) return openedWithout(turn);
  return {
    ...turn,
    opened: true,
    requestSeq: request?.seq ?? null,
    byReply: request?.system ?? false,
  };
}

/** Requests never accepted (a cancelled send) are forgotten past this many. */
const PENDING_KEPT = 20;

export interface Fold {
  /** The commands the events touched, by item id, merged with `known`. */
  records: ReadonlyMap<string, CommandRecord>;
  /** The newest message seq after the events, for the next read. */
  lastMessageSeq: number | null;
  /** The turns after the events, for the next read. */
  turns: TurnLog;
  /** Turns a system notice started whose link moved to a later reply, with the new link. */
  relinked: ReadonlyMap<string, number | null>;
}

/**
 * Folds events, oldest first, into command records. `known` holds what was
 * stored of the commands they touch. A command's message is the request that
 * started its turn (`openedBy`): the request bb accepted into the turn it is
 * scoped to before anything else of that turn. A request accepted later
 * steers that turn and never becomes the link (CMD-6). A turn a system notice
 * started, or no request at all, links to its latest reply instead
 * (`turnLink`). `start` holds what was read before the first event.
 */
export function foldEvents(
  events: readonly SlimEvent[],
  known: ReadonlyMap<string, CommandRecord>,
  start: { lastMessageSeq: number | null; turns: TurnLog },
): Fold {
  // Local to this fold; the caller gets fresh values.
  const records = new Map<string, CommandRecord>();
  const pending = new Map(Object.entries(start.turns.pending));
  const starts = new Map<string, TurnStart>();
  if (start.turns.turnId !== null) starts.set(start.turns.turnId, start.turns);
  const relinked = new Map<string, number | null>();
  let { lastMessageSeq } = start;
  let newest = start.turns.turnId;
  for (const event of events) {
    switch (event.kind) {
      case "message": {
        lastMessageSeq = event.seq;
        const read = event.turnId === null ? undefined : starts.get(event.turnId);
        if (!read || event.turnId === null) break;
        const turn = openedWithout(read);
        starts.set(event.turnId, turn);
        if (!event.reply) break;
        const next = { ...turn, replySeq: event.seq };
        starts.set(event.turnId, next);
        if (turnLink(next) !== turnLink(turn)) relinked.set(event.turnId, turnLink(next));
        break;
      }
      case "request":
        pending.set(event.requestId, {
          seq: event.seq,
          system: event.system,
          steerOf: event.steerOf,
        });
        break;
      case "turn":
        newest = event.turnId;
        starts.set(event.turnId, NEW_TURN);
        break;
      case "accepted": {
        const turn = starts.get(event.turnId);
        const request = pending.get(event.requestId);
        if (turn) starts.set(event.turnId, openedBy(turn, event.turnId, request));
        pending.delete(event.requestId);
        break;
      }
      default: {
        const previous = records.get(event.item.id) ?? known.get(event.item.id);
        const read = event.turnId === null ? undefined : starts.get(event.turnId);
        const turn = read && openedWithout(read);
        if (turn && event.turnId !== null) starts.set(event.turnId, turn);
        records.set(
          event.item.id,
          applyCommandEvent(previous, event, turn ? turnLink(turn) : null),
        );
      }
    }
  }
  // A reply read after a command moves the link of the commands before it too.
  for (const [itemId, record] of records) {
    const link = record.turnId === null ? undefined : relinked.get(record.turnId);
    if (link !== undefined) records.set(itemId, { ...record, messageSeq: link });
  }
  const turn = (newest === null ? undefined : starts.get(newest)) ?? NEW_TURN;
  const turns: TurnLog = {
    ...turn,
    turnId: newest,
    pending: Object.fromEntries([...pending].slice(-PENDING_KEPT)),
  };
  return { records, lastMessageSeq, turns, relinked };
}

/**
 * CMD-6, CMD-15: reading a thread newest first, whether `event` is where the
 * read can stop: a request sent before `since`, with the start of every turn
 * met so far (by a command, acceptance or reply) read, and the request that
 * started each of those turns read too. A turn whose start is not read yet
 * keeps the read going, past any steer.
 */
export function backwardEdge(since: number): (event: SlimEvent) => boolean {
  /** Turns met whose start is not read yet. */
  const open = new Set<string>();
  const done = new Set<string>();
  /** Each open turn's oldest event so far: the request it accepted, or null for anything else. */
  const oldest = new Map<string, string | null>();
  /** Requests read. */
  const read = new Set<string>();
  /** Requests that started a turn met, not read yet. */
  const awaited = new Set<string>();
  const meet = (turnId: string | null, requestId: string | null) => {
    if (turnId === null || done.has(turnId)) return;
    open.add(turnId);
    oldest.set(turnId, requestId);
  };
  return (event) => {
    if (event.kind === "started" || event.kind === "completed") meet(event.turnId, null);
    // A subagent's message doesn't open a turn, but one before an acceptance means it started nothing.
    if (event.kind === "message" && event.turnId !== null) {
      if (event.reply || open.has(event.turnId)) meet(event.turnId, null);
    }
    if (event.kind === "accepted") meet(event.turnId, event.requestId);
    if (event.kind === "turn" && open.has(event.turnId)) {
      open.delete(event.turnId);
      done.add(event.turnId);
      // Only an acceptance as the turn's first event can have started it (`foldEvents`).
      const first = oldest.get(event.turnId);
      if (first != null && !read.has(first)) awaited.add(first);
    }
    if (event.kind !== "request") return false;
    read.add(event.requestId);
    awaited.delete(event.requestId);
    return event.createdAt < since && open.size === 0 && awaited.size === 0;
  };
}

/** CMD-5, LIVE-7: the command as shown: out of Codex's shell, then out of `bb undershell run --`. */
export function unwrapCommand(command: string): string {
  const unwrapped = unwrapShell(command);
  return routedCommand(unwrapped) ?? unwrapped;
}

/** CMD-28: why `run` started nothing. */
export type NotStarted = "sandboxed" | "blocked" | "no-thread";

/** CMD-28: how each of `run`'s refusals starts (LIVE-17, LIVE-15, LIVE-1). */
const REFUSALS: readonly { start: string; reason: NotStarted }[] = [
  { start: SANDBOXED.run.slice(0, SANDBOXED.run.indexOf(",")), reason: "sandboxed" },
  { start: HOOK_BLOCKED, reason: "blocked" },
  { start: NO_THREAD.slice(0, NO_THREAD.indexOf(" (")), reason: "no-thread" },
];

/** How Claude Code records a failed command's output: "Exit code 2", then what it printed. */
const EXIT_CODE_LINE = /^Exit code \d+\r?\n/;

/** CMD-28: the refusal a recorded output starts with (after Claude Code's exit-code line); null when it starts with none. */
export function refusalOf(output: string): NotStarted | null {
  const text = output.trimStart().replace(EXIT_CODE_LINE, "");
  return REFUSALS.find(({ start }) => text.startsWith(start))?.reason ?? null;
}

/** CMD-28: a stored refusal, read back; null for anything else. */
export const notStartedOf = (stored: string | null): NotStarted | null =>
  REFUSALS.find(({ reason }) => reason === stored)?.reason ?? null;

/**
 * LIVE-7: the suggested run followed only by quick parts, the shape the hook
 * lets through (LIVE-3), read as the hook reads it: the run's command; null
 * for any other command.
 */
function runThenQuick(command: string): string | null {
  const run = suggestedRun(command);
  return run !== null && isQuick(command) ? run.command : null;
}

/**
 * LIVE-7, LIVE-12: what the command ran through `bb undershell run`, which
 * titles its terminal (LIVE-1): the bare call's argument, out of Codex's
 * wrapper, or the run of a run followed only by quick parts; null when it ran
 * nothing through it.
 */
export const runCommandOf = (command: string): string | null =>
  routedCommand(unwrapShell(command)) ?? runThenQuick(command);

/** LIVE-7: the command ran through `bb undershell run`: bare, or followed only by quick parts. */
export const isRouted = (command: string): boolean => runCommandOf(command) !== null;

/** LIVE-13: bb recorded the command as denied, as it does for Codex. */
export const isRecordedDenial = (record: CommandRecord): boolean =>
  record.approvalStatus === "denied";

/**
 * LIVE-13: the hook denied the command: bb recorded it as denied, or it exited
 * 1 with the hook's deny reason as its output, as Claude Code records a deny.
 */
export function isHookDenial(record: CommandRecord): boolean {
  if (isRecordedDenial(record)) return true;
  return record.exitCode === 1 && record.denyReason;
}

/**
 * LIVE-13: what a run of the denied attempt may give `run`. One bb recorded
 * as denied (`recorded`): the attempt as written (the hook gives a
 * double-quoted `<shell> -lc` wrapper whole) or out of its wrapper. One known
 * only by the deny reason it printed: exactly what that reason gave, since a
 * wrapper's decoded script can expand differently.
 */
const runsOf = (denied: string, recorded: boolean): readonly string[] =>
  recorded ? [denied, unwrapShell(denied)] : [commandToRun(denied)];

/**
 * LIVE-13: a command the hook denied is the attempt it redirected when the
 * thread's next command in its turn (`next`, as recorded) runs it through
 * `bb undershell run` (`runsOf`), bare or followed only by quick parts.
 */
export function isRedirectedAttempt(
  denied: string,
  next: string | null,
  recorded: boolean,
): boolean {
  const routed = next === null ? null : runCommandOf(next);
  return routed !== null && runsOf(denied, recorded).includes(routed);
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
  /** The thread's newest turn; null when none was read. */
  turnId: string | null;
}

/**
 * A command never completed: still running only while its own turn is the
 * active one. A steer stays in the turn; only a new turn ends it.
 */
function unfinishedOutcome(record: CommandRecord, turn: TurnState): CommandOutcome {
  const inNewestTurn = turn.turnId === null || record.turnId === turn.turnId;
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

// What the Commands view shows of the index: the rows' order, filters and
// labels (ADR 202612110819). Pure, so the page and its tests share it.
import type {
  CommandOutcomeView,
  CommandOutput,
  CommandRow,
  CommandsProgress,
  CommandThread,
} from "./commands-contract";
import { findWords } from "./services-view";

export { findWords };

/** A command's identity, as `commands.sync` replaces rows by it. */
export function rowKey(row: Pick<CommandRow, "threadId" | "itemId">): string {
  return `${row.threadId}/${row.itemId}`;
}

/** CMD-4: newest first by `createdAt`, then by the later event. */
export function sortRows(rows: Iterable<CommandRow>): CommandRow[] {
  return [...rows].sort(
    (a, b) => b.createdAt - a.createdAt || b.seq - a.seq || a.threadId.localeCompare(b.threadId),
  );
}

/** CMD-10: where the rows come from: everywhere, a project, or one of its environments. */
export type Where =
  | { kind: "everywhere" }
  | { kind: "project"; projectId: string }
  | { kind: "environment"; projectId: string; environmentId: string };

export const EVERYWHERE: Where = { kind: "everywhere" };

export interface WhereProject {
  id: string;
  name: string;
  environments: { id: string; name: string }[];
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** CMD-10: the Where menu's projects, each followed by its environments, by name. */
export function whereProjects(threads: Iterable<CommandThread>): WhereProject[] {
  const projects = new Map<string, { name: string; environments: Map<string, string> }>();
  for (const thread of threads) {
    let project = projects.get(thread.projectId);
    if (!project) {
      project = { name: thread.projectName, environments: new Map() };
      projects.set(thread.projectId, project);
    }
    if (thread.environmentId !== null) {
      project.environments.set(
        thread.environmentId,
        thread.environmentName ?? thread.environmentId,
      );
    }
  }
  return [...projects]
    .map(([id, project]) => ({
      id,
      name: project.name,
      environments: [...project.environments]
        .map(([envId, name]) => ({ id: envId, name }))
        .sort(byName),
    }))
    .sort(byName);
}

/** CMD-10: the Where menu's label. */
export function whereLabel(where: Where, projects: readonly WhereProject[]): string {
  if (where.kind === "everywhere") return "everywhere";
  const project = projects.find((p) => p.id === where.projectId);
  const name = project?.name ?? "a project";
  if (where.kind === "project") return name;
  const environment = project?.environments.find((env) => env.id === where.environmentId);
  return `${name} › ${environment?.name ?? "an environment"}`;
}

function inWhere(thread: CommandThread | undefined, where: Where): boolean {
  if (where.kind === "everywhere") return true;
  if (!thread || thread.projectId !== where.projectId) return false;
  return where.kind === "project" || thread.environmentId === where.environmentId;
}

/** How the rows are narrowed (CMD-10, CMD-11, CMD-12). */
export interface Narrowing {
  where: Where;
  failed: boolean;
  running: boolean;
  /** CMD-11: Show only this thread. */
  threadId: string | null;
  /** CMD-12: the find field's words, lower case. */
  words: readonly string[];
}

/** CMD-28: why Undershell didn't start a run, as its drawer and accessible name say it. */
export const NOT_STARTED_REASONS = {
  sandboxed: "the thread isn't in Full Access",
  blocked: "another hook blocked it",
  "no-thread": "the call had no bb thread",
} as const;

/** CMD-10: a failed command's exit code is not 0 (and a not-started run, CMD-28, isn't one). */
export function isFailed(outcome: CommandOutcomeView): boolean {
  return outcome.kind === "exit" && outcome.code !== 0;
}

/** CMD-10, CMD-11: the threads Where and the thread chip leave in scope. */
function scopeThreads(
  threads: Iterable<CommandThread>,
  narrowing: Pick<Narrowing, "where" | "threadId">,
): CommandThread[] {
  return [...threads].filter(
    (thread) =>
      inWhere(thread, narrowing.where) &&
      (narrowing.threadId === null || thread.id === narrowing.threadId),
  );
}

/** CMD-12: what the find field looks in. */
function haystack(row: CommandRow, thread: CommandThread | undefined): string {
  return [
    row.command,
    row.folder ?? "",
    thread?.title ?? "",
    thread?.environmentName ?? "",
    thread?.projectName ?? "",
  ]
    .join("\n")
    .toLowerCase();
}

/** CMD-10, CMD-11, CMD-12: the rows shown, in the order given; never a redirected attempt (LIVE-13). */
export function narrowRows(
  rows: readonly CommandRow[],
  threads: ReadonlyMap<string, CommandThread>,
  narrowing: Narrowing,
): CommandRow[] {
  return rows.filter((row) => {
    if (row.redirected) return false;
    const thread = threads.get(row.threadId);
    if (!inWhere(thread, narrowing.where)) return false;
    if (narrowing.threadId !== null && row.threadId !== narrowing.threadId) return false;
    if (narrowing.failed && (!isFailed(row.outcome) || row.notStarted !== null)) return false;
    if (narrowing.running && row.outcome.kind !== "running") return false;
    if (narrowing.words.length === 0) return true;
    const text = haystack(row, thread);
    return narrowing.words.every((word) => text.includes(word));
  });
}

/** Whether anything but the find field narrows the rows (CMD-18). */
function filtered(narrowing: Narrowing): boolean {
  return (
    narrowing.where.kind !== "everywhere" ||
    narrowing.failed ||
    narrowing.running ||
    narrowing.threadId !== null
  );
}

/** What the page knows of the index: the store's snapshot. */
export interface CommandsState {
  /** Newest first (CMD-4). */
  rows: readonly CommandRow[];
  threads: ReadonlyMap<string, CommandThread>;
  /** null until the first answer. */
  progress: CommandsProgress | null;
  /** bb could not list threads. */
  error: string | null;
  /** The sync call itself failed. */
  failure: string | null;
  /** A reset is buffered until its final, successful page arrives. */
  holdingReset: boolean;
}

interface ScopeFacts {
  state: CommandsState;
  narrowing: Narrowing;
  /** The threads Where and the chip leave in scope, with their metadata. */
  scope: readonly CommandThread[];
}

/**
 * A thread the page has no metadata for may be in any Where, but not in a
 * chip naming another thread (CMD-11).
 */
function unknownInScope({ state, narrowing }: ScopeFacts, id: string): boolean {
  return !state.threads.has(id) && (narrowing.threadId === null || narrowing.threadId === id);
}

/**
 * CMD-18, CMD-19: each reason the narrowed scope may not be fully read.
 * `checking`: the status line says it is still checking, though the server
 * reads nothing more. `window`: the window itself is not settled, so Load
 * older waits (CMD-15).
 */
const WAITS = {
  "no-answer": {
    test: ({ state }: ScopeFacts) => state.progress === null,
    checking: false,
    window: true,
  },
  "listing-error": {
    test: ({ state }: ScopeFacts) => state.error !== null,
    checking: false,
    window: true,
  },
  "sync-failure": {
    test: ({ state }: ScopeFacts) => state.failure !== null,
    checking: false,
    window: true,
  },
  "held-reset": {
    test: ({ state }: ScopeFacts) => state.holdingReset,
    checking: true,
    window: true,
  },
  "unknown-rows": {
    test: (facts: ScopeFacts) =>
      facts.state.rows.some((row) => unknownInScope(facts, row.threadId)),
    checking: true,
    window: true,
  },
  "failed-unknown": {
    test: (facts: ScopeFacts) =>
      (facts.state.progress?.failed ?? []).some((id) => unknownInScope(facts, id)),
    checking: false,
    window: true,
  },
  unread: {
    test: ({ scope }: ScopeFacts) => scope.some((thread) => thread.read !== "read"),
    checking: false,
    window: false,
  },
  pending: {
    test: ({ scope }: ScopeFacts) => scope.some((thread) => thread.pending === true),
    checking: true,
    window: false,
  },
} as const;

export type ScopeWait = keyof typeof WAITS;

const WAIT_NAMES = Object.keys(WAITS) as ScopeWait[];

/** CMD-18, CMD-19: why the narrowed scope may not be fully read; none when it is. */
export function scopeWaits(state: CommandsState, narrowing: Narrowing): ScopeWait[] {
  const facts = { state, narrowing, scope: scopeThreads(state.threads.values(), narrowing) };
  return WAIT_NAMES.filter((name) => WAITS[name].test(facts));
}

/** CMD-18: which message an empty table says, by what narrows it. */
function emptyMessage(narrowing: Narrowing, find: string): string {
  if (narrowing.words.length > 0) return `No command matches “${find.trim()}”.`;
  if (filtered(narrowing)) return "No commands in these filters.";
  return "No agent commands in the last 7 days.";
}

/** What the view's body and status line show. */
export interface CommandsBody {
  /** CMD-10, CMD-11, CMD-12: the rows shown. */
  rows: CommandRow[];
  /** With no row shown, why the narrowed scope may not be fully read. */
  waits: readonly ScopeWait[];
  /** CMD-18: the empty table's message, only once the narrowed scope is fully read. */
  message: string | null;
  /** CMD-19: the status line checks, though the server reads nothing more. */
  checking: boolean;
  /** CMD-15: this window's threads are still being read or held. */
  loading: boolean;
  /** CMD-15: an empty table offers Load older (when there is older). */
  offerOlder: boolean;
}

function bodyMessage(
  rows: readonly CommandRow[],
  waits: readonly ScopeWait[],
  narrowing: Narrowing,
  find: string,
) {
  return rows.length === 0 && waits.length === 0 ? emptyMessage(narrowing, find) : null;
}

function bodyChecking(state: CommandsState, waits: readonly ScopeWait[]): boolean {
  return state.holdingReset || waits.some((name) => WAITS[name].checking);
}

function bodyLoading(state: CommandsState): boolean {
  return state.holdingReset || (state.progress?.reading ?? true);
}

/** A pending re-read alone leaves Load older offered (CMD-15, CMD-17). */
function bodyOffersOlder(state: CommandsState, waits: readonly ScopeWait[]): boolean {
  if (bodyLoading(state) || waits.some((name) => WAITS[name].window)) return false;
  return waits.length === 0 || waits.includes("pending");
}

/**
 * CMD-10–CMD-12, CMD-18, CMD-19: the rows shown and, with none, whether the
 * narrowed scope is fully read, so an empty message may show, and which one.
 */
export function commandsBody(
  state: CommandsState,
  narrowing: Narrowing,
  find: string,
): CommandsBody {
  const rows = narrowRows(state.rows, state.threads, narrowing);
  const waits = rows.length === 0 ? scopeWaits(state, narrowing) : [];
  return {
    rows,
    waits,
    message: bodyMessage(rows, waits, narrowing, find),
    checking: bodyChecking(state, waits),
    loading: bodyLoading(state),
    offerOlder: rows.length === 0 && bodyOffersOlder(state, waits),
  };
}

/** CMD-7: how the Exit cell reads a command's outcome. */
export interface ExitLabel {
  text: string;
  /** The destructive colour: an exit code not 0. */
  failed: boolean;
  /** An exit code, in monospace tabular digits. */
  code: boolean;
  /** Its accessible name. */
  label: string;
}

const WORDS = {
  running: { text: "running", label: "Running" },
  "no-result": { text: "no result recorded", label: "No result recorded" },
  denied: { text: "denied", label: "Denied" },
} as const;

/** CMD-7: the Exit cell's text, whether it is a failure, and its accessible name. */
export function exitLabel(outcome: CommandOutcomeView): ExitLabel {
  if (outcome.kind === "exit") {
    const failed = outcome.code !== 0;
    const label = `Exit code ${outcome.code}${failed ? ", failed" : ""}`;
    return { text: String(outcome.code), failed, code: true, label };
  }
  if (outcome.kind === "status") {
    return { text: outcome.status, failed: false, code: false, label: outcome.status };
  }
  return { ...WORDS[outcome.kind], failed: false, code: false };
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

const TIME: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };

/** CMD-4: the time of day for today, else the date and time. */
export function formatTime(at: number, now: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(undefined, TIME);
  if (sameDay(date, new Date(now))) return time;
  const day = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day}, ${time}`;
}

/**
 * CMD-4: the widest labels the Time column can show: the 28th of each month,
 * morning and evening, in this year, or a past one when a row is from one.
 */
export function timeSamples(today: number, withYear: boolean): string[] {
  const year = new Date(today).getFullYear() - (withYear ? 1 : 0);
  return Array.from({ length: 24 }, (_, i) =>
    formatTime(new Date(year, i % 12, 28, i < 12 ? 10 : 22, 28).getTime(), today),
  );
}

/** CMD-4: the full date and time, on hover. */
export function fullTime(at: number): string {
  return new Date(at).toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" });
}

/** CMD-13: "0.4s", "4.2s", "3m 12s", "1h 4m". */
export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** CMD-29: the table width, in px, under which the Project column is left out. */
export const PROJECT_COLUMN_MIN_PX = 680;

/** CMD-29: the least the Command column keeps, in px, while the others can give way. */
export const COMMAND_MIN_PX = 140;

/** CMD-4: the `⋯` column, in px. */
const MENU_PX = 44;

/** CMD-4: Thread's and Project's shares of the table. */
const SHARES = { thread: 0.28, project: 0.16 } as const;

/**
 * CMD-29: the columns that give way for Command, in order, and the least each
 * keeps, in px. Exit never does: it keeps the width its widest pill needs
 * (LIVE-8, CMD-28).
 */
const GIVE_WAY = [
  { column: "thread", least: 80 },
  { column: "time", least: 64 },
] as const;

export interface CommandColumns {
  time: number;
  thread: number;
  /** 0 when Project is left out. */
  project: number;
  exit: number;
}

/**
 * CMD-4, CMD-29: the widths, in px, of every column but Command, which takes
 * the rest, at a table `width` px wide: Thread and Project their shares, Time
 * and Exit what they ask. When Command would get less than its least, Thread,
 * then Time give way, each down to its own least; only then does Command get
 * less, so Exit's pills always fit.
 */
export function commandColumns(
  width: number,
  asks: { time: number; exit: number },
): CommandColumns {
  const project = width >= PROJECT_COLUMN_MIN_PX ? Math.round(width * SHARES.project) : 0;
  const widths: CommandColumns = {
    time: asks.time,
    thread: Math.round(width * SHARES.thread),
    project,
    exit: asks.exit,
  };
  const taken = () => widths.time + widths.thread + widths.project + widths.exit + MENU_PX;
  for (const { column, least } of GIVE_WAY) {
    const short = COMMAND_MIN_PX - (width - taken());
    widths[column] = Math.max(Math.min(least, widths[column]), widths[column] - Math.max(short, 0));
  }
  return widths;
}

/** CMD-8, SVC-14: `project › environment`, or the project alone without one. */
export function commandPlace(thread: CommandThread | undefined): string {
  if (!thread) return "";
  return thread.environmentName === null
    ? thread.projectName
    : `${thread.projectName} › ${thread.environmentName}`;
}

/** bb's projectless threads live under `/threads/`, not under a project. */
const PERSONAL_PROJECT = "proj_personal";

/**
 * CMD-6: bb's app route to the request that started the command's turn, as
 * bb builds a message link; the thread itself when no request precedes it.
 */
export function messageHref(
  row: Pick<CommandRow, "threadId" | "messageSeq">,
  thread: Pick<CommandThread, "projectId"> | undefined,
): string {
  const projectId = thread?.projectId;
  const path =
    projectId === undefined || projectId === PERSONAL_PROJECT
      ? `/threads/${row.threadId}`
      : `/projects/${projectId}/threads/${row.threadId}`;
  return row.messageSeq === null ? path : `${path}#msg=${row.messageSeq}`;
}

/** CMD-6: the thread's title, else bb's own name for an untitled thread. */
export function threadTitle(thread: Pick<CommandThread, "title"> | undefined, threadId: string) {
  return thread?.title?.trim() || `Thread ${threadId.slice(0, 8)}`;
}

/**
 * CMD-13: the recorded output split where bb cut it, with how much it left
 * out. bb keeps the head and the tail with its own marker between them; the
 * marker is left out, as the drawer's note takes its place. (`truncatedAt`
 * is when bb drops the full output, not a place in the text.)
 */
export function outputParts(
  output: Extract<CommandOutput, { outcome: "output" }>,
): { head: string; tail: string; left: number } | null {
  const { truncation, text } = output;
  if (!truncation) return null;
  const headEnd = Math.min(Math.max(0, truncation.retainedHeadLength), text.length);
  const tailStart = Math.max(headEnd, text.length - Math.max(0, truncation.retainedTailLength));
  return {
    head: text.slice(0, headEnd),
    tail: text.slice(tailStart),
    left: Math.max(
      0,
      truncation.originalLength - truncation.retainedHeadLength - truncation.retainedTailLength,
    ),
  };
}

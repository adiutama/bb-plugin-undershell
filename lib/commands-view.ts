// What the Commands view shows of the index: the rows' order, filters and
// labels (ADR 202612110819). Pure, so the page and its tests share it.
import type {
  CommandOutcomeView,
  CommandOutput,
  CommandRow,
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

/** CMD-10: a failed command's exit code is not 0. */
export function isFailed(outcome: CommandOutcomeView): boolean {
  return outcome.kind === "exit" && outcome.code !== 0;
}

/** CMD-10, CMD-11: the threads Where and the thread chip leave in scope. */
export function scopeThreads(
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

/** CMD-10, CMD-11, CMD-12: the rows shown, in the order given. */
export function narrowRows(
  rows: readonly CommandRow[],
  threads: ReadonlyMap<string, CommandThread>,
  narrowing: Narrowing,
): CommandRow[] {
  return rows.filter((row) => {
    const thread = threads.get(row.threadId);
    if (!inWhere(thread, narrowing.where)) return false;
    if (narrowing.threadId !== null && row.threadId !== narrowing.threadId) return false;
    if (narrowing.failed && !isFailed(row.outcome)) return false;
    if (narrowing.running && row.outcome.kind !== "running") return false;
    if (narrowing.words.length === 0) return true;
    const text = haystack(row, thread);
    return narrowing.words.every((word) => text.includes(word));
  });
}

/** Whether anything but the find field narrows the rows (CMD-18). */
export function filtered(narrowing: Narrowing): boolean {
  return (
    narrowing.where.kind !== "everywhere" ||
    narrowing.failed ||
    narrowing.running ||
    narrowing.threadId !== null
  );
}

/**
 * CMD-18, CMD-19: what an empty table says, once every thread in the narrowed
 * scope is read; null while any is unread or failed.
 */
export function emptyMessage(
  scope: readonly CommandThread[],
  narrowing: Narrowing,
  find: string,
): string | null {
  if (scope.some((thread) => thread.read !== "read")) return null;
  if (narrowing.words.length > 0) return `No command matches “${find.trim()}”.`;
  if (filtered(narrowing)) return "No commands in these filters.";
  return "No agent commands in the last 7 days.";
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

/** CMD-8, SVC-14: `project › environment`, or the project alone without one. */
export function commandPlace(thread: CommandThread | undefined): string {
  if (!thread) return "";
  return thread.environmentName === null
    ? thread.projectName
    : `${thread.projectName} › ${thread.environmentName}`;
}

/**
 * CMD-6: bb's link to the message that ran the command, as its Markdown
 * renders it; the thread itself when no message precedes it.
 */
export function messageMention(row: Pick<CommandRow, "threadId" | "messageSeq">): string {
  return row.messageSeq === null
    ? `@thread:${row.threadId}`
    : `@thread:${row.threadId}#msg=${row.messageSeq}`;
}

/** CMD-13: the recorded output split where bb cut it, with how much it left out. */
export function outputParts(
  output: Extract<CommandOutput, { outcome: "output" }>,
): { head: string; tail: string; left: number } | null {
  const { truncation, text } = output;
  if (!truncation) return null;
  const at = Math.min(Math.max(0, truncation.truncatedAt), text.length);
  return {
    head: text.slice(0, at),
    tail: text.slice(at),
    left: Math.max(
      0,
      truncation.originalLength - truncation.retainedHeadLength - truncation.retainedTailLength,
    ),
  };
}

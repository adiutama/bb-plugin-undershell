// What the Commands and Services views show of a command or server running in
// a bb terminal (LIVE-8, LIVE-9, LIVE-12). Pure: rows and terminals in, plain
// values out; hooks/useLiveTerminals.ts and hooks/useTerminalOutput.ts read bb.
import { runThenQuick } from "./commands-item";
import { terminalTitleFor } from "./live-commands";

/** How often the views ask bb for a thread's terminals, in ms. */
export const LIVE_TERMINALS_MS = 2_000;

/** How often a live view reads its terminal's new output, in ms. */
export const LIVE_OUTPUT_MS = 500;

/** The most of a terminal's output a live view holds; older output is dropped. */
export const LIVE_OUTPUT_MAX_CHARS = 256 * 1024;

/** A bb terminal, as much as the views read of it. */
export interface LiveTerminal {
  id: string;
  title: string;
  status: string;
  createdAt: number;
}

const OPEN_STATUSES: ReadonlySet<string> = new Set(["starting", "running"]);

/** LIVE-12: how long before its command a terminal may have started and still link, in ms. */
export const LINK_LEAD_MS = 2_000;

/** LIVE-12: how long after its command a terminal may have started and still link, in ms. */
export const LINK_LAG_MS = 60_000;

/** LIVE-12: how recent a completed routed row must be to link, in ms. */
export const LINK_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A command, as much as linking reads of it. */
interface Linkable {
  command: string;
  createdAt: number;
  /** Set when Undershell refused to start it (CMD-28); such a row never links. */
  notStarted?: string | null;
}

/**
 * LIVE-12: whether a row may link to a terminal: routed, and running or
 * started within the last 24 hours (bb records a backgrounded `run` as ended).
 */
export function isLinkable(
  row: { routed: boolean; createdAt: number; outcome: { kind: string } },
  now: number,
): boolean {
  if (!row.routed) return false;
  return row.outcome.kind === "running" || now - row.createdAt < LINK_WINDOW_MS;
}

/** The item of `items` whose `distance` is least; null when there is none. */
function closest<T>(items: readonly T[], distance: (item: T) => number): T | null {
  return items.reduce<T | null>(
    (best, item) => (best === null || distance(item) < distance(best) ? item : best),
    null,
  );
}

/** LIVE-7, LIVE-12: the command `run` titled the row's terminal with: a run followed by quick parts links by the run's. */
const titledCommand = (row: Linkable): string => runThenQuick(row.command) ?? row.command;

/**
 * LIVE-12: whether `terminal` could be `row`'s: a row Undershell started, same
 * title, open, started no earlier than 2 s before it and no later than 60 s after.
 */
function fits(row: Linkable, terminal: LiveTerminal): boolean {
  return (
    !row.notStarted &&
    terminal.title === terminalTitleFor(titledCommand(row)) &&
    OPEN_STATUSES.has(terminal.status) &&
    terminal.createdAt >= row.createdAt - LINK_LEAD_MS &&
    terminal.createdAt <= row.createdAt + LINK_LAG_MS
  );
}

/**
 * LIVE-12: which of `candidates` a terminal starting at `at` belongs to: the
 * row that started closest before it; only when none did, the earliest of
 * those the 2 s lead lets in (a terminal whose clock runs early).
 */
function ownerOf<T extends Linkable>(candidates: readonly T[], at: number): T | null {
  const before = candidates.filter((row) => row.createdAt <= at);
  const pool = before.length > 0 ? before : candidates;
  return closest(pool, (row) => Math.abs(at - row.createdAt));
}

/**
 * LIVE-12: one thread's rows linked to its terminals. A terminal goes to the
 * row that started closest before it; each row then keeps, of the terminals
 * it got, the one whose start is closest to its own.
 */
export function linkTerminals<T extends Linkable>(
  rows: readonly T[],
  terminals: readonly LiveTerminal[],
): Map<T, LiveTerminal> {
  const owned = new Map<T, LiveTerminal[]>();
  for (const terminal of terminals) {
    const candidates = rows.filter((row) => fits(row, terminal));
    const owner = ownerOf(candidates, terminal.createdAt);
    if (owner) owned.set(owner, [...(owned.get(owner) ?? []), terminal]);
  }
  return new Map(
    [...owned].map(([row, mine]) => [
      row,
      closest(mine, (t) => Math.abs(t.createdAt - row.createdAt)) as LiveTerminal,
    ]),
  );
}

/** LIVE-12: one row's terminal among its thread's; null when there is none. */
export function linkTerminal(
  row: Linkable,
  terminals: readonly LiveTerminal[],
): LiveTerminal | null {
  return linkTerminals([row], terminals).get(row) ?? null;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** LIVE-8: a running time as `0:42`, `12:05` or `1:02:03`. */
export function formatRunning(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = pad(seconds % 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${secs}` : `${minutes}:${secs}`;
}

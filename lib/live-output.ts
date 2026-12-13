// What the Commands and Services views show of a command or server running in
// a bb terminal (LIVE-8, LIVE-9, LIVE-12). Pure: rows and terminals in, plain
// values out; hooks/useLiveTerminals.ts and hooks/useTerminalOutput.ts read bb.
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

/**
 * LIVE-12: a running routed command's terminal: of its thread's open
 * terminals titled with the command, the one whose start is closest to the
 * command's; null when there is none.
 */
export function linkTerminal(
  command: { command: string; createdAt: number },
  terminals: readonly LiveTerminal[],
): LiveTerminal | null {
  const title = terminalTitleFor(command.command);
  const distance = (t: LiveTerminal) => Math.abs(t.createdAt - command.createdAt);
  return terminals
    .filter((t) => t.title === title && OPEN_STATUSES.has(t.status))
    .reduce<LiveTerminal | null>(
      (closest, t) => (closest === null || distance(t) < distance(closest) ? t : closest),
      null,
    );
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

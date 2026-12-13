// Whether the narrowed scope is fully read, so CMD-18's empty message may
// show, and which one: every state the page can be in × every narrowing.
import { describe, expect, it } from "vitest";
import type { CommandThread } from "../lib/commands-contract";
import {
  COMMAND_MIN_PX,
  type CommandsState,
  commandColumns,
  commandsBody,
  EVERYWHERE,
  findWords,
  formatTime,
  type Narrowing,
  timeSamples,
} from "../lib/commands-view";
import { NOW } from "./fixtures/commands-world";
import { commandRow, commandThread } from "./fixtures/fake-commands";

const alpha = commandThread({ id: "thr_a", title: "Alpha" });
const beta = commandThread({
  id: "thr_b",
  title: "Beta",
  projectId: "proj_2",
  projectName: "undershell",
  environmentId: "env_b",
  environmentName: "map-urls",
});
const ranInAlpha = commandRow({ itemId: "a1", threadId: "thr_a", createdAt: NOW - 60_000 });

function state(
  threads: readonly CommandThread[],
  patch: Partial<CommandsState> = {},
): CommandsState {
  return {
    rows: [ranInAlpha],
    threads: new Map(threads.map((thread) => [thread.id, thread])),
    progress: { total: threads.length, read: threads.length, failed: [], reading: false },
    error: null,
    failure: null,
    holdingReset: false,
    ...patch,
  };
}

/** Every state the page can be in: Alpha has one command, Beta none. */
const STATES = {
  "everything read": state([alpha, beta]),
  "everything read, nothing in range": state([alpha, beta], { rows: [] }),
  "no answer yet": state([alpha, beta], { progress: null }),
  "a listing error": state([alpha, beta], { error: "HTTP 503" }),
  "a sync failure": state([alpha, beta], { failure: "offline" }),
  "a held reset": state([alpha, beta], { holdingReset: true }),
  "Beta's re-read pending": state([alpha, { ...beta, pending: true }]),
  "Beta unread": state([alpha, { ...beta, read: "unread" }], {
    progress: { total: 2, read: 1, failed: [], reading: true },
  }),
  "rows of a thread without metadata": state([alpha, beta], {
    rows: [ranInAlpha, commandRow({ itemId: "x1", threadId: "thr_x", createdAt: NOW - 1000 })],
  }),
  "Beta failed": state([alpha, { ...beta, read: "failed" }], {
    progress: { total: 2, read: 1, failed: ["thr_b"], reading: false },
  }),
  "a failed thread without metadata": state([alpha, beta], {
    progress: { total: 3, read: 2, failed: ["thr_x"], reading: false },
  }),
  "after a restart, Beta unconfirmed, its rows kept as shown before": state(
    [alpha, { ...beta, read: "failed" }],
    {
      rows: [ranInAlpha, commandRow({ itemId: "b1", threadId: "thr_b", createdAt: NOW - 1000 })],
      progress: { total: 2, read: 1, failed: ["thr_b"], reading: false },
    },
  ),
  "after a restart, an unconfirmed thread the page never saw": state([alpha], {
    progress: { total: 2, read: 1, failed: ["thr_unknown"], reading: false },
  }),
} as const satisfies Record<string, CommandsState>;

const narrowing = (patch: Partial<Narrowing> & { find?: string }): Narrowing & { find: string } => {
  const find = patch.find ?? "";
  return {
    where: EVERYWHERE,
    failed: false,
    running: false,
    threadId: null,
    ...patch,
    words: findWords(find),
    find,
  };
};

const ALPHA_PROJECT = { kind: "project", projectId: "proj_1" } as const;

/** Every narrowing, with the rules it shows (CMD-10, CMD-11, CMD-12). */
const NARROWINGS = {
  everywhere: { ids: ["CMD-10"], ...narrowing({}) },
  "Where Alpha's project": { ids: ["CMD-10"], ...narrowing({ where: ALPHA_PROJECT }) },
  "Where Beta's project": {
    ids: ["CMD-10"],
    ...narrowing({ where: { kind: "project", projectId: "proj_2" } }),
  },
  "Where Beta's environment": {
    ids: ["CMD-10"],
    ...narrowing({ where: { kind: "environment", projectId: "proj_2", environmentId: "env_b" } }),
  },
  Failed: { ids: ["CMD-10"], ...narrowing({ failed: true }) },
  Running: { ids: ["CMD-10"], ...narrowing({ running: true }) },
  "Failed in Alpha's project": {
    ids: ["CMD-10"],
    ...narrowing({ where: ALPHA_PROJECT, failed: true }),
  },
  "only Alpha": { ids: ["CMD-11"], ...narrowing({ threadId: "thr_a" }) },
  "only Beta": { ids: ["CMD-11"], ...narrowing({ threadId: "thr_b" }) },
  "find, no match": { ids: ["CMD-12"], ...narrowing({ find: " unmatched " }) },
  "only Alpha, find, no match": {
    ids: ["CMD-11", "CMD-12"],
    ...narrowing({ threadId: "thr_a", find: "unmatched" }),
  },
} as const;

type NarrowingName = keyof typeof NARROWINGS;

/** The table; else the empty message; else nothing, the status line saying why. */
const T = "table";
const S = "status line";
const NONE = "No agent commands in the last 7 days.";
const FILTERS = "No commands in these filters.";
const MATCH = "No command matches “unmatched”.";
type Outcome = typeof T | typeof S | typeof NONE | typeof FILTERS | typeof MATCH;

/** Columns in NARROWINGS order. */
const COLUMNS = Object.keys(NARROWINGS) as NarrowingName[];

/**
 * Columns: everywhere, Alpha's project, Beta's project, Beta's environment,
 * Failed, Running, Failed in Alpha's project, only Alpha, only Beta, find,
 * only Alpha + find.
 */
// biome-ignore format: one row per state, one column per narrowing.
const EXPECTED: Record<keyof typeof STATES, readonly Outcome[]> = {
  "everything read": [T, T, FILTERS, FILTERS, FILTERS, FILTERS, FILTERS, T, FILTERS, MATCH, MATCH],
  "everything read, nothing in range": [NONE, FILTERS, FILTERS, FILTERS, FILTERS, FILTERS, FILTERS, FILTERS, FILTERS, MATCH, MATCH],
  "no answer yet": [T, T, S, S, S, S, S, T, S, S, S],
  "a listing error": [T, T, S, S, S, S, S, T, S, S, S],
  "a sync failure": [T, T, S, S, S, S, S, T, S, S, S],
  "a held reset": [T, T, S, S, S, S, S, T, S, S, S],
  "Beta's re-read pending": [T, T, S, S, S, S, FILTERS, T, S, S, MATCH],
  "Beta unread": [T, T, S, S, S, S, FILTERS, T, S, S, MATCH],
  "rows of a thread without metadata": [T, T, S, S, S, S, S, T, FILTERS, S, MATCH],
  "Beta failed": [T, T, S, S, S, S, FILTERS, T, S, S, MATCH],
  "a failed thread without metadata": [T, T, S, S, S, S, S, T, FILTERS, S, MATCH],
  "after a restart, Beta unconfirmed, its rows kept as shown before": [T, T, T, T, S, S, FILTERS, T, T, S, MATCH],
  "after a restart, an unconfirmed thread the page never saw": [T, T, S, S, S, S, S, T, FILTERS, S, MATCH],
};

function outcome(body: ReturnType<typeof commandsBody>): Outcome {
  if (body.rows.length > 0) return T;
  return (body.message as Outcome | null) ?? S;
}

/** The rules a case shows: its narrowing's, then CMD-18 for a message, CMD-19 for the status line. */
function ruleIds(name: NarrowingName, expected: Outcome): string {
  const shown: Partial<Record<Outcome, readonly string[]>> = { [T]: [], [S]: ["CMD-19"] };
  return [...NARROWINGS[name].ids, ...(shown[expected] ?? ["CMD-18"])].join(", ");
}

describe("Commands: whether the narrowed scope is fully read", () => {
  for (const [stateName, columns] of Object.entries(EXPECTED)) {
    const current = STATES[stateName as keyof typeof STATES];
    columns.forEach((expected, column) => {
      const name = COLUMNS[column] as NarrowingName;
      it(`${ruleIds(name, expected)}: ${stateName}; ${name} → ${expected}`, () => {
        const { find, ...narrowed } = NARROWINGS[name];
        expect(outcome(commandsBody(current, narrowed, find))).toBe(expected);
      });
    });
  }
});

describe("the Time column", () => {
  it("CMD-4: the Time column is sized for the widest date and time it can show, with the year once a row is from a past year", () => {
    const thisYear = timeSamples(NOW, false);
    expect(thisYear).toHaveLength(24);
    expect(thisYear).toContain(formatTime(new Date(2026, 4, 28, 22, 28).getTime(), NOW));
    expect(thisYear.join(" ")).not.toContain("2026");
    const pastYear = timeSamples(NOW, true);
    expect(pastYear).toContain(formatTime(new Date(2025, 4, 28, 10, 28).getTime(), NOW));
    expect(pastYear.every((label) => label.includes("2025"))).toBe(true);
  });
});

describe("commands: column widths", () => {
  const sum = (c: ReturnType<typeof commandColumns>) => c.time + c.thread + c.project + c.exit + 44;
  it("CMD-29: Command keeps a usable width; Thread, then Time give way first, and Exit keeps what its pills need", () => {
    // With bb's terminal panel open: 469 px, a 149 px Time column, the wide Exit.
    const narrow = commandColumns(469, { time: 149, exit: 132 });
    expect(narrow.project).toBe(0);
    expect(469 - sum(narrow)).toBeGreaterThanOrEqual(COMMAND_MIN_PX);
    expect(narrow.thread).toBe(80);
    expect(narrow.time).toBeLessThan(149);
    expect(narrow.exit).toBe(132);
    // Narrower still: Thread and Time at their least, Exit keeps its pill's width, and only then Command gets less.
    for (const width of [459, 400, 384, 380]) {
      const narrower = commandColumns(width, { time: 149, exit: 132 });
      expect(narrower, `${width} px`).toMatchObject({ thread: 80, time: 64, exit: 132 });
      expect(width - sum(narrower), `${width} px`).toBeLessThan(COMMAND_MIN_PX);
    }
    // Just wide enough for Project: it shows, and Command still keeps its width.
    const project = commandColumns(680, { time: 149, exit: 132 });
    expect(project.project).toBeGreaterThan(0);
    expect(680 - sum(project)).toBeGreaterThanOrEqual(COMMAND_MIN_PX);
    // Wide: Thread 28%, Project 16%, the rest as wide as they ask.
    expect(commandColumns(1200, { time: 149, exit: 56 })).toEqual({
      time: 149,
      thread: 336,
      project: 192,
      exit: 56,
    });
  });
});

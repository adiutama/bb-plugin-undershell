// The Commands view's plugin RPC: what the page asks the server entry, which
// keeps the index of commands agents ran (ADR 202612110819). The page imports
// only the types and constants; the schemas run on the server.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/** CMD-15: how far back the first load reads, and how much more each "Load older" reads. */
export const COMMANDS_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** CMD-7: how a command ended. */
export const outcomeSchema = z.discriminatedUnion("kind", [
  /** The exit code; not 0 is a failure. */
  z.object({ kind: z.literal("exit"), code: z.number().int() }),
  /** Started, not completed, and its turn is still active. */
  z.object({ kind: z.literal("running") }),
  /** Started, not completed, and its turn has ended: "no result recorded". */
  z.object({ kind: z.literal("no-result") }),
  /** Completed with no exit code, and bb recorded it as denied. */
  z.object({ kind: z.literal("denied") }),
  /** Completed with no exit code otherwise: bb's status, such as "interrupted". */
  z.object({ kind: z.literal("status"), status: z.string() }),
]);

/** One command an agent ran. `threadId` with `itemId` is its identity. */
export const commandRowSchema = z.object({
  threadId: z.string(),
  itemId: z.string(),
  /** The seq of its `item/started` event (else its `item/completed`). Not a message (CMD-6). */
  seq: z.number().int(),
  /** CMD-4: when it started, in ms; rows are ordered by it, newest first. */
  createdAt: z.number(),
  /** CMD-5, CMD-21: exactly as recorded, with Codex's `<shell> -lc '…'` unwrapped. */
  command: z.string(),
  /** CMD-9: its `cwd`, else its thread's environment path; null when neither is known. */
  folder: z.string().nullable(),
  outcome: outcomeSchema,
  /** CMD-13: `durationMs` when recorded, else from start to completion; null when unknown. */
  durationMs: z.number().nullable(),
  /**
   * CMD-6: the seq of the request that started its turn, for the thread link's
   * `#msg=<seq>`; null when none was read before it.
   */
  messageSeq: z.number().int().nullable(),
  /** CMD-13: bb cut its recorded output ("Copy recorded output"). */
  truncated: z.boolean(),
  /**
   * LIVE-7, LIVE-12: what it ran through `bb undershell run`, which titles that
   * run's terminal; null when it ran nothing through it.
   */
  runs: z.string().nullable(),
  /** LIVE-13: the denied attempt the hook redirected to `run`; not listed. */
  redirected: z.boolean(),
  /** CMD-28: why `run` refused to start it, read from its recorded output; null when it didn't refuse. */
  notStarted: z.enum(["sandboxed", "blocked", "no-thread"]).nullable(),
});

/** What the view shows of a command's thread (CMD-6, CMD-8, CMD-10, CMD-11, CMD-19). */
export const commandThreadSchema = z.object({
  id: z.string(),
  /** bb's title, else its fallback title; null when it has neither. */
  title: z.string().nullable(),
  projectId: z.string(),
  projectName: z.string(),
  /** CMD-8: the thread's environment; null when it has none. */
  environmentId: z.string().nullable(),
  /** SVC-14: the environment's name as Services shows it. */
  environmentName: z.string().nullable(),
  /** null for a removed worktree. */
  environmentPath: z.string().nullable(),
  hostId: z.string().nullable(),
  archived: z.boolean(),
  /** A side or quick chat (CMD-3). */
  hidden: z.boolean(),
  /** CMD-7: its status is `active`. */
  turnActive: z.boolean(),
  /**
   * CMD-18, CMD-19: whether its commands in the window are read: `unread`,
   * `read`, or `failed` (until `commands.retry`).
   */
  read: z.enum(["unread", "read", "failed"]),
  /** A covered thread has new events waiting to be read or in flight (CMD-18). */
  pending: z.boolean().optional(),
  updatedAt: z.number(),
});

/** CMD-19: how far reading the threads in the window has got. */
export const progressSchema = z.object({
  /** Threads in the window: listed, and updated since its start. */
  total: z.number().int(),
  /** Of those, how many are read. */
  read: z.number().int(),
  /**
   * Of those, the ones that could not be read, until `commands.retry`. It also
   * counts a thread bb did not list whose lookup failed after a restart: the page
   * has no metadata for it from this run, and it is not confirmed gone.
   */
  failed: z.array(z.string()),
  /** An unfailed thread has yet to be covered in this window. */
  reading: z.boolean(),
});

export const syncInputSchema = z
  .object({
    /** The window's start, in ms: now minus `COMMANDS_WINDOW_MS` first, earlier after "Load older". */
    since: z.number(),
    /** The `cursor` of the previous answer; null for a first call. */
    cursor: z.string().nullable(),
  })
  .strict();

export const syncSchema = z.object({
  /** Pass it to the next call. */
  cursor: z.string(),
  /**
   * Drop every row and thread held before applying this answer: the cursor
   * was null or stale (another `since`, or the server restarted).
   */
  reset: z.boolean(),
  /** More changed rows are waiting: call again right away. */
  more: z.boolean(),
  /** Thread reads are queued or in flight: sync sooner while visible. */
  busy: z.boolean(),
  /** Rows new or changed since the cursor, started at or after `since`; replace by identity. */
  rows: z.array(commandRowSchema),
  /** Threads in the window, new or changed since the cursor; replace by id. */
  threads: z.array(commandThreadSchema),
  /** Threads bb no longer lists (CMD-16): drop them and their rows. */
  removedThreadIds: z.array(z.string()),
  progress: progressSchema,
  /** CMD-15: the oldest thread's creation time; nothing older to load once `since` is before it. */
  earliest: z.number().nullable(),
  /** bb could not list threads; the rows are as last read. */
  error: z.string().nullable(),
});

/** A command's identity. */
export const commandIdSchema = z.object({ threadId: z.string(), itemId: z.string() }).strict();

/** CMD-13: the recorded output, read when the drawer shows it. */
export const outputSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("output"),
    /** `aggregatedOutput` as recorded, possibly empty. */
    text: z.string(),
    /**
     * Set when bb cut it: `text` keeps the first `retainedHeadLength` and the
     * last `retainedTailLength` characters. `truncatedAt` is when bb drops the
     * full output, not a place in the text.
     */
    truncation: z
      .object({
        originalLength: z.number(),
        retainedHeadLength: z.number(),
        retainedTailLength: z.number(),
        truncatedAt: z.number(),
      })
      .nullable(),
  }),
  /** Not completed yet: no output recorded. */
  z.object({ outcome: z.literal("none") }),
  /** The index no longer has it (its thread was dropped). */
  z.object({ outcome: z.literal("gone") }),
  z.object({ outcome: z.literal("error"), message: z.string() }),
]);

export const commandsContract = defineRpcContract({
  /**
   * CMD-15, CMD-17, CMD-19: call while the Commands view shows. Each call
   * starts a batch of changed and unread threads and returns what changed.
   * Call again right away for `more`, after 100 ms for `busy`, or after 1 s.
   */
  "commands.sync": { input: syncInputSchema, output: syncSchema },
  /** CMD-19: read the failed threads again. */
  "commands.retry": { input: z.null(), output: z.null() },
  /** CMD-13: one command's recorded output. */
  "commands.output": { input: commandIdSchema, output: outputSchema },
});

export type CommandRow = z.infer<typeof commandRowSchema>;
export type CommandOutcomeView = z.infer<typeof outcomeSchema>;
export type CommandThread = z.infer<typeof commandThreadSchema>;
export type CommandsProgress = z.infer<typeof progressSchema>;
export type CommandsSync = z.infer<typeof syncSchema>;
export type CommandsSyncInput = z.infer<typeof syncInputSchema>;
export type CommandOutput = z.infer<typeof outputSchema>;
export type CommandsContract = typeof commandsContract;

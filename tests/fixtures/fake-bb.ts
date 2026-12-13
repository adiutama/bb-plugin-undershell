// An in-memory bb for the Services, Commands and CLI tests: projects,
// environments, threads and their events, as the server reads them, and bb's
// realtime signals.
import { vi } from "vitest";

export interface FakeThread {
  id: string;
  title: string | null;
  titleFallback?: string | null;
  status: string;
  environmentId: string | null;
  archivedAt: number | null;
  latestAttentionAt: number;
  projectId: string;
  createdAt?: number;
  updatedAt?: number;
  visibility?: "visible" | "hidden";
  deletedAt?: number | null;
  /** bb's `executionOptions.permissionMode`; unknown (no options) unless set (LIVE-14). */
  permissionMode?: "full" | "auto" | "accept-edits";
}

/** A thread event as `threads.events.list` returns it. */
export interface FakeEvent {
  seq: number;
  createdAt: number;
  type: string;
  data?: unknown;
  /** bb's scope; unless set, the turn running at `seq` for turn and item events, else the thread. */
  scope?: { kind: "thread" } | { kind: "turn"; turnId: string };
}

export interface FakeEnvironment {
  id: string;
  projectId: string;
  name: string | null;
  branchName: string | null;
  path: string | null;
  hostId: string;
  status: string;
}

export interface FakeTerminal {
  id: string;
  title: string;
  environmentId?: string | null;
  /** The thread it belongs to, for a thread terminal (LIVE-12). */
  threadId?: string | null;
  status?: "starting" | "running" | "exited" | "disconnected";
  exitCode?: number | null;
  createdAt?: number;
}

export interface World {
  projects: { id: string; name: string }[];
  environments: FakeEnvironment[];
  threads: FakeThread[];
  /** `system.config().primaryHostId`: the host bb runs on; host_1 unless set. */
  localHostId?: string | null;
  /** bb's terminals, by `BB_TERMINAL_SESSION_ID`, with the environment each is in; none unless set. */
  terminals?: FakeTerminal[];
  /** Each terminal's output so far, one chunk per string, by terminal id (LIVE-8, LIVE-9). */
  terminalOutput?: Record<string, string[]>;
  /** `hosts.list()`, in bb's order; host_1 "desk-mac" and host_2 "lima-strata" unless set. */
  hosts?: { id: string; name: string }[];
  /** Each thread's events, by thread id. */
  events?: Record<string, FakeEvent[]>;
}

export function thread(overrides: Partial<FakeThread> & { id: string }): FakeThread {
  return {
    title: `Thread ${overrides.id}`,
    status: "idle",
    environmentId: "env_a",
    archivedAt: null,
    latestAttentionAt: 1_000,
    projectId: "proj_1",
    ...overrides,
  };
}

export function world(overrides: Partial<World> = {}): World {
  return {
    projects: [{ id: "proj_1", name: "Project one" }],
    environments: [
      {
        id: "env_a",
        projectId: "proj_1",
        name: null,
        branchName: "main",
        path: "/Users/me/repo",
        hostId: "host_1",
        status: "ready",
      },
    ],
    threads: [],
    ...overrides,
  };
}

interface ThreadListArgs {
  archived?: boolean;
  includeHidden?: boolean;
  limit?: number;
  offset?: number;
}

interface EventsListArgs {
  threadId: string;
  afterSeq?: string;
  beforeSeq?: string;
  limit?: string;
  order?: "asc" | "desc";
  types?: readonly string[];
}

/** A thread as `threads.list` returns it, with its environment's fields. */
function listedThread(w: World, t: FakeThread) {
  const env = w.environments.find((e) => e.id === t.environmentId);
  return {
    ...t,
    createdAt: t.createdAt ?? 0,
    updatedAt: t.updatedAt ?? t.latestAttentionAt,
    visibility: t.visibility ?? "visible",
    deletedAt: t.deletedAt ?? null,
    environmentName: env?.name ?? null,
    environmentBranchName: env?.branchName ?? null,
    environmentPath: env?.path ?? null,
    environmentHostId: env?.hostId ?? null,
  };
}

/** bb's most events per `threads.events.list` call (bb 0.51.0). */
export const BB_EVENTS_PER_PAGE = 100;

/** A request bb refuses, as the SDK throws it. */
const invalidRequest = (message: string) =>
  Object.assign(new Error(message), { status: 400, code: "invalid_request" });

function threadList(w: World, args: ThreadListArgs = {}) {
  // bb checks these and nothing more: it caps neither limit nor offset.
  if (args.limit !== undefined && args.limit <= 0) throw invalidRequest("limit must be positive");
  if (args.offset !== undefined && args.offset < 0) {
    throw invalidRequest("offset must be non-negative");
  }
  const offset = args.offset ?? 0;
  return w.threads
    .filter((t) => (args.archived ? t.archivedAt !== null : t.archivedAt === null))
    .filter((t) => args.includeHidden || t.visibility !== "hidden")
    .slice(offset, offset + (args.limit ?? 200))
    .map((t) => listedThread(w, t));
}

function eventList(w: World, args: EventsListArgs) {
  for (const key of ["afterSeq", "beforeSeq", "limit"] as const) {
    const value = args[key];
    if (value !== undefined && !/^\d+$/.test(value)) throw invalidRequest(`Invalid ${key}`);
  }
  if (Number(args.limit) > BB_EVENTS_PER_PAGE) {
    throw invalidRequest(`Thread event limit cannot exceed ${BB_EVENTS_PER_PAGE}`);
  }
  if (args.limit !== undefined && Number(args.limit) <= 0) {
    throw invalidRequest("limit must be a positive integer");
  }
  if (!w.threads.some((t) => t.id === args.threadId)) {
    throw Object.assign(new Error("Thread not found"), { status: 404 });
  }
  const after = args.afterSeq === undefined ? -Infinity : Number(args.afterSeq);
  const before = args.beforeSeq === undefined ? Infinity : Number(args.beforeSeq);
  const matching = scoped(w.events?.[args.threadId] ?? [])
    .filter((e) => e.seq > after && e.seq < before)
    .filter((e) => !args.types || args.types.includes(e.type))
    .sort((a, b) => (args.order === "desc" ? b.seq - a.seq : a.seq - b.seq));
  return matching.slice(0, Number(args.limit ?? BB_EVENTS_PER_PAGE)).map((e) => ({
    id: `evt_${e.seq}`,
    threadId: args.threadId,
    ...e,
  }));
}

const TURN_SCOPED = /^(turn|item)\//;

/** Each event with bb's scope: a turn or item event belongs to the turn started last before it. */
function scoped(events: readonly FakeEvent[]): FakeEvent[] {
  let turnId: string | null = null;
  return [...events]
    .sort((a, b) => a.seq - b.seq)
    .map((e) => {
      if (e.type === "turn/started" && e.scope?.kind === "turn") turnId = e.scope.turnId;
      if (e.scope) return e;
      const scope = turnId && TURN_SCOPED.test(e.type) ? { kind: "turn" as const, turnId } : null;
      return { ...e, scope: scope ?? { kind: "thread" as const } };
    });
}

type Listener = (event: any) => void;

/** A fake `useSdk()` / `bb.sdk` over `w`. Every method is a vi.fn. */
export function fakeSdk(w: World) {
  const listeners = new Map<string, Set<Listener>>();
  const sdk = {
    subscribe: vi.fn(({ event, callback }: { event: string; callback: Listener }) => {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(callback));
      return () => set.delete(callback);
    }),
    threads: {
      list: vi.fn(async (args: ThreadListArgs = {}) => threadList(w, args)),
      events: { list: vi.fn(async (args: EventsListArgs) => eventList(w, args)) },
      get: vi.fn(async ({ threadId }: { threadId: string }) => {
        const found = w.threads.find((t) => t.id === threadId);
        if (!found) throw Object.assign(new Error("Thread not found"), { status: 404 });
        return listedThread(w, found);
      }),
      storageLocation: vi.fn(async ({ threadId }: { threadId: string }) => {
        const found = w.threads.find((t) => t.id === threadId);
        if (!found) throw Object.assign(new Error("Thread not found"), { status: 404 });
        return { hostId: "host_1", storageRootPath: `/Users/me/.bb/thread-storage/${threadId}` };
      }),
      defaultExecutionOptions: vi.fn(async ({ threadId }: { threadId: string }) => {
        const found = w.threads.find((t) => t.id === threadId);
        if (!found) throw Object.assign(new Error("Thread not found"), { status: 404 });
        if (!found.permissionMode) return null;
        return {
          model: "claude-opus-5-5",
          permissionMode: found.permissionMode,
          reasoningLevel: "high",
          serviceTier: "default",
          source: "client/turn/requested",
        };
      }),
    },
    terminals: {
      get: vi.fn(async ({ terminalId }: { terminalId: string }) => {
        const found = w.terminals?.find((t) => t.id === terminalId);
        if (!found) throw Object.assign(new Error("Terminal not found"), { status: 404 });
        return { ...found };
      }),
      list: vi.fn(
        async ({
          scope,
        }: {
          scope:
            | { kind: "environment"; environmentId: string }
            | { kind: "thread"; threadId: string };
        }) => ({
          sessions: (w.terminals ?? [])
            .filter((t) =>
              scope.kind === "thread"
                ? t.threadId === scope.threadId
                : t.environmentId === scope.environmentId,
            )
            .map((t) => ({ status: "running", createdAt: 0, ...t })),
        }),
      ),
      output: vi.fn(
        async ({ terminalId, sinceSeq = 0 }: { terminalId: string; sinceSeq?: number }) => {
          const found = w.terminals?.find((t) => t.id === terminalId);
          if (!found) throw Object.assign(new Error("Terminal not found"), { status: 404 });
          const chunks = w.terminalOutput?.[terminalId] ?? [];
          return {
            chunks: chunks.slice(sinceSeq).map((text, i) => ({
              dataBase64: Buffer.from(text, "utf8").toString("base64"),
              seq: sinceSeq + i,
            })),
            nextSeq: chunks.length,
            status: found.status ?? "running",
            exitCode: found.exitCode ?? null,
            closeReason: null,
            truncated: false,
          };
        },
      ),
    },
    environments: {
      list: vi.fn(async ({ projectId }: { projectId?: string } = {}) =>
        w.environments.filter((e) => projectId === undefined || e.projectId === projectId),
      ),
      get: vi.fn(async ({ environmentId }: { environmentId: string }) => {
        const found = w.environments.find((e) => e.id === environmentId);
        if (!found) throw Object.assign(new Error("Environment not found"), { status: 404 });
        return found;
      }),
    },
    projects: { list: vi.fn(async () => w.projects) },
    hosts: {
      list: vi.fn(
        async () =>
          w.hosts ?? [
            { id: "host_1", name: "desk-mac" },
            { id: "host_2", name: "lima-strata" },
          ],
      ),
    },
    system: {
      config: vi.fn(async () => ({
        primaryHostId: w.localHostId === undefined ? "host_1" : w.localHostId,
      })),
    },
  };
  /** Delivers a realtime signal, as bb does, to every subscriber of `event`. */
  const emit = (event: string, payload: unknown) => {
    for (const callback of listeners.get(event) ?? []) callback(payload);
  };
  return { sdk, emit };
}

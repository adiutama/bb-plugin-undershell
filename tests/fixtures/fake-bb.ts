// An in-memory bb for the Services and CLI tests: projects, environments, and
// threads, as the server reads them.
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

export interface World {
  projects: { id: string; name: string }[];
  environments: FakeEnvironment[];
  threads: FakeThread[];
  /** `system.config().primaryHostId`: the host bb runs on; host_1 unless set. */
  localHostId?: string | null;
  /** bb's terminals, by `BB_TERMINAL_SESSION_ID`, with the environment each is in; none unless set. */
  terminals?: { id: string; title: string; environmentId?: string | null }[];
  /** `hosts.list()`, in bb's order; host_1 "desk-mac" and host_2 "lima-strata" unless set. */
  hosts?: { id: string; name: string }[];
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

/** A fake `useSdk()` / `bb.sdk` over `w`. Every method is a vi.fn. */
export function fakeSdk(w: World) {
  const sdk = {
    threads: {
      get: vi.fn(async ({ threadId }: { threadId: string }) => {
        const found = w.threads.find((t) => t.id === threadId);
        if (!found) throw Object.assign(new Error("Thread not found"), { status: 404 });
        return { ...found };
      }),
    },
    terminals: {
      get: vi.fn(async ({ terminalId }: { terminalId: string }) => {
        const found = w.terminals?.find((t) => t.id === terminalId);
        if (!found) throw Object.assign(new Error("Terminal not found"), { status: 404 });
        return { ...found };
      }),
      list: vi.fn(async ({ scope }: { scope: { kind: "environment"; environmentId: string } }) => ({
        sessions: (w.terminals ?? []).filter((t) => t.environmentId === scope.environmentId),
      })),
    },
    environments: {
      list: vi.fn(async ({ projectId }: { projectId?: string } = {}) =>
        w.environments.filter((e) => projectId === undefined || e.projectId === projectId),
      ),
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
  return { sdk };
}

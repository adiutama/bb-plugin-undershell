// The Services view's server side (ADR 202612111332): which hosts have
// environments, each scanned by the plugin's host entry there, in parallel
// with a timeout and a backoff for a host that fails (SVC-11, SVC-31); who
// started each process (SVC-18) and which bb terminal shows its output
// (SVC-5); and routing plan, stop, log, connect and
// open to the host a process runs on. Every check that decides what is read
// or signalled runs on that host. The page and `bb undershell services` both
// read it.
import type {
  ExperimentalHostClient,
  PluginHosts,
  StandardSchemaV1InferInput,
} from "@get-bb/plugin-sdk";
import { type EnvironmentRecord, environmentInfos } from "./environments";
import { message } from "./errors";
import type { HostContract, HostEnvironment, HostScan } from "./host-contract";
import type {
  Connect,
  HostService,
  PortLink,
  Service,
  ServiceGroup,
  ServiceHost,
  ServiceLog,
  ServicesList,
  StopExpectation,
  StopPlan,
  StopResult,
} from "./services-contract";

import { portUrl } from "./services-view";

export { LOG_TAIL_BYTES } from "./host-scanner";

/** SVC-5, SVC-18: how long a thread's or terminal's title is reused before it is fetched again. */
const TITLE_TTL_MS = 60_000;
/** SVC-11: how long a host's scan may take before it counts as failed. */
export const SCAN_TIMEOUT_MS = 15_000;
/** How long a plan, stop, log or connect on a host may take. */
export const CALL_TIMEOUT_MS = 10_000;
/** SVC-31: the first backoff after a host fails; it doubles, up to the cap. */
export const BACKOFF_MS = 30_000;
const BACKOFF_CAP_MS = 300_000;
/** SVC-6: how long a host's tunnel, or why it has none, is reused. */
const TUNNEL_TTL_MS = 600_000;
const NO_TUNNEL_TTL_MS = 60_000;
/** AGENT-7: one environment's list does not look up tunnels; nothing shows its links. */
const NOT_LOOKED_UP: PortLink = { kind: "none", reason: "Not looked up for one environment." };

export interface ServicesSdk {
  projects: { list(): Promise<{ id: string; name: string }[]> };
  environments: { list(args: { projectId: string }): Promise<EnvironmentRecord[]> };
  threads: {
    get(args: {
      threadId: string;
    }): Promise<{ title: string | null; titleFallback?: string | null }>;
  };
  terminals: {
    get(args: { terminalId: string }): Promise<{ title: string }>;
    list(args: {
      scope: { kind: "environment"; environmentId: string };
    }): Promise<{ sessions: { id: string }[] }>;
  };
  system: { config(): Promise<{ primaryHostId: string | null }> };
  hosts: { list(): Promise<{ id: string; name: string }[]> };
}

/** The host entry on each host, as the server reaches it. */
export type HostClient = Pick<ExperimentalHostClient<HostContract>, "call">;

/** SVC-6: bb's shared-port tunnels to other hosts. */
export type Tunnels = Pick<PluginHosts, "ensureSharedPortTunnel" | "declareSharedPorts">;

export interface ServicesOptions {
  now?: () => number;
  scanTimeoutMs?: number;
  callTimeoutMs?: number;
}

interface IndexedEnvironment {
  projectId: string;
  projectName: string;
  id: string;
  name: string;
  path: string;
  hostId: string;
  /** SVC-2: its bb terminals' ids; none when they cannot be listed. */
  terminals: string[];
}

/** bb's projects and environments, in bb's order, named as SVC-14 names them. */
export interface EnvironmentIndex {
  environments: IndexedEnvironment[];
  /** The host bb runs on; null when bb does not say. */
  localHostId: string | null;
  error: string | null;
}

/**
 * SVC-11, SVC-32: the hosts with environments: in bb's order among `known`,
 * named as bb names them, then any other, in the environments' order,
 * without a name.
 */
export function hostsWithEnvironments(
  known: readonly { id: string; name: string }[],
  index: EnvironmentIndex,
): Omit<ServiceHost, "scan" | "link">[] {
  const used = new Set(index.environments.map((env) => env.hostId));
  const hosts = new Map<string, string | null>();
  for (const host of known) if (used.has(host.id)) hosts.set(host.id, host.name.trim() || null);
  for (const env of index.environments) if (!hosts.has(env.hostId)) hosts.set(env.hostId, null);
  return [...hosts].map(([id, name]) => ({ id, name, local: id === index.localHostId }));
}

/**
 * Within an environment, each set's rows together and by port, sets ordered
 * by their lowest port; unlabelled rows after them, by port. The order
 * `bb undershell services` prints (AGENT-7); the view sorts its own (SVC-4).
 */
export function orderServices(services: readonly Service[]): Service[] {
  const firstPort = (service: Service) => service.ports[0] ?? 0;
  const setPort = new Map<string, number>();
  for (const service of services) {
    if (!service.set) continue;
    const known = setPort.get(service.set.record);
    if (known === undefined || firstPort(service) < known) {
      setPort.set(service.set.record, firstPort(service));
    }
  }
  return [...services].sort((a, b) => {
    if (a.set && b.set) {
      const set =
        (setPort.get(a.set.record) ?? 0) - (setPort.get(b.set.record) ?? 0) ||
        a.set.record.localeCompare(b.set.record);
      if (set !== 0) return set;
    } else if (a.set || b.set) {
      return a.set ? -1 : 1;
    }
    return firstPort(a) - firstPort(b) || a.pid - b.pid;
  });
}

type HostResult = { scan: "listed"; services: HostService[] } | { scan: "unavailable" | "failed" };

/** A queued scan whose inputs were no longer the newest index's when its turn came: not sent. */
type Dropped = { scan: "dropped" };

/** SVC-2: a host's environments in the newest index, and the value scans compare them by. */
interface HostInputs {
  key: string;
  environments: readonly HostEnvironment[];
}

/** A host's scan, numbered in the order scans start, with the inputs it was sent. */
interface HostScanRun {
  run: number;
  inputs: string;
  result: Promise<HostResult | Dropped>;
}

/** SVC-2: a host's environments, as one value two scans' inputs compare by. */
function inputsOf(environments: readonly HostEnvironment[]): string {
  return JSON.stringify(environments.map(({ id, path, terminals }) => [id, path, terminals]));
}

/** SVC-2: each host's environments in `index`, as its scan is asked about them. */
function environmentsByHost(index: EnvironmentIndex): Map<string, HostEnvironment[]> {
  const byHost = new Map<string, HostEnvironment[]>();
  for (const { hostId, id, path, terminals } of index.environments) {
    byHost.set(hostId, [...(byHost.get(hostId) ?? []), { id, path, terminals }]);
  }
  return byHost;
}

export class Services {
  /** SVC-8, SVC-13: what each host's latest scan listed, by host and PID. */
  private latest = new Map<string, Map<number, Service>>();
  /** SVC-31: hosts that failed, and when each is tried again. */
  private failures = new Map<string, { attempts: number; retryAt: number }>();
  /**
   * SVC-31: each host's scans still on its way, in order: one with the same
   * inputs as the last is shared, one with others waits for it.
   */
  private scanning = new Map<string, HostScanRun[]>();
  /**
   * SVC-2, SVC-13: each host's inputs in the newest index; only a scan sent
   * with them is kept.
   */
  private inputs = new Map<string, HostInputs>();
  /** The list whose index `inputs` comes from; an older index never replaces it. */
  private indexed = 0;
  private lists = 0;
  /**
   * SVC-13: the oldest run each host's `latest` may come from: none started
   * before its inputs last changed, nor before the run already kept.
   */
  private kept = new Map<string, number>();
  private runs = 0;
  /** SVC-6: each other host's tunnel, or why it has none. */
  private links = new Map<string, { at: number; link: Promise<PortLink> }>();
  /** SVC-6: the ports opened through each host's tunnel, while they are listed. */
  private opened = new Map<string, Set<number>>();
  private index: EnvironmentIndex | null = null;
  private localHostId: Promise<string | null> | null = null;
  private titles = new Map<string, { at: number; title: Promise<string | null> }>();
  private terminalTitles = new Map<string, { at: number; title: Promise<string | null> }>();
  private readonly now: () => number;
  private readonly scanTimeoutMs: number;
  private readonly callTimeoutMs: number;

  constructor(
    private readonly sdk: ServicesSdk,
    private readonly client: HostClient,
    private readonly tunnels: Tunnels,
    options: ServicesOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.scanTimeoutMs = options.scanTimeoutMs ?? SCAN_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
  }

  /**
   * SVC-2, SVC-4, SVC-11, SVC-12, SVC-14, SVC-18, SVC-31, SVC-32: scans every
   * host with environments at once, or only the host of `environmentId`.
   */
  async list(only: { environmentId: string } | null = null): Promise<ServicesList> {
    this.lists += 1;
    const order = this.lists;
    const [loaded, known] = await Promise.all([
      this.loadIndex(),
      this.sdk.hosts.list().catch(() => []),
    ]);
    // Every list reads the whole index, the CLI's too. One that arrives after
    // a newer one answers from the newer one.
    if (order > this.indexed) {
      this.indexed = order;
      this.index = loaded;
      this.adoptInputs(environmentsByHost(loaded));
    }
    const index = this.index ?? loaded;
    let hosts = hostsWithEnvironments(known, index);
    if (only) {
      const hostId = index.environments.find((env) => env.id === only.environmentId)?.hostId;
      hosts = hosts.filter((host) => host.id === hostId);
    }
    const scans = await Promise.all(hosts.map((host) => this.scanCurrent(host.id)));
    const byEnvironment = new Map<string, Service[]>();
    const listed: ServiceHost[] = [];
    for (const [at, host] of hosts.entries()) {
      const { run, result } = scans[at] ?? { run: null, result: { scan: "failed" } };
      const services =
        result.scan === "listed"
          ? await Promise.all(result.services.map((found) => this.withTitle(host.id, found)))
          : [];
      if (run) this.keep(host.id, run, services);
      for (const service of services) {
        const list = byEnvironment.get(service.environmentId) ?? [];
        list.push(service);
        byEnvironment.set(service.environmentId, list);
      }
      // AGENT-7: one environment's list (the CLI's) never waits on a tunnel.
      const link = only ? NOT_LOOKED_UP : await this.linkOf(host, services);
      listed.push({ ...host, scan: result.scan, link });
    }
    const groups: ServiceGroup[] = [];
    for (const env of index.environments) {
      const services = byEnvironment.get(env.id);
      if (!services) continue;
      groups.push({
        projectId: env.projectId,
        projectName: env.projectName,
        environmentId: env.id,
        environmentName: env.name,
        hostId: env.hostId,
        services: orderServices(services),
      });
    }
    return { hosts: listed, groups, error: index.error };
  }

  /** SVC-19: what Stop would signal, after the identity check on its host. */
  async plan(hostId: string, pid: number, startedAt: number): Promise<StopPlan> {
    if (!this.listed(hostId, pid, startedAt)) return { outcome: "changed" };
    return this.call(hostId, "plan", { pid, startedAt });
  }

  /**
   * SVC-8, SVC-9, SVC-13, SVC-19: Stop, decided by the host entry on the
   * process's host, for a process this server last saw listed there.
   */
  async stop(
    hostId: string,
    pid: number,
    startedAt: number,
    force: boolean,
    expected: StopExpectation,
  ): Promise<StopResult> {
    if (!this.listed(hostId, pid, startedAt)) return { outcome: "changed" };
    return this.call(hostId, "stop", { pid, startedAt, force, expected });
  }

  /** SVC-5, SVC-16: the log tail, read on the process's host. */
  async log(hostId: string, pid: number, startedAt: number): Promise<ServiceLog> {
    if (!this.listed(hostId, pid, startedAt)) return { outcome: "ended" };
    return this.call(hostId, "log", { pid, startedAt });
  }

  /** SVC-28: the record's URLs and credentials, read on the process's host. */
  async connect(hostId: string, pid: number, startedAt: number): Promise<Connect> {
    if (!this.listed(hostId, pid, startedAt)) return { outcome: "ended" };
    return this.call(hostId, "connect", { pid, startedAt });
  }

  /**
   * SVC-6: where a listed process's port opens. On another host, bb's tunnel
   * routes the port from now on, while it stays listed.
   */
  async open(
    hostId: string,
    pid: number,
    startedAt: number,
    port: number,
  ): Promise<
    { outcome: "ended" } | { outcome: "url"; url: string } | { outcome: "none"; reason: string }
  > {
    const service = this.listed(hostId, pid, startedAt);
    if (!service?.ports.includes(port)) return { outcome: "ended" };
    const local = (await this.loadLocalHost()) === hostId;
    const link = local ? ({ kind: "loopback" } as const) : await this.tunnelLink(hostId);
    // A list that ran meanwhile may have dropped it.
    if (!this.listed(hostId, pid, startedAt)?.ports.includes(port)) return { outcome: "ended" };
    if (link.kind === "none") return { outcome: "none", reason: link.reason };
    if (link.kind === "tunnel") {
      const ports = this.opened.get(hostId) ?? new Set<number>();
      if (!ports.has(port)) {
        ports.add(port);
        this.opened.set(hostId, ports);
        this.tunnels.declareSharedPorts(hostId, [...ports]);
      }
    }
    return { outcome: "url", url: portUrl(link, port) ?? "" };
  }

  /** SVC-6: stops routing every port this plugin opened through a tunnel. */
  dispose(): void {
    for (const hostId of this.opened.keys()) {
      try {
        this.tunnels.declareSharedPorts(hostId, []);
      } catch {
        // The host is gone; nothing is routed to it.
      }
    }
    this.opened.clear();
  }

  // ── internals ─────────────────────────────────────────────────────────

  /** The process as this server's latest list of its host has it, with that start time. */
  private listed(hostId: string, pid: number, startedAt: number): Service | null {
    const service = this.latest.get(hostId)?.get(pid);
    return service && service.startedAt === startedAt ? service : null;
  }

  /**
   * SVC-2, SVC-11: a scan of the host's environments in the newest index,
   * asked again when the one waited for was dropped because a newer index
   * changed them. A host with none left lists nothing.
   */
  private async scanCurrent(
    hostId: string,
  ): Promise<{ run: HostScanRun | null; result: HostResult }> {
    for (;;) {
      const run = this.scanHost(hostId);
      if (!run) return { run: null, result: { scan: "listed", services: [] } };
      const result = await run.result;
      if (result.scan !== "dropped") return { run, result };
    }
  }

  /**
   * SVC-11, SVC-12, SVC-31: one host's scan of its environments in the
   * newest index, within its timeout, shared by the lists that overlap it.
   * One for other environments waits for the scan before it, so a host that
   * failed is not asked again until its backoff ends.
   */
  private scanHost(hostId: string): HostScanRun | null {
    const inputs = this.inputs.get(hostId)?.key;
    if (inputs === undefined) return null;
    const pending = this.scanning.get(hostId) ?? [];
    const last = pending.at(-1);
    if (last?.inputs === inputs) return last;
    this.runs += 1;
    const before = last?.result ?? Promise.resolve();
    const scan: HostScanRun = {
      run: this.runs,
      inputs,
      result: before.then(() => this.send(hostId, inputs)),
    };
    this.scanning.set(hostId, [...pending, scan]);
    void scan.result.finally(() => {
      const left = (this.scanning.get(hostId) ?? []).filter((other) => other !== scan);
      if (left.length === 0) this.scanning.delete(hostId);
      else this.scanning.set(hostId, left);
    });
    return scan;
  }

  /**
   * SVC-2: the scan, sent only while `inputs` are still the host's in the
   * newest index, with that index's environments; so the host entry is only
   * ever asked about current ones.
   */
  private send(hostId: string, inputs: string): Promise<HostResult | Dropped> {
    const current = this.inputs.get(hostId);
    if (current?.key !== inputs) return Promise.resolve({ scan: "dropped" });
    return this.scanOnce(hostId, current.environments);
  }

  private async scanOnce(
    hostId: string,
    environments: readonly HostEnvironment[],
  ): Promise<HostResult> {
    const failure = this.failures.get(hostId);
    if (failure && this.now() < failure.retryAt) return { scan: "failed" };
    let scan: HostScan;
    try {
      scan = await this.call(
        hostId,
        "scan",
        { environments: [...environments] },
        this.scanTimeoutMs,
      );
    } catch {
      const attempts = Math.min((failure?.attempts ?? 0) + 1, 5);
      const wait = Math.min(BACKOFF_MS * 2 ** (attempts - 1), BACKOFF_CAP_MS);
      this.failures.set(hostId, { attempts, retryAt: this.now() + wait });
      return { scan: "failed" };
    }
    this.failures.delete(hostId);
    return scan.available ? { scan: "listed", services: scan.services } : { scan: "unavailable" };
  }

  /** A call to the host entry on `hostId` that gives up after `timeoutMs`. */
  private async call<Method extends keyof HostContract & string>(
    hostId: string,
    method: Method,
    input: StandardSchemaV1InferInput<HostContract[Method]["input"]>,
    timeoutMs = this.callTimeoutMs,
  ) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(`the host didn't answer within ${Math.round(timeoutMs / 1000)} s`);
        controller.abort(error);
        reject(error);
      }, timeoutMs);
    });
    try {
      return await Promise.race([
        this.client.call(method, input, { hostId, signal: controller.signal, timeoutMs }),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * SVC-5, SVC-18: a host's listed process, with where it runs, its thread's
   * title, and its bb terminal's title.
   */
  private async withTitle(hostId: string, found: HostService): Promise<Service> {
    const terminalId = found.terminal?.sessionId ?? null;
    const [threadTitle, terminalTitle] = await Promise.all([
      found.threadId ? this.threadTitle(found.threadId) : null,
      terminalId ? this.terminalTitle(terminalId) : null,
    ]);
    return { ...found, hostId, threadTitle, terminalTitle };
  }

  /** SVC-6: how a host's ports open; another host's tunnel is only looked up while it lists some. */
  private async linkOf(host: { id: string; local: boolean }, services: readonly Service[]) {
    if (host.local) return { kind: "loopback" } as const;
    if (services.length === 0) {
      return { kind: "none", reason: "No port is listed on this host." } as const;
    }
    return this.tunnelLink(host.id);
  }

  /**
   * SVC-6: bb's shared-port tunnel for another host, or why bb cannot open
   * one, whether its lookup throws at once or later.
   */
  private tunnelLink(hostId: string): Promise<PortLink> {
    const cached = this.links.get(hostId);
    if (cached && this.now() < cached.at) return cached.link;
    const link = Promise.resolve()
      .then(() => this.tunnels.ensureSharedPortTunnel(hostId))
      .then(
        ({ label, baseDomain }): PortLink => ({ kind: "tunnel", label, baseDomain }),
        (error): PortLink => ({
          kind: "none",
          reason: `bb can't open this host's ports here: ${message(error)}`,
        }),
      );
    const entry = { at: this.now() + TUNNEL_TTL_MS, link };
    this.links.set(hostId, entry);
    void link.then((found) => {
      if (found.kind === "none") entry.at = this.now() + NO_TUNNEL_TTL_MS;
    });
    return link;
  }

  /**
   * SVC-8, SVC-13: what a host's scan listed, only when it was sent the
   * host's inputs in the newest index and started after they last changed
   * and after the scan already kept; SVC-6: and what stays routed.
   */
  private keep(hostId: string, scan: HostScanRun, services: readonly Service[]): void {
    if (this.inputs.get(hostId)?.key !== scan.inputs) return;
    if (scan.run < (this.kept.get(hostId) ?? 0)) return;
    this.kept.set(hostId, scan.run);
    this.latest.set(hostId, new Map(services.map((service) => [service.pid, service])));
    this.keepOpened(hostId, services);
  }

  /**
   * SVC-2, SVC-6, SVC-13: the newest index's inputs. For a host whose
   * environments changed, nothing listed before can be signalled or read
   * until a scan with the new ones is kept; for a host with none left,
   * nothing stays routed either.
   */
  private adoptInputs(environments: ReadonlyMap<string, readonly HostEnvironment[]>): void {
    const next = new Map(
      [...environments].map(([hostId, envs]): [string, HostInputs] => [
        hostId,
        { key: inputsOf(envs), environments: envs },
      ]),
    );
    const known = new Set([...this.inputs.keys(), ...this.latest.keys(), ...this.opened.keys()]);
    for (const hostId of known) {
      const key = next.get(hostId)?.key;
      if (key !== undefined && key === this.inputs.get(hostId)?.key) continue;
      // A scan of it still on its way started before, so it is not kept.
      this.runs += 1;
      this.kept.set(hostId, this.runs);
      this.latest.delete(hostId);
      if (!next.has(hostId)) this.keepOpened(hostId, []);
    }
    this.inputs = next;
  }

  /** SVC-6: a port opened through a tunnel stays routed only while its host lists it. */
  private keepOpened(hostId: string, services: readonly Service[]): void {
    const ports = this.opened.get(hostId);
    if (!ports) return;
    const listed = new Set(services.flatMap((service) => service.ports));
    const kept = [...ports].filter((port) => listed.has(port));
    if (kept.length === ports.size) return;
    try {
      this.tunnels.declareSharedPorts(hostId, kept);
    } catch {
      // Delivered again with the next change; nothing new is opened meanwhile.
      return;
    }
    if (kept.length === 0) this.opened.delete(hostId);
    else this.opened.set(hostId, new Set(kept));
  }

  private async loadIndex(): Promise<EnvironmentIndex> {
    const localHostId = await this.loadLocalHost();
    let projects: { id: string; name: string }[];
    try {
      projects = await this.sdk.projects.list();
    } catch (error) {
      return { environments: this.index?.environments ?? [], localHostId, error: message(error) };
    }
    let error: string | null = null;
    const lists = await Promise.all(
      projects.map(async (project) => {
        try {
          const records = (await this.sdk.environments.list({ projectId: project.id })).filter(
            (env) => env.status !== "destroyed",
          );
          const infos = environmentInfos(records);
          const terminals = await Promise.all(infos.map((info) => this.terminalIds(info.id)));
          return infos.map((info, at) => ({
            projectId: project.id,
            projectName: project.name,
            ...info,
            terminals: terminals[at] ?? [],
          }));
        } catch (cause) {
          error = message(cause);
          // Keep what the last scan knew of it.
          return (this.index?.environments ?? []).filter((env) => env.projectId === project.id);
        }
      }),
    );
    return { environments: lists.flat(), localHostId, error };
  }

  /** SVC-2: the ids of an environment's bb terminals; none when bb cannot list them. */
  private async terminalIds(environmentId: string): Promise<string[]> {
    try {
      const { sessions } = await this.sdk.terminals.list({
        scope: { kind: "environment", environmentId },
      });
      return sessions.map((session) => session.id).sort();
    } catch {
      return [];
    }
  }

  /** `primaryHostId`, bb's own machine; asked again until bb answers. */
  private loadLocalHost(): Promise<string | null> {
    if (!this.localHostId) {
      this.localHostId = this.sdk.system.config().then(
        (config) => config.primaryHostId,
        () => null,
      );
      void this.localHostId.then((id) => {
        if (id === null) this.localHostId = null;
      });
    }
    return this.localHostId;
  }

  /** SVC-18: the thread's title, or null when bb does not know the thread. */
  private threadTitle(threadId: string): Promise<string | null> {
    const cached = this.titles.get(threadId);
    if (cached && this.now() - cached.at < TITLE_TTL_MS) return cached.title;
    const title = this.sdk.threads.get({ threadId }).then(
      (thread) => thread.title ?? thread.titleFallback ?? "Untitled thread",
      () => null,
    );
    this.titles.set(threadId, { at: this.now(), title });
    return title;
  }

  /** SVC-5: the bb terminal's title, or null when bb does not know the terminal. */
  private terminalTitle(terminalId: string): Promise<string | null> {
    const cached = this.terminalTitles.get(terminalId);
    if (cached && this.now() - cached.at < TITLE_TTL_MS) return cached.title;
    // A lookup that throws at once falls back too.
    const title = Promise.resolve()
      .then(() => this.sdk.terminals.get({ terminalId }))
      .then(
        (terminal) => terminal.title.trim() || null,
        () => null,
      );
    this.terminalTitles.set(terminalId, { at: this.now(), title });
    return title;
  }
}

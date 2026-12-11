// What a host entry does on its host (ADR 202612111332): which listening
// processes belong to the host's environments (SVC-2), in a terminal or not
// (SVC-3), which set they belong to (SVC-25 to SVC-27), their logs or
// terminal (SVC-5) and records (SVC-28), and stopping them (SVC-8, SVC-9,
// SVC-13, SVC-19, SVC-22). Only what bb's and the agent service record's
// variables say leaves the host (SVC-33).

import { message } from "./errors";
import type { HostEnvironment, HostScan } from "./host-contract";
import {
  type BbVariables,
  type FileId,
  type Listener,
  listProcesses,
  type ProcessHost,
  type ProcessInfo,
  protectedPids,
  readFiles,
  readVariables,
  scanListeners,
} from "./processes";
import { readRecord, type ServiceRecord } from "./service-record";
import type {
  Connect,
  HostService,
  ServiceLog,
  StopExpectation,
  StopPlan,
  StopResult,
} from "./services-contract";

/** SVC-5: how much of a log the drawer shows. */
export const LOG_TAIL_BYTES = 64 * 1024;

/**
 * SVC-2, SVC-13: whether two scans were asked about the same environments,
 * in the same folders, with the same bb terminals.
 */
function sameEnvironments(a: readonly HostEnvironment[], b: readonly HostEnvironment[]): boolean {
  return (
    a.length === b.length &&
    a.every((env, at) => {
      const other = b[at];
      return (
        env.id === other?.id &&
        env.path === other.path &&
        env.terminals.length === other.terminals.length &&
        env.terminals.every((id, i) => id === other.terminals[i])
      );
    })
  );
}

/** Whether `folder` is `path` or inside it. */
function within(folder: string, path: string): boolean {
  if (path === "") return false;
  const base = path.endsWith("/") ? path.slice(0, -1) : path;
  return folder === base || folder.startsWith(`${base}/`);
}

/**
 * SVC-2: the environment a process on this host belongs to: the one its
 * `BB_ENVIRONMENT_ID` names, when it is one of `environments` (this host's);
 * else the one whose folder holds its working folder (the deepest, when
 * environments nest); else the one whose bb terminals include its
 * `BB_TERMINAL_SESSION_ID`.
 */
export function environmentOf(
  environments: readonly HostEnvironment[],
  cwd: string | null,
  variables: BbVariables | null,
): string | null {
  const named = variables?.environmentId;
  if (named && environments.some((env) => env.id === named)) return named;
  return folderOf(environments, cwd) ?? terminalOf(environments, variables);
}

/** SVC-2: the deepest environment whose folder holds `cwd`. */
function folderOf(environments: readonly HostEnvironment[], cwd: string | null): string | null {
  if (cwd === null) return null;
  let best: HostEnvironment | null = null;
  for (const env of environments) {
    if (within(cwd, env.path) && (best === null || env.path.length > best.path.length)) best = env;
  }
  return best?.id ?? null;
}

/** SVC-2: the environment whose bb terminals include the process's `BB_TERMINAL_SESSION_ID`. */
function terminalOf(
  environments: readonly HostEnvironment[],
  variables: BbVariables | null,
): string | null {
  const terminal = variables?.terminalSessionId;
  if (!terminal) return null;
  return environments.find((env) => env.terminals.includes(terminal))?.id ?? null;
}

/**
 * SVC-27: each record read in one scan, by path, so a set's record is read
 * once; and the listed services waiting for their set, filled in together.
 */
interface RecordReads {
  byPath: Map<string, Promise<ServiceRecord | null>>;
  pending: Promise<void>[];
}

type Target =
  | { kind: "changed" }
  | { kind: "group"; service: HostService; pgid: number; members: ProcessInfo[] }
  | { kind: "process"; service: HostService; process: ProcessInfo };

/** SVC-19: the signal's target, as `plan` describes it. */
function describe(target: Exclude<Target, { kind: "changed" }>): StopExpectation {
  return target.kind === "group"
    ? { scope: "group", target: target.pgid, count: target.members.length }
    : { scope: "process", target: target.process.pid, count: 1 };
}

export class HostScanner {
  /** SVC-13: what this host's latest scan listed, by PID. */
  private latest = new Map<number, HostService>();
  /** SVC-33: the file each listed PID's standard output had open in the scan. */
  private logFiles = new Map<number, FileId>();
  /** SVC-19: the environments the latest scan was asked about. */
  private environments: readonly HostEnvironment[] = [];
  /**
   * SVC-9: listeners sent SIGTERM from here. While one is alive with the same
   * start time it stays listed, so it can be force-stopped even after it
   * closed its port.
   */
  private stopped = new Map<number, HostService>();

  constructor(private readonly host: ProcessHost) {}

  /** SVC-2, SVC-3, SVC-5, SVC-12, SVC-20, SVC-22, SVC-25 to SVC-27: scans and lists. */
  async scan(environments: readonly HostEnvironment[]): Promise<HostScan> {
    const scan = await scanListeners(this.host);
    this.environments = environments;
    if (!scan.available) {
      this.latest = new Map();
      this.logFiles = new Map();
      return { available: false };
    }
    const latest = new Map<number, HostService>();
    const logFiles = new Map<number, FileId>();
    const records: RecordReads = { byPath: new Map(), pending: [] };
    for (const listener of scan.listeners) {
      const service = this.serviceFor(environments, listener, records);
      if (!service) continue;
      latest.set(service.pid, service);
      if (listener.logFile) logFiles.set(service.pid, listener.logFile);
    }
    // SVC-27: different sets' records are read at once, each within its timeout.
    await Promise.all(records.pending);
    const listening = new Set(scan.listeners.map((listener) => listener.pid));
    for (const service of await this.stillStopping(latest, listening)) {
      latest.set(service.pid, service);
      const file = this.logFiles.get(service.pid);
      if (file) logFiles.set(service.pid, file);
    }
    this.latest = latest;
    this.logFiles = logFiles;
    return { available: true, services: [...latest.values()] };
  }

  /** SVC-19: what Stop would signal, after the identity check. */
  async plan(pid: number, startedAt: number): Promise<StopPlan> {
    const target = await this.target(pid, startedAt);
    if (target.kind === "changed") return { outcome: "changed" };
    const processes = target.kind === "group" ? target.members : [target.process];
    const { scope, target: id } = describe(target);
    return {
      outcome: "ready",
      scope,
      target: id,
      commands: processes.map((process) => process.command),
    };
  }

  /**
   * SVC-8, SVC-9, SVC-13, SVC-19: re-checks that `pid` was listed in this
   * host's latest scan (again right before the signal) and still has the
   * start time listed, then sends SIGTERM (or SIGKILL with `force`) to its
   * group or to it alone: only when that is still what `expected` (the plan
   * the user confirmed) says.
   */
  async stop(
    pid: number,
    startedAt: number,
    force: boolean,
    expected: StopExpectation,
  ): Promise<StopResult> {
    const asked = this.environments;
    const target = await this.target(pid, startedAt);
    if (target.kind === "changed") return { outcome: "changed" };
    const now = describe(target);
    if (
      now.scope !== expected.scope ||
      now.target !== expected.target ||
      now.count !== expected.count
    ) {
      return { outcome: "changed" };
    }
    // SVC-13: a scan that finished while this was checked decides: the PID
    // must still be listed, for the same environments, right before the signal.
    const listed = this.latest.get(pid);
    if (!listed || listed.startedAt !== startedAt || !sameEnvironments(asked, this.environments)) {
      return { outcome: "changed" };
    }
    const signal = force ? "SIGKILL" : "SIGTERM";
    try {
      if (target.kind === "group") this.host.kill(-target.pgid, signal);
      else this.host.kill(target.process.pid, signal);
    } catch (error) {
      // Ended between the check and the signal.
      if ((error as { code?: string }).code === "ESRCH") return { outcome: "changed" };
      throw error;
    }
    if (!force) this.stopped.set(pid, target.service);
    return {
      outcome: "signalled",
      count: target.kind === "group" ? target.members.length : 1,
    };
  }

  /** SVC-5, SVC-16: the last 64 KB of a listed process's log file. */
  async log(pid: number, startedAt: number): Promise<ServiceLog> {
    const listed = this.latest.get(pid);
    if (!listed || listed.startedAt !== startedAt) return { outcome: "ended" };
    const path = listed.logPath;
    if (path === null) return { outcome: "none" };
    const file = this.logFiles.get(pid);
    if (!file) {
      return {
        outcome: "log",
        path,
        text: "",
        error: `${path}: lsof did not say which file this is`,
      };
    }
    try {
      const tail = await this.host.readTail(path, LOG_TAIL_BYTES, file);
      // A tail cut mid-line starts at the next whole line.
      const text = tail.truncated ? tail.text.slice(tail.text.indexOf("\n") + 1) : tail.text;
      return { outcome: "log", path, text, error: null };
    } catch (error) {
      return { outcome: "log", path, text: "", error: message(error) };
    }
  }

  /**
   * SVC-28: the URLs of a listed process's entry in its record, and the set's
   * credentials, as the record says now. Only for a process the latest scan
   * listed, by the labels it was listed with.
   */
  async connect(pid: number, startedAt: number): Promise<Connect> {
    const listed = this.latest.get(pid);
    if (!listed || listed.startedAt !== startedAt) return { outcome: "ended" };
    const { name, set } = listed;
    if (name === null || set === null) return { outcome: "none" };
    const record = await readRecord(this.host, set.record);
    const entry = record?.services.find((service) => service.name === name);
    if (!record || !entry) return { outcome: "none" };
    return { outcome: "connect", urls: entry.urls, credentials: record.credentials };
  }

  // ── internals ─────────────────────────────────────────────────────────

  /**
   * SVC-2: the listener as a listed process, or null when it is not one;
   * SVC-3: a terminal does not change that. SVC-25, SVC-26, SVC-30: its
   * labels and record only name it, once it is listed. SVC-33: of its
   * variables, only these values leave the host.
   */
  private serviceFor(
    environments: readonly HostEnvironment[],
    listener: Listener,
    records: RecordReads,
  ): HostService | null {
    if (listener.ports.length === 0) return null;
    const environmentId = environmentOf(environments, listener.cwd, listener.variables);
    if (environmentId === null) return null;
    const service: HostService = {
      pid: listener.pid,
      ports: listener.ports,
      command: listener.command,
      startedAt: listener.startedAt,
      environmentId,
      threadId: listener.variables?.threadId ?? null,
      logPath: listener.logPath,
      terminal: listener.terminal
        ? { sessionId: listener.variables?.terminalSessionId ?? null }
        : null,
      name: listener.variables?.serviceName ?? null,
      set: null,
    };
    const record = listener.variables?.serviceRecord ?? null;
    if (record !== null) {
      records.pending.push(
        this.setOf(record, records).then((set) => {
          service.set = set;
        }),
      );
    }
    return service;
  }

  /** SVC-25, SVC-27: the set a record path names, with its title when readable. */
  private async setOf(
    path: string,
    records: RecordReads,
  ): Promise<NonNullable<HostService["set"]>> {
    let read = records.byPath.get(path);
    if (!read) {
      read = readRecord(this.host, path);
      records.byPath.set(path, read);
    }
    const record = await read;
    return {
      record: path,
      id: record?.id ?? null,
      title: record?.title ?? null,
      case: record?.case ?? null,
    };
  }

  /**
   * SVC-8, SVC-13, SVC-19, SVC-22: what a signal to `pid` reaches. Only a PID
   * this host's latest scan listed, still with the start time it listed, and
   * never one of bb's. Its whole group when the group's leader is gone,
   * listed, or in the same environment, and every member is known: its
   * environment was read, it has no terminal and no `BB_TERMINAL_SESSION_ID`,
   * and it is not bb's. Else the listener alone.
   */
  private async target(pid: number, startedAt: number): Promise<Target> {
    const listed = this.latest.get(pid);
    if (!listed || listed.startedAt !== startedAt || pid <= 1) return { kind: "changed" };
    const all = await listProcesses(this.host, null);
    const process = all.find((p) => p.pid === pid);
    if (!process || process.startedAt !== startedAt) return { kind: "changed" };
    const bbs = protectedPids(all, this.host.selfPid, this.host.bbExecutable);
    if (bbs.has(pid)) return { kind: "changed" };
    const alone: Target = { kind: "process", service: listed, process };
    const pgid = process.pgid;
    // Never init's group.
    if (pgid <= 1) return alone;
    const members = all.filter((p) => p.pgid === pgid);
    if (members.some((member) => member.tty !== null || bbs.has(member.pid))) return alone;
    const variables = await readVariables(this.host, members);
    const known = members.every((member) => {
      const vars = variables.get(member.pid);
      return vars !== null && vars !== undefined && !vars.terminalSessionId;
    });
    if (!known) return alone;
    const leader = members.find((member) => member.pid === pgid);
    if (leader && !(await this.leaderBelongs(leader, listed, variables))) return alone;
    return { kind: "group", service: listed, pgid, members };
  }

  /**
   * SVC-9: listeners stopped from here that the scan no longer found
   * listening (a process can close its port before it exits) but that still
   * run with the start time they were listed with. One the scan still found
   * listening keeps only the placement the scan gave it (SVC-2, SVC-13): when
   * it gave none, it is forgotten, as are the others.
   */
  private async stillStopping(
    found: ReadonlyMap<number, HostService>,
    listening: ReadonlySet<number>,
  ): Promise<HostService[]> {
    for (const [pid, service] of this.stopped) {
      const now = found.get(pid);
      if (now ? now.startedAt !== service.startedAt : listening.has(pid)) this.stopped.delete(pid);
    }
    const missing = [...this.stopped.values()].filter((service) => !found.has(service.pid));
    if (missing.length === 0) return [];
    const alive = await listProcesses(
      this.host,
      missing.map((service) => service.pid),
    );
    return missing.filter((service) => {
      const running = alive.some((p) => p.pid === service.pid && p.startedAt === service.startedAt);
      if (!running) this.stopped.delete(service.pid);
      return running;
    });
  }

  /** SVC-19: the group's leader is listed, or belongs to the listener's environment. */
  private async leaderBelongs(
    leader: ProcessInfo,
    service: HostService,
    variables: ReadonlyMap<number, BbVariables | null>,
  ): Promise<boolean> {
    const listed = this.latest.get(leader.pid);
    if (listed && listed.startedAt === leader.startedAt) return true;
    const files = await readFiles(this.host, [leader.pid]);
    const cwd = files.get(leader.pid)?.cwd ?? null;
    return (
      environmentOf(this.environments, cwd, variables.get(leader.pid) ?? null) ===
      service.environmentId
    );
  }
}

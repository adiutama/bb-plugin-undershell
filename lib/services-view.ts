// What the Services view shows of the server's list: one flat row per
// process, newest first (SVC-4), the find field's rows (SVC-15), how a row is
// told apart across refreshes (SVC-8), where a row runs (SVC-14), sets
// (SVC-25), the hosts' names (SVC-31, SVC-32), and how a record's URLs are
// shown (SVC-29).
import type { PortLink, Service, ServiceGroup, ServiceHost, ServiceSet } from "./services-contract";

/** SVC-6: the URL bb's shared-port tunnel serves a host's port at. */
export function tunnelUrl(link: { label: string; baseDomain: string }, port: number): string {
  const protocol = new URL(`https://${link.baseDomain}`).hostname.endsWith(".localhost")
    ? "http:"
    : "https:";
  return `${protocol}//${link.label}--${port}.${link.baseDomain}`;
}

/** SVC-6: where a port opens, on a host whose ports open by `link`; null when it does not. */
export function portUrl(link: PortLink, port: number): string | null {
  if (link.kind === "loopback") return `http://127.0.0.1:${port}`;
  if (link.kind === "tunnel") return tunnelUrl(link, port);
  return null;
}

/** SVC-15: the find text's whitespace-separated words, lowercased. */
export function findWords(text: string): string[] {
  return text.toLowerCase().split(/\s+/).filter(Boolean);
}

/** A process's identity: its host, PID and start time. */
export function serviceKey(service: Pick<Service, "hostId" | "pid" | "startedAt">): string {
  return `${service.hostId}:${service.pid}:${service.startedAt}`;
}

/** SVC-15: the listed processes, across every environment. */
export function serviceCount(groups: readonly ServiceGroup[]): number {
  return groups.reduce((sum, group) => sum + group.services.length, 0);
}

/** SVC-4: a table row: a process, with the project, environment and host it runs in. */
export interface ServiceRow {
  service: Service;
  projectName: string;
  environmentName: string;
  /** SVC-32: the host, as `hostName` names it. */
  hostName: string;
  /** SVC-6: how its ports open. */
  link: PortLink;
}

/** SVC-4: a process's lowest port; processes without one come after. */
function lowestPort(service: Service): number {
  return service.ports[0] ?? Number.POSITIVE_INFINITY;
}

/**
 * SVC-4: one row per process, across every host, newest first by start time,
 * then by lowest port (then host and PID, so equal rows keep a place).
 */
export function serviceRows(
  groups: readonly ServiceGroup[],
  hosts: readonly ServiceHost[],
): ServiceRow[] {
  const byId = new Map(hosts.map((host) => [host.id, host]));
  return groups
    .flatMap((group) => {
      const host = byId.get(group.hostId);
      return group.services.map((service) => ({
        service,
        projectName: group.projectName,
        environmentName: group.environmentName,
        hostName: host ? hostName(host) : group.hostId,
        link: host?.link ?? { kind: "loopback" as const },
      }));
    })
    .sort(
      (a, b) =>
        b.service.startedAt - a.service.startedAt ||
        lowestPort(a.service) - lowestPort(b.service) ||
        a.service.hostId.localeCompare(b.service.hostId) ||
        a.service.pid - b.service.pid,
    );
}

/** SVC-14: where a row runs, as `project › environment`. */
export function placeName(row: Pick<ServiceRow, "projectName" | "environmentName">): string {
  return `${row.projectName} › ${row.environmentName}`;
}

/** SVC-38: where a row's output can be read: a bb terminal's stream, a log file, or nowhere, and why. */
export type OutputKind =
  | { kind: "live"; terminalId: string; title: string }
  | { kind: "log"; path: string }
  | { kind: "unreadable"; reason: string };

/** SVC-38: why output can't be read, by what its standard output is. */
export const UNREADABLE = {
  notFile: "Standard output isn't a file, so there's no log to read.",
  outsideBb: "Output goes to a terminal outside bb (such as iTerm), which Undershell can't read.",
  unknownTerminal: "Output goes to a bb terminal that has ended.",
} as const;

/**
 * SVC-35, SVC-38: where a process's output can be read, from its listed
 * fields only, so the Output column and the drawer never disagree.
 */
export function outputKind(
  service: Pick<Service, "logPath" | "terminal" | "terminalTitle">,
): OutputKind {
  if (service.logPath !== null) return { kind: "log", path: service.logPath };
  const terminal = service.terminal;
  if (terminal === null) return { kind: "unreadable", reason: UNREADABLE.notFile };
  if (terminal.sessionId === null) return { kind: "unreadable", reason: UNREADABLE.outsideBb };
  if (service.terminalTitle === null) {
    return { kind: "unreadable", reason: UNREADABLE.unknownTerminal };
  }
  return { kind: "live", terminalId: terminal.sessionId, title: service.terminalTitle };
}

/** SVC-39: the table widths, in px, under which a column gives way. */
export const COLUMN_WIDTHS = { machine: 860, project: 680, outputWords: 540 } as const;

/** SVC-39: which of the columns that give way the table shows at `width` (0 = not measured yet). */
export function serviceColumns(
  width: number,
  machines: boolean,
): { machine: boolean; project: boolean; outputWords: boolean } {
  const fits = (least: number) => width === 0 || width >= least;
  return {
    machine: machines && fits(COLUMN_WIDTHS.machine),
    project: fits(COLUMN_WIDTHS.project),
    outputWords: fits(COLUMN_WIDTHS.outputWords),
  };
}

/**
 * SVC-15: rows where every word appears, ignoring case, in a port, the
 * command line, the PID, the service's name, its set's title or case, the
 * thread's title, the environment's name, or the project's name.
 */
export function filterRows(rows: readonly ServiceRow[], words: readonly string[]): ServiceRow[] {
  if (words.length === 0) return [...rows];
  return rows.filter(({ service, projectName, environmentName }) => {
    const haystack = [
      ...service.ports.map((port) => `:${port}`),
      service.command,
      String(service.pid),
      service.name ?? "",
      service.set ? setLabel(service.set) : "",
      service.set?.case ?? "",
      service.threadTitle ?? "",
      environmentName,
      projectName,
    ]
      .join("\n")
      .toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** SVC-31, SVC-32: a host as bb names it; else "this machine" for bb's own, its id for another. */
export function hostName(host: Pick<ServiceHost, "id" | "name" | "local">): string {
  return host.name ?? (host.local ? "this machine" : host.id);
}

/**
 * SVC-32: the one host with environments, which the title names; null when
 * there are several (the table has a Machine column then) or none.
 */
export function titleHost(hosts: readonly ServiceHost[]): string | null {
  const [only, ...others] = hosts;
  return only && others.length === 0 ? hostName(only) : null;
}

/**
 * SVC-24: the file name of the command line's first word: `node` for
 * `/Users/me/.local/share/mise/installs/node/22.23.2/bin/node --require …`.
 */
export function programName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? "";
  return first.split("/").filter(Boolean).pop() ?? first;
}

/**
 * SVC-25: a set's title: the record's title when it is readable, else the
 * name of the folder holding the record.
 */
export function setLabel(set: ServiceSet): string {
  if (set.title) return set.title;
  const parts = set.record.split("/").filter(Boolean);
  return parts.length >= 2 ? (parts.at(-2) ?? set.record) : set.record;
}

/** SVC-29: how a secret is shown until Show is pressed. */
export const MASK = "••••";

/** The password in a URL's user info, as positions in the string; null without one. */
function passwordSpan(url: string): { start: number; end: number } | null {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url);
  if (!scheme) return null;
  const from = scheme[0].length;
  const rest = url.slice(from);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const at = authority.lastIndexOf("@");
  if (at === -1) return null;
  const colon = authority.slice(0, at).indexOf(":");
  if (colon === -1 || colon + 1 === at) return null;
  return { start: from + colon + 1, end: from + at };
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** SVC-29: the URL with the password in its user info shown as `••••`. */
export function maskUrl(url: string): string {
  const span = passwordSpan(url);
  if (span) return `${url.slice(0, span.start)}${MASK}${url.slice(span.end)}`;
  // Parsed with a password the plain reading missed: show none of it.
  return parse(url)?.password ? MASK : url;
}

/** SVC-29: whether the URL carries a password to mask. */
export function hasPassword(url: string): boolean {
  return passwordSpan(url) !== null || Boolean(parse(url)?.password);
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * SVC-29: where a URL links to, or null when it is copy-only: only `http` and
 * `https` on `127.0.0.1`, `localhost` or `::1`. While its password is
 * masked, the link carries none, so hovering it does not show it.
 */
export function localLink(url: string, revealed: boolean): string | null {
  const parsed = parse(url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  if (!LOCAL_HOSTS.has(parsed.hostname)) return null;
  if (!revealed) parsed.password = "";
  return parsed.href;
}

// What the Services view shows of the server's list: the find field's rows
// (SVC-15), how a row is told apart across refreshes (SVC-8), sets (SVC-25),
// the lines for other hosts' environments (SVC-31, SVC-32), and how a
// record's URLs are shown (SVC-29).
import type {
  Service,
  ServiceGroup,
  ServiceHost,
  ServiceSet,
  ServicesList,
} from "./services-contract";

/** SVC-15: the find text's whitespace-separated words, lowercased. */
export function findWords(text: string): string[] {
  return text.toLowerCase().split(/\s+/).filter(Boolean);
}

/** A process's identity: its PID with its start time. */
export function serviceKey(service: Pick<Service, "pid" | "startedAt">): string {
  return `${service.pid}:${service.startedAt}`;
}

/** SVC-15: the listed processes, across every environment. */
export function serviceCount(groups: readonly ServiceGroup[]): number {
  return groups.reduce((sum, group) => sum + group.services.length, 0);
}

/**
 * SVC-15: rows where every word appears, ignoring case, in a port, the
 * command line, the PID, the service's name, its set's title or case, the
 * environment's name, or the project's name. Groups left with no row are
 * hidden.
 */
export function filterGroups(
  groups: readonly ServiceGroup[],
  words: readonly string[],
): ServiceGroup[] {
  if (words.length === 0) return [...groups];
  return groups.flatMap((group) => {
    const services = group.services.filter((service) => {
      const haystack = [
        ...service.ports.map((port) => `:${port}`),
        service.command,
        String(service.pid),
        service.name ?? "",
        service.set?.title ?? "",
        service.set?.case ?? "",
        group.environmentName,
        group.projectName,
      ]
        .join("\n")
        .toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
    return services.length > 0 ? [{ ...group, services }] : [];
  });
}

/** SVC-32: the host bb runs on, as bb names it, else "this machine". */
export function thisHostName(hosts: readonly ServiceHost[]): string {
  return hosts.find((host) => host.local)?.name ?? "this machine";
}

/** SVC-31: another host's line: its name and the environments it lists. */
export interface HostFold {
  id: string;
  name: string;
  environments: ServiceGroup[];
}

/**
 * SVC-31: one line per other host with environments, in bb's order of hosts,
 * named as bb names it, else "another machine"; its environments in bb's
 * order. With find words, only environments whose project or environment
 * name has every word, and hosts left with none are dropped. None when bb
 * does not say which host it runs on.
 */
export function hostFolds(list: ServicesList, words: readonly string[]): HostFold[] {
  if (!list.hostKnown) return [];
  const matches = (group: ServiceGroup) => {
    const haystack = `${group.projectName}\n${group.environmentName}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  };
  return list.hosts.flatMap((host) => {
    if (host.local) return [];
    const environments = list.groups.filter(
      (group) => !group.checked && group.hostId === host.id && matches(group),
    );
    if (environments.length === 0) return [];
    return [{ id: host.id, name: host.name ?? "another machine", environments }];
  });
}

/** SVC-31: a host's line: "Not checked: 73 environments on lima-strata". */
export function hostFoldLabel(fold: HostFold, finding: boolean): string {
  const count = fold.environments.length;
  const noun = count === 1 ? "environment" : "environments";
  return `Not checked: ${count} ${finding ? "matching " : ""}${noun} on ${fold.name}`;
}

/**
 * SVC-24: the file name of the command line's first word: `node` for
 * `/Users/me/.local/share/mise/installs/node/22.23.2/bin/node --require …`.
 */
export function programName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? "";
  return first.split("/").filter(Boolean).pop() ?? first;
}

/** SVC-25: a run of rows in one set (or in none), in the list's order. */
export interface SetRun {
  set: ServiceSet | null;
  services: Service[];
}

/** SVC-25: an environment's rows split into its sets and the unlabelled rest, kept in order. */
export function setRuns(services: readonly Service[]): SetRun[] {
  const runs: SetRun[] = [];
  for (const service of services) {
    const last = runs.at(-1);
    if (last && (last.set?.record ?? null) === (service.set?.record ?? null)) {
      last.services.push(service);
    } else {
      runs.push({ set: service.set, services: [service] });
    }
  }
  return runs;
}

/**
 * SVC-25: what a set row says: the record's title when it is readable, else
 * the name of the folder holding the record.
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

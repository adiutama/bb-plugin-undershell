// `bb undershell services`: what the Services view lists for one
// environment, on whichever host it is (AGENT-7, AGENT-8), with each
// process's service name and set; agents read the record itself for URLs and
// credentials.
import type { Service, ServicesList } from "./services-contract";
import { hostName } from "./services-view";
import { formatAgo } from "./time";

/** What the CLI asks bb, to find the calling thread's environment. */
export interface CliSdk {
  threads: {
    get(args: { threadId: string }): Promise<{ environmentId: string | null }>;
  };
}

/**
 * AGENT-7: the environment to list: `--environment` when given, else the
 * calling thread's; null without either.
 */
export async function resolveEnvironment(
  sdk: CliSdk,
  flag: string | undefined,
  threadId: string | undefined,
): Promise<string | null> {
  if (flag) return flag;
  if (!threadId) return null;
  const thread = await sdk.threads.get({ threadId });
  return thread.environmentId;
}

export interface EnvironmentServices {
  environmentId: string;
  /** SVC-12: false where `lsof` is not available on the environment's host. */
  available: boolean;
  /** SVC-31: false when the environment's host didn't answer. */
  checked: boolean;
  /** The environment's host, as SVC-32 names it; null when bb does not list the environment. */
  host: string | null;
  /** `project › environment`, when bb lists the environment. */
  place: string | null;
  services: Service[];
}

/** AGENT-7: the environment's processes, from a list of its host alone (`Services.list`). */
export function servicesIn(list: ServicesList, environmentId: string): EnvironmentServices {
  const group = list.groups.find((g) => g.environmentId === environmentId);
  const host = list.hosts.find((h) => h.id === group?.hostId) ?? list.hosts[0] ?? null;
  return {
    environmentId,
    available: host?.scan !== "unavailable",
    checked: host?.scan !== "failed",
    host: host ? hostName(host) : null,
    place: group ? `${group.projectName} › ${group.environmentName}` : null,
    services: group?.services ?? [],
  };
}

/**
 * AGENT-7: a process's service name and its set's title, from the agent
 * service record's labels (ADR 202610180513); the record's path when it has no
 * readable title. Never its URLs or credentials.
 */
function serviceLine(service: Service): string | null {
  const set = service.set
    ? service.set.title !== null
      ? `set "${service.set.title}"`
      : `set record ${service.set.record}`
    : null;
  const parts = [service.name ? `service ${service.name}` : null, set].filter(Boolean);
  return parts.length > 0 ? `    ${parts.join(", ")}` : null;
}

/**
 * AGENT-7: each process with its ports, PID, command line, service name and
 * set title, starting thread, and log path.
 */
export function formatServicesText(listing: EnvironmentServices, now: number): string {
  const heading = `Services in environment ${listing.environmentId}`;
  const out = [listing.place ? `${heading} (${listing.place})` : heading];
  const host = listing.host ?? "its host";
  if (!listing.available) {
    out.push(`  Detection is unavailable on ${host}: lsof was not found.`);
  } else if (!listing.checked) {
    out.push(`  Not checked: ${host} didn't answer.`);
  } else if (listing.services.length === 0) {
    out.push("  (none running)");
  }
  for (const service of listing.services) {
    const ports = service.ports.map((port) => `:${port}`).join(" ");
    out.push(
      `  ${ports}  pid ${service.pid}  up ${formatAgo(service.startedAt, now)}  ${service.command}`,
    );
    const labelled = serviceLine(service);
    if (labelled) out.push(labelled);
    if (service.threadId) {
      out.push(
        service.threadTitle === null
          ? `    started by thread ${service.threadId}`
          : `    started by thread "${service.threadTitle}" (${service.threadId})`,
      );
    }
    out.push(`    log ${service.logPath ?? "(none: standard output is not a file)"}`);
  }
  return `${out.join("\n")}\n`;
}

/**
 * AGENT-8: machine-readable, one entry per process, with its service name and
 * set (`record`, `id`, `title`); never a URL or a credential.
 */
export function servicesJson(listing: EnvironmentServices) {
  return {
    environmentId: listing.environmentId,
    available: listing.available,
    checked: listing.checked,
    services: listing.services.map((service) => ({
      pid: service.pid,
      ports: service.ports,
      command: service.command,
      startedAt: service.startedAt,
      threadId: service.threadId,
      logPath: service.logPath,
      environmentId: service.environmentId,
      name: service.name,
      set: service.set
        ? { record: service.set.record, id: service.set.id, title: service.set.title }
        : null,
    })),
  };
}

// `bb undershell up --name <name> -- <command>` (LIVE-6): starts a server in a
// terminal of the calling thread, so its output is live, labelled with the
// agent service record (ADR 202610180513), unless one with that name already
// runs in the environment.
import type { EnvironmentServices } from "./services-cli";
import { inFolder, posixShellArgv, shellWord } from "./shell-words";

/** The record's service names (SVC-26): what `--name` may be. */
export const SERVICE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** What `up` reads of bb's terminals: `bb.sdk.terminals`. */
export interface UpTerminals {
  create(args: {
    cols: number;
    rows: number;
    scope: { kind: "thread"; threadId: string };
    start: { mode: "argv"; argv: string[] };
    title: string;
  }): Promise<{ id: string; title: string }>;
  get(args: { terminalId: string }): Promise<{ id: string; title: string; status: string }>;
}

export interface UpInput {
  name: string;
  command: string;
  threadId: string;
  environmentId: string;
  cwd: string | undefined;
  /** LIVE-19: the line that exports the thread's bb variables. */
  threadExports: string;
}

const LIVE_STATUSES: ReadonlySet<string> = new Set(["running", "starting"]);

/** The record `up` writes for the server: a set of one, named for it. */
const recordFor = (name: string) =>
  JSON.stringify({
    version: 1,
    title: name,
    services: [{ name, kind: "server", ports: [], urls: [], log: null }],
  });

/**
 * The terminal's start command: the record written on the terminal's own host
 * (mode 0600, replaced whole), the labels exported for the server and its
 * children, then the command in the caller's folder.
 */
export function upCommand(input: UpInput): string {
  const folder = `"$HOME/.local/state/undershell/${input.environmentId}/${input.name}"`;
  const record = `"$HOME/.local/state/undershell/${input.environmentId}/${input.name}/services.json"`;
  return [
    `(umask 077 && mkdir -p ${folder} && printf '%s\\n' ${shellWord(recordFor(input.name))} > ${folder}/.services.json.tmp && mv -f ${folder}/.services.json.tmp ${record})`,
    `export AGENT_SERVICE_RECORD=${record} AGENT_SERVICE_NAME=${input.name}`,
    input.threadExports,
    inFolder(input.command, input.cwd),
  ].join("; ");
}

/** LIVE-6: where the labelled service with the name runs, in words; null when none does. */
function listedService(name: string, listing: EnvironmentServices): string | null {
  const service = listing.services.find((s) => s.name === name);
  if (!service) return null;
  const ports = service.ports.map((port) => `:${port}`).join(" ");
  const where = service.terminalTitle ? `, in terminal "${service.terminalTitle}"` : "";
  return `${name} is already running: ${ports} pid ${service.pid}${where}. Reuse it; \`bb undershell services\` shows it.\n`;
}

/** The terminal, while it still runs; null once it has ended or is gone. */
async function liveTerminal(terminals: UpTerminals, terminalId: string) {
  const terminal = await terminals.get({ terminalId }).catch(() => null);
  return terminal && LIVE_STATUSES.has(terminal.status) ? terminal : null;
}

/**
 * LIVE-6: starts servers, one per environment and name. A server counts as
 * running when the environment lists a labelled service with its name, or
 * when the terminal `up` started for it still runs; a terminal that merely has
 * the name is not it. Calls for the same name wait for each other, so two at
 * once start it once. The terminals it started are kept in memory: after a
 * restart, a server is found by its label once it listens.
 */
export class UpServers {
  private readonly started = new Map<string, string>();
  private readonly calls = new Map<string, Promise<string>>();

  constructor(private readonly terminals: UpTerminals) {}

  /** Starts the server, or says where the one with its name runs. */
  up(input: UpInput, listing: () => Promise<EnvironmentServices>): Promise<string> {
    const key = `${input.environmentId}/${input.name}`;
    const before = this.calls.get(key) ?? Promise.resolve("");
    const call = before.catch(() => "").then(() => this.upNow(key, input, listing));
    this.calls.set(key, call);
    const forget = () => {
      if (this.calls.get(key) === call) this.calls.delete(key);
    };
    call.then(forget, forget);
    return call;
  }

  private async upNow(
    key: string,
    input: UpInput,
    listing: () => Promise<EnvironmentServices>,
  ): Promise<string> {
    const listed = listedService(input.name, await listing());
    if (listed) return listed;
    const ours = await this.startedTerminal(key);
    if (ours) {
      return `${input.name} is already running in terminal "${ours.title}" (${ours.id}), which up started. Reuse it.\n`;
    }
    const terminal = await this.terminals.create({
      cols: 120,
      rows: 32,
      scope: { kind: "thread", threadId: input.threadId },
      start: { mode: "argv", argv: posixShellArgv(upCommand(input)) },
      title: input.name,
    });
    this.started.set(key, terminal.id);
    return `Started ${input.name} in this thread's terminal "${terminal.title}" (${terminal.id}); the user can watch it there and in Undershell. It stops when that terminal closes. \`bb undershell services\` lists it once it listens on a port.\n`;
  }

  /** The terminal `up` started for the key, while it runs. */
  private async startedTerminal(key: string) {
    const terminalId = this.started.get(key);
    if (terminalId === undefined) return null;
    const terminal = await liveTerminal(this.terminals, terminalId);
    if (!terminal) this.started.delete(key);
    return terminal;
  }
}

// `bb undershell up --name <name> -- <command>` (LIVE-6): starts a server in a
// terminal of the calling thread, so its output is live, labelled with the
// agent service record (ADR 202610180513), unless one with that name already
// runs in the environment.
import type { EnvironmentServices } from "./services-cli";
import { posixShellArgv, shellWord } from "./shell-words";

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
  list(args: {
    scope: { kind: "environment"; environmentId: string };
  }): Promise<{ sessions: { id: string; title: string; status: string }[] }>;
}

export interface UpInput {
  name: string;
  command: string;
  threadId: string;
  environmentId: string;
  cwd: string | undefined;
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
    input.cwd ? `cd ${shellWord(input.cwd)} && ${input.command}` : input.command,
  ].join("; ");
}

/** LIVE-6: where a server with the name already runs, in words; null when none does. */
async function alreadyRunning(
  input: UpInput,
  listing: EnvironmentServices,
  terminals: UpTerminals,
): Promise<string | null> {
  const service = listing.services.find((s) => s.name === input.name);
  if (service) {
    const ports = service.ports.map((port) => `:${port}`).join(" ");
    const where = service.terminalTitle ? `, in terminal "${service.terminalTitle}"` : "";
    return `${input.name} is already running: ${ports} pid ${service.pid}${where}. Reuse it; \`bb undershell services\` shows it.\n`;
  }
  const { sessions } = await terminals.list({
    scope: { kind: "environment", environmentId: input.environmentId },
  });
  const terminal = sessions.find((t) => t.title === input.name && LIVE_STATUSES.has(t.status));
  if (!terminal) return null;
  return `${input.name} is already running in terminal "${terminal.title}" (${terminal.id}) of this environment. Reuse it.\n`;
}

/** LIVE-6: starts the server, or says where the one with its name runs. */
export async function upServer(
  input: UpInput,
  listing: EnvironmentServices,
  terminals: UpTerminals,
): Promise<string> {
  const running = await alreadyRunning(input, listing, terminals);
  if (running) return running;
  const terminal = await terminals.create({
    cols: 120,
    rows: 32,
    scope: { kind: "thread", threadId: input.threadId },
    start: { mode: "argv", argv: posixShellArgv(upCommand(input)) },
    title: input.name,
  });
  return `Started ${input.name} in this thread's terminal "${terminal.title}" (${terminal.id}); the user can watch it there and in Undershell. It stops when that terminal closes. \`bb undershell services\` lists it once it listens on a port.\n`;
}

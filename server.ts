// Undershell backend entry.
//
// The server lists the Services view's processes over plugin RPC, having the
// host entry on each host with environments scan, read and signal them there
// (ADR 202612111332), keeps the Commands view's index of the commands agents
// ran (ADR 202612110819), and hosts the `bb undershell` CLI command for agents.
import { homedir } from "node:os";
import { type BbPluginApi, cliCommand, defineCli, PluginCliError } from "@get-bb/plugin-sdk";
import { Commands, type CommandsOptions } from "./lib/commands";
import { commandsContract } from "./lib/commands-contract";
import { hostContract } from "./lib/host-contract";
import {
  hookDecision,
  type PermissionModeOf,
  runsUnsandboxed,
  SANDBOXED,
} from "./lib/live-commands";
import { threadExports } from "./lib/live-context";
import { threadGuardDenial } from "./lib/live-guard-call";
import { NO_THREAD, type RtkPipe, rtkPipe, runLive } from "./lib/live-run";
import { setUpHooks } from "./lib/live-setup";
import { SERVICE_NAME, UpServers } from "./lib/live-up";
import { Services, type ServicesOptions } from "./lib/services";
import {
  formatServicesText,
  resolveEnvironment,
  servicesIn,
  servicesJson,
} from "./lib/services-cli";
import { servicesContract } from "./lib/services-contract";

const environmentOption = {
  type: "string",
  description: "Environment id (env_…). Defaults to the calling thread's environment.",
  aliases: ["env", "environment-id"],
  placeholder: "id",
} as const;

/** What the live-output commands (ADR 202612120650) reach outside bb; tests replace them. */
export interface LiveOptions {
  /** The home whose agent settings `setup` changes. */
  home?: string;
  /** How often `run` reads its terminal's output while nothing new came, in ms. */
  pollMs?: number;
  /** `rtk pipe -f <filter>` (LIVE-11). */
  rtk?: RtkPipe;
  /** How long `run` waits for the host's answer on the user's other hooks (LIVE-15). */
  guardCallTimeoutMs?: number;
  /** How long `run` and `up` wait for bb to report the thread's variables (LIVE-19). */
  threadLookupTimeoutMs?: number;
}

/** LIVE-2: what `run --help` tells the agent before it waits. */
const RUN_DESCRIPTION =
  "Runs the command in a new terminal of the calling bb thread, so the user can watch it live: the thread's terminal titled with the command. Waits for it to end, prints its output (made compact by rtk for test runners and type checkers, else its last 64 KB), and exits with its exit code. If the wait is cut off (Ctrl-C, or a tool timeout), the command keeps running in that terminal: give the Bash tool a longer timeout for a long command. Only in a thread running in Full Access: in a sandboxed thread it starts nothing and exits 2, and you run the command directly. Outside a bb thread it starts nothing and exits 2. Quote a command with pipes, `&&` or redirects as one argument: bb undershell run -- 'npm test 2>&1 | tail -5'.";

export default function plugin(bb: BbPluginApi) {
  return createPlugin(bb);
}

/** The plugin; tests shorten its timeouts and set its clock. */
export async function createPlugin(
  bb: BbPluginApi,
  options: ServicesOptions = {},
  commandsOptions: CommandsOptions = {},
  liveOptions: LiveOptions = {},
) {
  const hostClient = bb.hosts.experimental_client({ contract: hostContract });
  const services = new Services(bb.sdk, hostClient, bb.hosts, options);
  bb.onDispose(() => services.dispose());
  bb.rpc.register(servicesContract, {
    "services.list": () => services.list(),
    "services.plan": ({ hostId, pid, startedAt }) => services.plan(hostId, pid, startedAt),
    "services.stop": ({ hostId, pid, startedAt, force, expected }) =>
      services.stop(hostId, pid, startedAt, force, expected),
    "services.log": ({ hostId, pid, startedAt }) => services.log(hostId, pid, startedAt),
    "services.connect": ({ hostId, pid, startedAt }) => services.connect(hostId, pid, startedAt),
    "services.open": ({ hostId, pid, startedAt, port }) =>
      services.open(hostId, pid, startedAt, port),
  });

  const commands = new Commands(bb.sdk, bb.storage, commandsOptions, bb.log);
  bb.onDispose(() => commands.dispose());
  bb.rpc.register(commandsContract, {
    "commands.sync": ({ since, cursor }) => commands.sync(since, cursor),
    "commands.retry": () => {
      commands.retry();
      return null;
    },
    "commands.output": ({ threadId, itemId }) => commands.output(threadId, itemId),
  });

  const upServers = new UpServers(bb.sdk.terminals);
  const permissionModeOf: PermissionModeOf = async (threadId) =>
    (await bb.sdk.threads.defaultExecutionOptions({ threadId }))?.permissionMode ?? null;

  bb.cli.register(
    defineCli({
      name: "undershell",
      summary:
        "List the servers running in an environment, and run agents' commands and servers live in bb terminals",
      commands: {
        services: cliCommand({
          summary: "List the servers running in an environment, in a terminal or not",
          description:
            "Shows the processes the Services view lists for the environment, on whichever host it is: each listening process with its ports, PID, command line, service name and set (from an agent service record), starting thread, and log file. Run it before starting a server, and reuse a listed one instead of starting another.",
          options: {
            environment: environmentOption,
            json: { type: "boolean", description: "Print machine-readable JSON" },
          },
          async run(input, ctx) {
            const environmentId = await resolveEnvironment(
              bb.sdk,
              input.options.environment,
              ctx.threadId,
            );
            if (!environmentId) {
              throw new PluginCliError("no environment to list", {
                code: "environment_required",
                hint: "Pass --environment <id>; `bb environment list` shows the ids.",
              });
            }
            const listing = servicesIn(await services.list({ environmentId }), environmentId);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? `${JSON.stringify(servicesJson(listing), null, 2)}\n`
                : formatServicesText(listing, Date.now()),
            };
          },
        }),
        run: cliCommand({
          summary: "Run a command live in this thread's terminal, and wait for it",
          description: RUN_DESCRIPTION,
          passthrough: true,
          async run(input, ctx) {
            const command = input.passthrough.join(" ").trim();
            if (!command) {
              throw new PluginCliError("no command to run", {
                code: "command_required",
                hint: "Pass it after --: bb undershell run -- npm test",
              });
            }
            // LIVE-1: with no thread there is no terminal to run it in.
            if (!ctx.threadId) return { exitCode: 2, stderr: NO_THREAD };
            // LIVE-17: a terminal would take a sandboxed thread's command out of its sandbox.
            if (!(await runsUnsandboxed(ctx.threadId, permissionModeOf))) {
              return { exitCode: 2, stderr: SANDBOXED.run };
            }
            // LIVE-15: another of the user's guards, on the thread's host, may still deny it.
            const denial = await threadGuardDenial(
              bb.sdk,
              hostClient,
              { threadId: ctx.threadId, command, cwd: ctx.cwd },
              liveOptions.guardCallTimeoutMs,
            );
            if (denial !== null) return { exitCode: 2, stderr: denial };
            return runLive(
              {
                command,
                threadId: ctx.threadId,
                cwd: ctx.cwd,
                signal: ctx.signal,
                threadExports: await threadExports(
                  bb.sdk,
                  ctx.threadId,
                  liveOptions.threadLookupTimeoutMs,
                ),
              },
              {
                terminals: bb.sdk.terminals,
                rtk: liveOptions.rtk ?? rtkPipe,
                pollMs: liveOptions.pollMs ?? 500,
              },
            );
          },
        }),
        up: cliCommand({
          summary: "Start a server in this thread's terminal, or reuse the one already running",
          description:
            "Starts the command in a terminal of the calling bb thread, titled with --name, so the user can watch its output live, and labels it with an agent service record so Services names it. When a server with that name already runs in the environment, it starts nothing and prints where that one is. The server stops when its terminal closes. Only in a thread running in Full Access: in a sandboxed thread it starts nothing and exits 2.",
          options: {
            name: {
              type: "string",
              required: true,
              description: "The service's name, such as web or api ([a-z0-9-], up to 40)",
              placeholder: "name",
            },
          },
          passthrough: true,
          async run(input, ctx) {
            const command = input.passthrough.join(" ").trim();
            const { name } = input.options;
            if (!SERVICE_NAME.test(name)) {
              throw new PluginCliError(`"${name}" is not a service name`, {
                code: "invalid_name",
                hint: "Use lowercase letters, digits and -, up to 40: --name web",
              });
            }
            if (!command) {
              throw new PluginCliError("no command to start", {
                code: "command_required",
                hint: "Pass it after --: bb undershell up --name web -- npm run dev",
              });
            }
            const environmentId = ctx.threadId
              ? await resolveEnvironment(bb.sdk, undefined, ctx.threadId)
              : null;
            if (!ctx.threadId || !environmentId) {
              throw new PluginCliError("up starts servers in a bb thread's terminal", {
                code: "thread_required",
                hint: "Run it from a bb thread with an environment.",
              });
            }
            // LIVE-17: as for run.
            if (!(await runsUnsandboxed(ctx.threadId, permissionModeOf))) {
              return { exitCode: 2, stderr: SANDBOXED.up };
            }
            const stdout = await upServers.up(
              {
                name,
                command,
                threadId: ctx.threadId,
                environmentId,
                cwd: ctx.cwd,
                threadExports: await threadExports(
                  bb.sdk,
                  ctx.threadId,
                  liveOptions.threadLookupTimeoutMs,
                ),
              },
              async () => servicesIn(await services.list({ environmentId }), environmentId),
            );
            return { exitCode: 0, stdout };
          },
        }),
        setup: cliCommand({
          summary: "Install the hook that runs agents' long commands live in bb terminals",
          description:
            "Adds a PreToolUse Bash hook to ~/.claude/settings.json and ~/.codex/hooks.json, keeping everything else in them. In a bb thread running in Full Access, the hook sends each Bash command that is not quick (ls, cat, grep, git status, …) to `bb undershell run`, so it runs in the thread's terminal; in a sandboxed thread it lets commands run in the sandbox. Outside bb it does nothing. Running it again changes nothing.",
          options: {
            "dry-run": { type: "boolean", description: "Print the change without writing it" },
            remove: { type: "boolean", description: "Take the hook out" },
          },
          async run(input) {
            const { text, ok } = await setUpHooks({
              home: liveOptions.home ?? homedir(),
              remove: input.options.remove === true,
              dryRun: input.options["dry-run"] === true,
            });
            return { exitCode: ok ? 0 : 1, stdout: text };
          },
        }),
        hook: cliCommand({
          summary: "The PreToolUse hook `setup` installs: send long Bash commands to `run`",
          description:
            "Reads a Claude Code or Codex PreToolUse hook input (pass it with --input-stdin). In a bb thread running in Full Access (unsandboxed), a Bash command that is not on the quick list is denied with the exact `bb undershell run -- <command>` to run instead; anything else, or any error, lets the command run unchanged.",
          options: {
            input: { type: "string", description: "The hook's input JSON", placeholder: "json" },
          },
          async run(input, ctx) {
            // LIVE-3: fail open; whatever goes wrong lets the command run.
            try {
              const denial = await hookDecision(
                input.options.input ?? "",
                ctx.threadId,
                permissionModeOf,
              );
              return { exitCode: 0, stdout: denial ? `${JSON.stringify(denial)}\n` : "" };
            } catch {
              return { exitCode: 0 };
            }
          },
        }),
      },
    }),
  );
}

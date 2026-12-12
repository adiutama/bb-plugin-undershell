// Undershell backend entry.
//
// The server lists the Services view's processes over plugin RPC, having the
// host entry on each host with environments scan, read and signal them there
// (ADR 202612111332), keeps the Commands view's index of the commands agents
// ran (ADR 202612110819), and hosts the `bb undershell` CLI command for agents.
import { type BbPluginApi, cliCommand, defineCli, PluginCliError } from "@get-bb/plugin-sdk";
import { Commands, type CommandsOptions } from "./lib/commands";
import { commandsContract } from "./lib/commands-contract";
import { hostContract } from "./lib/host-contract";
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

export default function plugin(bb: BbPluginApi) {
  return createPlugin(bb);
}

/** The plugin; tests shorten its timeouts and set its clock. */
export async function createPlugin(
  bb: BbPluginApi,
  options: ServicesOptions = {},
  commandsOptions: CommandsOptions = {},
) {
  const services = new Services(
    bb.sdk,
    bb.hosts.experimental_client({ contract: hostContract }),
    bb.hosts,
    options,
  );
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

  bb.cli.register(
    defineCli({
      name: "undershell",
      summary: "List the servers running in an environment, as the Services view shows them",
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
      },
    }),
  );
}

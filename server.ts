// Terminal Hub backend entry.
//
// The server scans and signals processes for the Services view over plugin
// RPC, and hosts the `bb terminal-hub` CLI command for agents.
import { type BbPluginApi, cliCommand, defineCli, PluginCliError } from "@get-bb/plugin-sdk";
import { nodeProcessHost } from "./lib/process-host";
import type { ProcessHost } from "./lib/processes";
import { Services } from "./lib/services";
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
  return createPlugin(bb, nodeProcessHost());
}

/** The plugin over `host`: the real machine, or recorded output in tests. */
export async function createPlugin(bb: BbPluginApi, host: ProcessHost) {
  const services = new Services(bb.sdk, host);
  bb.rpc.register(servicesContract, {
    "services.list": () => services.list(),
    "services.plan": ({ pid, startedAt }) => services.plan(pid, startedAt),
    "services.stop": ({ pid, startedAt, force, expected }) =>
      services.stop(pid, startedAt, force, expected),
    "services.log": ({ pid, startedAt }) => services.log(pid, startedAt),
    "services.connect": ({ pid, startedAt }) => services.connect(pid, startedAt),
  });

  bb.cli.register(
    defineCli({
      name: "terminal-hub",
      summary: "List the servers running in an environment, as the Services view shows them",
      commands: {
        services: cliCommand({
          summary: "List the servers running in an environment outside bb terminals",
          description:
            "Shows the processes the Services view lists for the environment: each listening process with its ports, PID, command line, service name and set (from an agent service record), starting thread, and log file. Run it before starting a server, and reuse a listed one instead of starting another.",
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
            const listing = servicesIn(await services.list(), environmentId);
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

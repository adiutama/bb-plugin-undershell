# Agent surface

- Status: implemented
- Prefix: AGENT
- Decisions: 202612110819, 202612121654, 202612111332, 202612120650

What the plugin gives agents, so the servers they start show up in Services
and they stop starting duplicates.

## Behaviour

The plugin ships a skill and a CLI command. The skill tells agents to check
`bb undershell services` (the Services view's list) before starting a server.
It also tells agents to label the detached servers they start with the agent
service record, so the Services view and the CLI can name them and show them as
one set.

The CLI also runs agents' long commands and servers in bb terminals, so the
user can watch them live (live-output spec): `run`, `up`, and the `setup` and
`hook` commands that route long commands to `run`.

## Rules

- **AGENT-7** `bb undershell services` prints the processes the Services view lists for one environment: the one `--environment <id>` names, else the calling thread's (`$BB_ENVIRONMENT_ID`) (without either, it exits with an error that says to pass `--environment`), each with its ports, PID, command line, service name and set title (SVC-25, SVC-26), starting thread, and log path. The environment may be on any host; its processes are read there (SVC-11). (ADR 202612111332, 202612110819, 202612121654)
- **AGENT-8** `bb undershell services --json` prints them machine-readable: each process's pid, ports, command, startedAt, threadId, logPath, environmentId, `name`, and `set` (`record`, `id`, `title`). Neither form prints a record's URLs or credentials. (ADR 202612110819, 202612121654)
- **AGENT-9** The skill tells agents to run `bb undershell services` before starting a server, and to reuse a listed server instead of starting a duplicate. (ADR 202612110819)
- **AGENT-10** The skill tells agents that start a detached server to label it with the agent service record contract: `AGENT_SERVICE_RECORD` and `AGENT_SERVICE_NAME` on the process and a version-1 `services.json`. (ADR 202612121654)
- **AGENT-11** `bb undershell` also has `run` (LIVE-1), `up` (LIVE-6), `setup` (LIVE-5) and `hook` (LIVE-3), each listed in `bb undershell --help` and described in its own `--help`. (ADR 202612120650)

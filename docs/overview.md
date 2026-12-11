# Undershell overview

Agents often start servers detached (`nohup … &`, a database's own daemon) so
they outlive their session. Those never show up as bb terminals, so nothing in
bb says which ports are taken, what runs there, or which thread started it.

Undershell's page shows them: the **Services** view lists every server
running in a checkout or worktree, detached or in a terminal, with its log, and
lets the user stop it. The **Commands** view is a read-only audit log of the
shell commands agents ran, across every thread, with each one's output and
exit code (ADR 202612110819).

## Layout

```
┌ rail ┐┌ Undershell ────────────────────────────── ⚡ 3 running ┐
│  ⌂   ││ Services                          [Find…              ] │
│  …   ││ Port    Program  Thread             Project       Up    │
│ >_ ◀ ││ :55401  node     Map all page URLs  kai-platform  2h  ⋯ │
│      ││ :5432   postgres Seed the test db   kai-platform  1d  ⋯ │
│      ││─────────────────────────────────────────────────────────│
│      ││ log tail of the selected row                          ✕ │
└──────┘└─────────────────────────────────────────────────────────┘
```

- One flat table, newest first, with the selected process's log in a drawer
  below it (ADR 202612111134).
- The page's title bar shows how many services run.

## Names

| Thing | Name |
| --- | --- |
| Repo and package | `bb-plugin-undershell` |
| Plugin id and route | `undershell`, `/plugins/undershell/services` |
| CLI command | `bb undershell` |
| Skill | `undershell` |
| Display name | Undershell |
| Rail label and page header | Undershell (with the services count) |

The plugin started as Terminal Hub; [PIVOT.md](PIVOT.md) says why it changed
(ADR 202612110819).

## Glossary

- **Command**: a shell command an agent ran in a thread, as bb recorded it
  (a `commandExecution` item).
- **Environment**: a project checkout or worktree. A service or a command
  belongs to one.
- **Service**: a process listening on a TCP port that belongs to an
  environment by its `BB_ENVIRONMENT_ID` or its folder, detached or in a
  terminal.
- **Set**: services that share an agent service record (`AGENT_SERVICE_RECORD`),
  shown together under the record's title.

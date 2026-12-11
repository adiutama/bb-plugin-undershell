# Undershell overview

Agents often start servers detached (`nohup … &`, a database's own daemon) so
they outlive their session. Those never show up as bb terminals, so nothing in
bb says which ports are taken, what runs there, or which thread started it.

Undershell's page shows them: the **Services** view lists every server
running in a checkout or worktree outside bb terminals, with its log, and lets
the user stop it. Live terminals stay in bb's own thread sidebar (ADR
202612110819).

## Layout

```
┌ rail ┐┌ Undershell ────────────────────────────── ⚡ 3 running ┐
│  ⌂   ││ Services                          [Find…              ] │
│  …   ││ PORT    PROGRAM    STARTED BY                      UP   │
│ >_ ◀ ││ kai-platform › bb/map-all-page-urls                     │
│      ││ :55401  node       Map all page URLs               2h ⋯ │
│      ││─────────────────────────────────────────────────────────│
│      ││ log tail of the selected row                          ✕ │
└──────┘└─────────────────────────────────────────────────────────┘
```

- One table grouped by environment, with the selected process's log in a
  drawer below it.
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

- **Environment**: a project checkout or worktree. Services are grouped per
  environment.
- **Service**: a process listening on a TCP port that belongs to an
  environment by its `BB_ENVIRONMENT_ID` or its folder, and is not running in a
  bb terminal.
- **Set**: services that share an agent service record (`AGENT_SERVICE_RECORD`),
  shown together under the record's title.

---
name: terminal-hub
description: Check for and reuse servers already running (dev servers, databases, workers) before starting one, and label the detached servers you start so they show up in Services. Use before starting any server that keeps running after the command returns, or when the user asks what is running in this checkout or worktree.
---

# Terminal Hub

Terminal Hub's Services view lists the servers running in a checkout or
worktree (an environment) outside bb terminals, such as ones started detached
with `nohup` or a database's own daemon, and lets the user stop them.

## Before starting a server

1. See which servers already run here:

   ```sh
   bb terminal-hub services          # servers listening in this thread's environment
   bb terminal-hub services --json   # pid, ports, command, startedAt, threadId, logPath, name, set
   ```

2. If `services` lists a server with the command or port you need, reuse it:
   it is already running, and its log is at `logPath`. Do not start a
   duplicate on another port.

## Labelling a detached server

When you start a server outside a terminal (detached with `nohup`, or a
database's own daemon), label it with the agent service record, version 1, so
the Services view names it and shows it with the rest of its set:

- Before starting, write the set's `services.json`: mode `0600`, replaced
  atomically (write a temporary file in the same folder, then rename it).
  It holds `"version": 1`, a one-line `title`, the seeded `case`, the
  `credentials` the set created (`label`, `username`, `secret`), and
  `services`: one entry per process with its `name` (`^[a-z0-9][a-z0-9-]{0,39}$`,
  such as `api` or `postgres`), `kind`, `ports`, `urls` (`label`, `url`) and
  `log`.
- Start each process with both labels, which its children inherit:

  ```sh
  env AGENT_SERVICE_RECORD=/abs/path/services.json AGENT_SERVICE_NAME=api \
    nohup node server.js > /abs/path/api.log 2>&1 &
  ```

- Only put in credentials the set created, never the user's own, and no
  commands. `bb terminal-hub services` then prints each process's `name` and
  set title; read the record itself for its URLs and credentials.

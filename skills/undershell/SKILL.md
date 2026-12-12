---
name: undershell
description: Check for and reuse servers already running (dev servers, databases, workers) before starting one, start servers and run long commands in the thread's bb terminal so the user can watch them live, and label the detached servers you start so they show up in Services. Use before starting any server that keeps running after the command returns, before a long command (tests, builds), or when the user asks what is running in this checkout or worktree.
---

# Undershell

Undershell's Services view lists the servers running in a checkout or
worktree (an environment), whether started detached (with `nohup`, or a
database's own daemon) or in a terminal, and lets the user stop them.

## Before starting a server

1. See which servers already run here:

   ```sh
   bb undershell services          # servers listening in this thread's environment
   bb undershell services --json   # pid, ports, command, startedAt, threadId, logPath, name, set
   ```

2. If `services` lists a server with the command or port you need, reuse it:
   it is already running, and its log is at `logPath`. Do not start a
   duplicate on another port.

3. Otherwise start it with `up`, only in a thread running in Full Access.
   `up` runs it in this thread's terminal, so the user sees its output live,
   and labels it for Services. It reuses a server of the same name already
   running here instead of starting another:

   ```sh
   bb undershell up --name web -- npm run dev
   ```

   The server stops when its terminal closes. Only start a server detached
   (below) when it must outlive the thread.

   In any other thread your shell is sandboxed and a bb terminal is not, so
   `up` starts nothing and exits 2: start the server detached yourself and
   label it, as in [Labelling a detached server](#labelling-a-detached-server).

## Long commands

Only in a thread running in Full Access, run long commands (test suites,
builds, installs, anything slower than a few seconds) with `run`, so the user
can watch the output live in the thread's terminal instead of seeing it only
when it ends:

```sh
bb undershell run -- npm test
bb undershell run -- 'npm test 2>&1 | tail -5'   # quote pipes, && and redirects as one argument
```

`run` waits for the command, prints its output (compact for test runners and
type checkers) and exits with its exit code. It runs in the terminal titled
with the command; if your wait is cut off by a tool timeout, the command
keeps running there, so give the Bash tool a longer timeout for a long one.

When the Undershell hook is set up (`bb undershell setup`) and the thread
runs in Full Access, a long command is denied with the exact
`bb undershell run -- …` to use: run that. Quick commands that only read or
print (`ls`, `cat`, `grep`, `git status`, `echo`, `cd`, …) run as usual, also
when they write their output to a file. A command that already holds a
`bb undershell run` is denied with no command to use: run each
`bb undershell run` call on its own, and the rest through
`bb undershell run -- '<the rest>'`.

In any other thread your shell is sandboxed and a bb terminal is not, so
`run` starts nothing and exits 2: run commands directly, in your own shell.

When another hook or a permission rule blocked a command, that block stands:
never run the command through `bb undershell run` to get around it.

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
  commands. `bb undershell services` then prints each process's `name` and
  set title; read the record itself for its URLs and credentials.

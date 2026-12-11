# Scan every machine with environments through a host entry

- Status: accepted
- Date: 2026-12-11
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/services.md (SVC-2, SVC-6, SVC-5, SVC-8, SVC-11, SVC-12, SVC-13, SVC-17, SVC-22, SVC-27, SVC-29, SVC-31, SVC-32, new rules), docs/specs/agent-surface.md (AGENT-7), package.json, server.ts, a new host entry, lib/, components/services-page.tsx

## Context

Services only scans the machine bb runs on (SVC-11), with `lsof` and `ps`
from the plugin server. Since the first Services ADR (202610171641) other
hosts were "not checked yet", with support "through the `bb.host` entry" left
for later. In the user's bb, 73 of 128 environments are on `lima-strata`, so
Services misses most of the servers agents start.

Finding (explore-host-entry, 2026-12-11): a plugin can declare a `bb.host`
entry; bb runs it as a worker on a host's daemon, and the server calls it with
`bb.hosts.experimental_client(...).call(method, input, { hostId, timeoutMs })`.
lima-strata (Ubuntu 24.04) has `lsof`, `ps` and `ss`, and the existing
`lsof -F pcn` parsing works there. bb-sidebar already scans ports, reads
`/proc`, and sends SIGTERM through such an entry, backing off per host on
failure. The SDK names no error for an offline host, and it is unverified that
a plugin installed from a local path reaches a remote host; the build checks
both first.

## Decision

- **One scanner, on every host.** The plugin ships a host entry that does what
  the server does today: list listening processes, read their working folder,
  start time, terminal and the BB and agent-service variables, read a log tail,
  read an agent service record, and send a signal. The server calls it on every
  host that has environments, this one included, so there is one code path.
- **Only what's needed leaves a host.** Of a process's environment, only
  `BB_*` and `AGENT_SERVICE_*` variables cross the wire. Log tails and records
  are read on the host with the checks used today (regular file, no symlink,
  size caps).
- **Stop is decided on the host.** The identity check (same PID and start
  time as listed), the process-group rule and bb's own processes (the daemon
  there) are checked by the host entry at signal time, not by the server.
- **One table.** Services stays one flat table, newest first, with a Machine
  column (the host's name as bb names it) between Project and Up. The title is
  "Services". When only one host has environments, the Machine column is
  hidden and the title reads "Services on <host>", as today.
- **A host that doesn't answer is said once.** When a host's scan fails or
  times out, one muted line under the title says "lima-strata didn't answer;
  its servers aren't shown." The server backs off that host (as bb-sidebar
  does) and keeps showing the others. Nothing else is shown for hosts with no
  servers.
- **Opening a port on another host** goes through bb's shared-port tunnel for
  that host (`bb.hosts.ensureSharedPortTunnel`). If bb cannot tunnel it, the
  port is copy-only there, with a hint.
- **The CLI follows.** `bb undershell services` lists an environment's
  processes on whatever host it lives on.

## Consequences

- Services shows what agents left running on lima-strata, and Stop and the
  log work there.
- Every refresh makes one RPC per host; a slow host must not hold up the
  others, so hosts are scanned in parallel with a timeout and backoff.
- The host entry is a new surface that sends signals on another machine, so
  its checks are tested on the host side, and only a PID from that host's
  latest scan can be signalled (SVC-13 per host).
- The plugin needs a newer SDK pin if 0.6.37 lacks what the host entry needs
  (`bb plugin types`).
- `services.md` rules that say "this machine" become per host, SVC-11 and
  SVC-31 change meaning, and AGENT-7 lists remote environments too; all need
  the user's approval.

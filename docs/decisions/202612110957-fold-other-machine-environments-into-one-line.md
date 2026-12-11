# Fold the environments on another machine into one line per machine

- Status: proposed
- Date: 2026-12-11
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/services.md (SVC-11, SVC-14, SVC-15, mockup), components/services-page.tsx, lib/services.ts, lib/services-contract.ts

## Context

Services lists every environment bb knows. An environment on another enrolled
machine is not checked (SVC-11), and today each one gets its own group header
followed by "Not checked: this environment is on another machine." Groups
follow bb's order of projects and environments, so those rows sit between the
local ones.

Checked on the installed plugin (2026-12-11): bb knows 128 environments, 73 of
them on `lima-strata`, all kai-platform worktrees. kai-platform comes first in
bb's project order, so the page opens on 73 not-checked groups, about 5,300 px
tall. A server started in this repo's worktree was the 74th group, at the very
bottom; only the title bar's "1 running" said it was there. Each of those rows says the same
thing; the only information in them is which environments live elsewhere.

The pivot (ADR 202612110819) kept the Services table "as it is". This decision
changes only how environments on another machine are shown; the table, the
drawer and Stop are untouched, so it narrows that ADR rather than replacing
it.

The plugin SDK has `bb.hosts.list`, which gives each host's name, so the line
can say which machine.

## Decision

- Environments on another machine no longer get a group header or a row of
  their own. After the last local group, the table ends with **one line per
  other machine**: "Not checked: 73 environments on lima-strata". Hovering it
  lists those environments as `project › environment`, in bb's order.
- Machines are named as bb names them; when bb gives no name, the line says
  "another machine". Machines follow bb's order of hosts.
- While the find field has text, the lines are hidden: find narrows rows, and
  these are not rows.
- When bb does not say which machine it runs on, nothing changes from today's
  message ("Could not tell which machine bb runs on, so no environment was
  checked."), and no fold line is shown, since every environment would be
  "elsewhere".
- The CLI (`bb undershell services`) and the RPC contract are unchanged:
  groups keep `checked: false` for these environments. The fold is how the
  page shows them.

## Consequences

- Local servers are the first thing on the page, whatever bb's project order.
- The user can no longer see at a glance where an environment on another
  machine sits among its project's environments; the hover list replaces that.
- The page needs the host list once (names rarely change), alongside the
  environments it already loads.
- When Services checks other machines (a later decision, through the `bb.host`
  entry), these lines are what that work replaces.
- `services.md` changes SVC-11's meaning, so it needs the user's approval: the
  rule, the mockup, SVC-14's "(except SVC-11)", and SVC-15's find behaviour.

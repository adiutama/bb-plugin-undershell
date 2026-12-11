# Fold the environments on another machine into one line per machine

- Status: superseded
- Date: 2026-12-11
- Supersedes: none
- Superseded by: 202612111134
- Applies to: docs/specs/services.md (SVC-11, SVC-14, SVC-15, SVC-17, SVC-31, SVC-32, mockup), components/services-page.tsx, lib/services.ts, lib/services-contract.ts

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
  their own. After the table, Services shows **one line per other machine**:
  "Not checked: 73 environments on lima-strata". The line is a disclosure,
  collapsed by default: clicking, tapping, Enter or Space shows or hides its
  environments, listed as `project › environment` in bb's order. Hover is
  never the only way to see them, since the user reaches bb from a phone too.
- The page says once, beside Find, which machine it checked: "Only
  studio-mac is checked", shown whenever bb has environments on another
  machine. The empty messages are scoped the same way: "No servers running on
  studio-mac." and "No service on studio-mac matches “kai”." Nothing on
  the page may read as "nothing runs anywhere".
- While Find has text, each machine's line narrows to the environments whose
  project or environment name matches, shown expanded ("Not checked: 1
  matching environment on lima-strata"), and is hidden only when none match.
  Searching for a worktree on another machine then says it was skipped, not
  that nothing runs there.
- Machines are named as bb names them; when bb gives no name, "this machine"
  or "another machine". Machines follow bb's order of hosts.
- When bb does not say which machine it runs on, the page keeps today's
  message ("Could not tell which machine bb runs on, so no environment was
  checked."), with no fold line and no scope note.
- The CLI (`bb undershell services`) and the RPC contract are unchanged:
  groups keep `checked: false` for these environments. The fold is how the
  page shows them.

## Consequences

- Local servers are the first thing on the page, whatever bb's project order.
- The user can no longer see at a glance where an environment on another
  machine sits among its project's environments; the expanded line, and Find,
  replace that.
- The page needs the host list once (names rarely change), alongside the
  environments it already loads.
- When Services checks other machines (a later decision, through the `bb.host`
  entry), these lines are what that work replaces.
- `services.md` changes the meaning of SVC-11, SVC-15 and SVC-17 and adds
  SVC-31 and SVC-32, so it needs the user's approval.
- The design council of 2026-12-11 shaped this: hover-only lists, Find hiding
  the line, and an unscoped "No servers running" were each a realistic way for
  the user to believe nothing runs when nothing was checked.

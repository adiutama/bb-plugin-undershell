# A run followed by quick parts is a run, and a terminal links only a row it started soon after

- Status: accepted
- Date: 2026-12-13
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md (LIVE-7, LIVE-12, Decisions), docs/specs/commands.md (CMD-22, Decisions), lib/commands-item.ts, lib/live-output.ts

## Context

ADR 202612120650 has Commands show a command run through `bb undershell run`
as its inner command and link its row to the terminal `run` opened, by
thread and title (LIVE-7, LIVE-12, CMD-22). The live re-run of 2026-12-13
found two faults:

- **A run the hook allows never goes live.** LIVE-3 lets the suggested run
  through when it is followed only by quick parts, as in
  `bb undershell run -- 'bash colours.sh' 2>&1 | tail -1`. Commands knew a
  run only in the bare form, so this row was not a run: it showed the outer
  command, exit 0 (bb records a backgrounded run as ended), and never
  linked.
- **An old row took a new terminal.** LIVE-12 links completed run rows from
  the last 24 hours, and a terminal fits a row that started up to 2 s after
  it, with no bound the other way. A 33-minute-old row with the same title
  took the new terminal and showed its output as its own.

The user approved both changes below on 2026-12-13. This ADR extends ADR
202612120650 and changes nothing else in it.

## Decision

1. **A run followed by quick parts is a run.** A row whose command is the
   suggested run, `bb undershell run -- '<command>'`, followed only by quick
   parts (exactly the shape LIVE-3 lets through, read the same way) counts
   as run through `run`. It links by `<command>`'s title, and it is shown,
   copied and found as recorded, not unwrapped, so the parts after the run
   stay visible.
2. **A terminal links only a row it started soon after.** A terminal links
   a row only when it started no more than 2 s before the row and no more
   than 60 s after it. 60 s covers `run` replaying the user's other hooks
   (LIVE-15, up to 5 s each) before it opens the terminal.

## Consequences

- A run the agent pipes through `tail` or follows with `echo $?` goes live
  like a bare one, and its row still shows what the agent typed.
- An old row can no longer take a terminal opened for a later run of the
  same command, whatever shape that later run's row has.
- A `run` whose terminal opens more than 60 s after its command started
  (a very slow hook replay or a stalled bb) shows its recorded outcome
  instead of live.
- LIVE-7, LIVE-12 and CMD-22 change; Commands reads the shape with the
  check's own reading (`isQuick`, `routedCommand`), and LIVE-12's linking
  gains the 60 s bound.

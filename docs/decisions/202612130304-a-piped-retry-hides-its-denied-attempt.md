# A run followed by quick parts hides the attempt it retries

- Status: accepted
- Date: 2026-12-13
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/live-output.md (LIVE-13, Decisions), lib/commands-item.ts

## Context

LIVE-13 hides the attempt the hook denied when the thread's next command in
the same turn is `bb undershell run -- <the same command>`. ADR 202612130252
made the suggested run followed only by quick parts a run too (LIVE-7,
LIVE-12), as in `bb undershell run -- 'npm test' | tail -1`, but LIVE-13 still
knew the retry only in the bare form. So when the agent retried a denied
`npm test` as that piped run, the run went live and the denied attempt stayed
listed beside it.

The user approved the change below on 2026-12-13. This ADR extends ADR
202612130252 and changes nothing else in it.

## Decision

A denied command is the redirected attempt also when the thread's next
command in the same turn is the suggested run of the same command followed
only by quick parts, read the same way as LIVE-7 reads that shape. The
same-command and same-turn checks are unchanged.

## Consequences

- A piped retry hides the denied attempt, as a bare one does.
- A retry of another shape (more words for `run`, or parts that are not
  quick) still leaves the attempt listed.
- LIVE-13 changes; Commands reads the retry with the same reader that reads
  LIVE-7's shape.

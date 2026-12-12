# The Commands table narrows the way the Services table does

- Status: accepted
- Date: 2026-12-13
- Supersedes: none
- Superseded by: none
- Applies to: docs/specs/commands.md (new CMD-29), components/commands-page.tsx, lib/commands-view.ts, README.md

## Context

ADR 202612121654 rule 5 has the Services table give way as it narrows:
columns are left out below set widths of the table itself, headers are cut
with an ellipsis rather than drawn over one another, and what is left out
shows on hover and in the drawer. Its "Applies to" covers Services only.

The live check of 2026-12-12 found the same fault in Commands: with bb's
terminal panel open, the "Command" header is drawn over "Thread". The user
approved applying the Services approach to Commands on 2026-12-13.

This ADR amends ADR 202612121654 by extending rule 5 to Commands. It does
not change anything else in that ADR.

## Decision

The Commands table measures its own width, as Services does. Below 680 px
the Project column is left out; Time, Command, Thread, Exit and `⋯` always
show. Every header is cut with an ellipsis rather than drawn over another.
While Project is left out, hovering the Thread cell and the drawer still
show `project › environment`, as they already do (CMD-8, CMD-13).

## Consequences

- Commands stays readable beside bb's terminal panel, with no new hover or
  drawer content, since both already name the project.
- The width is the one Services uses for its Project column, so both views
  give way at the same point.
- New spec rule CMD-29; the Commands table code measures its width and
  drops the Project column and its cells; the README notes it.

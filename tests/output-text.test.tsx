// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StyledSpan } from "../components/output-text";
import { ansiLines } from "../lib/terminal-text";

/**
 * The colour tokens bb's theme defines, in light and dark mode, as its app
 * stylesheet sets them (bb.app, app/dist/assets/index-*.css). `--chart-*` is
 * not among them.
 */
const BB_TOKENS = new Set([
  "--foreground",
  "--subtle-foreground",
  "--muted-foreground",
  "--destructive-text",
  "--success",
  "--warning-text",
  "--attention",
  "--surface-recessed",
  ...Array.from({ length: 16 }, (_, i) => `--ansi-${i}`),
]);

/** The classes `raw`'s first span is drawn with. */
function classesOf(raw: string): string {
  const span = ansiLines(raw)[0]?.[0];
  if (!span) throw new Error(`no span for ${JSON.stringify(raw)}`);
  const { container } = render(<StyledSpan span={span} />);
  return (container.firstElementChild as HTMLElement | null)?.className ?? "";
}

/** Each `var(--token, fallback)` in `classes`: its token, and whether it has a fallback. */
const varsOf = (classes: string) =>
  [...classes.matchAll(/var\((--[a-z0-9-]+)(,)?/g)].map(([, token, comma]) => ({
    token,
    fallback: comma === ",",
  }));

describe("live output: colours drawn in bb's tokens", () => {
  it("LIVE-20: every standard colour, as text, background or inverse, is drawn in a token bb defines, with a fallback colour", () => {
    // As text, white (37, 97) is the default colour, so it has no class of its own.
    const codes = [30, 31, 32, 33, 34, 35, 36, 90, 91, 92, 93, 94, 95, 96];
    const sequences = [
      ...codes.map((code) => `\x1b[${code}m`),
      ...codes.map((code) => `\x1b[${code + 10}m`),
      ...codes.map((code) => `\x1b[7;${code}m`),
      "\x1b[47m",
      "\x1b[107m",
      "\x1b[7;37m",
      "\x1b[7m",
    ];
    for (const sequence of sequences) {
      const classes = classesOf(`${sequence}x`);
      const vars = varsOf(classes);
      expect(vars.length, JSON.stringify(sequence)).toBeGreaterThan(0);
      for (const { token, fallback } of vars) {
        expect(BB_TOKENS, `${JSON.stringify(sequence)} ${token}`).toContain(token);
        expect(fallback, `${JSON.stringify(sequence)} ${token}`).toBe(true);
      }
    }
  });

  it("LIVE-20: blue, magenta and cyan are drawn in bb's terminal colours", () => {
    expect(classesOf("\x1b[34mx")).toContain("var(--ansi-4,");
    expect(classesOf("\x1b[95mx")).toContain("var(--ansi-5,");
    expect(classesOf("\x1b[46mx")).toContain("var(--ansi-6,");
  });
});

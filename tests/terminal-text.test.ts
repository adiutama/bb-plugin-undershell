import { describe, expect, it } from "vitest";
import { ansiLines, type Span, terminalText } from "../lib/terminal-text";

/** Each line's spans, as `[text, style]`, leaving out style fields that are off. */
function read(raw: string) {
  return ansiLines(raw).map((line) =>
    line.map(({ text, ...style }: Span) => [
      text,
      Object.fromEntries(Object.entries(style).filter(([, value]) => value !== null && value)),
    ]),
  );
}

describe("live output: terminal colours", () => {
  it("LIVE-20: the 16 colours keep their hue, foreground and background, bright the same as normal", () => {
    expect(read("\x1b[31m✗\x1b[0m b.test.ts")).toEqual([
      [
        ["✗", { fg: "red" }],
        [" b.test.ts", {}],
      ],
    ]);
    expect(read("\x1b[92mok\x1b[39m \x1b[44;97m PASS \x1b[49m")).toEqual([
      [
        ["ok", { fg: "green" }],
        [" ", {}],
        [" PASS ", { bg: "blue" }],
      ],
    ]);
    // Black is the subtle text colour; white and 39 are the default text.
    expect(read("\x1b[90mdim\x1b[37mwhite")).toEqual([
      [
        ["dim", { fg: "black" }],
        ["white", {}],
      ],
    ]);
  });

  it("LIVE-20: 256 and 24-bit colours are drawn as the nearest of the 16", () => {
    expect(read("\x1b[38;5;196ma\x1b[38;5;34mb\x1b[38;5;11mc\x1b[0m")).toEqual([
      [
        ["a", { fg: "red" }],
        ["b", { fg: "green" }],
        ["c", { fg: "yellow" }],
      ],
    ]);
    expect(read("\x1b[38;2;30;120;250mx\x1b[48;2;200;40;200my\x1b[38:2::0:200:200mz")).toEqual([
      [
        ["x", { fg: "blue" }],
        ["y", { fg: "blue", bg: "magenta" }],
        ["z", { fg: "cyan", bg: "magenta" }],
      ],
    ]);
  });

  it("LIVE-20: bold, dim, italic, underline and inverse are kept, and each turns off on its own", () => {
    expect(read("\x1b[1;2;3;4;7mall\x1b[22;23mnot\x1b[24;27m plain")).toEqual([
      [
        ["all", { bold: true, dim: true, italic: true, underline: true, inverse: true }],
        ["not", { underline: true, inverse: true }],
        [" plain", {}],
      ],
    ]);
  });

  it("LIVE-20: every other escape is dropped, and a line a carriage return rewrote shows as it last read", () => {
    const raw =
      "\x1b]0;npm test\x07\x1b[?25l\x1b[2K\x1b]8;;https://x.test\x07link\x1b]8;;\x07\r\n" +
      "load 10%\r\x1b[2Kload \x1b[32m99%\x1b[0m\rload \x1b[32mdone\x1b[0m\r\n";
    expect(read(raw)).toEqual([
      [["link", {}]],
      [
        ["load ", {}],
        ["done", { fg: "green" }],
      ],
      [],
    ]);
    // What run prints for the agent stays plain text (LIVE-11).
    expect(terminalText(raw)).toBe("link\nload done\n");
  });
});

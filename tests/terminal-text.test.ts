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

describe("live output: escapes the live view drops", () => {
  it("LIVE-20: charset designations, ESC 7 and 8, keypad modes, and DCS, APC and PM strings are dropped whole", () => {
    const raw =
      "A\x1b(BB\x1b)0\x1b7C\x1b8\x1b=\x1b>\x1bPq#0;1\x1b\\D\x1b_apc\x1b\\E\x1b^pm\x1b\\F\x1b#8G\x1bc";
    expect(read(raw)).toEqual([[["ABCDEFG", {}]]]);
    // What `tput sgr0` prints ends a colour without leaving "(B" behind.
    expect(read("\x1b[31mred\x1b(B\x1b[m plain")).toEqual([
      [
        ["red", { fg: "red" }],
        [" plain", {}],
      ],
    ]);
    expect(terminalText(raw)).toBe("ABCDEFG");
  });

  it("LIVE-20, LIVE-11: DCS, SOS, PM and APC strings end only at BEL, ST, CAN or SUB; without one, only their two characters are dropped", () => {
    for (const opener of ["P", "X", "^", "_"]) {
      const stray = `FAIL a.test\n\x1b${opener}\nAssertionError: x\n2 failed\n`;
      const kept = "FAIL a.test\n\nAssertionError: x\n2 failed\n";
      expect(terminalText(stray), opener).toBe(kept);
      expect(read(stray), opener).toEqual([
        [["FAIL a.test", {}]],
        [],
        [["AssertionError: x", {}]],
        [["2 failed", {}]],
        [],
      ]);
      for (const end of ["\x07", "\x1b\\", "\x18", "\x1a"]) {
        const whole = `A\x1b${opener}body;1${end}B`;
        expect(terminalText(whole), `${opener} ${JSON.stringify(end)}`).toBe("AB");
        expect(read(whole), `${opener} ${JSON.stringify(end)}`).toEqual([[["AB", {}]]]);
      }
    }
    // ESC ( B and ESC 7 are still dropped.
    expect(terminalText("A\x1b(BB\x1b7C")).toBe("ABC");
    expect(read("A\x1b(BB\x1b7C")).toEqual([[["ABC", {}]]]);
  });

  it("LIVE-20: white is a background colour, though as a text colour it is the default", () => {
    expect(read("\x1b[47ma\x1b[0mb\x1b[107mc\x1b[0md\x1b[37;48;2;250;250;250me")).toEqual([
      [
        ["a", { bg: "white" }],
        ["b", {}],
        ["c", { bg: "white" }],
        ["d", {}],
        ["e", { bg: "white" }],
      ],
    ]);
  });

  it("LIVE-20: one huge SGR sequence is read in linear time", () => {
    const params = "38;5;1;".repeat(36_000);
    const raw = `\x1b[${params}0;31mx`;
    expect(raw.length).toBeGreaterThan(250_000);
    const started = performance.now();
    expect(read(raw)).toEqual([[["x", { fg: "red" }]]]);
    expect(performance.now() - started).toBeLessThan(150);
  });
});

// A bb terminal's output as plain text (LIVE-1, LIVE-8, LIVE-9): its chunks
// decoded as UTF-8, with the terminal's escape sequences dropped and lines
// a carriage return rewrote (progress bars) as they last read.

/**
 * The characters after ESC that open a string sequence: OSC (`ESC ]`), DCS
 * (`ESC P`), SOS (`ESC X`), PM (`ESC ^`) and APC (`ESC _`).
 */
const STRING_OPENERS = String.raw`\]PX^_`;

/**
 * A string sequence, whole: it ends only at BEL, ST (`ESC \`), CAN or SUB,
 * and must have one. Without one it doesn't match, so only its two-character
 * opener is dropped and the text after it is kept.
 */
const STRING = String.raw`\x1b[${STRING_OPENERS}][^\x07\x1b\x18\x1a]*(?:\x07|\x1b\\|[\x18\x1a])`;

/**
 * CSI sequences, string sequences, those with intermediates (such as the
 * charset designation `ESC ( B`), and the other two-character escapes (such
 * as `ESC 7`).
 */
const ESCAPES = new RegExp(
  String.raw`\x1b\[[0-?]*[ -/]*[@-~]|${STRING}|\x1b[ -/]+[0-~]|\x1b[0-~]`,
  "g",
);

/** Control characters other than a tab and a line break, once escapes are gone. */
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** A line as it last read: the text after its last carriage return that still has some. */
function lastWrite(line: string): string {
  const writes = line.split("\r").filter((write) => write !== "");
  return writes.at(-1) ?? "";
}

/** LIVE-11: what the terminal printed, as plain text. */
export function terminalText(raw: string): string {
  const plain = raw.replace(ESCAPES, "").replace(/\r+\n/g, "\n");
  return plain.split("\n").map(lastWrite).join("\n").replace(CONTROLS, "");
}

/** LIVE-20: the terminal's eight hues; a bright colour has its normal one's hue. */
export const HUES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
] as const;
export type Hue = (typeof HUES)[number];

/** LIVE-20: a run of text in one style. A null colour is the default. */
export interface Span {
  text: string;
  fg: Hue | null;
  bg: Hue | null;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
}

type Style = Omit<Span, "text">;

const PLAIN: Style = {
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
};

/** xterm's 16 colours, to find the nearest one of a 256 or 24-bit colour. */
const PALETTE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [205, 0, 0],
  [0, 205, 0],
  [205, 205, 0],
  [0, 0, 238],
  [205, 0, 205],
  [0, 205, 205],
  [229, 229, 229],
  [127, 127, 127],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [92, 92, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
];

/** The levels of the 256-colour cube's red, green and blue. */
const CUBE = [0, 95, 135, 175, 215, 255] as const;

const hue = (index: number): Hue | null => HUES[index % 8] ?? null;

/** A colour for `key`: as text, white draws the default colour, as 39 does. */
const colourFor = (key: "fg" | "bg", colour: Hue | null): Partial<Style> => ({
  [key]: key === "fg" && colour === "white" ? null : colour,
});

/** The nearest of the 16 colours to an RGB colour. */
function nearest(r: number, g: number, b: number): Hue | null {
  const distance = ([pr, pg, pb]: readonly number[]) =>
    ((pr ?? 0) - r) ** 2 + ((pg ?? 0) - g) ** 2 + ((pb ?? 0) - b) ** 2;
  const best = PALETTE.reduce(
    (closest, colour, index) =>
      distance(colour) < distance(PALETTE[closest] ?? []) ? index : closest,
    0,
  );
  return hue(best);
}

/** A 256-colour index as an RGB colour. */
function rgb256(index: number): readonly [number, number, number] {
  if (index < 16) return PALETTE[index] ?? [0, 0, 0];
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return [level, level, level];
  }
  const cube = index - 16;
  const level = (step: number) => CUBE[step] ?? 0;
  return [level(Math.floor(cube / 36)), level(Math.floor(cube / 6) % 6), level(cube % 6)];
}

/**
 * The colour of a `38`/`48` extended colour whose parameters begin at `at`,
 * and how many parameters it took: `5;n` (256 colours) or `2;r;g;b` (24-bit;
 * `2::r:g:b` with colons). Read in place, so a long sequence stays linear.
 */
function extended(params: readonly string[], at: number): { colour: Hue | null; used: number } {
  const n = (i: number) => Number(params[at + i] ?? 0);
  if (params[at] === "5") return { colour: nearest(...rgb256(n(1))), used: 2 };
  if (params[at] !== "2") return { colour: null, used: params.length - at };
  const skip = params.length - at >= 5 && params[at + 1] === "" ? 1 : 0;
  return { colour: nearest(n(1 + skip), n(2 + skip), n(3 + skip)), used: 4 + skip };
}

/** One SGR parameter's change to the style. */
const SGR: Readonly<Record<number, Partial<Style>>> = {
  0: PLAIN,
  1: { bold: true },
  2: { dim: true },
  3: { italic: true },
  4: { underline: true },
  7: { inverse: true },
  22: { bold: false, dim: false },
  23: { italic: false },
  24: { underline: false },
  27: { inverse: false },
  39: { fg: null },
  49: { bg: null },
};

/** A colour parameter's change: 30–37, 90–97 foreground; 40–47, 100–107 background. */
function colourChange(code: number): Partial<Style> | null {
  const ranges = [
    { from: 30, key: "fg" },
    { from: 90, key: "fg" },
    { from: 40, key: "bg" },
    { from: 100, key: "bg" },
  ] as const;
  const range = ranges.find(({ from }) => code >= from && code < from + 8);
  return range ? colourFor(range.key, hue(code - range.from)) : null;
}

/** LIVE-20: the style after an SGR sequence's parameters. */
function applySgr(style: Style, parameters: string): Style {
  const params = parameters === "" ? ["0"] : parameters.split(/[;:]/);
  let next = style;
  for (let i = 0; i < params.length; i++) {
    const code = Number(params[i] || 0);
    if (code === 38 || code === 48) {
      const { colour, used } = extended(params, i + 1);
      next = { ...next, ...colourFor(code === 38 ? "fg" : "bg", colour) };
      i += used;
      continue;
    }
    next = { ...next, ...(SGR[code] ?? colourChange(code) ?? {}) };
  }
  return next;
}

const SGR_SEQUENCE = /^\x1b\[([0-9;:]*)m$/;

/** Escapes, line ends, carriage returns, and the text between them. */
const TOKENS = new RegExp(`${ESCAPES.source}|\\r*\\n|\\r|[^\\x1b\\r\\n]+`, "g");

const sameStyle = (a: Style, b: Style) =>
  (Object.keys(PLAIN) as (keyof Style)[]).every((key) => a[key] === b[key]);

/** Adds text in a style to a write, joining it to the last span when the style is the same. */
function append(write: Span[], text: string, style: Style): void {
  const last = write.at(-1);
  if (last && sameStyle(last, style)) last.text += text;
  else write.push({ ...style, text });
}

/** A line as it last read (as `lastWrite`): its last carriage-return write that has text. */
const lastWriteSpans = (writes: readonly Span[][]): Span[] =>
  [...writes].reverse().find((write) => write.some((span) => span.text !== "")) ?? [];

/**
 * LIVE-20: what the terminal printed, as lines of styled spans: SGR colours
 * and styles kept, every other escape and control character dropped, and a
 * line a carriage return rewrote as it last read, as `terminalText` reads it.
 */
export function ansiLines(raw: string): Span[][] {
  const lines: Span[][] = [];
  let writes: Span[][] = [[]];
  let style = PLAIN;
  for (const [token] of raw.matchAll(TOKENS)) {
    const sgr = SGR_SEQUENCE.exec(token);
    if (sgr) style = applySgr(style, sgr[1] ?? "");
    else if (token.endsWith("\n")) {
      lines.push(lastWriteSpans(writes));
      writes = [[]];
    } else if (token === "\r") writes.push([]);
    else if (!token.startsWith("\x1b")) {
      const text = token.replace(CONTROLS, "");
      if (text !== "") append(writes.at(-1) ?? [], text, style);
    }
  }
  lines.push(lastWriteSpans(writes));
  return lines;
}

/** Decodes chunks in order; a character split across two chunks is kept whole. */
export function chunkDecoder() {
  const decoder = new TextDecoder();
  return (chunks: readonly { dataBase64: string }[]): string =>
    chunks
      .map(({ dataBase64 }) =>
        decoder.decode(
          Uint8Array.from(atob(dataBase64), (c) => c.charCodeAt(0)),
          {
            stream: true,
          },
        ),
      )
      .join("");
}

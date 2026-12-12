// A bb terminal's output as plain text (LIVE-1, LIVE-8, LIVE-9): its chunks
// decoded as UTF-8, with the terminal's escape sequences dropped and lines
// a carriage return rewrote (progress bars) as they last read.

/** The characters after ESC that open a string sequence: OSC (`ESC ]`). */
const STRING_OPENERS = String.raw`\]`;

/**
 * A string sequence, whole: it ends only at BEL, ST (`ESC \`), CAN or SUB,
 * and must have one. Without one it doesn't match, so only its two-character
 * opener is dropped and the text after it is kept.
 */
const STRING = String.raw`\x1b[${STRING_OPENERS}][^\x07\x1b\x18\x1a]*(?:\x07|\x1b\\|[\x18\x1a])`;

/** CSI sequences, string sequences, and other two-character escapes. */
const ESCAPES = new RegExp(String.raw`\x1b\[[0-?]*[ -/]*[@-~]|${STRING}|\x1b[@-Z\\-_]`, "g");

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

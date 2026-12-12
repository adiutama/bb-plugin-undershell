import { describe, expect, it } from "vitest";
import type { Service } from "../lib/services-contract";
import { outputKind, serviceColumns } from "../lib/services-view";

/** A listed process, as much as where its output goes. */
const service = (
  output: Pick<Service, "logPath" | "terminal" | "terminalTitle">,
): Pick<Service, "logPath" | "terminal" | "terminalTitle"> => output;

describe("services: where output can be read", () => {
  it("SVC-38: live for a bb terminal bb knows, log for a regular file, else unreadable with the reason", () => {
    expect(
      outputKind(
        service({ logPath: null, terminal: { sessionId: "term_1" }, terminalTitle: "vite" }),
      ),
    ).toEqual({ kind: "live", terminalId: "term_1", title: "vite" });
    expect(
      outputKind(service({ logPath: "/tmp/api.log", terminal: null, terminalTitle: null })),
    ).toEqual({ kind: "log", path: "/tmp/api.log" });
    expect(outputKind(service({ logPath: null, terminal: null, terminalTitle: null }))).toEqual({
      kind: "unreadable",
      reason: "Standard output isn't a file, so there's no log to read.",
    });
    expect(
      outputKind(service({ logPath: null, terminal: { sessionId: null }, terminalTitle: null })),
    ).toEqual({
      kind: "unreadable",
      reason: "Output goes to a terminal outside bb (such as iTerm), which Undershell can't read.",
    });
    expect(
      outputKind(service({ logPath: null, terminal: { sessionId: "gone" }, terminalTitle: null })),
    ).toEqual({ kind: "unreadable", reason: "Output goes to a bb terminal that has ended." });
  });
});

describe("services: columns at narrow widths", () => {
  it("SVC-39: under 860 px Machine is left out, under 680 px Project too, under 540 px Output shows only its mark", () => {
    const at = (width: number) => serviceColumns(width, true);
    expect(at(900)).toEqual({ machine: true, project: true, outputWords: true });
    expect(at(860)).toEqual({ machine: true, project: true, outputWords: true });
    expect(at(859)).toEqual({ machine: false, project: true, outputWords: true });
    expect(at(700)).toEqual({ machine: false, project: true, outputWords: true });
    expect(at(600)).toEqual({ machine: false, project: false, outputWords: true });
    expect(at(500)).toEqual({ machine: false, project: false, outputWords: false });
    // One host: never a Machine column (SVC-32).
    expect(serviceColumns(900, false).machine).toBe(false);
    // Not measured yet: as wide.
    expect(serviceColumns(0, true)).toEqual({ machine: true, project: true, outputWords: true });
  });
});

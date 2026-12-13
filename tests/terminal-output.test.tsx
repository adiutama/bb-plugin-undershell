// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminalOutput } from "../hooks/useTerminalOutput";
import { LIVE_OUTPUT_MS } from "../lib/live-output";
import { fakeSdk, world } from "./fixtures/fake-bb";

const bb = vi.hoisted(() => ({ sdk: null as unknown }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@get-bb/plugin-sdk/app")>()),
  useSdk: () => bb.sdk,
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("live output: reading a terminal", () => {
  it("LIVE-8: a read with no new output leaves the lines as they were, not parsed or drawn again", async () => {
    const w = world({
      terminals: [{ id: "term", title: "npm test", threadId: "thr_1", createdAt: 0 }],
      terminalOutput: { term: ["one\r\n"] },
    });
    const fake = fakeSdk(w);
    bb.sdk = fake.sdk;
    const { result } = renderHook(() => useTerminalOutput("term", true));
    await advance(5);
    const first = result.current;
    expect(first).toMatchObject({ kind: "output" });
    await advance(LIVE_OUTPUT_MS * 4);
    expect(fake.sdk.terminals.output).toHaveBeenCalledTimes(5);
    expect(result.current).toBe(first);
    w.terminalOutput = { term: ["one\r\n", "two\r\n"] };
    await advance(LIVE_OUTPUT_MS);
    expect(result.current).not.toBe(first);
    expect(result.current).toMatchObject({
      kind: "output",
      lines: [[{ text: "one" }], [{ text: "two" }], []],
    });
  });
});

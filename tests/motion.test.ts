import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../app.css", import.meta.url), "utf8");

/** Each `@keyframes` block's name and the properties it animates. */
function keyframes(text: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    const properties = [...(match[2] ?? "").matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1] ?? "");
    found.set(match[1] ?? "", new Set(properties));
  }
  return found;
}

describe("live output: motion", () => {
  it("LIVE-21: only transform and opacity animate, with the design's motion tokens", () => {
    const frames = keyframes(css);
    expect([...frames.keys()].sort()).toEqual([
      "us-drawer-in",
      "us-line-in",
      "us-pulse",
      "us-settle-in",
      "us-swap-in",
      "us-tint",
    ]);
    for (const [name, properties] of frames) {
      for (const property of properties) expect(["opacity", "transform"], name).toContain(property);
    }
    for (const token of [
      "--motion-pulse: 1600ms",
      "--motion-fast: 150ms",
      "--motion-base: 200ms",
      "--motion-settle: 1200ms",
    ]) {
      expect(css).toContain(token);
    }
  });

  it("LIVE-21: with reduced motion nothing pulses, slides or fades, and nothing animates while paused", () => {
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    for (const selector of [
      ".us-pulse",
      ".us-line-in",
      ".us-swap-in",
      ".us-settle > td",
      ".us-drawer-in",
    ]) {
      expect(reduced).toContain(selector);
    }
    expect(reduced).toMatch(/\.us-drawer-in\s*\{\s*animation: none;/);
    // The end tint still shows, without its fade.
    expect(reduced).toMatch(/\.us-tint-bad::after\s*\{\s*animation: none;\s*opacity: 1;/);
    expect(css).toMatch(
      /main\[data-motion-paused\] \*,\s*main\[data-motion-paused\] \*::after\s*\{\s*animation-play-state: paused;/,
    );
  });
});

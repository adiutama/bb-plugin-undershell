// LIVE-21: the state behind the views' motion; app.css draws it. Motion only
// marks something running (the pulse) or something that just changed (a live
// run ending, a row arriving).
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

/** LIVE-21: `--motion-pulse`, in ms. */
export const PULSE_MS = 1600;

/** LIVE-21: `--motion-settle`, in ms: how long an end tint or a row's settle lasts. */
export const SETTLE_MS = 1200;

/** LIVE-21: every pulsing dot takes its phase from the page clock, so all beat together. */
export function syncPulse(element: Element): void {
  const phase = Date.now() % PULSE_MS;
  for (const animation of element.getAnimations?.() ?? []) animation.currentTime = phase;
}

/**
 * LIVE-21: keeps a dot's pulse in the shared phase: when it appears, whenever
 * its animation starts again (a browser restarts it when the element moves in
 * the DOM, as rows reorder), and when the page shows again.
 */
export function usePulsePhase(ref: RefObject<Element | null>): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    syncPulse(element);
    const restarted = () => syncPulse(element);
    const resync = () => {
      if (document.visibilityState !== "hidden") syncPulse(element);
    };
    element.addEventListener("animationstart", restarted);
    document.addEventListener("visibilitychange", resync);
    return () => {
      element.removeEventListener("animationstart", restarted);
      document.removeEventListener("visibilitychange", resync);
    };
  }, [ref]);
}

export type EndTint = "ok" | "bad";

/** LIVE-21: green for an exit code of 0, red otherwise. */
const endTintOf = (failed: boolean): EndTint => (failed ? "bad" : "ok");

/**
 * LIVE-21: when the live run `id` ends while shown, how it ended, for the swap
 * and the end tint; null otherwise and once the tint has faded. Showing
 * another run instead is not an end.
 */
export function useEndTint(id: string, live: boolean, failed: boolean): EndTint | null {
  const [was, setWas] = useState({ id, live });
  const [tint, setTint] = useState<EndTint | null>(null);
  if (was.id !== id || was.live !== live) {
    setWas({ id, live });
    setTint(was.id === id && was.live && !live ? endTintOf(failed) : null);
  }
  useEffect(() => {
    if (tint === null) return;
    const timer = setTimeout(() => setTint(null), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [tint]);
  return tint;
}

/** The classes of an end tint: the cell's overlay. */
export const TINT_CLASS: Readonly<Record<EndTint, string>> = {
  ok: "us-tint-ok",
  bad: "us-tint-bad",
};

/**
 * LIVE-21: whether a row arrived while the view shows: started after the view
 * opened, first seen less than `--motion-settle` ago. Rows of the first load
 * and older rows read later don't settle.
 */
export function useArrivals(): (key: string, createdAt: number) => boolean {
  const opened = useRef(Date.now());
  const seen = useRef(new Map<string, number>());
  return (key, createdAt) => {
    if (createdAt < opened.current) return false;
    const now = Date.now();
    const first = seen.current.get(key) ?? now;
    if (!seen.current.has(key)) seen.current.set(key, now);
    return now - first < SETTLE_MS;
  };
}

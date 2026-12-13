// LIVE-21: the state behind the views' motion; app.css draws it. Motion only
// marks something running (the pulse) or something that just changed (a live
// run ending, a row arriving).
import {
  type CSSProperties,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** LIVE-21: `--motion-pulse`, in ms. */
export const PULSE_MS = 1600;

/** LIVE-21: `--motion-settle`, in ms: how long an end tint or a row's settle lasts. */
export const SETTLE_MS = 1200;

/**
 * LIVE-21: the page clock every dot's phase is read from: the animation
 * timeline's time, which is when a frame's animations start (performance.now()
 * where there is none).
 */
export function pageClock(): number {
  const time = document.timeline?.currentTime;
  return typeof time === "number" ? time : performance.now();
}

const cycle = (ms: number) => ((ms % PULSE_MS) + PULSE_MS) % PULSE_MS;

/**
 * LIVE-21: puts a dot's pulse in the page clock's phase. An animation's
 * active time is its current time less its delay, so the delay counts.
 */
export function syncPulse(element: Element): void {
  const now = pageClock();
  for (const animation of element.getAnimations?.() ?? []) {
    const delay = Number(animation.effect?.getTiming().delay ?? 0) || 0;
    animation.currentTime = cycle(now + delay);
  }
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

/**
 * LIVE-21: a pulsing dot's ref and style. Its animation starts that far into
 * the cycle the page clock is in as it is drawn, so its first frame is already
 * in phase; the delay is fixed for the dot's life, since changing it would
 * move the pulse. usePulsePhase then keeps it there.
 */
export function usePulse<T extends Element>(): {
  ref: RefObject<T | null>;
  style: CSSProperties;
} {
  const ref = useRef<T>(null);
  const [style] = useState<CSSProperties>(() => ({
    animationDelay: `-${Math.round(cycle(pageClock()))}ms`,
  }));
  usePulsePhase(ref);
  return { ref, style };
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

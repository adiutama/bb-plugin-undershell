import { useSyncExternalStore } from "react";
import { localPreference } from "@/lib/local-preference";

/** CMD-26, SVC-37: where the drawers' height is kept, in px; unset is 42% of the view. */
export const DRAWER_HEIGHT_STORAGE_KEY = "undershell:drawerHeight";

/** CMD-26: the least a drawer may be, and the least of the view it leaves, in px. */
export const DRAWER_MIN_PX = 150;

/** CMD-26: what ↑ and ↓ change it by, in px. */
export const DRAWER_STEP_PX = 24;

/** CMD-26: the height of a drawer that was never resized, as a share of the view. */
export const DRAWER_DEFAULT_SHARE = 0.42;

const heightPreference = localPreference<number | null>(
  DRAWER_HEIGHT_STORAGE_KEY,
  (stored) => {
    const px = Number(stored);
    return Number.isFinite(px) && px > 0 ? px : null;
  },
  null,
);

/** CMD-26: `px` kept between 150 px and the view's height less 150 px (when the view is measured). */
export function clampDrawerHeight(px: number, viewHeight: number): number {
  const most = viewHeight > 0 ? Math.max(DRAWER_MIN_PX, viewHeight - DRAWER_MIN_PX) : px;
  return Math.round(Math.max(DRAWER_MIN_PX, Math.min(px, most)));
}

/** LIVE-21: when the height was last reset, so that change eases. */
let resetAt = 0;

/** LIVE-21: how long after a reset the drawer's height eases, in ms. */
const RESET_EASE_MS = 300;

/** LIVE-21: whether the height was reset just now. */
export const easingReset = () => Date.now() - resetAt < RESET_EASE_MS;

/** CMD-26, SVC-37: the drawers' height, one local preference for both views; null is 42%. */
export function useDrawerHeight(): {
  height: number | null;
  setHeight: (px: number) => void;
  reset: () => void;
} {
  const height = useSyncExternalStore(heightPreference.subscribe, heightPreference.get);
  const reset = () => {
    resetAt = Date.now();
    heightPreference.set(null);
  };
  return { height, setHeight: heightPreference.set, reset };
}

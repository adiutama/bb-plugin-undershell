// The drawers' top edge (CMD-26, SVC-37): a handle that sets their height by
// dragging, ↑ and ↓, and resets it on a double-click; the height is one
// local preference shared by Commands and Services.
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  clampDrawerHeight,
  DRAWER_DEFAULT_SHARE,
  DRAWER_STEP_PX,
  easingReset,
  useDrawerHeight,
} from "@/hooks/useDrawerHeight";
import { cn } from "@/lib/utils";

/** The view a drawer sits in: the grip's drawer's parent. */
const viewOf = (grip: HTMLElement) => grip.parentElement?.parentElement ?? null;

/** CMD-26: the drawer's height as shown, in px: its stored height, else 42% of the view, kept inside the view. */
function shownHeight(stored: number | null, viewHeight: number): number {
  return clampDrawerHeight(stored ?? Math.round(viewHeight * DRAWER_DEFAULT_SHARE), viewHeight);
}

const KEY_STEPS: Readonly<Record<string, number>> = {
  ArrowUp: DRAWER_STEP_PX,
  ArrowDown: -DRAWER_STEP_PX,
};

/** CMD-26, SVC-37: the drawer's height as a class and a style: 42% until resized, then its px kept inside the view. */
export function useDrawerSize(): { className: string; style: CSSProperties | undefined } {
  const { height } = useDrawerHeight();
  // LIVE-21: a reset eases back to 42%; a drag follows the pointer.
  if (height === null) {
    return {
      className: cn("h-[clamp(150px,42%,calc(100%-150px))]", easingReset() && "us-ease-height"),
      style: undefined,
    };
  }
  return {
    className: "h-[clamp(150px,var(--drawer-height),calc(100%-150px))]",
    style: { "--drawer-height": `${height}px` } as CSSProperties,
  };
}

/** CMD-26, SVC-37: the handle along the drawer's top edge. */
export function DrawerGrip() {
  const { height, setHeight, reset } = useDrawerHeight();
  const ref = useRef<HTMLDivElement>(null);
  // CMD-26: the view's height, so the grip reports the height the drawer shows.
  const [viewHeight, setViewHeight] = useState(0);
  useLayoutEffect(() => {
    const view = ref.current && viewOf(ref.current);
    if (!view) return;
    const measure = () => setViewHeight(view.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    return () => observer.disconnect();
  }, []);
  const resize = (grip: HTMLElement, px: number) => {
    if (Number.isFinite(px)) setHeight(clampDrawerHeight(px, viewOf(grip)?.clientHeight ?? 0));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = KEY_STEPS[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const grip = event.currentTarget;
    const view = viewOf(grip)?.clientHeight ?? 0;
    setViewHeight(view);
    resize(grip, shownHeight(height, view) + step);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button > 0) return;
    event.preventDefault();
    const grip = event.currentTarget;
    const startY = event.clientY;
    const startHeight = grip.parentElement?.getBoundingClientRect().height || 0;
    const from = startHeight || shownHeight(height, viewOf(grip)?.clientHeight ?? 0);
    const move = (moved: globalThis.PointerEvent) => resize(grip, from + (startY - moved.clientY));
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator (a splitter) has no element of its own.
    <div
      ref={ref}
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the output"
      aria-valuenow={viewHeight > 0 ? shownHeight(height, viewHeight) : (height ?? undefined)}
      tabIndex={0}
      data-grip=""
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onDoubleClick={reset}
      className={cn(
        "group relative z-[2] -mt-[5px] flex h-[9px] shrink-0 cursor-ns-resize touch-none items-center justify-center outline-none",
      )}
    >
      <span
        aria-hidden="true"
        className="h-1 w-9 rounded-sm bg-foreground/[0.18] group-hover:bg-[var(--brand)] group-focus-visible:bg-[var(--brand)]"
      />
    </div>
  );
}

// A long table's rows, windowed (CMD-4, CMD-17, CMD-20). Every row has one
// fixed height, so only the rows in view, a few more either side, and one
// pinned row (the table's tab stop, so Tab and focus never lose it) are in
// the DOM; gaps of the right height stand in for the rest. Rows that arrive
// above the anchor row (the selected row, else the first row in view once
// scrolled) move the scroll by whole rows, so it stays where it was.
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/** A row's height, in px: each cell is this tall. */
export const ROW_HEIGHT = 38;
/** Rows kept in the DOM past each edge of the view. */
const OVERSCAN = 8;

export type WindowPart =
  | { kind: "row"; index: number }
  /** `rows` rows left out of the DOM. */
  | { kind: "gap"; rows: number; key: string };

/** The rows from `start` to before `end`, and `pinned`, in order, with gaps for the rest. */
export function windowParts(
  count: number,
  start: number,
  end: number,
  pinned: number,
): WindowPart[] {
  const first = Math.max(0, Math.min(start, count));
  const last = Math.max(first, Math.min(end, count));
  const indexes: number[] = [];
  const outside = pinned >= 0 && pinned < count && (pinned < first || pinned >= last);
  if (outside && pinned < first) indexes.push(pinned);
  for (let index = first; index < last; index++) indexes.push(index);
  if (outside && pinned >= last) indexes.push(pinned);
  const parts: WindowPart[] = [];
  let next = 0;
  for (const index of indexes) {
    if (index > next) parts.push({ kind: "gap", rows: index - next, key: `gap-${parts.length}` });
    parts.push({ kind: "row", index });
    next = index + 1;
  }
  if (count > next) parts.push({ kind: "gap", rows: count - next, key: `gap-${parts.length}` });
  return parts;
}

interface Range {
  start: number;
  end: number;
}

/** The rows in view, with the overscan, for a scroll position and view height. */
function rangeAt(top: number, height: number): Range {
  return {
    start: Math.max(0, Math.floor(top / ROW_HEIGHT) - OVERSCAN),
    end: Math.floor((top + height) / ROW_HEIGHT) + 1 + OVERSCAN,
  };
}

/** The view's height; the window's when it is not laid out yet. */
function viewHeight(element: HTMLElement): number {
  return element.clientHeight || window.innerHeight;
}

export interface VirtualRows {
  /** The scrolling element; the table is its first child, the header sticky at its top. */
  ref: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  /** The rows to render, given the index of the row that must stay in the DOM (-1 for none). */
  parts: (pinned: number) => WindowPart[];
  /** Scrolls the row into view, below the sticky header, and renders it. */
  reveal: (key: string) => void;
}

export function useVirtualRows({
  keys,
  selectedKey,
}: {
  /** The rows shown, top to bottom. */
  keys: readonly string[];
  /** CMD-17: the selected row keeps its place on screen when rows arrive. */
  selectedKey: string | null;
}): VirtualRows {
  const scroller = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<Range>(() => rangeAt(0, window.innerHeight));
  const anchor = useRef<{ key: string; index: number } | null>(null);
  const latest = useRef({ keys, selectedKey });
  latest.current = { keys, selectedKey };

  const pick = () => {
    const element = scroller.current;
    if (!element) return null;
    const shown = latest.current.keys;
    const { selectedKey: selected } = latest.current;
    const selectedIndex = selected === null ? -1 : shown.indexOf(selected);
    const index =
      selectedIndex >= 0 || element.scrollTop <= 0
        ? selectedIndex
        : Math.min(shown.length - 1, Math.floor(element.scrollTop / ROW_HEIGHT));
    const key = index >= 0 ? shown[index] : undefined;
    return key === undefined ? null : { key, index };
  };

  const update = () => {
    const element = scroller.current;
    if (!element) return;
    const next = rangeAt(element.scrollTop, viewHeight(element));
    setRange((previous) =>
      previous.start === next.start && previous.end === next.end ? previous : next,
    );
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each new set of rows.
  useLayoutEffect(() => {
    const element = scroller.current;
    const previous = anchor.current;
    const index = previous ? keys.indexOf(previous.key) : -1;
    if (element && previous && index >= 0 && index !== previous.index) {
      element.scrollTop += (index - previous.index) * ROW_HEIGHT;
    }
    anchor.current = pick();
    update();
  }, [keys]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection is the anchor.
  useLayoutEffect(() => {
    anchor.current = pick();
  }, [selectedKey]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the view's height, as it changes.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => update());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return {
    ref: scroller,
    onScroll: () => {
      anchor.current = pick();
      update();
    },
    parts: (pinned) => windowParts(keys.length, range.start, range.end, pinned),
    reveal: (key) => {
      const element = scroller.current;
      const index = latest.current.keys.indexOf(key);
      if (!element || index < 0) return;
      const header = element.querySelector("thead")?.offsetHeight ?? 0;
      const top = index * ROW_HEIGHT;
      const bottom = header + top + ROW_HEIGHT;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (bottom > element.scrollTop + viewHeight(element)) {
        element.scrollTop = bottom - viewHeight(element);
      }
      anchor.current = pick();
      update();
    },
  };
}

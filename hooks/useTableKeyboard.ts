// CMD-20, SVC-34: a view's rows by keyboard. Tab reaches the table (one row
// is a tab stop), ↑ and ↓ move focus between rows, Enter or Space opens the
// drawer for the focused row, and while the drawer is open it follows the
// focused row. Esc closes the drawer and returns focus to its row, and `/`
// focuses find unless a text field has focus.
import { type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";

/** Whether typing goes into this element. */
function isTextField(element: Element | null): boolean {
  if (!element) return false;
  if (element instanceof HTMLElement && element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  return (
    element instanceof HTMLInputElement &&
    !["button", "checkbox", "radio", "submit", "reset", "range", "color", "file"].includes(
      element.type,
    )
  );
}

type RowProps = ReturnType<TableKeyboard["rowProps"]>;

export interface TableKeyboard {
  /** The row that is the table's tab stop; a windowed table keeps it in the DOM. */
  tabStop: string | undefined;
  /** Spread onto the view's root: Esc closes the drawer. */
  rootProps: {
    ref: RefObject<HTMLElement | null>;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
  /** Spread onto each row; the same object while the row's tab stop stays, so rows can be memoised. */
  rowProps: (key: string) => {
    ref: (element: HTMLElement | null) => void;
    tabIndex: number;
    onFocus: (event: { target: EventTarget; currentTarget: EventTarget }) => void;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
}

export function useTableKeyboard({
  keys,
  openKey,
  onOpen,
  onClose,
  findRef,
  active,
  reveal,
}: {
  /** The rows shown, top to bottom. */
  keys: readonly string[];
  /** The drawer's row; null when closed. */
  openKey: string | null;
  onOpen: (key: string) => void;
  onClose: () => void;
  findRef: RefObject<HTMLInputElement | null>;
  /** The view shows: `/` is listened for only then. */
  active: boolean;
  /**
   * A windowed table: scrolls a row into view and renders it. A row moved to
   * is focused once it is in the DOM.
   */
  reveal?: (key: string) => void;
}): TableKeyboard {
  const rootRef = useRef<HTMLElement | null>(null);
  const rows = useRef(new Map<string, HTMLElement>()).current;
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const tabStop = [focusKey, openKey].find((key) => key !== null && keys.includes(key)) ?? keys[0];

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTextField(document.activeElement) || !rootRef.current?.isConnected) return;
      event.preventDefault();
      findRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [active, findRef]);

  // Row handlers read the latest render's state, so a row's props need not change with it.
  const latest = useRef({ keys, openKey, onOpen });
  latest.current = { keys, openKey, onOpen };
  const cache = useRef(new Map<string, RowProps>()).current;

  // A row moved to before it is rendered takes focus when it mounts, while it is shown.
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (pendingFocus.current !== null && !keys.includes(pendingFocus.current)) {
      pendingFocus.current = null;
    }
  }, [keys]);

  /** Focuses a shown row; a row the filters hide is left alone and focus stays where it is. */
  const focusRow = (key: string) => {
    if (!latest.current.keys.includes(key)) return;
    reveal?.(key);
    setFocusKey(key);
    const element = rows.get(key);
    pendingFocus.current = element ? null : key;
    element?.focus(reveal ? { preventScroll: true } : undefined);
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || openKey === null || event.defaultPrevented) return;
    // Menus and tooltips are portaled: their keys bubble here through React only.
    if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) return;
    event.preventDefault();
    onClose();
    focusRow(openKey);
  };

  const onRowKeyDown = (key: string, event: KeyboardEvent<HTMLElement>) => {
    // A link or button inside the row handles its own keys.
    if (event.target !== event.currentTarget) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const { keys: shown, openKey: open, onOpen: openRow } = latest.current;
    if (step !== undefined) {
      event.preventDefault();
      const next = shown[shown.indexOf(key) + step];
      if (next === undefined) return;
      focusRow(next);
      if (open !== null) openRow(next);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openRow(key);
    }
  };

  const newRowProps = (key: string, tabIndex: number): RowProps => {
    const props: RowProps = {
      ref: (element) => {
        if (element) rows.set(key, element);
        else rows.delete(key);
        if (element && pendingFocus.current === key) {
          pendingFocus.current = null;
          element.focus({ preventScroll: true });
        }
        // A row gone from the table drops its props; a row whose tab stop moved has new ones.
        if (!element && cache.get(key) === props) cache.delete(key);
      },
      tabIndex,
      onFocus: (event) => {
        if (event.target === event.currentTarget) setFocusKey(key);
      },
      onKeyDown: (event) => onRowKeyDown(key, event),
    };
    return props;
  };

  return {
    tabStop,
    rootProps: { ref: rootRef, onKeyDown: onRootKeyDown },
    rowProps: (key) => {
      const tabIndex = key === tabStop ? 0 : -1;
      const cached = cache.get(key);
      if (cached?.tabIndex === tabIndex) return cached;
      const props = newRowProps(key, tabIndex);
      cache.set(key, props);
      return props;
    },
  };
}

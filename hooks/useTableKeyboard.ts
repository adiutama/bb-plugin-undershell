// CMD-20, SVC-34: a view's rows by keyboard. Tab reaches the table (one row
// is a tab stop), ↑ and ↓ move focus between rows, Enter or Space opens the
// drawer for the focused row, and while the drawer is open it follows the
// focused row. Esc closes the drawer and returns focus to its row, and `/`
// focuses find unless a text field has focus.
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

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

export interface TableKeyboard {
  /** Spread onto the view's root: Esc closes the drawer. */
  rootProps: {
    ref: RefObject<HTMLElement | null>;
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
  /** Spread onto each row. */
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

  const focusRow = (key: string) => {
    rows.get(key)?.focus();
    setFocusKey(key);
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || openKey === null || event.defaultPrevented) return;
    // Menus and tooltips are portaled: their keys bubble here through React only.
    if (!(event.target instanceof Node) || !rootRef.current?.contains(event.target)) return;
    event.preventDefault();
    onClose();
    focusRow(openKey);
  };

  const rowRef = useCallback(
    (key: string) => (element: HTMLElement | null) => {
      if (element) rows.set(key, element);
      else rows.delete(key);
    },
    [rows],
  );

  const onRowKeyDown = (key: string) => (event: KeyboardEvent<HTMLElement>) => {
    // A link or button inside the row handles its own keys.
    if (event.target !== event.currentTarget) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      const next = keys[keys.indexOf(key) + step];
      if (next === undefined) return;
      focusRow(next);
      if (openKey !== null) onOpen(next);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(key);
    }
  };

  return {
    rootProps: { ref: rootRef, onKeyDown: onRootKeyDown },
    rowProps: (key) => ({
      ref: rowRef(key),
      tabIndex: key === tabStop ? 0 : -1,
      onFocus: (event) => {
        if (event.target === event.currentTarget) setFocusKey(key);
      },
      onKeyDown: onRowKeyDown(key),
    }),
  };
}

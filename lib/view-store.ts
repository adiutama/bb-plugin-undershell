// CMD-1: which of the page's two views shows, Commands or Services. bb mounts
// the navPanel's `headerContent` (the switch) apart from the page, so they
// meet here. A local preference, kept in localStorage and never in the URL
// (SVC-21); the first time, Commands.

export const PAGE_VIEWS = ["commands", "services"] as const;
export type PageView = (typeof PAGE_VIEWS)[number];

/** Where the view last shown is kept. */
export const VIEW_STORAGE_KEY = "undershell:view";
const FIRST_VIEW: PageView = "commands";

type Listener = () => void;

function isView(value: unknown): value is PageView {
  return PAGE_VIEWS.some((view) => view === value);
}

function readView(): PageView {
  try {
    const stored = globalThis.localStorage?.getItem(VIEW_STORAGE_KEY);
    return isView(stored) ? stored : FIRST_VIEW;
  } catch {
    return FIRST_VIEW;
  }
}

function writeView(view: PageView): void {
  try {
    globalThis.localStorage?.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // Shown for this session only.
  }
}

export class ViewStore {
  private view: PageView = readView();
  private listeners = new Set<Listener>();

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): PageView => this.view;

  show(view: PageView): void {
    if (view === this.view) return;
    this.view = view;
    writeView(view);
    for (const listener of this.listeners) listener();
  }
}

const stores = new WeakMap<object, ViewStore>();

/** The store for this bb app; `useSdk()` is stable for the plugin's lifetime. */
export function viewStoreFor(sdk: object): ViewStore {
  let store = stores.get(sdk);
  if (!store) {
    store = new ViewStore();
    stores.set(sdk, store);
  }
  return store;
}

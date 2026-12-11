// What the plugin's page and its title-bar count share about services: the
// latest list. bb mounts the navPanel's `headerContent` apart from the page,
// so they meet here rather than through props. Kept until bb reloads; never
// in the URL (SVC-21).
import type { ServicesList } from "./services-contract";

export interface ServicesSnapshot {
  /** The latest list; null until first scanned. */
  list: ServicesList | null;
  /** Why the latest scan failed, if it did. */
  error: string | null;
  /** When the latest scan finished, in ms; 0 before the first. */
  scannedAt: number;
  /** Bumped to ask for a scan now. */
  nonce: number;
}

type Listener = () => void;

export class ServicesStore {
  private snapshot: ServicesSnapshot = {
    list: null,
    error: null,
    scannedAt: 0,
    nonce: 0,
  };
  private listeners = new Set<Listener>();

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ServicesSnapshot => this.snapshot;

  scanned(list: ServicesList, at: number): void {
    this.update({ list, error: null, scannedAt: at });
  }

  failed(error: string, at: number): void {
    this.update({ error, scannedAt: at });
  }

  /** Asks the page for a scan now. */
  refresh(): void {
    this.update({ nonce: this.snapshot.nonce + 1 });
  }

  private update(patch: Partial<ServicesSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }
}

const stores = new WeakMap<object, ServicesStore>();

/** The store for this bb app; `useSdk()` is stable for the plugin's lifetime. */
export function servicesStoreFor(sdk: object): ServicesStore {
  let store = stores.get(sdk);
  if (!store) {
    store = new ServicesStore();
    stores.set(sdk, store);
  }
  return store;
}

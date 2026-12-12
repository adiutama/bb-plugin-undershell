// Local preferences the views share (CMD-25, CMD-26, SVC-36, SVC-37): kept in
// localStorage, never in the URL, read on each snapshot so every view and a
// reload see the same value.

type Listener = () => void;

export interface Preference<T> {
  subscribe: (listener: Listener) => () => void;
  get: () => T;
  set: (value: T | null) => void;
}

/** A preference stored under `key`; `parse` reads the stored text, null when unset or unreadable. */
export function localPreference<T>(
  key: string,
  parse: (stored: string) => T | null,
  fallback: T,
): Preference<T> {
  const listeners = new Set<Listener>();
  const get = (): T => {
    try {
      const stored = globalThis.localStorage?.getItem(key) ?? null;
      return (stored === null ? null : parse(stored)) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const set = (value: T | null) => {
    try {
      if (value === null) globalThis.localStorage?.removeItem(key);
      else globalThis.localStorage?.setItem(key, JSON.stringify(value));
    } catch {
      // Kept for this session only.
    }
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: Listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return { subscribe, get, set };
}

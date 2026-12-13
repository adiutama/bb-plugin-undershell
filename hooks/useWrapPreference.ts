import { useSyncExternalStore } from "react";
import { localPreference } from "@/lib/local-preference";

/** CMD-25, SVC-36: where the wrap choice is kept. */
export const WRAP_STORAGE_KEY = "undershell:wrapOutput";

const STORED: Readonly<Record<string, boolean>> = { true: true, false: false };

const wrapPreference = localPreference<boolean>(
  WRAP_STORAGE_KEY,
  (stored) => STORED[stored] ?? null,
  true,
);

/** CMD-25, SVC-36: whether the drawers wrap long lines; on by default, shared by both views. */
export function useWrapPreference(): readonly [boolean, (wrap: boolean) => void] {
  const wrap = useSyncExternalStore(wrapPreference.subscribe, wrapPreference.get);
  return [wrap, wrapPreference.set] as const;
}

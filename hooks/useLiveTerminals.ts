import { useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";
import { useNow } from "@/hooks/useNow";
import type { CommandRow } from "@/lib/commands-contract";
import { rowKey } from "@/lib/commands-view";
import { isLinkable, LIVE_TERMINALS_MS, type LiveTerminal, linkTerminals } from "@/lib/live-output";

/** How often the 24-hour window of linkable rows moves on, in ms. */
const WINDOW_TICK_MS = 60_000;

/**
 * LIVE-12: each linked routed row's terminal, by row key, read from its
 * thread's terminals every few seconds while `active`.
 */
export function useLiveTerminals(
  rows: readonly CommandRow[],
  active: boolean,
): ReadonlyMap<string, LiveTerminal> {
  const sdk = useSdk();
  const now = useNow(WINDOW_TICK_MS);
  const linkable = useMemo(() => rows.filter((row) => isLinkable(row, now)), [rows, now]);
  const threadIds = useMemo(
    () => [...new Set(linkable.map((row) => row.threadId))].sort(),
    [linkable],
  );
  const [terminals, setTerminals] = useState<ReadonlyMap<string, readonly LiveTerminal[]>>(
    () => new Map(),
  );
  const threadKey = threadIds.join(",");
  useEffect(() => {
    if (!active || threadKey === "") return;
    let cancelled = false;
    const ids = threadKey.split(",");
    const read = async () => {
      const lists = await Promise.all(
        ids.map((threadId) =>
          sdk.terminals.list({ scope: { kind: "thread", threadId } }).then(
            (list) => list.sessions as LiveTerminal[],
            () => [],
          ),
        ),
      );
      if (!cancelled) setTerminals(new Map(ids.map((id, i) => [id, lists[i] ?? []])));
    };
    void read();
    const timer = setInterval(read, LIVE_TERMINALS_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sdk, active, threadKey]);
  return useMemo(() => {
    const links = new Map<string, LiveTerminal>();
    for (const threadId of threadIds) {
      const mine = linkable.filter((row) => row.threadId === threadId);
      for (const [row, terminal] of linkTerminals(mine, terminals.get(threadId) ?? [])) {
        links.set(rowKey(row), terminal);
      }
    }
    return links;
  }, [linkable, threadIds, terminals]);
}

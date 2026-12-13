import { useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";
import type { CommandRow } from "@/lib/commands-contract";
import { rowKey } from "@/lib/commands-view";
import { LIVE_TERMINALS_MS, type LiveTerminal, linkTerminal } from "@/lib/live-output";

/** A running command `bb undershell run` runs in a terminal (LIVE-12). */
const isLive = (row: CommandRow) => row.routed && row.outcome.kind === "running";

/**
 * LIVE-12: each running routed row's terminal, by row key, read from its
 * thread's terminals every few seconds while `active`.
 */
export function useLiveTerminals(
  rows: readonly CommandRow[],
  active: boolean,
): ReadonlyMap<string, LiveTerminal> {
  const sdk = useSdk();
  const live = useMemo(() => rows.filter(isLive), [rows]);
  const threadIds = useMemo(() => [...new Set(live.map((row) => row.threadId))].sort(), [live]);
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
  return useMemo(
    () =>
      new Map(
        live.flatMap((row) => {
          const terminal = linkTerminal(row, terminals.get(row.threadId) ?? []);
          return terminal ? [[rowKey(row), terminal] as const] : [];
        }),
      ),
    [live, terminals],
  );
}

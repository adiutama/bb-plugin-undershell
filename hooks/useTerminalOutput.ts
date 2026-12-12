import { useSdk } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { LIVE_OUTPUT_MAX_CHARS, LIVE_OUTPUT_MS } from "@/lib/live-output";
import { ansiLines, chunkDecoder, type Span } from "@/lib/terminal-text";

export type TerminalOutputState =
  | { kind: "loading" }
  | { kind: "output"; lines: Span[][] }
  | { kind: "error"; message: string };

/** LIVE-8, LIVE-9, LIVE-20: a terminal's output as lines of styled spans, read again as it arrives, while `active`. */
export function useTerminalOutput(terminalId: string, active: boolean): TerminalOutputState {
  const sdk = useSdk();
  const [state, setState] = useState<{ id: string; output: TerminalOutputState } | null>(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const decode = chunkDecoder();
    let raw = "";
    let sinceSeq = 0;
    const read = async () => {
      try {
        const answer = await sdk.terminals.output({ terminalId, sinceSeq });
        if (cancelled) return;
        raw = (raw + decode(answer.chunks)).slice(-LIVE_OUTPUT_MAX_CHARS);
        sinceSeq = answer.nextSeq;
        setState({ id: terminalId, output: { kind: "output", lines: ansiLines(raw) } });
      } catch (cause) {
        if (cancelled) return;
        const message = cause instanceof Error ? cause.message : String(cause);
        setState({ id: terminalId, output: { kind: "error", message } });
      }
      if (!cancelled) timer = setTimeout(read, LIVE_OUTPUT_MS);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sdk, terminalId, active]);
  return state?.id === terminalId ? state.output : { kind: "loading" };
}

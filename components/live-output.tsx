// The live view of a bb terminal's output, the same in Commands (LIVE-8) and
// Services (LIVE-9): read as it arrives, kept at the end unless the user
// scrolled up.
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { StyledSpan, wrapClass } from "@/components/output-text";
import { useNow } from "@/hooks/useNow";
import { useTerminalOutput } from "@/hooks/useTerminalOutput";
import { formatRunning } from "@/lib/live-output";
import type { Span } from "@/lib/terminal-text";
import { cn } from "@/lib/utils";

const SUBTLE = "text-[var(--subtle-foreground)]";

/** How close to the end, in px, still counts as at the end. */
const END_SLACK_PX = 4;

/** LIVE-8: the time since `since`, as `0:42`, ticking every second. */
export function RunningTime({ since }: { since: number }) {
  const now = useNow(1000);
  return <>{formatRunning(now - since)}</>;
}

/** LIVE-20: lines of styled spans, each a block; `from` is the first one's place in the output. */
function Lines({ lines, from }: { lines: readonly Span[][]; from: number }) {
  return lines.map((line, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a line is its place in the output.
    <span key={from + index} data-line="" className="block min-h-[1.55em]">
      {line.map((span, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a span is its place in the line.
        <StyledSpan key={at} span={span} />
      ))}
    </span>
  ));
}

/**
 * LIVE-21: where the lines that just arrived start, for one fade on the
 * batch: only while the pane follows its end, and never for what was there
 * when it opened. The output's length when nothing new arrived.
 */
function useLineIn(lines: readonly Span[][] | null, atEnd: RefObject<boolean>): number {
  const [state, setState] = useState<{ lines: readonly Span[][] | null; batch: number }>({
    lines: null,
    batch: 0,
  });
  if (lines !== state.lines) {
    const before = state.lines?.length ?? null;
    const grew = before !== null && lines !== null && lines.length > before;
    const batch = grew && atEnd.current ? before - 1 : (lines?.length ?? 0);
    setState({ lines, batch: Math.max(0, batch) });
  }
  return state.batch;
}

/** LIVE-8, LIVE-9, LIVE-20: the terminal's output in its colours, read-only, following its end, wrapped or not (CMD-25). */
export function LiveOutput({
  terminalId,
  active,
  wrap,
}: {
  terminalId: string;
  active: boolean;
  wrap: boolean;
}) {
  const output = useTerminalOutput(terminalId, active);
  const view = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const lines = output.kind === "output" ? output.lines : null;
  const batch = useLineIn(lines, atEnd);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the end each time the text changes.
  useLayoutEffect(() => {
    const element = view.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [lines]);
  if (output.kind !== "output") {
    return (
      <p
        role={output.kind === "error" ? "alert" : undefined}
        className={cn(
          "px-5 py-3 text-[12.5px]",
          output.kind === "error" ? "text-destructive" : SUBTLE,
        )}
      >
        {output.kind === "error"
          ? `Could not read the terminal: ${output.message}`
          : "Reading the terminal…"}
      </p>
    );
  }
  return (
    <pre
      ref={view}
      role="log"
      aria-label="Live output"
      aria-live="off"
      data-live-output=""
      onScroll={(event) => {
        const element = event.currentTarget;
        atEnd.current =
          element.scrollHeight - element.scrollTop - element.clientHeight <= END_SLACK_PX;
      }}
      className={cn(
        "mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-lg bg-[var(--surface-recessed)] px-3 py-2.5 font-mono text-[12px] leading-[1.55] text-foreground/[0.88] outline-none",
        wrapClass(wrap),
      )}
    >
      {output.lines.every((line) => line.length === 0) ? (
        <span className={SUBTLE}>No output yet.</span>
      ) : (
        <>
          <Lines lines={output.lines.slice(0, batch)} from={0} />
          {/* LIVE-21: what just arrived at the followed end, in one fade. */}
          {batch < output.lines.length ? (
            <span key={batch} data-batch="" className="us-line-in block">
              <Lines lines={output.lines.slice(batch)} from={batch} />
            </span>
          ) : null}
        </>
      )}
    </pre>
  );
}

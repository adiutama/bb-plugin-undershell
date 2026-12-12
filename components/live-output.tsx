// The live view of a bb terminal's output, the same in Commands (LIVE-8) and
// Services (LIVE-9): read as it arrives, kept at the end unless the user
// scrolled up.
import { useLayoutEffect, useRef } from "react";
import { useNow } from "@/hooks/useNow";
import { useTerminalOutput } from "@/hooks/useTerminalOutput";
import { formatRunning } from "@/lib/live-output";
import { cn } from "@/lib/utils";

const SUBTLE = "text-[var(--subtle-foreground)]";

/** How close to the end, in px, still counts as at the end. */
const END_SLACK_PX = 4;

/** LIVE-8: the time since `since`, as `0:42`, ticking every second. */
export function RunningTime({ since }: { since: number }) {
  const now = useNow(1000);
  return <>{formatRunning(now - since)}</>;
}

/** LIVE-8, LIVE-9: the terminal's output, read-only, following its end. */
export function LiveOutput({ terminalId, active }: { terminalId: string; active: boolean }) {
  const output = useTerminalOutput(terminalId, active);
  const view = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const text = output.kind === "output" ? output.text : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the end each time the text changes.
  useLayoutEffect(() => {
    const element = view.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [text]);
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
      className="mx-3 mb-3 min-h-0 flex-1 overflow-auto whitespace-pre rounded-lg bg-[var(--surface-recessed)] px-3 py-2.5 font-mono text-[12px] leading-[1.55] text-foreground/[0.88] outline-none"
    >
      {text === "" ? <span className={SUBTLE}>No output yet.</span> : text}
    </pre>
  );
}

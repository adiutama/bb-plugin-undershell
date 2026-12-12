// The success-tinted pill that marks something running live: a Commands row
// and its drawer (LIVE-8), and a Services row and its drawer (SVC-35, SVC-38).
import { type ReactNode, useRef } from "react";
import { usePulsePhase } from "@/hooks/useMotion";
import { cn } from "@/lib/utils";

/** LIVE-8: a dot and `children`, on the success colour at 14%; the text mixed toward the foreground to read in light mode. */
export function LivePill({ children, className }: { children: ReactNode; className?: string }) {
  const dot = useRef<HTMLSpanElement>(null);
  usePulsePhase(dot);
  return (
    <span
      data-live-pill=""
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--success)_14%,transparent)] py-0.5 pl-[7px] pr-2 text-[11.5px] font-medium leading-[1.35] text-[color-mix(in_srgb,var(--success)_72%,var(--foreground))]",
        className,
      )}
    >
      {/* LIVE-21: it is running right now; every dot beats in one phase. */}
      <span
        ref={dot}
        data-live-dot=""
        aria-hidden="true"
        className="us-pulse inline-block size-1.5 flex-none rounded-full bg-[var(--success)]"
      />
      {children}
    </span>
  );
}

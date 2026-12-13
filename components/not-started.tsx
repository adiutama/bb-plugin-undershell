// CMD-28: a run Undershell didn't start: "not started" in a dashed, muted
// pill, so it reads as no result rather than a failure.
import { cn } from "@/lib/utils";

export function NotStarted({ className }: { className?: string }) {
  return (
    <span
      data-not-started=""
      className={cn(
        "inline-block whitespace-nowrap rounded-full border border-dashed border-foreground/25 px-2 py-px text-[12px] text-muted-foreground",
        className,
      )}
    >
      not started
    </span>
  );
}

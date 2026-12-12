// The Commands drawer's command (CMD-13): one line, cut with an ellipsis,
// whole on hover, with an expander that shows it whole and wrapped and a
// button that copies it; selectable either way.
import { useState } from "react";
import { CopyButton, copy } from "@/components/copy";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const SUBTLE = "text-[var(--subtle-foreground)]";

/** CMD-13: the command; give it a `key` per row so each row starts on one line. */
export function CommandLine({ command }: { command: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex shrink-0 items-start gap-1.5 pb-2 pl-3.5 pr-2.5">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Show the whole command"
        aria-expanded={open}
        className={cn("size-5 shrink-0 rounded [&_[data-icon-root]]:size-3.5", SUBTLE)}
        onClick={() => setOpen(!open)}
      >
        <Icon
          name="ChevronRight"
          aria-hidden="true"
          className={cn("transition-transform", open && "rotate-90")}
        />
      </Button>
      <span
        aria-hidden="true"
        className={cn("select-none font-mono text-[12px] leading-[1.55]", SUBTLE)}
      >
        $
      </span>
      <code
        data-command=""
        title={command}
        className={cn(
          "min-w-0 flex-1 cursor-text select-text font-mono text-[12px] leading-[1.55] text-foreground/[0.88]",
          open
            ? "max-h-[30vh] overflow-y-auto whitespace-pre-wrap break-all"
            : "truncate whitespace-pre",
        )}
      >
        {command}
      </code>
      <CopyButton label="Copy command" onCopy={() => copy(command, "the command")} />
    </div>
  );
}

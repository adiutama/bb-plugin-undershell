// Copying a value to the clipboard, with a toast saying so, and the small
// copy button the drawers use.
import { experimental_copyToClipboard } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export async function copy(text: string, what: string) {
  const ok = await experimental_copyToClipboard({ text });
  if (ok) toast(`Copied ${what}`);
  else toast.error(`Could not copy ${what}`);
}

export function CopyButton({
  label,
  icon = "Copy",
  onCopy,
}: {
  label: string;
  icon?: string;
  onCopy: () => Promise<void>;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn(
        "size-6 shrink-0 rounded-md text-[var(--subtle-foreground)] pointer-coarse:size-9 [&_[data-icon-root]]:size-3.5",
      )}
      aria-label={label}
      onClick={() => void onCopy()}
    >
      <Icon name={icon} fallback="Copy" aria-hidden="true" />
    </Button>
  );
}

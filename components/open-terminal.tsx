// Open terminal, in both drawers (LIVE-8, LIVE-9): shows a bb terminal in the
// terminal panel beside Undershell; the page stays where it is.
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

/** LIVE-8, LIVE-9: opens `terminalId` beside the page; says so when bb can't. */
export function OpenTerminalButton({
  terminalId,
  className,
}: {
  terminalId: string;
  className?: string;
}) {
  const navigate = useBbNavigate();
  return (
    <Button
      variant="outline"
      size="sm"
      className={className}
      onClick={() => {
        void navigate.experimental_openTerminal({ terminalId }).then((opened) => {
          if (!opened) toast.error("bb could not open that terminal here.");
        });
      }}
    >
      <Icon name="SquareTerminal" aria-hidden="true" />
      Open terminal
    </Button>
  );
}

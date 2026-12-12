// How the drawers draw output (CMD-25, SVC-36, LIVE-20): wrapped or not, the
// Wrap toggle, and a live terminal's colours drawn in the theme's tokens.
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { Hue, Span } from "@/lib/terminal-text";
import { cn } from "@/lib/utils";

/** CMD-25, SVC-36: an output pane's text, wrapped (long lines broken anywhere) or one line each with a sideways scroll. */
export const wrapClass = (wrap: boolean) =>
  wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre break-normal";

/** CMD-25, SVC-36: the drawer header's Wrap toggle. */
export function WrapToggle({
  wrap,
  onChange,
  className,
}: {
  wrap: boolean;
  onChange: (wrap: boolean) => void;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Wrap lines"
      aria-pressed={wrap}
      className={className}
      onClick={() => onChange(!wrap)}
    >
      <Icon name="WrapText" fallback="TextWrap" aria-hidden="true" />
    </Button>
  );
}

/** LIVE-20: each hue's text colour, in the theme's tokens so it reads in light and dark mode. */
const FG: Readonly<Record<Hue, string>> = {
  black: "text-[var(--subtle-foreground)]",
  red: "text-[var(--destructive-text)]",
  green: "text-[color-mix(in_srgb,var(--success)_80%,var(--foreground))]",
  yellow: "text-[var(--warning-text)]",
  blue: "text-[var(--chart-1)]",
  magenta: "text-[var(--chart-4)]",
  cyan: "text-[var(--chart-2)]",
  white: "",
};

/** LIVE-20: each hue as a background: the same token at 18% over the pane. */
const BG: Readonly<Record<Hue, string>> = {
  black: "bg-[color-mix(in_srgb,var(--subtle-foreground)_18%,transparent)]",
  red: "bg-[color-mix(in_srgb,var(--destructive-text)_18%,transparent)]",
  green: "bg-[color-mix(in_srgb,var(--success)_18%,transparent)]",
  yellow: "bg-[color-mix(in_srgb,var(--warning-text)_18%,transparent)]",
  blue: "bg-[color-mix(in_srgb,var(--chart-1)_18%,transparent)]",
  magenta: "bg-[color-mix(in_srgb,var(--chart-4)_18%,transparent)]",
  cyan: "bg-[color-mix(in_srgb,var(--chart-2)_18%,transparent)]",
  white: "bg-[color-mix(in_srgb,var(--foreground)_18%,transparent)]",
};

/** LIVE-20: inverse draws the text colour as the background, solid, under the pane's colour. */
const INVERSE: Readonly<Record<Hue, string>> = {
  black: "bg-[var(--subtle-foreground)]",
  red: "bg-[var(--destructive-text)]",
  green: "bg-[color-mix(in_srgb,var(--success)_80%,var(--foreground))]",
  yellow: "bg-[var(--warning-text)]",
  blue: "bg-[var(--chart-1)]",
  magenta: "bg-[var(--chart-4)]",
  cyan: "bg-[var(--chart-2)]",
  white: "bg-foreground/[0.88]",
};

const INVERSE_TEXT = "text-[var(--surface-recessed)]";

/** LIVE-20: the classes of a span's colours. */
function colourClasses({ fg, bg, inverse }: Span): string {
  if (!inverse) return cn(fg && FG[fg], bg && BG[bg]);
  return cn(INVERSE[fg ?? "white"], bg ? FG[bg] : INVERSE_TEXT);
}

/** LIVE-20: one span, in its colours and text styles. */
export function StyledSpan({ span }: { span: Span }) {
  const plain = !span.fg && !span.bg && !span.inverse && !span.bold && !span.dim;
  if (plain && !span.italic && !span.underline) return <>{span.text}</>;
  return (
    <span
      data-fg={span.fg ?? undefined}
      data-bg={span.bg ?? undefined}
      className={cn(
        colourClasses(span),
        span.bold && "font-bold",
        span.dim && "opacity-70",
        span.italic && "italic",
        span.underline && "underline",
      )}
    >
      {span.text}
    </span>
  );
}

import { Globe2 } from "lucide-react";
import { cn } from "@/lib/utils";

// A tab can belong to another host; its URL must not trigger a viewer-side fetch.
export function BrowserFavicon(props: {
  readonly isolated: boolean;
  readonly className: string;
}) {
  return (
    <span
      className={cn(
        // Inline-block lets sizing apply inside non-flex mention rows.
        "relative inline-block shrink-0",
        props.className,
        props.isolated && "rounded-sm ring-1 ring-warning/80",
      )}
    >
      <Globe2 className="size-full text-muted-foreground" aria-hidden />
    </span>
  );
}

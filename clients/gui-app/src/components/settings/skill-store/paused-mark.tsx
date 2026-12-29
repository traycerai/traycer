import type { ReactNode } from "react";
import { Pause } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Beside what agents may not do for now. `hangs`: before the words of a control
 * that is `relative`, which stay where they are without it. What it means is
 * the caller's to say.
 */
export function PausedMark(props: { readonly hangs: boolean }): ReactNode {
  return (
    <Pause
      aria-hidden
      className={cn(
        "size-3 shrink-0 fill-current stroke-none text-muted-foreground",
        props.hangs && "absolute end-full top-1/2 -me-0.5 -translate-y-1/2",
      )}
    />
  );
}

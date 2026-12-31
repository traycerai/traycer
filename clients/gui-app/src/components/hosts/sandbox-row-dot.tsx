import type { ReactNode } from "react";
import type { SandboxRowStatus } from "@/lib/sandboxes/sandbox-row-lines";
import { cn } from "@/lib/utils";

const DOT: Record<SandboxRowStatus["dot"], string> = {
  awake: "bg-success",
  moving: "border-2 border-warning",
  resting: "border-2 border-muted-foreground/70",
  warning: "bg-warning",
  failed: "bg-destructive",
};

/** A sandbox's state at a glance, beside the words that say it. */
export function SandboxRowDot(props: {
  readonly dot: SandboxRowStatus["dot"];
}): ReactNode {
  return (
    <span
      aria-hidden
      data-testid="sandboxes-row-dot"
      className={cn("size-2 shrink-0 rounded-full", DOT[props.dot])}
    />
  );
}

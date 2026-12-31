import type { ReactNode } from "react";

/** Stands where a section's load failure would, with nothing to retry. */
export function SandboxRemovedLine(): ReactNode {
  return (
    <p className="text-ui-xs text-muted-foreground">
      This bot&apos;s sandbox was removed.
    </p>
  );
}

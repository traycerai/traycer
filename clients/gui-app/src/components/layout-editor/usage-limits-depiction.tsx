import type { ReactNode } from "react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { LayoutArrangement } from "@/lib/layout/layout-arrangement";
import { readingPlacement } from "@/lib/layout/reading-density";

export function UsageLimitsDepiction(props: {
  readonly arrangement: LayoutArrangement;
  readonly children: ReactNode;
}): ReactNode {
  const mobile = useIsMobileViewport();
  if (
    !mobile &&
    readingPlacement(props.arrangement, "usageLimits") === "status-bar"
  ) {
    return <span className="text-ui-xs">Usage</span>;
  }
  return props.children;
}

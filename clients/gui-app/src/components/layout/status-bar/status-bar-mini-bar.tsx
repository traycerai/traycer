import type { ReactNode } from "react";
import {
  rateLimitWindowFillPercent,
  rateLimitWindowSeverityBarClassName,
  type RateLimitWindowSeverity,
} from "@/lib/rate-limits/window-severity";
import { cn } from "@/lib/utils";

/**
 * Share the meter with Settings so severity colors and widths match the
 * provider strip. Pair each bar with its reading via data-window-key even
 * when several bars share a segment. Flat props let Settings use catalog
 * entries without building segment models.
 */
export function StatusBarMiniBar(props: {
  readonly windowKey: string;
  /** `calm` is the bar alone (16px); `expanded` has numbers beside it (32px). */
  readonly size: "calm" | "expanded";
  readonly usedPercent: number;
  readonly severity: RateLimitWindowSeverity;
}): ReactNode {
  return (
    <span
      aria-hidden
      data-testid="status-bar-provider-mini-bar"
      data-window-key={props.windowKey}
      className={cn(
        "relative h-1 shrink-0 overflow-hidden rounded-xs bg-usage-track",
        props.size === "calm" ? "w-4" : "w-8",
      )}
    >
      <span
        data-testid="status-bar-provider-mini-bar-fill"
        className={cn(
          "absolute inset-y-0 left-0 rounded-xs",
          rateLimitWindowSeverityBarClassName(props.severity),
        )}
        style={{ width: `${rateLimitWindowFillPercent(props.usedPercent)}%` }}
      />
    </span>
  );
}

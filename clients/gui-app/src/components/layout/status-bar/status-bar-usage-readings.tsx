import type { ReactNode } from "react";
import { StatusBarProviderSegment } from "@/components/layout/status-bar/status-bar-provider-segment";
import {
  statusBarSegmentKey,
  type StatusBarUsageDisplay,
} from "@/components/layout/status-bar/status-bar-usage-display";
import type { StatusBarRateLimitCluster } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";

/**
 * Show every segment at every width. Overflow scrolls horizontally. Share the
 * readings with the Settings preview so it matches the strip, but keep
 * PopoverTrigger inside its required Radix Popover.
 */
export function StatusBarUsageReadings(props: {
  readonly cluster: StatusBarRateLimitCluster;
  readonly display: StatusBarUsageDisplay;
}): ReactNode {
  const { cluster, display } = props;
  return (
    <>
      {cluster.kind === "segments" ? (
        cluster.segments.map((segment) => (
          <StatusBarProviderSegment
            key={statusBarSegmentKey(segment)}
            segment={segment}
            display={display}
          />
        ))
      ) : (
        // The zero state must scroll on the same single row as the readings.
        <span className="whitespace-nowrap">
          {cluster.kind === "no-providers"
            ? // The popover's own zero state says this at length; the strip
              // says it once and opens that panel.
              "Connect a supported provider to see usage here."
            : "Usage hidden"}
        </span>
      )}
    </>
  );
}

import type {
  StatusBarProviderSegmentModel,
  StatusBarRateLimitCluster,
} from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import { providerDisplayName } from "@/lib/provider-ordering";
import {
  chatCredentialNoticeText,
  formatUnavailableReason,
} from "@/lib/provider-rate-limit-content";
import { useRegionValues } from "@/lib/layout-overrides";
import { windowPercentText } from "@/lib/rate-limits/status-bar-window-text";
import type { RateLimitWindowSeverity } from "@/lib/rate-limits/window-severity";
import type { AmountMode, ReadingStyle } from "@/lib/layout/layout-values";

/**
 * Keep readings at their natural width so the strip can scroll. The trigger
 * allows them to shrink on narrow screens before scrolling.
 */
export const STATUS_BAR_USAGE_CONTENT_CLASS =
  "inline-flex shrink-0 items-center gap-2 px-1.5";

/**
 * Name the account alongside the provider when multiple accounts need
 * distinguishing.
 */
export function statusBarSegmentName(
  segment: StatusBarProviderSegmentModel,
): string {
  const name = providerDisplayName(segment.providerId);
  return segment.account === null ? name : `${name} · ${segment.account.label}`;
}

/**
 * Stable identity for one segment across renders: a provider can draw several
 * accounts, so the provider id alone is not one.
 */
export function statusBarSegmentKey(
  segment: StatusBarProviderSegmentModel,
): string {
  return `${segment.providerId}:${segment.profileId ?? ""}`;
}

/**
 * Reset scrolling when the host or ordered segment IDs change. Reading updates
 * must preserve position. Two hosts can share segment IDs, and JSON keeps a
 * null host distinct from every string ID.
 */
export function statusBarUsageScrollKey(
  hostId: string | null,
  cluster: StatusBarRateLimitCluster,
): string {
  return JSON.stringify([
    hostId,
    ...statusBarClusterSegments(cluster).map(statusBarSegmentKey),
  ]);
}

const SEVERITY_RANK: Readonly<Record<RateLimitWindowSeverity, number>> = {
  healthy: 0,
  running_low: 1,
  limited: 2,
};

/**
 * Pick the worst host-assigned tier among visible windows. Empty segments
 * default to healthy.
 */
export function statusBarSegmentSeverity(
  segment: StatusBarProviderSegmentModel,
): RateLimitWindowSeverity {
  return segment.shown.reduce<RateLimitWindowSeverity>(
    (worst, window) =>
      SEVERITY_RANK[window.severity] > SEVERITY_RANK[worst]
        ? window.severity
        : worst,
    "healthy",
  );
}

/** One empty list for the three cluster states that draw no segments. */
const NO_SEGMENTS: ReadonlyArray<StatusBarProviderSegmentModel> = [];

/**
 * Share display settings between strip and preview. The segment model selects
 * windows, and density selects the component that draws them.
 */
export interface StatusBarUsageDisplay {
  readonly percentMode: AmountMode;
  readonly showTimer: boolean;
  readonly readingStyle: ReadingStyle;
}

/**
 * Read `usageLimits` once through the override layer so examples can change
 * these settings and unrelated regions leave the delta stable.
 */
export function useStatusBarUsageDisplay(): StatusBarUsageDisplay {
  const values = useRegionValues("usageLimits");
  return {
    percentMode: values.amount,
    showTimer: values.reset,
    readingStyle: values.readingStyle,
  };
}

export function statusBarClusterSegments(
  cluster: StatusBarRateLimitCluster,
): ReadonlyArray<StatusBarProviderSegmentModel> {
  return cluster.kind === "segments" ? cluster.segments : NO_SEGMENTS;
}

/**
 * Polling can retry a failed read. Show the running label only while a
 * read is in flight.
 */
export const STATUS_BAR_TRANSIENT_LABEL = "Couldn't load, retrying";
export const STATUS_BAR_TRANSIENT_RUNNING_LABEL = "Retrying...";

/**
 * Keep the strip, Detailed header rows, tooltip and accessible name in sync
 * during a retry.
 */
export function statusBarTransientLabel(
  segment: StatusBarProviderSegmentModel,
): string {
  return segment.fetching
    ? STATUS_BAR_TRANSIENT_RUNNING_LABEL
    : STATUS_BAR_TRANSIENT_LABEL;
}

/**
 * Share the explanation between the status strip and header rows so a
 * failed or missing reading means the same thing on both surfaces.
 */
export function statusBarSegmentTooltip(
  segment: StatusBarProviderSegmentModel,
): string {
  const providerName = statusBarSegmentName(segment);
  if (segment.state === "transient") {
    const words = statusBarTransientLabel(segment);
    return segment.retryOffered
      ? `${providerName} · ${words} - click to retry now`
      : `${providerName} · ${words}`;
  }
  if (segment.state === "degraded") {
    return segment.reason === null
      ? `${providerName} · couldn't refresh usage, showing the last reading`
      : `${providerName} · ${formatUnavailableReason(segment.reason)} · showing the last reading`;
  }
  if (segment.state === "unavailable" && segment.chatCredential !== null) {
    return `${providerName} · ${chatCredentialNoticeText(segment.providerId, segment.chatCredential)}`;
  }
  if (segment.state === "unavailable" && segment.reason !== null) {
    if (
      segment.providerId === "antigravity" &&
      segment.reason === "not_signed_in"
    ) {
      return `${providerName} · Sign in to see usage`;
    }
    return `${providerName} · ${formatUnavailableReason(segment.reason)}`;
  }
  if (segment.state === "cold") return `${providerName} · no reading yet`;
  return providerName;
}

/**
 * Screen readers read the entire trigger name. Include just the tightest
 * reading per segment to help decide whether to open the panel. Include
 * offscreen readings too so scrolling cannot change the name.
 */
export function statusBarUsageTriggerName(
  cluster: StatusBarRateLimitCluster,
  percentMode: AmountMode,
): string {
  if (cluster.kind !== "segments") return "Usage limits";
  const readings = cluster.segments.flatMap((segment) => {
    if (
      segment.state === "unavailable" &&
      segment.providerId === "antigravity" &&
      segment.reason === "not_signed_in"
    ) {
      return [`${statusBarSegmentName(segment)} · Sign in to see usage`];
    }
    // Include transient text because the button's `aria-label` overrides it.
    if (segment.state === "transient") {
      return [
        `${statusBarSegmentName(segment)} ${statusBarTransientLabel(segment)}`,
      ];
    }
    return segment.tightest === null
      ? []
      : [
          `${statusBarSegmentName(segment)} ${windowPercentText(
            segment.tightest.usedPercent,
            percentMode,
          )}`,
        ];
  });
  if (readings.length === 0) return "Usage limits";
  return `Usage limits: ${readings.join(", ")}`;
}

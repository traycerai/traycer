import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { statusBarUsageScrollKey } from "@/components/layout/status-bar/status-bar-usage-display";
import type { StatusBarRateLimitCluster } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import { useHorizontalWheelScroll } from "@/hooks/use-horizontal-wheel-scroll";
import {
  horizontalScrollFadeClass,
  useHorizontalScrollEdges,
} from "@/hooks/ui/use-horizontal-scroll-edges";
import { cn } from "@/lib/utils";

/**
 * Keep all selected readings reachable. A 6px scrollbar takes too much of a
 * 24px row, so fade only edges with hidden content. Touch and trackpads scroll
 * natively. Route vertical wheel input horizontally on this single line.
 *
 * The outer span takes the remaining space and clips the natural-width row.
 * Observe the row for width changes such as countdown ticks that move the
 * fade. Radix can replace the trigger button after its first commit, leaving a
 * ref to that button stale.
 *
 * Reset the DOM scroll position on host or segment changes. Hosts can share
 * segment IDs. Preserve the user's position across frequent reading updates.
 * Only the edge fades need state. The DOM owns the scroll offset.
 *
 * The ROW is also `usageLimits`'s canvas node. Usage limits is ONE
 * region however many accounts it draws, so it registers ONCE here instead of
 * once per provider segment: the editor stamps `data-selected` on every
 * instance of a region by design (L-23), so a registration per segment drew
 * the travelling ring around the first account and a separate white box around
 * each of the others, where the artifact draws one ring around the whole
 * cluster.
 *
 * The scrollport fills the remaining space, so its ring would include
 * empty space. The row's ring can extend beyond the strip on overflow,
 * but it tracks the scroll by measuring every frame.
 *
 * Only the live strip needs this wrapper. Passive previews render the
 * readings directly.
 */
export function StatusBarUsageScroller(props: {
  /** The host the readings belong to, `null` while none is resolved. */
  readonly hostId: string | null;
  readonly cluster: StatusBarRateLimitCluster;
  /**
   * Give the scrollport its own test ID to distinguish it from the trigger.
   */
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  const scrollerRef = useRef<HTMLSpanElement | null>(null);
  const rowRef = useRef<HTMLSpanElement | null>(null);
  const edges = useHorizontalScrollEdges(scrollerRef, rowRef);
  const handleWheel = useHorizontalWheelScroll();
  const scrollKey = statusBarUsageScrollKey(props.hostId, props.cluster);
  const { ref: regionRef } = useLayoutRegion({
    regionId: "usageLimits",
    instanceId: null,
  });
  // One node with two owners: the fade reads the row's width through
  // `rowRef`, and the editor registers the same element as the region.
  const setRow = useCallback(
    (node: HTMLSpanElement | null) => {
      rowRef.current = node;
      regionRef(node);
    },
    [regionRef],
  );
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller !== null) scroller.scrollLeft = 0;
  }, [scrollKey]);
  return (
    <span
      ref={scrollerRef}
      data-testid={props.testId}
      onWheel={handleWheel}
      className={cn(
        "no-scrollbar flex min-w-0 flex-1 items-center overflow-x-auto overscroll-x-contain",
        horizontalScrollFadeClass(edges),
      )}
    >
      {/*
        On phones, shorten account names to their minimum before scrolling so a
        small overflow doesn't fade the last reading into refresh.
      */}
      <span ref={setRow} className="flex shrink-0 items-center max-md:shrink">
        {props.children}
      </span>
    </span>
  );
}

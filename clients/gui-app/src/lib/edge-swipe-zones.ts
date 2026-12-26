import {
  readFreshSafeAreaInsets,
  readSafeAreaInsets,
} from "@/lib/safe-area-insets";
import { getMobileAppPlatform } from "@/lib/mobile-app";
import {
  readSystemGestureInsets,
  systemGestureInsetsReady,
} from "@/lib/system-gesture-insets";

const EDGE_ZONE_PX = 32;

/**
 * The navigable strips, measured from the viewport rather than the window. Each
 * runs from the system's own strip, across the safe-area inset, to a band
 * inside it: a finger that starts at the glass's edge starts in the inset.
 */
function readEdgeSwipeZones(): {
  readonly systemLeft: number;
  readonly left: number;
  readonly right: number;
  readonly systemRight: number;
} {
  const safe =
    getMobileAppPlatform() === "android"
      ? readFreshSafeAreaInsets()
      : readSafeAreaInsets();
  const system = readSystemGestureInsets();
  const width = window.innerWidth;
  return {
    systemLeft: Math.max(0, system.left),
    left: Math.min(width, Math.max(0, safe.left, system.left)),
    right: Math.max(0, width - Math.max(0, safe.right, system.right)),
    systemRight: width - Math.max(0, system.right),
  };
}

export function edgeSwipeDirectionAt(
  clientX: number,
): "back" | "forward" | null {
  if (!systemGestureInsetsReady()) return null;
  const { systemLeft, left, right, systemRight } = readEdgeSwipeZones();
  if (left >= right) return null;
  if (clientX >= systemLeft && clientX <= Math.min(right, left + EDGE_ZONE_PX))
    return "back";
  if (clientX <= systemRight && clientX >= Math.max(left, right - EDGE_ZONE_PX))
    return "forward";
  return null;
}

/** Other horizontal gestures yield both the system strip and the app band. */
export function isEdgeSwipeReserved(clientX: number): boolean {
  const { left, right } = readEdgeSwipeZones();
  if (left >= right) return clientX >= 0 && clientX <= window.innerWidth;
  return (
    clientX <= Math.min(right, left + EDGE_ZONE_PX) ||
    clientX >= Math.max(left, right - EDGE_ZONE_PX)
  );
}

export function isLeadingEdgeSwipeReserved(clientX: number): boolean {
  const { left, right } = readEdgeSwipeZones();
  if (left >= right) return clientX >= 0 && clientX <= window.innerWidth;
  return clientX >= 0 && clientX <= Math.min(right, left + EDGE_ZONE_PX);
}

// Views that dim seat art share these values. Some use sprite changes
// instead, such as a dust sheet over an archived desk.
import type { OfficeDeskState } from "@/lib/comm-graph/office/views/office-view";

/** Idle monitors stay lit but unattended, even at six pixels across. */
export const OFFICE_IDLE_MONITOR_ALPHA = 0.6;

// Archived art can be faint. Most views also use an off sprite or a sheet.
export const OFFICE_ARCHIVED_ALPHA = 0.45;

/**
 * Dim unclaimed furniture just enough to distinguish it from occupied desks.
 * Below about 0.7, near-black outlines disappear against dark floors.
 */
export const OFFICE_UNCLAIMED_FURNITURE_ALPHA = 0.72;

/**
 * The alpha a seat's MONITOR is drawn at, or `undefined` for full strength.
 *
 * `undefined` rather than `1` because that is what the drawable takes: a seat
 * prop with no alpha is solid, and passing an explicit `1` would put a
 * `globalAlpha` write in the hot path for every working desk on the floor.
 */
export function officeMonitorAlphaFor(
  state: OfficeDeskState,
): number | undefined {
  if (state.status === "archived") return OFFICE_ARCHIVED_ALPHA;
  if (state.status === "idle") return OFFICE_IDLE_MONITOR_ALPHA;
  return undefined;
}

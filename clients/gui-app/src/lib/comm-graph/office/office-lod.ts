/**
 * The camera and Auto share zoom thresholds so fitting a tile agrees with
 * what the camera draws. Overview (0) uses a block map and state pips when
 * characters are too small. Office (1) adds signs and selected name tags.
 * Close-up (2) shows full detail.
 */
import type { OfficeLod } from "@/lib/comm-graph/office/office-types";

/** How many bands there are. A renderer keying a cache by band needs the base. */
export const OFFICE_LOD_COUNT = 3;

/** Below this a floor tile is under twelve screen pixels: no longer a room. */
export const OFFICE_LOD_OFFICE_ZOOM = 0.7;
/** From here a desk is big enough that its details are worth drawing. */
export const OFFICE_LOD_CLOSEUP_ZOOM = 1.6;

export function officeLodForZoom(zoom: number): OfficeLod {
  if (zoom < OFFICE_LOD_OFFICE_ZOOM) return 0;
  if (zoom < OFFICE_LOD_CLOSEUP_ZOOM) return 1;
  return 2;
}

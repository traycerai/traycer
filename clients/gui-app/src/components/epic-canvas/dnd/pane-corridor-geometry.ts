/**
 * Pane-body drop resolution with a NEUTRAL CORRIDOR.
 *
 * Here the pane has three kinds of region:
 *
 *   edge bands    a directional split, previewed
 *   centre box    move-into-pane, previewed
 *   corridor      INERT - no preview, no arm, no commit
 *
 * Crossing the corridor must never arm a split. Releasing there returns
 * the tile to its origin.
 *
 * Cap proportional targets in pixels like the header merge band. Ratios
 * alone would make precision depend on pane size and aspect ratio. At the
 * 239px floor neither cap applies. Beyond 320px the edge band stops
 * growing, and beyond 500px the centre does too. Extra space belongs
 * in the corridor.
 */
import type { EdgeDropPosition } from "@/components/epic-canvas/dnd/dnd";

/** Widest an edge band may become, however large the pane. */
export const PANE_EDGE_BAND_MAX_PX = 48;

/** Share of a dimension an edge band takes before the clamp bites. */
export const PANE_EDGE_BAND_RATIO = 0.15;

/** Widest the centre box may become. */
export const PANE_CENTRE_BOX_MAX_PX = 140;

/** Share of a dimension the centre box takes before the clamp bites. */
export const PANE_CENTRE_BOX_RATIO = 0.28;

/**
 * Smallest pane the layout permits, measured rather than assumed: the divider
 * clamps here and widens again, so it is a real floor and not a failed drag.
 * At this size the clamp is inactive and the corridor is still ~50px per side.
 */
export const MIN_PANE_DIMENSION_PX = 239;

export type PaneCorridorPosition = EdgeDropPosition | "center" | "corridor";

export function paneEdgeBandPx(dimension: number): number {
  return Math.min(PANE_EDGE_BAND_MAX_PX, dimension * PANE_EDGE_BAND_RATIO);
}

export function paneCentreBoxPx(dimension: number): number {
  return Math.min(PANE_CENTRE_BOX_MAX_PX, dimension * PANE_CENTRE_BOX_RATIO);
}

export interface PaneRelativePoint {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
}

/**
 * How deeply the point sits inside an edge band, as a fraction of that band's
 * width: 0 at the band's inner boundary, 1 at the pane edge. Negative means
 * outside the band. Expressed as a fraction precisely so the corner rule can
 * compare a horizontal band against a vertical one that may be a different
 * size on a non-square pane.
 */
function bandPenetration(distanceFromEdge: number, bandPx: number): number {
  if (bandPx <= 0) return -1;
  return (bandPx - distanceFromEdge) / bandPx;
}

/**
 * Resolve a point inside a pane body.
 *
 * Returns `"corridor"` for the inert region. Callers must treat that as "no
 * target": no preview, no dwell arming, and a release that commits nothing.
 * Preview and commit must consult the same result, or the gesture can commit
 * something it never showed.
 */
export function resolvePaneCorridorPosition(
  point: PaneRelativePoint,
): PaneCorridorPosition {
  const { width, height, x, y } = point;
  if (width <= 0 || height <= 0) return "corridor";

  const horizontalBand = paneEdgeBandPx(width);
  const verticalBand = paneEdgeBandPx(height);
  const left = bandPenetration(x, horizontalBand);
  const right = bandPenetration(width - x, horizontalBand);
  const top = bandPenetration(y, verticalBand);
  const bottom = bandPenetration(height - y, verticalBand);

  // Corner rule: a point can sit inside a horizontal AND a vertical band at
  // once, and removing the nearest-edge fallback removed the resolution but not
  // the overlap. Deeper fractional penetration wins; an exact tie resolves
  // horizontal. Deterministic and previewable - lockstep needs exactly one
  // outcome, not whichever branch happens to run first.
  const candidates: ReadonlyArray<{
    readonly position: EdgeDropPosition;
    readonly depth: number;
    readonly horizontal: boolean;
  }> = [
    { position: "left", depth: left, horizontal: true },
    { position: "right", depth: right, horizontal: true },
    { position: "top", depth: top, horizontal: false },
    { position: "bottom", depth: bottom, horizontal: false },
  ];
  let best: (typeof candidates)[number] | null = null;
  for (const candidate of candidates) {
    if (candidate.depth < 0) continue;
    if (best === null || candidate.depth > best.depth) {
      best = candidate;
      continue;
    }
    if (
      candidate.depth === best.depth &&
      candidate.horizontal &&
      !best.horizontal
    ) {
      best = candidate;
    }
  }
  if (best !== null) return best.position;

  const centreWidth = paneCentreBoxPx(width);
  const centreHeight = paneCentreBoxPx(height);
  const insideCentre =
    Math.abs(x - width / 2) <= centreWidth / 2 &&
    Math.abs(y - height / 2) <= centreHeight / 2;
  return insideCentre ? "center" : "corridor";
}

/** Whether a resolved position restructures anything on release. */
export function paneCorridorCommits(position: PaneCorridorPosition): boolean {
  return position !== "corridor";
}

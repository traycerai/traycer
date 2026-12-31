// Sample lod-0 blocks and projected quads along their parallelogram edges.
// A sheared region leaves corners of its bounding box unpainted, so probing
// the box can falsely report a missing region.
import type {
  OfficeBlockFill,
  OfficeDrawable,
  OfficePoint,
  OfficeRect,
} from "@/lib/comm-graph/office/office-types";

/** A region's four corners in perimeter order, starting at its origin corner. */
export type OverviewShape = readonly [
  OfficePoint,
  OfficePoint,
  OfficePoint,
  OfficePoint,
];

export function overviewShapeOf(
  drawable: OfficeDrawable,
): OverviewShape | null {
  if (drawable.kind === "quad") return drawable.points;
  if (drawable.kind !== "block") return null;
  const right = drawable.x + drawable.width;
  const bottom = drawable.y + drawable.height;
  return [
    { x: drawable.x, y: drawable.y },
    { x: right, y: drawable.y },
    { x: right, y: bottom },
    { x: drawable.x, y: bottom },
  ];
}

export function overviewShapesOf(
  floor: ReadonlyArray<OfficeDrawable>,
): ReadonlyArray<{
  readonly drawable: OfficeDrawable;
  readonly shape: OverviewShape;
}> {
  const shapes: Array<{
    readonly drawable: OfficeDrawable;
    readonly shape: OverviewShape;
  }> = [];
  for (const drawable of floor) {
    const shape = overviewShapeOf(drawable);
    if (shape !== null) shapes.push({ drawable, shape });
  }
  return shapes;
}

export function overviewBoundingBoxOf(shape: OverviewShape): OfficeRect {
  const xs = shape.map((point) => point.x);
  const ys = shape.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    x: left,
    y: top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  };
}

/** The point a shape is centred on: the projection of its region's own centre. */
export function overviewCentreOf(shape: OverviewShape): OfficePoint {
  const [origin, next, opposite, last] = shape;
  return {
    x: (origin.x + next.x + opposite.x + last.x) / 4,
    y: (origin.y + next.y + opposite.y + last.y) / 4,
  };
}

export function overviewFillOf(
  drawable: OfficeDrawable,
): OfficeBlockFill | null {
  if (drawable.kind === "block" || drawable.kind === "quad") {
    return drawable.fill;
  }
  return null;
}

/**
 * Where a point sits in a shape's own two edge directions.
 *
 * Both edges leave the origin corner, so a point is inside exactly when both
 * coordinates are within `[0, 1]`. The determinant is the shape's signed area
 * over the unit square and is zero only for a region with no extent, which a
 * plan does not emit.
 */
function edgeCoordinatesOf(
  shape: OverviewShape,
  point: OfficePoint,
): { readonly along: number; readonly down: number } | null {
  const [origin, next, , last] = shape;
  const alongX = next.x - origin.x;
  const alongY = next.y - origin.y;
  const downX = last.x - origin.x;
  const downY = last.y - origin.y;
  const determinant = alongX * downY - downX * alongY;
  if (determinant === 0) return null;
  const offsetX = point.x - origin.x;
  const offsetY = point.y - origin.y;
  return {
    along: (offsetX * downY - downX * offsetY) / determinant,
    down: (alongX * offsetY - offsetX * alongY) / determinant,
  };
}

export function overviewShapeContains(
  shape: OverviewShape,
  point: OfficePoint,
): boolean {
  const coordinates = edgeCoordinatesOf(shape, point);
  if (coordinates === null) return false;
  const { along, down } = coordinates;
  return along >= 0 && along <= 1 && down >= 0 && down <= 1;
}

// Match the probe's nine samples per region. Inset the endpoints on both
// axes to avoid testing exact boundaries.
export const OVERVIEW_FRACTIONS: ReadonlyArray<number> = [0.001, 0.5, 0.999];

export function overviewSamplePoints(
  shape: OverviewShape,
  fractions: ReadonlyArray<number>,
): ReadonlyArray<OfficePoint> {
  const [origin, next, , last] = shape;
  const alongX = next.x - origin.x;
  const alongY = next.y - origin.y;
  const downX = last.x - origin.x;
  const downY = last.y - origin.y;
  const points: OfficePoint[] = [];
  for (const along of fractions) {
    for (const down of fractions) {
      points.push({
        x: origin.x + alongX * along + downX * down,
        y: origin.y + alongY * along + downY * down,
      });
    }
  }
  return points;
}

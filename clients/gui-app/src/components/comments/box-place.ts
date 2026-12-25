import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";

/** Kept between the box and what it is beside, and the edge it rests at. */
export const GAP_PX = 8;

export type BoxSide = "above" | "below";

type BoxSize = Pick<CanvasBox, "width" | "height">;

/** The side of `spot` the box fits on in `room`: below it, if it fits there. */
export function sideWithRoom(
  spot: CanvasBox,
  box: BoxSize,
  room: CanvasBox,
): BoxSide {
  const above = spot.y - room.y;
  const below = room.y + room.height - (spot.y + spot.height);
  return below >= box.height + 2 * GAP_PX || below >= above ? "below" : "above";
}

/** Whether some of a stretch lies on another, which a mere point can too. */
function reaches(
  start: number,
  length: number,
  from: number,
  room: number,
): boolean {
  return start < from + room && (start >= from || start + length > from);
}

/** Whether some of `subject` can be seen in `pane`. */
export function isSeen(subject: CanvasBox, pane: CanvasBox): boolean {
  return (
    reaches(subject.x, subject.width, pane.x, pane.width) &&
    reaches(subject.y, subject.height, pane.y, pane.height)
  );
}

/** The turn that points an upward arrow in `from` to `to`, in degrees. */
export function turnToward(from: CanvasBox, to: CanvasBox): number {
  const right = to.x + to.width / 2 - (from.x + from.width / 2);
  const down = to.y + to.height / 2 - (from.y + from.height / 2);
  return (Math.atan2(right, -down) * 180) / Math.PI;
}

/** `wanted`, or the end of the stretch it has left. */
function hold(wanted: number, start: number, end: number): number {
  return Math.max(start + GAP_PX, Math.min(wanted, end - GAP_PX));
}

/**
 * The box's top left corner: on its side of `spot`, or resting at the edge of
 * `room` where that place is outside it. It moves only as far as the spot
 * does, so following a spot it never jumps.
 */
export function placeBeside(
  spot: CanvasBox,
  side: BoxSide,
  box: BoxSize,
  room: CanvasBox,
): { readonly x: number; readonly y: number } {
  const y =
    side === "below"
      ? spot.y + spot.height + GAP_PX
      : spot.y - GAP_PX - box.height;
  return {
    x: hold(spot.x, room.x, room.x + room.width - box.width),
    y: hold(y, room.y, room.y + room.height - box.height),
  };
}

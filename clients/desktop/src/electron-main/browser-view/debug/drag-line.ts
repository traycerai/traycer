interface Point {
  readonly x: number;
  readonly y: number;
}

/** After this much, in the phone's pixels, Chrome on a phone calls it a drag. */
const SLOP_DIP = 8;
/** How much longer than the other a way must be for the drag to stay on it. */
const LINE_RATIO = 1.25;
/** Chrome's own limit, a fortieth of the screen's diagonal, on a 402 by 874 phone. */
const LEAVES_LINE_DIP = 24;

/**
 * Keeps a drag on the line it began along, across or up and down, as Chrome
 * does on a phone (Chromium's `SnapScrollController`). A finger that leaves the
 * line frees the drag for the rest of it; what the page was kept from until
 * then does not come back.
 */
export class DragLine {
  /** The finger's way so far, without what the page is kept from. */
  way: Point = { x: 0, y: 0 };
  /** The way the page is kept from. */
  keptFrom: "x" | "y" | null = null;
  private readonly start: Point;
  private last: Point;
  private isDecided = false;
  private hasBegun = false;
  /** How far the finger went each way since it was last seen to follow the line. */
  private gone: Point = { x: 0, y: 0 };

  constructor(start: Point) {
    this.start = start;
    this.last = start;
  }

  /** The finger's step to there, without what the page is kept from. */
  moveTo(finger: Point): Point {
    const across = Math.abs(finger.x - this.start.x);
    const upright = Math.abs(finger.y - this.start.y);
    const travel = Math.hypot(across, upright);
    const step = { x: finger.x - this.last.x, y: finger.y - this.last.y };
    this.last = finger;
    if (travel > SLOP_DIP && !this.isDecided) this.decide(across, upright);
    if (this.keptFrom !== null) {
      // The drag begins with all of the way there, less the slop.
      const begun = 1 - SLOP_DIP / travel;
      this.watchLine(
        this.hasBegun ? step : { x: across * begun, y: upright * begun },
      );
    }
    this.hasBegun ||= travel > SLOP_DIP;
    const kept = {
      x: this.keptFrom === "x" ? 0 : step.x,
      y: this.keptFrom === "y" ? 0 : step.y,
    };
    this.way = { x: this.way.x + kept.x, y: this.way.y + kept.y };
    return kept;
  }

  private decide(across: number, upright: number): void {
    const shorter = Math.min(across, upright);
    if (shorter >= 2 * SLOP_DIP) {
      this.isDecided = true;
      return;
    }
    if (Math.max(across, upright) <= shorter * LINE_RATIO) return;
    this.isDecided = true;
    this.keptFrom = across > upright ? "y" : "x";
    const { x, y } = this.way;
    this.way = this.keptFrom === "x" ? { x: 0, y } : { x, y: 0 };
  }

  private watchLine(step: Point): void {
    this.gone = {
      x: this.gone.x + Math.abs(step.x),
      y: this.gone.y + Math.abs(step.y),
    };
    const [along, off] =
      this.keptFrom === "x"
        ? [this.gone.y, this.gone.x]
        : [this.gone.x, this.gone.y];
    if (off > LEAVES_LINE_DIP) this.keptFrom = null;
    else if (along > LEAVES_LINE_DIP) this.gone = { x: 0, y: 0 };
  }
}

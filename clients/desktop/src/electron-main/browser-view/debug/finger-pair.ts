import type { DesktopTouchPoint } from "./desktop-touch-frames";

/**
 * In the window's pixels, how far apart two fingers are, and how much that has
 * changed since they landed, a little before Chromium's own 125 and 30. From
 * there on it scrolls the app's window with them, and the tab stands still.
 */
const PINCH_SPAN_PX = 120;
const PINCH_CHANGE_PX = 24;
/**
 * In the tile's CSS pixels, how much the span may drift from the landing before
 * the fingers count as a pinch even in a small tab.
 */
const MAX_DRIFT_PX = 48;
/** In the phone's pixels: a finger that starts first changes the span by less. */
const HEAD_START_PX = 8;
/** A finger that rests trembles by less, even after the host widens a narrow pair. */
const TREMBLE_PX = 2;
/** After so long a scroll what the fingers do is judged from there. */
const LEG_PX = 30;

interface Way {
  readonly x: number;
  readonly y: number;
}

interface Leg {
  readonly from: ReadonlyMap<number, DesktopTouchPoint>;
  readonly span: number;
}

/**
 * Two fingers on the phone's tile, from where they landed until they pinch. Only
 * for a host that sends both in one step. From an older one each step has one
 * finger ahead, which tells nothing about where they go.
 */
export class FingerPair {
  private readonly span: number;
  private leg: Leg;
  /** Whether the fingers have scrolled past the touch slop before pinching. */
  private hasScrolled = false;

  constructor(points: readonly DesktopTouchPoint[]) {
    this.leg = legFrom(points);
    this.span = this.leg.span;
  }

  /** Whether the fingers at `points` count as a pinch, without advancing state. */
  wouldPinch(points: readonly DesktopTouchPoint[], shown: number): boolean {
    const span = spanOf(points);
    const drift = Math.abs(span - this.span);
    if (
      drift >= MAX_DRIFT_PX ||
      (span * shown >= PINCH_SPAN_PX && drift * shown >= PINCH_CHANGE_PX)
    )
      return true;
    const ways = this.waysFromLeg(points);
    if (ways === null) return false;
    const [one, other] = ways;
    const together = lengthOf({ x: one.x + other.x, y: one.y + other.y });
    const apart = lengthOf({ x: one.x - other.x, y: one.y - other.y });
    // A finger can roll back a little while the other sets off for a scroll.
    if (2 * together < apart)
      return Math.min(lengthOf(one), lengthOf(other)) >= TREMBLE_PX;
    if (4 * apart >= together)
      return Math.abs(span - this.leg.span) > HEAD_START_PX;
    return false;
  }

  /**
   * What the fingers do, now that they are at `points`. `shown` is the size the
   * window draws a pixel of the tile at. Before a "late pinch" they scrolled
   * for a while, which may have moved the page or the fingers on it.
   */
  follow(
    points: readonly DesktopTouchPoint[],
    shown: number,
  ): "scroll" | "pinch" | "late pinch" {
    if (this.wouldPinch(points, shown))
      return this.hasScrolled ? "late pinch" : "pinch";
    const ways = this.waysFromLeg(points);
    if (ways !== null) {
      const [one, other] = ways;
      const together = lengthOf({ x: one.x + other.x, y: one.y + other.y });
      const apart = lengthOf({ x: one.x - other.x, y: one.y - other.y });
      if (4 * apart < together) {
        if (together >= 2 * LEG_PX) this.leg = legFrom(points);
        if (together >= 2 * HEAD_START_PX) this.hasScrolled = true;
      }
    }
    return "scroll";
  }

  private waysFromLeg(
    points: readonly DesktopTouchPoint[],
  ): readonly [Way, Way] | null {
    const [one, other] = points.map(({ id, x, y }) => {
      const from = this.leg.from.get(id);
      return { x: x - (from?.x ?? x), y: y - (from?.y ?? y) };
    });
    return one === undefined || other === undefined ? null : [one, other];
  }
}

function legFrom(points: readonly DesktopTouchPoint[]): Leg {
  return {
    from: new Map(points.map((point) => [point.id, point])),
    span: spanOf(points),
  };
}

function lengthOf({ x, y }: Way): number {
  return Math.hypot(x, y);
}

function spanOf([one, other]: readonly DesktopTouchPoint[]): number {
  if (one === undefined || other === undefined) return 0;
  return lengthOf({ x: other.x - one.x, y: other.y - one.y });
}

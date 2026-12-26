import type {
  DesktopTouchEventType,
  DesktopTouchPoint,
} from "./desktop-touch-frames";

interface Way {
  readonly x: number;
  readonly y: number;
}

/** Who has the two fingers that are down. */
export type EmbedPairState =
  /** Not told yet: they may scroll, pinch or stay with the page. */
  | "open"
  /** Chromium took them from the page, and the tab takes them at this step. */
  | "taken"
  /** The page or Chromium keeps them for good, or they are on the tab's own. */
  | "left";

interface Landed {
  readonly point: DesktopTouchPoint;
  /** How far from its true place the finger was told already. */
  readonly shift: Way;
}

const NOWHERE: Way = { x: 0, y: 0 };
/** Two fingers that scroll together change their distance by less. */
const PINCH_PX = 16;

/**
 * Keeps an embedded page from scrolling while a pinch on it begins.
 *
 * Until the tab takes the pinch, Chromium scrolls the embedded page with the
 * middle of the two fingers. The middle moves also where they part evenly, for
 * the host tells the second one late. So both are told without the part of
 * their middle's way that the change of their distance accounts for. Once the
 * tab takes them too, they stand, unless they mostly scroll: the tab zooms a
 * little also with a scroll whose fingers tremble.
 *
 * What a finger is told short stays so until it lifts. Given back, it would be
 * a move that no finger made: a map would jump, a list would be thrown.
 */
export class EmbedPairHold {
  private down: ReadonlyMap<number, DesktopTouchPoint> = new Map();
  private shifts: ReadonlyMap<number, Way> = new Map();
  private pair: readonly [Landed, Landed] | null = null;
  /** The two of `pair` where they landed. */
  private landed: readonly [Landed, Landed] | null = null;
  /** Whether they pinched farther than fingers do that scroll. */
  private hasPinched = false;
  /** Whether the last move of the two was told where they stood before it. */
  private isStanding = false;

  /** A gesture's first finger is about to land, or its fingers land anew. */
  begin(): void {
    this.down = new Map();
    this.shifts = new Map();
    this.pair = null;
    this.landed = null;
    this.hasPinched = false;
    this.isStanding = false;
  }

  /** Where to tell the fingers of a step whose `points` are the true ones. */
  tell(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
    state: EmbedPairState,
  ): readonly DesktopTouchPoint[] {
    const before = this.down;
    if (type === "touchStart" || type === "touchMove")
      this.down = new Map([
        ...before,
        ...points.map((point) => [point.id, point] as const),
      ]);
    if (type !== "touchMove" || state === "left") this.pair = null;
    if (type === "touchStart" || type === "touchMove") this.isStanding = false;
    if (type === "touchStart") {
      this.pair = this.pairDown();
      this.landed = this.pair;
      this.hasPinched = false;
    } else if (this.pair !== null && this.landed !== null) {
      const stand = state === "taken" && this.doPinch(this.landed);
      this.shifts = new Map([
        ...this.shifts,
        ...(stand ? this.standing(this.pair, before) : this.held(this.pair)),
      ]);
      this.isStanding = stand;
      // If they scroll after all, they go on from here.
      if (stand) this.pair = this.pairDown();
    }
    const told = points.map((point) => {
      const shift = this.shiftOf(point.id);
      return { ...point, x: point.x - shift.x, y: point.y - shift.y };
    });
    if (type === "touchEnd") this.lift(points);
    if (type === "touchCancel") this.begin();
    return told;
  }

  /**
   * Whether the two are at a pinch still, not at a scroll that came after one:
   * they stand, or have parted or closed by more than their middle went.
   */
  isPinch(): boolean {
    if (this.isStanding) return true;
    if (this.landed === null) return false;
    const { way, parted } = this.goneFrom(this.landed);
    return parted > Math.hypot(way.x, way.y);
  }

  /** The true places of the fingers that are down. */
  places(): readonly DesktopTouchPoint[] {
    return [...this.down.values()];
  }

  /** Returns what puts the fingers back for a step Chromium refused. */
  undo(): () => void {
    const { down, shifts, pair, landed, hasPinched, isStanding } = this;
    return () => {
      this.down = down;
      this.shifts = shifts;
      this.pair = pair;
      this.landed = landed;
      this.hasPinched = hasPinched;
      this.isStanding = isStanding;
    };
  }

  /** A lift that names no finger lifts them all. */
  private lift(points: readonly DesktopTouchPoint[]): void {
    const lifted = new Set(
      points.length === 0 ? this.down.keys() : points.map(({ id }) => id),
    );
    this.down = new Map([...this.down].filter(([id]) => !lifted.has(id)));
    this.shifts = new Map([...this.shifts].filter(([id]) => !lifted.has(id)));
  }

  private pairDown(): readonly [Landed, Landed] | null {
    const [first, second, ...others] = [...this.down.values()].map((point) => ({
      point,
      shift: this.shiftOf(point.id),
    }));
    return first === undefined || second === undefined || others.length > 0
      ? null
      : [first, second];
  }

  /**
   * Whether their distance changed by more than their middle went. What they do
   * after a clear pinch, such as to move the zoomed page, is still part of it.
   */
  private doPinch(landed: readonly [Landed, Landed]): boolean {
    if (this.hasPinched) return true;
    const { way, parted } = this.goneFrom(landed);
    const isPinch = parted > Math.hypot(way.x, way.y);
    this.hasPinched = isPinch && parted >= PINCH_PX;
    return isPinch;
  }

  private standing(
    pair: readonly [Landed, Landed],
    before: ReadonlyMap<number, DesktopTouchPoint>,
  ): readonly (readonly [number, Way])[] {
    return pair.map(({ point }) => {
      const shift = this.shiftOf(point.id);
      const from = before.get(point.id) ?? point;
      const to = this.down.get(point.id) ?? from;
      return [
        point.id,
        { x: shift.x + to.x - from.x, y: shift.y + to.y - from.y },
      ];
    });
  }

  private held(
    pair: readonly [Landed, Landed],
  ): readonly (readonly [number, Way])[] {
    const { way, parted } = this.goneFrom(pair);
    const length = Math.hypot(way.x, way.y);
    const share = length > parted / 2 ? parted / 2 / length : 1;
    return pair.map(({ point, shift }) => [
      point.id,
      { x: shift.x + way.x * share, y: shift.y + way.y * share },
    ]);
  }

  /** How far the middle of `pair` went, and by how much their distance changed. */
  private goneFrom([{ point: a }, { point: b }]: readonly [Landed, Landed]): {
    readonly way: Way;
    readonly parted: number;
  } {
    const toA = this.down.get(a.id) ?? a;
    const toB = this.down.get(b.id) ?? b;
    return {
      way: {
        x: (toA.x + toB.x - a.x - b.x) / 2,
        y: (toA.y + toB.y - a.y - b.y) / 2,
      },
      parted: Math.abs(distanceOf(toA, toB) - distanceOf(a, b)),
    };
  }

  private shiftOf(id: number): Way {
    return this.shifts.get(id) ?? NOWHERE;
  }
}

function distanceOf(a: Way, b: Way): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

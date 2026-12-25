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

/**
 * Keeps an embedded page from scrolling while a pinch on it begins.
 *
 * Until the tab takes the pinch, Chromium scrolls the embedded page with the
 * middle of the two fingers. The middle moves also where they part evenly, for
 * the host tells the second one late. So both are told without the part of
 * their middle's way that the change of their distance accounts for, and once
 * Chromium took them, they stand.
 *
 * What a finger is told short stays so until it lifts. Given back, it would be
 * a move that no finger made: a map would jump, a list would be thrown.
 */
export class EmbedPairHold {
  private down: ReadonlyMap<number, DesktopTouchPoint> = new Map();
  private shifts: ReadonlyMap<number, Way> = new Map();
  private pair: readonly [Landed, Landed] | null = null;

  /** A gesture's first finger is about to land, or its fingers land anew. */
  begin(): void {
    this.down = new Map();
    this.shifts = new Map();
    this.pair = null;
  }

  /** The true places of the fingers that are down. */
  places(): readonly DesktopTouchPoint[] {
    return [...this.down.values()];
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
    if (type === "touchStart") this.pair = this.pairDown();
    else if (this.pair !== null) {
      const isTaken = state === "taken";
      this.shifts = new Map([
        ...this.shifts,
        ...(isTaken ? this.standing(this.pair, before) : this.held(this.pair)),
      ]);
      // If the tab doesn't take them after all, they go on from here.
      if (isTaken) this.pair = this.pairDown();
    }
    const told = points.map((point) => {
      const shift = this.shiftOf(point.id);
      return { ...point, x: point.x - shift.x, y: point.y - shift.y };
    });
    if (type === "touchEnd") this.lift(points);
    if (type === "touchCancel") this.begin();
    return told;
  }

  /** Returns what puts the fingers back for a step Chromium refused. */
  undo(): () => void {
    const { down, shifts, pair } = this;
    return () => {
      this.down = down;
      this.shifts = shifts;
      this.pair = pair;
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
    const [{ point: a }, { point: b }] = pair;
    const toA = this.down.get(a.id) ?? a;
    const toB = this.down.get(b.id) ?? b;
    const way = {
      x: (toA.x + toB.x - a.x - b.x) / 2,
      y: (toA.y + toB.y - a.y - b.y) / 2,
    };
    const parted = Math.abs(distanceOf(toA, toB) - distanceOf(a, b)) / 2;
    const length = Math.hypot(way.x, way.y);
    const share = length > parted ? parted / length : 1;
    return pair.map(({ point, shift }) => [
      point.id,
      { x: shift.x + way.x * share, y: shift.y + way.y * share },
    ]);
  }

  private shiftOf(id: number): Way {
    return this.shifts.get(id) ?? NOWHERE;
  }
}

function distanceOf(a: Way, b: Way): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

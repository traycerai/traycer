import type {
  DesktopTouchEventType,
  DesktopTouchInput,
  DesktopTouchPoint,
} from "./desktop-touch-frames";

/** The tab's own page, or the frame an embedded one is in. */
type TouchPage = string | undefined;

interface Finger {
  readonly place: DesktopTouchPoint;
  /** Where Chromium was last told that it is. */
  readonly told: DesktopTouchPoint;
}

/** Enough for Chromium to count a finger as moved, too little for a page. */
const NUDGE_PX = 0.5;
/** Enough too, for a finger the others are placed by. */
const TINY_NUDGE_PX = 1 / 16;

/**
 * The fingers as Chromium is told of them. In a gesture that scrolls, Chromium
 * keeps the finger that moved last, and at the page's next scroll reports it
 * as down again, unless a finger with its number is. So each gesture's first
 * finger takes that number, and a finger that stays, or is cancelled last, is
 * moved a little before the others go, which makes it the one Chromium keeps.
 *
 * Chromium looks up where in the window only one finger of a step is, the
 * lowest number that changes. It puts the others as far from that one as they
 * are on the page, which is too far in a tab the window draws smaller. So each
 * step changes the lowest number, and tells the others nearer to it.
 */
export class TouchFingers {
  /** The number Chromium keeps, by page. It outlives the viewer's hold. */
  private readonly kept = new Map<TouchPage, number>();
  /** By number, the fingers that are down. */
  private down: ReadonlyMap<number, Finger> = new Map();
  private page: TouchPage = undefined;
  private scale = 1;
  private lastUp: { readonly page: TouchPage; readonly id: number } | null =
    null;
  private hasScrolled = false;

  /** The number for the first finger of a gesture on `page`. */
  first(page: TouchPage): number {
    if (this.lastUp !== null && this.hasScrolled)
      this.kept.set(this.lastUp.page, this.lastUp.id);
    this.lastUp = null;
    this.hasScrolled = false;
    this.page = page;
    return this.kept.get(page) ?? 0;
  }

  /** The size the window draws the page of the next step at. */
  drawnAt(scale: number): void {
    this.scale = scale > 0 && Number.isFinite(scale) ? scale : 1;
  }

  /**
   * Whether a lone finger scrolls the tab's own page, as it does from an
   * embedded one that doesn't scroll. A drag the app makes takes the finger.
   */
  scrollsTab(): boolean {
    return this.down.size === 1 && this.hasScrolled;
  }

  /** A scroll began. With no finger down it is a wheel's. */
  noteScroll(): void {
    if (this.down.size > 0) this.hasScrolled = true;
  }

  /** Takes a step about to be sent, and returns what to send, in order. */
  take(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
  ): readonly DesktopTouchInput[] {
    if (type === "touchStart" || type === "touchMove")
      return [{ type, touchPoints: this.put(type, points) }];
    const { scale } = this;
    const fingers = [...this.down.values()];
    const next = new Map(this.down);
    if (type === "touchCancel" || points.length === 0) next.clear();
    for (const { id } of points) next.delete(id);
    // Without names, Chromium lifts them where it was told that they are.
    const isMisplaced =
      type === "touchEnd" &&
      points.length === 0 &&
      scale !== 1 &&
      fingers.some(({ place, told }) => !isNear(place, told));
    const lifted = isMisplaced ? fingers.map(({ place }) => place) : points;
    const step = { type, touchPoints: nearer(lifted, scale) };
    const last = next.values().next().value ?? fingers[0];
    this.down = next;
    if (last === undefined) return [step];
    if (next.size === 0) this.lastUp = { page: this.page, id: last.place.id };
    if (fingers.length === 1) return [step];
    const told = fingers.map((finger) => finger.told);
    const lowest = scale === 1 ? last.told : lowestOf(told);
    const touchPoints = told.map((point) => {
      if (point === last.told) return { ...point, x: point.x + NUDGE_PX };
      return point === lowest
        ? { ...point, x: point.x + TINY_NUDGE_PX }
        : point;
    });
    return [{ type: "touchMove", touchPoints }, step];
  }

  /** Fingers land or move. Returns where to tell each that the step names. */
  private put(
    type: "touchStart" | "touchMove",
    points: readonly DesktopTouchPoint[],
  ): readonly DesktopTouchPoint[] {
    const { down: before, scale } = this;
    const next = new Map(before);
    for (const point of points)
      next.set(point.id, { place: point, told: point });
    this.down = next;
    if (scale === 1 || next.size === 1) return points;
    // A landing changes each finger it names, a move only those elsewhere.
    if (type === "touchStart") return this.tell(nearer(points, scale));
    if (points.every((point) => isNear(before.get(point.id)?.place, point))) {
      this.down = before;
      return points.map((point) => before.get(point.id)?.told ?? point);
    }
    const places = [...next.values()].map(({ place }) => place);
    const lowest = lowestOf(places);
    const isSame = isNear(before.get(lowest.id)?.told, lowest);
    return this.tell(
      nearer(places, scale).map((point) =>
        isSame && point.id === lowest.id
          ? { ...point, x: point.x + TINY_NUDGE_PX }
          : point,
      ),
    );
  }

  private tell(
    points: readonly DesktopTouchPoint[],
  ): readonly DesktopTouchPoint[] {
    const next = new Map(this.down);
    for (const told of points) {
      const finger = next.get(told.id);
      if (finger !== undefined) next.set(told.id, { ...finger, told });
    }
    this.down = next;
    return points;
  }

  /**
   * As `take` for a finger that lands, but the page hears all of `points` land,
   * after a cancel of those it has.
   */
  landAnew(points: readonly DesktopTouchPoint[]): readonly DesktopTouchInput[] {
    const before = points.filter(({ id }) => this.down.has(id));
    // A drag has taken them already, and Chromium lands all in one step.
    if (before.length === 0) return this.take("touchStart", points);
    return [
      ...this.take("touchCancel", []),
      ...this.take("touchStart", before),
      ...this.take("touchStart", points),
    ];
  }

  /** Returns what puts the fingers back for a step Chromium refused. */
  undo(): () => void {
    const { down, lastUp } = this;
    return () => {
      this.down = down;
      this.lastUp = lastUp;
    };
  }
}

function isNear(
  place: DesktopTouchPoint | undefined,
  { x, y }: DesktopTouchPoint,
): boolean {
  if (place === undefined) return false;
  return Math.hypot(place.x - x, place.y - y) < TINY_NUDGE_PX / 2;
}

function lowestOf(points: readonly DesktopTouchPoint[]): DesktopTouchPoint {
  return points.reduce((lowest, point) =>
    point.id < lowest.id ? point : lowest,
  );
}

function nearer(
  points: readonly DesktopTouchPoint[],
  scale: number,
): readonly DesktopTouchPoint[] {
  if (points.length < 2) return points;
  const { x, y } = lowestOf(points);
  return points.map((point) => ({
    id: point.id,
    x: x + (point.x - x) * scale,
    y: y + (point.y - y) * scale,
  }));
}

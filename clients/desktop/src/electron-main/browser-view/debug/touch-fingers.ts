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

/** Chromium's highest finger number, more than a hand's fingers ever get. */
export const UNUSED_TOUCH_ID = 31;
/** Enough for Chromium to count a finger as moved, too little for a page. */
const NUDGE_PX = 0.5;
/** Enough too, for a finger the others are placed by. */
const TINY_NUDGE_PX = 1 / 16;

/**
 * The fingers as Chromium is told of them. In a gesture that scrolls, Chromium
 * keeps the finger that moved last, and at the page's next scroll reports it
 * as down again, unless a finger with its number is. So each gesture's first
 * finger takes that number. For the same gesture see `beforeLift`.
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
  /** The finger that moved last in this gesture. */
  private moved: { readonly page: TouchPage; readonly id: number } | null =
    null;
  private hasScrolled = false;
  private hasStepped = false;
  private isTaken = false;
  /** By page, a finger it may list although it has lifted. */
  private stale: ReadonlyMap<TouchPage, number> = new Map();

  /** The number for the first finger of a gesture on `page`. */
  first(page: TouchPage): number {
    if (this.moved !== null && (this.hasScrolled || this.isTaken))
      this.kept.set(this.moved.page, this.moved.id);
    this.moved = null;
    this.hasScrolled = false;
    this.hasStepped = false;
    this.isTaken = false;
    this.page = page;
    return this.kept.get(page) ?? 0;
  }

  /**
   * The number for a finger that joins those `taken`: above them where the
   * others are told by the lowest number that changes, or a landing would
   * misplace them. Chromium has none above 31. A finger the page still lists
   * goes first, even below them: only its number's next lift takes it off, and
   * the page's scroll is right again with the next step.
   */
  another(taken: ReadonlySet<number>): number {
    const stale = this.stale.get(this.page);
    if (stale !== undefined && !taken.has(stale)) return stale;
    const above = Math.max(...taken) + 1;
    let number = above < UNUSED_TOUCH_ID ? above : 0;
    while (taken.has(number)) number += 1;
    return number;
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

  /** The tab's own page scrolls, where a scroll can also begin and be refused. */
  noteStep(): void {
    if (this.down.size > 0) this.hasStepped = true;
  }

  /**
   * An embedded page told that Chromium took its fingers. `noteScroll` hears
   * only of the page around it. A busy page can tell it after the lift.
   */
  noteTaken(): void {
    this.isTaken = true;
  }

  /**
   * Whether a scroll of the tab's own page began and scrolls nothing: the style
   * refuses it. Chromium still counts the fingers' speed, and glides at the
   * last lift. Of an embedded page's scroll only its script can tell.
   */
  isRefused(): boolean {
    return this.page === undefined && this.hasScrolled && !this.hasStepped;
  }

  /**
   * The app's own small move of a finger that stays, to send before a lift of
   * `points`, or null.
   *
   * On the tab's own page it is sent only when the finger that moved last lifts,
   * another stays, and Chromium scrolls the page. The lifted finger would come
   * back there while the other goes on.
   *
   * On an embedded page that Chromium may scroll it is sent before every lift
   * that leaves a finger. The fingers are told there at their true places, so a
   * lift misplaces the one that stays, and without the move the page can fly
   * off when that one lifts too.
   *
   * Never send it anywhere else. A page that moves its content itself takes the
   * fingers' speed from their last moves, and a small one just before the lift
   * reads as a stop: its glide is gone. Before a cancel there is no other
   * finger to go on, and an embedded page may hear it only after the tab has
   * zoomed, as a jump.
   */
  beforeLift(
    points: readonly DesktopTouchPoint[],
    mayEmbedScroll: boolean,
  ): DesktopTouchInput | null {
    const lifts = new Set(points.map(({ id }) => id));
    const stays = [...this.down.keys()].find((id) => !lifts.has(id));
    // A lift that names no finger is of all of them.
    if (stays === undefined || lifts.size === 0) return null;
    const isLast = this.moved !== null && lifts.has(this.moved.id);
    if (!mayEmbedScroll && !(this.hasStepped && isLast)) return null;
    // The only one that changes, so Chromium places all fingers by it.
    const touchPoints = [...this.down.values()].map(({ place, told }) =>
      place.id === stays ? { ...place, x: place.x + NUDGE_PX } : told,
    );
    this.moved = { page: this.page, id: stays };
    return { type: "touchMove", touchPoints: this.tell(touchPoints) };
  }

  /** Takes a step about to be sent, and returns it as it is to be sent. */
  take(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
  ): DesktopTouchInput {
    if (type === "touchStart" || type === "touchMove")
      return { type, touchPoints: this.put(type, points) };
    const { scale } = this;
    const fingers = [...this.down.values()];
    const next = new Map(this.down);
    if (type === "touchCancel" || points.length === 0) next.clear();
    for (const { id } of points) next.delete(id);
    const kept = this.kept.get(this.page);
    const hasScrolled =
      this.page === undefined ? this.hasStepped : this.hasScrolled;
    // The scroll to come reports it as down again, from the gesture before.
    if (
      type === "touchEnd" &&
      next.size > 0 &&
      !hasScrolled &&
      !this.isTaken &&
      kept !== undefined &&
      points.some(({ id }) => id === kept)
    )
      this.stale = new Map(this.stale).set(this.page, kept);
    // Without names, Chromium lifts them where it was told that they are.
    const isMisplaced =
      type === "touchEnd" &&
      points.length === 0 &&
      scale !== 1 &&
      fingers.some(({ place, told }) => !isNear(place, told));
    const lifted = isMisplaced ? fingers.map(({ place }) => place) : points;
    this.down = next;
    return { type, touchPoints: nearer(lifted, scale) };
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
    const stale = this.stale.get(this.page);
    if (stale !== undefined && next.has(stale))
      this.stale = new Map(
        [...this.stale].filter(([page]) => page !== this.page),
      );
    if (scale === 1 || next.size === 1) {
      if (type === "touchMove") this.noteMoved(before, points);
      return points;
    }
    // A landing changes each finger it names, a move only those elsewhere.
    if (type === "touchStart") return this.tell(nearer(points, scale));
    if (points.every((point) => isNear(before.get(point.id)?.place, point))) {
      this.down = before;
      return points.map((point) => before.get(point.id)?.told ?? point);
    }
    const places = [...next.values()].map(({ place }) => place);
    const lowest = lowestOf(places);
    const isSame = isNear(before.get(lowest.id)?.told, lowest);
    const touchPoints = nearer(places, scale).map((point) =>
      isSame && point.id === lowest.id
        ? { ...point, x: point.x + TINY_NUDGE_PX }
        : point,
    );
    this.noteMoved(before, touchPoints);
    return this.tell(touchPoints);
  }

  /** Chromium takes a step's fingers by number, without those that stay. */
  private noteMoved(
    before: ReadonlyMap<number, Finger>,
    points: readonly DesktopTouchPoint[],
  ): void {
    const moved = points.filter(({ id, x, y }) => {
      const told = before.get(id)?.told;
      return told === undefined || told.x !== x || told.y !== y;
    });
    if (moved.length > 0)
      this.moved = { page: this.page, id: Math.max(...moved.map((p) => p.id)) };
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
    if (before.length === 0) return [this.take("touchStart", points)];
    return [
      this.take("touchCancel", []),
      this.take("touchStart", before),
      this.take("touchStart", points),
    ];
  }

  /** Returns what puts the fingers back for a step Chromium refused. */
  undo(): () => void {
    const { down, moved, stale } = this;
    return () => {
      this.down = down;
      this.moved = moved;
      this.stale = stale;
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

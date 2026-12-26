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
/** The longest way of two fingers in one step, below the 30 px of a pinch. */
const PAIR_STEP_PX = 24;
/**
 * The longest time between two parts of a swipe. Chromium forgets the way before
 * a pause of 40 ms, and would reckon the glide from the last few parts alone.
 */
const PAIR_STEP_MS = 33;
/** Fingers that send nothing for longer than this rested before they moved. */
const PAIR_REST_MS = 200;
/** In the window, a little past Chromium's 15 from a landing to a scroll. */
const SCROLL_STARTS_PX = 18;
/** In the window, the way after that on which the fingers' true places return. */
const COMES_BACK_PX = 36;
/** In the window, how far a step before a scroll may misplace a finger. */
const MAX_MISPLACED_PX = 10;
/** From this ratio on, Chromium takes a way for one along an axis. */
const AXIS_RATIO = 1.25;

/**
 * The fingers as Chromium is told of them. In a gesture that scrolls, Chromium
 * keeps the finger that moved last, and at the page's next scroll reports it
 * as down again, unless a finger with its number is. So each gesture's first
 * finger takes that number. For the same gesture see `beforeLift`.
 *
 * Chromium looks up where in the window only one finger of a step is, the
 * lowest number that changes. It puts the others as far from that one as they
 * are on the page, which is too far in a tab the window draws smaller. So each
 * step changes the lowest number, and tells the others nearer to it. A lift
 * changes only the finger that leaves. See `take`.
 */
export class TouchFingers {
  /** The number Chromium keeps, by page. It outlives the viewer's hold. */
  private readonly kept = new Map<TouchPage, number>();
  /** By number, the fingers that are down. */
  private down: ReadonlyMap<number, Finger> = new Map();
  /** By number, where each finger that is down landed. */
  private landed: ReadonlyMap<number, DesktopTouchPoint> = new Map();
  /** In the window, the longest way a finger has gone from its landing. */
  private farthest = 0;
  /** The axis a finger that stays is nudged along. */
  private along: "x" | "y" = "x";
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
    this.along = "x";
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

  /** The page of the last gesture's first finger. */
  lastPage(): TouchPage {
    return this.page;
  }

  areDown(): boolean {
    return this.down.size > 0;
  }

  /** Whether Chromium has one finger. A drag or a pinch the app makes takes it. */
  isAlone(): boolean {
    return this.down.size === 1;
  }

  /** A scroll began. With no finger down it is a wheel's. */
  noteScroll(): void {
    if (this.down.size > 0) this.hasScrolled = true;
  }

  /** The tab's own page scrolls, where a scroll can also begin and be refused. */
  noteStep(): void {
    if (this.down.size > 0) this.hasStepped = true;
  }

  /** Whether the tab's own page has scrolled in this gesture. */
  hasTabScrolled(): boolean {
    return this.hasStepped;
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
   * `points`, a little off if the lone finger was told there last: such a move
   * Chromium leaves out. An embedded page that went with the finger has it at
   * the same place, and yet the finger has moved.
   */
  nudged(points: readonly DesktopTouchPoint[]): readonly DesktopTouchPoint[] {
    return points.map((point) => {
      const told = this.down.get(point.id)?.told;
      return told !== undefined &&
        Math.hypot(told.x - point.x, told.y - point.y) < NUDGE_PX
        ? { ...point, x: point.x + NUDGE_PX }
        : point;
    });
  }

  /**
   * The app's own small move of a finger that stays, to send before a lift of
   * `points`, or null when none stays.
   *
   * If the finger that moved last lifts, Chromium reports it as down again at
   * the page's next scroll, while the other goes on. So one that stays moves
   * last. In an embedded page the lift also misplaces that one, and without the
   * move the page can fly off when it lifts too.
   *
   * A page that has the fingers itself (`isThePages`) gets none while Chromium
   * scrolls nothing for them. It takes a finger's speed from the finger's last
   * move, and reads so small a one as a stop: its glide would die at the lift.
   *
   * Never send it before the last lift or a cancel. There is no other finger to
   * go on, and an embedded page may hear it only after the tab has zoomed, as a
   * jump.
   */
  beforeLift(
    points: readonly DesktopTouchPoint[],
    isThePages: boolean,
  ): DesktopTouchInput | null {
    const lifts = new Set(points.map(({ id }) => id));
    const stays = [...this.down.keys()].find((id) => !lifts.has(id));
    // A lift that names no finger is of all of them.
    if (stays === undefined || lifts.size === 0) return null;
    const isScrolled =
      this.hasStepped ||
      this.isTaken ||
      (this.page !== undefined && this.hasScrolled);
    if (isThePages && !isScrolled) return null;
    const fingers = [...this.down.values()];
    const places = fingers.map(({ place }) => place);
    const lowest = lowestOf(places);
    // The lowest number changes too, so that Chromium places all by that one. By
    // another the scroll would jump in a tab the window draws at another size.
    const touchPoints = this.canJump()
      ? nearer(places, this.scale).map((point) => {
          if (point.id === stays) return { ...point, x: point.x + NUDGE_PX };
          return point.id === lowest.id
            ? this.beside(lowest, this.down.get(lowest.id)?.told)
            : point;
        })
      : fingers.map(({ place, told }) =>
          place.id === stays ? { ...place, x: place.x + NUDGE_PX } : told,
        );
    this.noteMoved(this.down, touchPoints);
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
    // Without names, Chromium lifts them where it was told that they are; with
    // two or more, it places higher ones by the lowest unless told nearer.
    const isMisplaced =
      type === "touchEnd" &&
      points.length === 0 &&
      scale !== 1 &&
      (fingers.length > 1 ||
        fingers.some(({ place, told }) => !isNear(place, told)));
    const places = fingers.map(({ place }) => place);
    let lifted = isMisplaced ? places : points;
    // Chromium places those that stay by the finger that leaves, as far from it as
    // they were told. From there the scroll would jump with their next move. They
    // were told by the lowest, so by its place they are right. A page that has the
    // fingers itself hears where they lift.
    if (type === "touchEnd" && next.size > 0 && this.canJump())
      lifted = points.map(({ id }) => ({ ...lowestOf(places), id }));
    this.down = next;
    // The next finger with its number lands somewhere else.
    this.landed = new Map([...this.landed].filter(([id]) => next.has(id)));
    if (next.size === 0) this.farthest = 0;
    return { type, touchPoints: nearer(lifted, scale) };
  }

  /**
   * As `take` for a move of two fingers, in as many steps as it needs. Chromium
   * moves the fingers of a step one after the other, so for a moment the first
   * is ahead by all of its way. A long way passes for a pinch then, and Chromium
   * scrolls the app's window with them until they lift. So it does when a scroll
   * begins the wrong way, as the other finger is misplaced meanwhile in a tab the
   * window draws smaller. An embedded page takes its move whole, and a page that
   * Chromium doesn't scroll for two fingers (`mayScroll`) hears it as it is.
   * `spanMs` is the time since the step before, null when unknown. A slow link's
   * steps are far apart, so they are cut by it too.
   */
  takeInParts(
    points: readonly DesktopTouchPoint[],
    isWhole: boolean,
    mayScroll: boolean,
    spanMs: number | null,
  ): readonly DesktopTouchInput[] {
    const ways = points.map((point) => {
      const { x, y } = this.down.get(point.id)?.place ?? point;
      return { id: point.id, x, y, dx: point.x - x, dy: point.y - y };
    });
    const longest = Math.max(...ways.map(({ dx, dy }) => Math.hypot(dx, dy)));
    const most =
      this.farthest >= SCROLL_STARTS_PX
        ? PAIR_STEP_PX
        : Math.min(PAIR_STEP_PX, MAX_MISPLACED_PX / Math.abs(1 - this.scale));
    const fewest =
      mayScroll && longest > 0 && spanMs !== null && spanMs <= PAIR_REST_MS
        ? Math.ceil(spanMs / PAIR_STEP_MS)
        : 1;
    const count = isWhole ? 1 : Math.max(1, fewest, Math.ceil(longest / most));
    const parts = Array.from({ length: count - 1 }, (_, index) => {
      const share = (index + 1) / count;
      return ways.map(({ id, x, y, dx, dy }) => ({
        id,
        x: x + dx * share,
        y: y + dy * share,
      }));
    });
    return [...parts, points].map((part) =>
      this.take("touchMove", mayScroll ? this.straight(part) : part),
    );
  }

  /**
   * `points` of two fingers that go one way, kept on the axis they go along
   * until Chromium's scroll begins. Chromium compares the second finger with
   * the first one's landing. Beside it, the finger counts as gone sideways, and
   * a scroll that begins with the least way to the side is refused on a page
   * that can't scroll there: the fingers would move nothing until they lift.
   * What was kept from the page then comes back bit by bit, as a page that
   * moves its content itself has to hear where the fingers are.
   */
  private straight(
    points: readonly DesktopTouchPoint[],
  ): readonly DesktopTouchPoint[] {
    this.along = "x";
    const share = (this.farthest - SCROLL_STARTS_PX) / COMES_BACK_PX;
    if (share >= 1) return points;
    const ways = points.map((point) => this.wayOf(point));
    const goApart = ways.some((one) =>
      ways.some((other) => one.x * other.x + one.y * other.y < 0),
    );
    if (goApart) return points;
    const x = ways.reduce((sum, way) => sum + way.x, 0);
    const y = ways.reduce((sum, way) => sum + way.y, 0);
    const isSideways = Math.abs(x) > AXIS_RATIO * Math.abs(y);
    this.along = isSideways ? "x" : "y";
    const across = isSideways ? "y" : "x";
    return points.map((point) => {
      const from = this.landed.get(point.id) ?? point;
      const way = (point[across] - from[across]) * Math.max(0, share);
      return { ...point, [across]: from[across] + way };
    });
  }

  /** As `straight` where a finger joins others. A scroll of theirs goes on as it is. */
  joinStraight(
    points: readonly DesktopTouchPoint[],
  ): readonly DesktopTouchPoint[] {
    if (this.farthest >= SCROLL_STARTS_PX || this.hasScrolled)
      this.farthest = Infinity;
    return this.straight(points);
  }

  private wayOf(point: DesktopTouchPoint): {
    readonly x: number;
    readonly y: number;
  } {
    const from = this.landed.get(point.id) ?? point;
    return { x: point.x - from.x, y: point.y - from.y };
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
    const lands = points.filter(({ id }) => !before.has(id));
    if (lands.length > 0)
      this.landed = new Map([
        ...this.landed,
        ...lands.map((point) => [point.id, point] as const),
      ]);
    const ways = points.map((point) => this.wayOf(point));
    this.farthest = Math.max(
      this.farthest,
      ...ways.map(({ x, y }) => Math.hypot(x, y) * scale),
    );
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
    // A page that keeps its touches may throw by a finger's last move. One that
    // stays is told as before, so that Chromium leaves it out, and only those
    // that move are placed: a move too small to see would read as a stop. A
    // scroll keeps all told by the lowest number, as its lift needs (`take`).
    const placedAnew = this.canJump()
      ? places
      : places.filter((point) => !isNear(before.get(point.id)?.place, point));
    const placed = new Map(
      nearer(placedAnew, scale).map((point) => [
        point.id,
        this.beside(point, before.get(point.id)?.told),
      ]),
    );
    const touchPoints = places.map(
      (point) => placed.get(point.id) ?? before.get(point.id)?.told ?? point,
    );
    for (const [id, finger] of before) {
      if (!placed.has(id)) next.set(id, finger);
    }
    this.noteMoved(before, touchPoints);
    return this.tell(touchPoints);
  }

  /**
   * Whether a scroll goes on that jumps if Chromium misplaces the finger that
   * stays. An embedded page's fingers are told at their true places, whatever
   * size the window draws it at.
   */
  private canJump(): boolean {
    return (
      (this.scale !== 1 || this.page !== undefined) &&
      (this.hasStepped || this.isTaken)
    );
  }

  /** Where to tell a finger that has to change, though it may be at `place` still. */
  private beside(
    place: DesktopTouchPoint,
    told: DesktopTouchPoint | undefined,
  ): DesktopTouchPoint {
    return isNear(told, place)
      ? { ...place, [this.along]: place[this.along] + TINY_NUDGE_PX }
      : place;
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
   * after a cancel of those it has. The last one lands on its own, as fingers do.
   */
  landAnew(points: readonly DesktopTouchPoint[]): readonly DesktopTouchInput[] {
    const held = points.filter(({ id }) => this.down.has(id));
    const before = held.length === points.length ? held.slice(0, -1) : held;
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
    const { down, landed, farthest, moved, stale } = this;
    return () => {
      this.down = down;
      this.landed = landed;
      this.farthest = farthest;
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

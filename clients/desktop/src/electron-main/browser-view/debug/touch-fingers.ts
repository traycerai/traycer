import type {
  DesktopTouchEventType,
  DesktopTouchInput,
  DesktopTouchPoint,
} from "./desktop-touch-frames";

/** The tab's own page, or the frame an embedded one is in. */
type TouchPage = string | undefined;

/** Enough for Chromium to count a finger as moved, too little for a page. */
const NUDGE_PX = 0.5;

/**
 * The fingers as Chromium is told of them. In a gesture that scrolls, Chromium
 * keeps the finger that moved last, and at the page's next scroll reports it
 * as down again, unless a finger with its number is. So each gesture's first
 * finger takes that number, and a finger that stays, or is cancelled last, is
 * moved a little before the others go, which makes it the one Chromium keeps.
 */
export class TouchFingers {
  /** The number Chromium keeps, by page. It outlives the viewer's hold. */
  private readonly kept = new Map<TouchPage, number>();
  /** By number, where each finger was last sent. */
  private down: ReadonlyMap<number, DesktopTouchPoint> = new Map();
  private page: TouchPage = undefined;
  private lastUp: { readonly page: TouchPage; readonly id: number } | null =
    null;
  private hasScrolled = false;
  private hasStepped = false;

  /** The number for the first finger of a gesture on `page`. */
  first(page: TouchPage): number {
    if (this.lastUp !== null && this.hasScrolled)
      this.kept.set(this.lastUp.page, this.lastUp.id);
    this.lastUp = null;
    this.hasScrolled = false;
    this.hasStepped = false;
    this.page = page;
    return this.kept.get(page) ?? 0;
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
   * Whether a scroll of the tab's own page began and scrolls nothing: the style
   * refuses it. Chromium still counts the fingers' speed, and glides at the
   * last lift. Of an embedded page's scroll only its script can tell.
   */
  isRefused(): boolean {
    return this.page === undefined && this.hasScrolled && !this.hasStepped;
  }

  /** Takes a step about to be sent, and returns what to send, in order. */
  take(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
  ): readonly DesktopTouchInput[] {
    const step = { type, touchPoints: points };
    const next = new Map(this.down);
    if (type === "touchStart" || type === "touchMove") {
      for (const point of points) next.set(point.id, point);
      this.down = next;
      return [step];
    }
    if (type === "touchCancel" || points.length === 0) next.clear();
    for (const { id } of points) next.delete(id);
    const fingers = [...this.down.values()];
    const last = next.values().next().value ?? fingers[0];
    this.down = next;
    if (last === undefined) return [step];
    if (next.size === 0) this.lastUp = { page: this.page, id: last.id };
    if (fingers.length === 1) return [step];
    const nudge: DesktopTouchInput = {
      type: "touchMove",
      touchPoints: fingers.map((finger) =>
        finger === last ? { ...finger, x: finger.x + NUDGE_PX } : finger,
      ),
    };
    return [nudge, step];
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

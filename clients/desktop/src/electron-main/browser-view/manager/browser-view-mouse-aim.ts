import type { MouseInputEvent, Point } from "electron";

/** How far, in DIPs, a point may be from where the old placement would put it. */
const AIM_SLACK = 3;

type MouseButton = NonNullable<MouseInputEvent["button"]>;

const HELD_BUTTON = {
  left: "leftbuttondown",
  middle: "middlebuttondown",
  right: "rightbuttondown",
} as const satisfies Record<MouseButton, string>;

/** The page's box: how much phone density enlarges it, and the page's own size. */
interface PageLayout {
  readonly scale: number;
  readonly width: number;
  readonly height: number;
}

/** Where the window draws the page, which maps a point on the screen into it. */
interface PagePlacement {
  readonly scale: number;
  /** How much the window squeezes the page to fit its pane. */
  readonly squeeze: number;
  /** The page's corner on the screen, by the last move over it or the window's report. */
  readonly corner: Point | null;
}

/**
 * Keeps the person's press on what they see while the guest's box changes
 * scale or size. The box and the page change one after the other, and Chromium
 * places the mouse by the last frame the window drew, so for a moment a press
 * or a release carries the old placement's point. Such an event is stopped and
 * sent once at the point under the pointer.
 */
export class BrowserViewMouseAim {
  private layout: PageLayout | null = null;
  private placed: PagePlacement = { scale: 1, squeeze: 1, corner: null };
  /** The placement before the last change, until an event arrives at the new one. */
  private previous: PagePlacement | null = null;
  private isChanging = false;
  /** The corner by the window's last report. */
  private drawnCorner: Point | null = null;
  private held: MouseInputEvent[] = [];
  /** The press was sent from here, so its release is too. */
  private hasSentPress = false;
  /** The press was dropped, so its release is too. */
  private hasDroppedPress = false;
  private isSending = false;

  constructor(
    private readonly send: (mouse: MouseInputEvent) => void,
    /** The person pressed, and the page will not hear of it. */
    private readonly onPressDropped: () => void,
  ) {}

  /**
   * How the window draws the page now, with no corner while it shows none.
   * The corner counts only when the page has moved: no event has shown the new
   * place yet. Else the corner an event showed stands, which is Chromium's own.
   */
  noteDrawn(corner: Point | null, squeeze: number): void {
    const hasMoved =
      corner === null ||
      this.drawnCorner === null ||
      !isNear(corner, this.drawnCorner);
    this.placed = {
      ...this.placed,
      squeeze,
      corner: hasMoved ? corner : this.placed.corner,
    };
    this.drawnCorner = corner;
  }

  /**
   * The page is about to get `layout`. `holdsResize` when a size change alone
   * holds presses too: another device has the tab before or after it.
   */
  beginChange(layout: PageLayout, holdsResize: boolean): void {
    const isResize =
      this.layout?.width !== layout.width ||
      this.layout.height !== layout.height;
    this.layout = layout;
    if (layout.scale === this.placed.scale && !(holdsResize && isResize))
      return;
    this.previous = this.placed;
    this.placed = { ...this.placed, scale: layout.scale };
    this.isChanging = true;
  }

  /**
   * `hasLanded` when the page and its box have the new layout. After a failure
   * nothing says which one the page has, and with no corner known no point can
   * be told, so a press that was held is dropped. A release held before it
   * still goes: the page has its press.
   */
  endChange(hasLanded: boolean): void {
    this.isChanging = false;
    const held = this.held.splice(0);
    const press = held.findIndex((mouse) => mouse.type === "mouseDown");
    const isDropped =
      press !== -1 && !(hasLanded && this.placed.corner !== null);
    for (const mouse of isDropped ? held.slice(0, press) : held)
      this.sendAimed(mouse);
    if (!isDropped) return;
    this.hasDroppedPress = held.at(-1)?.type === "mouseDown";
    this.onPressDropped();
  }

  /** The page's corner and squeeze, for telling where on the screen it is. */
  placement(): { readonly corner: Point; readonly squeeze: number } | null {
    const { corner, squeeze } = this.placed;
    return corner === null ? null : { corner, squeeze };
  }

  /** Learns where the page is from an event that shows it. */
  locate(mouse: MouseInputEvent): void {
    if (this.isChanging || this.isStale(mouse)) return;
    this.previous = null;
    const { globalX, globalY } = mouse;
    if (globalX === undefined || globalY === undefined) return;
    const { scale, squeeze, corner: known } = this.placed;
    const corner = {
      x: globalX - (mouse.x / scale) * squeeze,
      y: globalY - (mouse.y / scale) * squeeze,
    };
    // The page moved since the report, so the next one counts even if the page
    // is back where that report had it.
    if (known !== null && !isNear(corner, known)) this.drawnCorner = null;
    this.placed = { ...this.placed, corner };
  }

  /** Whether the release to come belongs to a press this has taken. */
  hasPress(): boolean {
    return this.hasSentPress || this.hasDroppedPress || this.held.length > 0;
  }

  /** Whether the person's press or release goes on from here, not as it is. */
  takeButton(mouse: MouseInputEvent): boolean {
    if (this.isSending) return false;
    const isDropped = this.hasDroppedPress && mouse.type === "mouseUp";
    this.hasDroppedPress = false;
    if (isDropped) return true;
    if (this.isChanging) {
      this.held.push(mouse);
      return true;
    }
    // A new press: the last one's release may have gone elsewhere.
    if (mouse.type === "mouseDown") this.hasSentPress = false;
    if (!this.hasSentPress && !this.isStale(mouse)) return false;
    this.sendAimed(mouse);
    return true;
  }

  private isStale(mouse: MouseInputEvent): boolean {
    if (this.previous === null) return false;
    const at = pointIn(this.placed, mouse);
    // A tab whose old corner nobody saw is taken to have stayed in place.
    const old = pointIn(
      { ...this.previous, corner: this.previous.corner ?? this.placed.corner },
      mouse,
    );
    return (
      at !== null &&
      old !== null &&
      isNear(old, mouse) &&
      distance(old, mouse) < distance(at, mouse)
    );
  }

  private sendAimed(mouse: MouseInputEvent): void {
    const at = pointIn(this.placed, mouse);
    this.hasSentPress = mouse.type === "mouseDown";
    this.isSending = true;
    try {
      this.send({
        ...mouse,
        x: Math.round((at ?? mouse).x),
        y: Math.round((at ?? mouse).y),
        modifiers: [
          ...(mouse.modifiers ?? []),
          ...(this.hasSentPress ? [HELD_BUTTON[mouse.button ?? "left"]] : []),
        ],
      });
    } finally {
      this.isSending = false;
    }
  }
}

/** The point under the pointer, as an event of a page drawn at `placement` has it. */
function pointIn(
  placement: PagePlacement,
  { globalX, globalY }: MouseInputEvent,
): Point | null {
  const { corner, squeeze, scale } = placement;
  if (corner === null || globalX === undefined || globalY === undefined)
    return null;
  return {
    x: ((globalX - corner.x) / squeeze) * scale,
    y: ((globalY - corner.y) / squeeze) * scale,
  };
}

function isNear(a: Point, b: Point): boolean {
  return distance(a, b) <= AIM_SLACK;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

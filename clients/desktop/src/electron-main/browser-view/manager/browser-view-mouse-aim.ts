import type { MouseInputEvent, Point } from "electron";

/** How far, in DIPs, a point may be from where the old placement would put it. */
const AIM_SLACK = 3;

type MouseButton = NonNullable<MouseInputEvent["button"]>;

const HELD_BUTTON = {
  left: "leftbuttondown",
  middle: "middlebuttondown",
  right: "rightbuttondown",
} as const satisfies Record<MouseButton, string>;

/** The page's box: its own pixels for each of the page's, and the page's size. */
interface PageLayout {
  readonly scale: number;
  readonly width: number;
  readonly height: number;
}

/** Where the window draws the page, which maps a point on the screen into it. */
interface PagePlacement {
  readonly scale: number;
  /** Screen pixels the window draws for each of the page's. */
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
  private held: MouseInputEvent[] = [];
  /** The buttons whose press was sent from here, so their release is too. */
  private readonly sentButtons = new Set<MouseButton>();
  /** The buttons whose press was dropped, so their release is too. */
  private readonly droppedButtons = new Set<MouseButton>();
  private isSending = false;

  constructor(
    private readonly send: (mouse: MouseInputEvent) => void,
    /** The person pressed, and the page will not hear of it. */
    private readonly onPressDropped: () => void,
  ) {}

  /**
   * How the window draws the page now, with no corner while it shows none.
   * A corner that is near the known one leaves that standing: an event may have
   * shown it, and those are Chromium's own.
   */
  noteDrawn(corner: Point | null, squeeze: number): void {
    const { corner: known } = this.placed;
    const isInPlace =
      corner !== null && known !== null && isNear(corner, known);
    this.placed = {
      ...this.placed,
      squeeze,
      corner: isInPlace ? known : corner,
    };
  }

  /**
   * The page is about to get `layout`. `holdsPresses` when another device has
   * the tab before or after the change.
   */
  beginChange(layout: PageLayout, holdsPresses: boolean): void {
    const isChange =
      layout.scale !== this.placed.scale ||
      this.layout?.width !== layout.width ||
      this.layout.height !== layout.height;
    this.layout = layout;
    if (holdsPresses && isChange) {
      this.previous = this.placed;
      this.isChanging = true;
    }
    this.placed = { ...this.placed, scale: layout.scale };
  }

  /**
   * `hasLanded` when the page and its box have the new layout. After a failure
   * nothing says which one the page has, and with no corner known no point can
   * be told, so a press that was held is dropped. The release of a button the
   * page has the press of still goes.
   */
  endChange(hasLanded: boolean): void {
    this.isChanging = false;
    const canPlace = hasLanded && this.placed.corner !== null;
    let hasDropped = false;
    for (const mouse of this.held.splice(0)) {
      if (this.takeDroppedRelease(mouse)) continue;
      if (mouse.type === "mouseDown" && !canPlace) {
        this.droppedButtons.add(buttonOf(mouse));
        hasDropped = true;
      } else this.sendAimed(mouse);
    }
    if (hasDropped) this.onPressDropped();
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
    const { scale, squeeze } = this.placed;
    const corner = {
      x: globalX - (mouse.x / scale) * squeeze,
      y: globalY - (mouse.y / scale) * squeeze,
    };
    this.placed = { ...this.placed, corner };
  }

  /** Whether this has taken a press or release of the button of `mouse`. */
  hasTaken(mouse: MouseInputEvent): boolean {
    const button = buttonOf(mouse);
    return (
      this.sentButtons.has(button) ||
      this.droppedButtons.has(button) ||
      this.held.some((held) => buttonOf(held) === button)
    );
  }

  /** Someone else presses the button, so its next release is theirs. */
  forgetPress(mouse: MouseInputEvent): void {
    // A press sent from here comes by again, maybe with the pointer moved on.
    if (this.isSending) return;
    const button = buttonOf(mouse);
    this.sentButtons.delete(button);
    this.droppedButtons.delete(button);
  }

  /** Whether the person's press or release goes on from here, not as it is. */
  takeButton(mouse: MouseInputEvent): boolean {
    if (this.isSending) return false;
    if (this.takeDroppedRelease(mouse)) return true;
    const button = buttonOf(mouse);
    // A new press: the last one's release may have gone elsewhere.
    if (mouse.type === "mouseDown") this.sentButtons.delete(button);
    if (this.isChanging) {
      this.held.push(mouse);
      return true;
    }
    if (!this.sentButtons.has(button) && !this.isStale(mouse)) return false;
    this.sendAimed(mouse);
    return true;
  }

  /**
   * Whether `mouse` is the release of a dropped press. Any event of a button
   * ends what is remembered of its dropped press.
   */
  private takeDroppedRelease(mouse: MouseInputEvent): boolean {
    return (
      this.droppedButtons.delete(buttonOf(mouse)) && mouse.type === "mouseUp"
    );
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
    const button = buttonOf(mouse);
    const isPress = mouse.type === "mouseDown";
    if (isPress) this.sentButtons.add(button);
    else this.sentButtons.delete(button);
    this.isSending = true;
    try {
      this.send({
        ...mouse,
        x: Math.round((at ?? mouse).x),
        y: Math.round((at ?? mouse).y),
        modifiers: [
          ...(mouse.modifiers ?? []),
          ...(isPress ? [HELD_BUTTON[button]] : []),
        ],
      });
    } finally {
      this.isSending = false;
    }
  }
}

function buttonOf(mouse: MouseInputEvent): MouseButton {
  return mouse.button ?? "left";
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

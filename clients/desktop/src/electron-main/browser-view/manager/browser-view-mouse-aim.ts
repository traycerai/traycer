import type { MouseInputEvent, Point } from "electron";

/** How far, in DIPs, a point may be from where the old placement would put it. */
const AIM_SLACK = 3;

export type MouseButton = NonNullable<MouseInputEvent["button"]>;

/** Someone else is an agent or a remote viewer. */
export type MouseSender = "person" | "other";

/**
 * The page got the press as it was, or gets it after the change, or got it
 * aimed from here, or never gets it.
 */
type PressOutcome = "passed" | "held" | "sent" | "dropped";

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
  /** What became of the person's presses, until their release. */
  private readonly presses = new Map<MouseButton, PressOutcome>();
  /** The buttons someone else has down. */
  private readonly othersButtons = new Set<MouseButton>();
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
   * `hasLanded` when the page and its box have the new layout. A refused change
   * does not end here: the one that brings the old layout back does. When that
   * fails too, nothing says which layout the page has, and with no corner known
   * no point can be told, so a press that was held is dropped.
   */
  endChange(hasLanded: boolean): void {
    this.isChanging = false;
    this.settleHeld(hasLanded && this.placed.corner !== null);
  }

  /** The page a held click was made on is gone, and the click goes with it. */
  forgetHeld(): void {
    this.settleHeld(false);
  }

  /** The release of a button the page has the press of goes in any case. */
  private settleHeld(sendsPresses: boolean): void {
    let hasDropped = false;
    for (const mouse of this.held.splice(0)) {
      if (this.takeDroppedRelease(mouse)) continue;
      if (mouse.type === "mouseDown" && !sendsPresses) {
        this.presses.set(buttonOf(mouse), "dropped");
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

  /**
   * Who sent `mouse`. `isPersons` when the event itself tells. The person's
   * release does not when the pointer has moved on: it is theirs while nobody
   * else has the button down.
   */
  senderOf(mouse: MouseInputEvent, isPersons: boolean): MouseSender {
    // An event sent from here comes by again, maybe with the pointer moved on.
    if (this.isSending) return "person";
    const button = buttonOf(mouse);
    if (isPersons) {
      // With no press of theirs known, the one still open was theirs after all.
      if (mouse.type === "mouseUp" && !this.presses.has(button))
        this.othersButtons.delete(button);
      return "person";
    }
    if (mouse.type === "mouseDown") this.othersButtons.add(button);
    if (mouse.type !== "mouseUp" || this.othersButtons.delete(button))
      return "other";
    return this.presses.has(button) ? "person" : "other";
  }

  /** Whether the person's press or release goes on from here, not as it is. */
  takeButton(mouse: MouseInputEvent): boolean {
    if (this.isSending) return false;
    if (this.takeDroppedRelease(mouse)) return true;
    const button = buttonOf(mouse);
    const isPress = mouse.type === "mouseDown";
    const isSentRelease = !isPress && this.presses.get(button) === "sent";
    if (isPress) this.presses.set(button, this.isChanging ? "held" : "passed");
    else this.presses.delete(button);
    if (this.isChanging) {
      this.held.push(mouse);
      return true;
    }
    if (!isSentRelease && !this.isStale(mouse)) return false;
    this.sendAimed(mouse);
    return true;
  }

  /**
   * Whether `mouse` is the release of a dropped press. Any event of a button
   * ends what is remembered of its dropped press.
   */
  private takeDroppedRelease(mouse: MouseInputEvent): boolean {
    const button = buttonOf(mouse);
    if (this.presses.get(button) !== "dropped") return false;
    this.presses.delete(button);
    return mouse.type === "mouseUp";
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
    if (isPress) this.presses.set(button, "sent");
    else this.presses.delete(button);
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

export function buttonOf(mouse: MouseInputEvent): MouseButton {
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

import type { MouseInputEvent, Point } from "electron";

/** How far, in DIPs, a point may be from where the old scale would put it. */
const AIM_SLACK = 3;

type MouseButton = NonNullable<MouseInputEvent["button"]>;

const HELD_BUTTON = {
  left: "leftbuttondown",
  middle: "middlebuttondown",
  right: "rightbuttondown",
} as const satisfies Record<MouseButton, string>;

/**
 * Keeps the person's press on what they see while the guest's box changes
 * scale. The box and the page change one after the other, and Chromium places
 * the mouse by the last frame the window drew, so for a moment a press carries
 * the old scale's point. Such a press is stopped and sent once, with its
 * release, at the point under the pointer.
 */
export class BrowserViewMouseAim {
  private scale = 1;
  /** The scale before the last change, until an event arrives at the new one. */
  private previousScale: number | null = null;
  private isChanging = false;
  /** How much the window squeezes the page to fit its pane. */
  private squeeze = 1;
  /** Where the page's corner is on the screen, by the last move over it, or a first press. */
  private corner: Point | null = null;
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

  noteSqueeze(squeeze: number): void {
    this.squeeze = squeeze;
  }

  beginScale(scale: number): void {
    if (scale === this.scale) return;
    this.previousScale = this.scale;
    this.scale = scale;
    this.isChanging = true;
  }

  /**
   * `hasLanded` when the page and its box have the new scale. After a failure
   * nothing says which scale the page has, and with no corner known no point
   * can be told, so a press that was held is dropped. A release held before
   * it still goes: the page has its press.
   */
  endScale(hasLanded: boolean): void {
    this.isChanging = false;
    const held = this.held.splice(0);
    const press = held.findIndex((mouse) => mouse.type === "mouseDown");
    const isDropped = press !== -1 && !(hasLanded && this.corner !== null);
    for (const mouse of isDropped ? held.slice(0, press) : held)
      this.sendAimed(mouse);
    if (!isDropped) return;
    this.hasDroppedPress = held.at(-1)?.type === "mouseDown";
    this.onPressDropped();
  }

  /** The page's corner and squeeze, for telling where on the screen it is. */
  placement(): { readonly corner: Point; readonly squeeze: number } | null {
    return this.corner === null
      ? null
      : { corner: this.corner, squeeze: this.squeeze };
  }

  /** Learns where the page is from an event that shows it. */
  locate(mouse: MouseInputEvent): void {
    if (this.isChanging || this.isStale(mouse)) return;
    this.previousScale = null;
    const { globalX, globalY } = mouse;
    if (globalX === undefined || globalY === undefined) return;
    this.corner = {
      x: globalX - (mouse.x / this.scale) * this.squeeze,
      y: globalY - (mouse.y / this.scale) * this.squeeze,
    };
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
    const at = this.pagePoint(mouse);
    if (at === null || this.previousScale === null) return false;
    const fromOld = distance(mouse, at, this.previousScale);
    return fromOld <= AIM_SLACK && fromOld < distance(mouse, at, this.scale);
  }

  private sendAimed(mouse: MouseInputEvent): void {
    const at = this.pagePoint(mouse);
    this.hasSentPress = mouse.type === "mouseDown";
    this.isSending = true;
    try {
      this.send({
        ...mouse,
        x: at === null ? mouse.x : Math.round(at.x * this.scale),
        y: at === null ? mouse.y : Math.round(at.y * this.scale),
        modifiers: [
          ...(mouse.modifiers ?? []),
          ...(this.hasSentPress ? [HELD_BUTTON[mouse.button ?? "left"]] : []),
        ],
      });
    } finally {
      this.isSending = false;
    }
  }

  /** The point under the pointer, in the page's own unenlarged pixels. */
  private pagePoint(mouse: MouseInputEvent): Point | null {
    const { globalX, globalY } = mouse;
    if (
      this.corner === null ||
      globalX === undefined ||
      globalY === undefined
    ) {
      return null;
    }
    return {
      x: (globalX - this.corner.x) / this.squeeze,
      y: (globalY - this.corner.y) / this.squeeze,
    };
  }
}

function distance(mouse: MouseInputEvent, at: Point, scale: number): number {
  return Math.hypot(mouse.x - at.x * scale, mouse.y - at.y * scale);
}

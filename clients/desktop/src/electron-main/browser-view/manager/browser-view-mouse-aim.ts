import type { MouseInputEvent, Point } from "electron";

/** How far, in DIPs, a point may be from where the old placement would put it. */
const AIM_SLACK = 3;

/** What a page says of an older press answers nothing. */
const REPORT_LIMIT_MS = 4_000;

/** How far apart a page and main may read the time of the same moment. */
const CLOCK_SLACK_MS = 20;

export type MouseButton = NonNullable<MouseInputEvent["button"]>;

/** Someone else is an agent or a remote viewer. */
export type MouseSender = "person" | "other";

/**
 * The page got the press as it was, or gets it if the window's own page says it
 * is this one's, or gets it after the change, or got it aimed from here, or
 * never gets it.
 */
type PressOutcome = "passed" | "asked" | "held" | "sent" | "dropped";

/** One press of the person's, until its release. */
interface Press {
  outcome: PressOutcome;
  /** Its place among all that was heard: a time can be that of two events. */
  readonly turn: number;
  /** Where it is on the page, in the page's own pixels; null when not known. */
  point: Point | null;
  /** A page embedded in the tab's has it or is to get it, in its own process. */
  isInFrame: boolean;
  /** Settles once it is no longer "asked". */
  readonly answered: Promise<void>;
}

/** A press of the person's that went to the tab's own page. */
interface PassedPress {
  readonly mouse: MouseInputEvent;
  readonly press: Press;
  readonly heardAt: number;
  /** Where that page heard it, in its own pixels. */
  readonly point: Point;
  release: HeldMouse | null;
}

/** The person's press or release, on its way to the page from here. */
interface HeldMouse {
  readonly mouse: MouseInputEvent;
  /** The press itself, or the one a release ends; null when none was seen. */
  readonly press: Press | null;
  readonly turn: number;
}

export interface AimedMouse {
  /** The event at the point under the pointer. */
  readonly mouse: MouseInputEvent;
  /** That point in the page's own pixels; null when not known. */
  readonly point: Point | null;
  readonly press: Readonly<Press> | null;
  /** False once the page changes again or a press is dropped. */
  readonly isDue: () => boolean;
  /** Called right before the event goes out. */
  readonly onSend: (isInFrame: boolean) => void;
}

/** Instead of a point of the window's page, for when the tab's place is not known. */
const OFF_PAGE: Point = { x: -1, y: -1 };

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
interface PagePlacement extends PageLayout {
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
 * sent once at the point under the pointer. What the person presses or releases
 * while one is on its way waits behind it.
 */
export class BrowserViewMouseAim {
  private placed: PagePlacement = {
    scale: 1,
    width: 0,
    height: 0,
    squeeze: 1,
    corner: null,
  };
  /** The placement before the last change, until an event arrives at the new one. */
  private previous: PagePlacement | null = null;
  private isChanging = false;
  /** Changes so far: a point worked out before the latest is an old one. */
  private changes = 0;
  private held: HeldMouse[] = [];
  private isDelivering = false;
  private delivery: Promise<void> = Promise.resolve();
  private readonly presses = new Map<MouseButton, Press>();
  /** The latest ones, which the page may still say were an embedded page's. */
  private passed: PassedPress[] = [];
  /** The turn of the last press of each button that an embedded page got. */
  private readonly framePressTurns = new Map<MouseButton, number>();
  private lastTurn = 0;
  /** The buttons someone else has down, and whether that is known or guessed. */
  private readonly othersButtons = new Map<MouseButton, "known" | "guessed">();
  /** The event sent from here that has yet to come by again. */
  private expected: {
    readonly mouse: MouseInputEvent;
    readonly isInFrame: boolean;
    readonly onHeard: () => void;
  } | null = null;

  constructor(
    /** False when the event was not due any more. Rejects when it cannot go. */
    private readonly send: (aimed: AimedMouse) => Promise<boolean>,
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
      layout.width !== this.placed.width ||
      layout.height !== this.placed.height;
    if (holdsPresses && isChange) {
      this.previous = this.placed;
      this.isChanging = true;
      this.changes += 1;
    }
    this.placed = { ...this.placed, ...layout };
  }

  /**
   * `hasLanded` when the page and its box have the new layout. A refused change
   * does not end here: the one that brings the old layout back does. When that
   * fails too, nothing says which layout the page has, and with no corner known
   * no point can be told, so a press that was held is dropped, and later ones
   * stay where Chromium puts them.
   */
  endChange(hasLanded: boolean): void {
    this.isChanging = false;
    if (!hasLanded) this.previous = null;
    if (!hasLanded || this.placed.corner === null) this.dropHeld();
    void this.deliver();
  }

  /** The page a held click was made on is gone, and the click goes with it. */
  dropHeld(): void {
    let hasDropped = false;
    for (const { press } of this.held) {
      if (press?.outcome !== "held" && press?.outcome !== "asked") continue;
      // One still asked about may not be the page's at all.
      hasDropped ||= press.outcome === "held";
      press.outcome = "dropped";
    }
    if (hasDropped) this.onPressDropped();
  }

  /**
   * Sends what is held, one after the other, until the page changes again.
   * Resolves when that is done.
   */
  deliver(): Promise<void> {
    if (!this.isDelivering) this.delivery = this.deliverHeld();
    return this.delivery;
  }

  private async deliverHeld(): Promise<void> {
    this.isDelivering = true;
    while (!this.isChanging && this.held.length > 0) {
      const next = this.held[0];
      if (next.press?.outcome === "asked") {
        await next.press.answered;
        continue;
      }
      const { mouse, press } = next;
      // An embedded page has got a later press of the button.
      if (
        press?.outcome === "held" &&
        (this.framePressTurns.get(buttonOf(mouse)) ?? 0) > press.turn
      )
        press.outcome = "dropped";
      if (press?.outcome === "dropped" || (await this.sendAimed(next)))
        this.held = this.held.filter((held) => held !== next);
    }
    this.isDelivering = false;
  }

  /** The page's corner and squeeze, for telling where on the screen it is. */
  placement(): { readonly corner: Point; readonly squeeze: number } | null {
    const { corner, squeeze } = this.placed;
    return corner === null ? null : { corner, squeeze };
  }

  /** Learns where the page is from an event that shows it. */
  locate(mouse: MouseInputEvent): void {
    if (this.isChanging || this.isStale(mouse) || this.mayBeInFrame()) return;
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
   * Whether an embedded page may be hearing the mouse, from its own corner: it
   * does from a press there until the release. One on its way may be for it.
   */
  private mayBeInFrame(): boolean {
    return (
      this.held.length > 0 ||
      Array.from(this.presses.values()).some(({ isInFrame }) => isInFrame)
    );
  }

  /** Whether `mouse` is the event sent from here, which comes by once more. */
  takeOwn(mouse: MouseInputEvent): boolean {
    if (this.expected === null) return false;
    const { mouse: sent, isInFrame, onHeard } = this.expected;
    if (
      sent.type !== mouse.type ||
      buttonOf(sent) !== buttonOf(mouse) ||
      // Chromium scales a point in an embedded page by zooms not known here.
      (!isInFrame && distance(sent, mouse) >= 1)
    )
      return false;
    this.expected = null;
    onHeard();
    return true;
  }

  /**
   * Who sent `mouse`: `known` for a press whose sender is certain, or else
   * whoever `isAtPointer` points to. The person's release is not at the pointer
   * when that has moved on: it is theirs while nobody else has the button down.
   */
  senderOf(
    mouse: MouseInputEvent,
    known: MouseSender | null,
    isAtPointer: boolean,
  ): MouseSender {
    const button = buttonOf(mouse);
    if (known === "other") {
      this.othersButtons.set(button, "known");
      return "other";
    }
    if (
      mouse.type === "mouseUp" &&
      !this.presses.has(button) &&
      this.othersButtons.get(button) === "known"
    ) {
      this.othersButtons.delete(button);
      return "other";
    }
    if (known === "person" || isAtPointer) {
      // With no press of theirs known, the one still open was theirs after all.
      if (mouse.type === "mouseUp" && !this.presses.has(button))
        this.othersButtons.delete(button);
      return "person";
    }
    if (mouse.type === "mouseDown") this.othersButtons.set(button, "guessed");
    if (mouse.type !== "mouseUp" || this.othersButtons.delete(button))
      return "other";
    return this.presses.has(button) ? "person" : "other";
  }

  /**
   * Whether the person's press or release goes on from here, not as it is.
   * `isEnlarged` while Chromium would miss an embedded page under the pointer.
   */
  takeButton(mouse: MouseInputEvent, isEnlarged: boolean): boolean {
    const waits = this.isChanging || this.isDelivering || this.isStale(mouse);
    if (mouse.type === "mouseUp") return this.takeRelease(mouse, waits);
    const isHeld = waits || isEnlarged;
    const at = pointIn(this.placed, mouse);
    const press: Press = {
      outcome: isHeld ? "held" : "passed",
      turn: this.nextTurn(),
      point: this.pagePoint(mouse),
      // An event over an embedded page counts from that page's corner.
      isInFrame: !isHeld && at !== null && !isNear(at, mouse),
      answered: Promise.resolve(),
    };
    this.presses.set(buttonOf(mouse), press);
    if (isHeld) this.hold({ mouse, press, turn: press.turn });
    else if (press.isInFrame)
      this.framePressTurns.set(buttonOf(mouse), press.turn);
    else this.notePassed(mouse, press);
    return isHeld;
  }

  private notePassed(mouse: MouseInputEvent, press: Press): void {
    const heardAt = Date.now();
    this.passed = this.passed.filter(
      (one) => heardAt - one.heardAt < REPORT_LIMIT_MS,
    );
    const { scale } = this.placed;
    const point = { x: mouse.x / scale, y: mouse.y / scale };
    this.passed.push({ mouse, press, heardAt, point, release: null });
  }

  /**
   * The tab's page got a press on an element that holds an embedded page, and
   * has let nobody act on it. When it is the person's, the embedded page gets
   * it, and then its release: one that page heard before had no press, and
   * makes no click. One that a later press there has overtaken is dropped.
   * False when no such press is known.
   */
  takeMisrouted(button: MouseButton, pressedAt: number, point: Point): boolean {
    const passed = pressMadeAt(
      this.passed.filter(
        (one) => buttonOf(one.mouse) === button && isNear(one.point, point),
      ),
      pressedAt,
    );
    if (passed === null) return false;
    this.passed.splice(this.passed.indexOf(passed), 1);
    const { mouse, press, release } = passed;
    press.outcome = "held";
    press.isInFrame = true;
    this.insertHeld({ mouse, press, turn: press.turn });
    if (release !== null) {
      // Again even when it is on its way: that one goes ahead of its press.
      this.held = this.held.filter((held) => held !== release);
      this.insertHeld({ ...release });
    }
    void this.deliver();
    return true;
  }

  /**
   * The person pressed at a point of this page, and the window's own page got
   * it: Chromium takes one there while the page's box changes. It waits in its
   * turn for `ask` to tell whether the page was meant.
   */
  takeWindowPress(mouse: MouseInputEvent, ask: () => Promise<boolean>): void {
    const button = buttonOf(mouse);
    // The one before has ended, wherever its release went.
    this.presses.delete(button);
    if (!this.isOnPage(mouse)) return;
    const press: Press = {
      outcome: "asked",
      turn: this.nextTurn(),
      point: this.pagePoint(mouse),
      isInFrame: false,
      answered: ask().then((isMeant) => {
        if (press.outcome === "asked")
          press.outcome = isMeant ? "held" : "dropped";
        if (!isMeant && this.presses.get(button) === press)
          this.presses.delete(button);
      }),
    };
    this.presses.set(button, press);
    this.hold({
      mouse: { ...mouse, ...OFF_PAGE },
      press,
      turn: press.turn,
    });
  }

  /** The window's own page got the release of a press that is this page's. */
  takeWindowRelease(mouse: MouseInputEvent): void {
    const button = buttonOf(mouse);
    const press = this.presses.get(button);
    if (press === undefined) return;
    this.presses.delete(button);
    if (press.outcome === "dropped") return;
    const release = {
      mouse: { ...mouse, ...OFF_PAGE },
      press,
      turn: this.nextTurn(),
    };
    this.noteReleased(release);
    this.hold(release);
  }

  private takeRelease(mouse: MouseInputEvent, waits: boolean): boolean {
    const button = buttonOf(mouse);
    const press = this.presses.get(button) ?? null;
    this.presses.delete(button);
    if (press?.outcome === "dropped") return true;
    const turn = this.nextTurn();
    if (press === null || press.outcome === "passed") {
      // Chromium takes the release to the embedded page that has the press.
      if (!waits || press?.isInFrame === true) {
        this.noteReleased({ mouse, press, turn });
        return false;
      }
    }
    // Once a layout was lost the window may draw the page elsewhere, and the
    // event's own point is the right one. In an embedded page it is not: there
    // it counts from that page's corner.
    const isPlaced = this.placed.width > 0 || press?.isInFrame === true;
    const release = {
      mouse: isPlaced
        ? mouse
        : { ...mouse, globalX: undefined, globalY: undefined },
      press,
      turn,
    };
    this.noteReleased(release);
    this.hold(release);
    return true;
  }

  private noteReleased(release: HeldMouse): void {
    const passed = this.passed.find((one) => one.press === release.press);
    if (passed !== undefined) passed.release = release;
  }

  private nextTurn(): number {
    this.lastTurn += 1;
    return this.lastTurn;
  }

  /** Puts what was reported late ahead of all that was heard after it. */
  private insertHeld(late: HeldMouse): void {
    const next = this.held.findIndex(({ turn }) => turn > late.turn);
    this.held.splice(next === -1 ? this.held.length : next, 0, late);
  }

  private hold(held: HeldMouse): void {
    this.held.push(held);
    void this.deliver();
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

  /** Whether `mouse` is on the page, where it is now or was before the change. */
  private isOnPage(mouse: MouseInputEvent): boolean {
    return [this.placed, this.previous].some((placement) => {
      // No size is known after a layout was lost, and no right point either.
      if (placement === null || placement.width === 0) return false;
      const at = pointIn({ ...placement, scale: 1 }, mouse);
      return (
        at !== null &&
        at.x >= 0 &&
        at.y >= 0 &&
        at.x < placement.width &&
        at.y < placement.height
      );
    });
  }

  /** `mouse`'s place in the page's own pixels. */
  private pagePoint(mouse: MouseInputEvent): Point | null {
    return pointIn({ ...this.placed, scale: 1 }, mouse);
  }

  /** Whether the event is done with: false when it has to be aimed again. */
  private async sendAimed(held: HeldMouse): Promise<boolean> {
    const { mouse, press } = held;
    const at = pointIn(this.placed, mouse) ?? mouse;
    const isPress = mouse.type === "mouseDown";
    const point = this.pagePoint(mouse);
    if (isPress && press !== null) press.point = point;
    const aimed: MouseInputEvent = {
      ...mouse,
      x: Math.round(at.x),
      y: Math.round(at.y),
      modifiers: [
        ...(mouse.modifiers ?? []),
        ...(isPress ? [HELD_BUTTON[buttonOf(mouse)]] : []),
      ],
    };
    const heard = Promise.withResolvers<true>();
    const change = this.changes;
    const sent = this.send({
      mouse: aimed,
      point,
      press,
      isDue: () =>
        !this.isChanging &&
        this.changes === change &&
        this.held.includes(held) &&
        press?.outcome !== "dropped",
      onSend: (isInFrame) => {
        this.expected = {
          mouse: aimed,
          isInFrame,
          onHeard: () => heard.resolve(true),
        };
        if (!isPress || press === null) return;
        press.outcome = "sent";
        press.isInFrame = isInFrame;
        if (isInFrame) this.framePressTurns.set(buttonOf(mouse), press.turn);
      },
    });
    try {
      // A page that is busy answers late: the next event waits only until
      // Chromium has taken this one.
      return await Promise.race([sent, heard.promise]);
    } catch {
      if (isPress && press !== null && press.outcome !== "dropped") {
        // One that did go out may have arrived: its release still follows it.
        if (press.outcome === "held") press.outcome = "dropped";
        this.onPressDropped();
      }
      return true;
    } finally {
      this.expected = null;
    }
  }
}

/**
 * The press a page means that heard one made at `pressedAt`, out of those main
 * heard that are like it in all else, in their order. Main hears none before it
 * is made, and reports come in the order of their presses, so it is the first
 * one heard since. Null when it is too old to act on.
 */
export function pressMadeAt<T extends { readonly heardAt: number }>(
  presses: readonly T[],
  pressedAt: number,
): T | null {
  if (Date.now() - pressedAt >= REPORT_LIMIT_MS) return null;
  return (
    presses.find(({ heardAt }) => heardAt >= pressedAt - CLOCK_SLACK_MS) ?? null
  );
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

export function isNear(a: Point, b: Point): boolean {
  return distance(a, b) <= AIM_SLACK;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
